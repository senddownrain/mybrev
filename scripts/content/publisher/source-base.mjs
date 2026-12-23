// The last verified source, kept next to the barrier so that the next plan does not reread the catalog.
// It holds the raw public collections, never closed texts, and only server code can read it.
//
// A copy proves nothing by itself. It stands in for a scan only while every writer is accounted for:
// trusted writers move the barrier revision, and Rules refuse clients as long as CLIENTS_PATH exists.
// Anything unexpected returns null and the Publisher reads the whole source as before.
import { gunzipSync, gzipSync } from 'node:zlib';
import { Timestamp } from '@google-cloud/firestore';
import { COLLECTIONS } from '../release-builder/format.mjs';
import { canonical, digest, exactKeys, isSha, parseCanonical, same, sha256 } from './canonical.mjs';

export const BASE_PATH = 'contentReleaseControl/base';
export const CLIENTS_PATH = 'contentReleaseControl/clients';
/** Still edited directly in the admin, small, and therefore always read live. */
export const OPEN_COLLECTIONS = Object.freeze(['liturgicalYearOverrides']);
export const BASE_PARTS = 32;
/** After this the next publication compares everything again, which also finds edits made in the console. */
export const BASE_MAX_AGE_MS = 30 * 24 * 3600_000;
const PART_BYTES = 900_000;
const PAGE = 8;

const partPath = (sha) => BASE_PATH + '/parts/' + sha;
const partOf = (path) => Number.parseInt(sha256(path).slice(0, 8), 16) % BASE_PARTS;
const time = ({ seconds, nanoseconds }) => ({ seconds, nanoseconds });
export const isOpen = (path) => OPEN_COLLECTIONS.includes(path.split('/')[0]);
/** The moment direct client writes were closed, or null while they are open. */
export const closedAt = (row) => row.exists && row.updateTime instanceof Timestamp ? time(row.updateTime) : null;

function headOf(row) {
  if (!row.exists) return null;
  const integer = (value) => typeof value === 'bigint' ? Number(value) : value;
  const plain = (value) => value && Object.getPrototypeOf(value) === Object.prototype
    ? Object.fromEntries(Object.entries(value).map(([key, item]) => [key, plain(item)])) : Array.isArray(value) ? value : integer(value);
  const head = plain(row.data());
  return exactKeys(head, ['schemaVersion', 'revision', 'fence', 'release', 'clients', 'fullAt', 'parts']) && head.schemaVersion === 1
    && Number.isSafeInteger(head.fullAt) && Array.isArray(head.parts) && head.parts.length === BASE_PARTS && head.parts.every(isSha) ? head : null;
}

/** Raw documents of the controlled collections at the readTime of `tx`, or null when they must be scanned. */
export async function openBase(tx, db, { baseRow, clientsRow, barrier, release, now, prove, spend }) {
  const head = headOf(baseRow);
  const clients = closedAt(clientsRow);
  if (!head || !clients || barrier.owner !== null || head.revision !== barrier.revision || head.fence !== barrier.fence
    || !same(head.clients, clients) || !same(head.release, release ?? null) || now - head.fullAt > BASE_MAX_AGE_MS) return null;
  const documents = {};
  for (let from = 0; from < BASE_PARTS; from += PAGE) {
    const names = head.parts.slice(from, from + PAGE);
    spend(names.length);
    const rows = await tx.getAll(...names.map((sha) => db.doc(partPath(sha))));
    for (const [index, row] of rows.entries()) {
      prove(row);
      const data = row.data()?.data;
      if (!(data instanceof Uint8Array)) return null;
      let bytes;
      try { bytes = gunzipSync(data); } catch { return null; }
      if (sha256(bytes) !== names[index]) return null;
      const part = parseCanonical(bytes);
      if (Object.keys(part).some((path) => partOf(path) !== from + index || isOpen(path)
        || !COLLECTIONS.includes(path.split('/')[0]))) return null;
      Object.assign(documents, part);
    }
  }
  return { documents, binding: { sha: digest(head), clients, fullAt: head.fullAt, parts: head.parts } };
}

/**
 * Stores the parts that `documents` need. They are named by content, so an interrupted run changes nothing
 * that is in use. Returns the shared part of the next head, or null when a part would not fit a document.
 */
export async function storeParts(db, documents, { present = [], spend }) {
  const groups = Array.from({ length: BASE_PARTS }, () => ({}));
  for (const [path, row] of Object.entries(documents)) if (!isOpen(path)) groups[partOf(path)][path] = row;
  const parts = groups.map((group) => {
    const text = canonical(group);
    return { sha: sha256(text), text };
  });
  const missing = new Map(parts.filter(({ sha }) => !present.includes(sha)).map(({ sha, text }) => [sha, gzipSync(text)]));
  if ([...missing.values()].some(({ length }) => length > PART_BYTES)) return null;
  for (const [sha, data] of missing) {
    spend(0, 1);
    await db.doc(partPath(sha)).set({ data });
  }
  return parts.map(({ sha }) => sha);
}

export const baseHead = ({ barrier, release, clients, fullAt, parts }) =>
  ({ schemaVersion: 1, revision: barrier.revision, fence: barrier.fence, release, clients, fullAt, parts });

/** Parts of the replaced base. Leftovers of a failed cleanup are harmless. */
export async function dropParts(db, before, after, spend) {
  const old = [...new Set(before)].filter((sha) => !after.includes(sha));
  try { spend(0, old.length); } catch { return; } // The release is already finished.
  await Promise.allSettled(old.map((sha) => db.doc(partPath(sha)).delete()));
}
