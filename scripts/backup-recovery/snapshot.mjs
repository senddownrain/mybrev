// B6 backup/recovery drill — Emulator snapshot, digest and no-overwrite restore.
//
// The snapshot keeps the exact Firestore REST value encoding (integerValue vs
// doubleValue, timestampValue, nested maps/arrays), so a restore is lossless and
// the digest is computed over the same bytes before and after the restore.
// Only the local Emulator is reachable from here: see guard.mjs.

import { createHash } from 'node:crypto';
import { assertIsolatedTarget, emulatorDocumentsBase, GuardError } from './guard.mjs';

export const SNAPSHOT_SCHEMA = 'mybrev-b6-drill-snapshot/1';
export const BATCH_LIMIT = 300;

/** Sorted-key canonical JSON of the REST encoding (strings, booleans, finite numbers, null only). */
export function canonicalJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new TypeError('non-finite number in snapshot');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (typeof value === 'object') {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(value[key])}`).join(',')}}`;
  }
  throw new TypeError(`unsupported snapshot value ${typeof value}`);
}

export const sha256 = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

export function docDigest(doc) {
  return sha256(canonicalJson({ path: doc.path, fields: doc.fields || {} }));
}

/** Digest per top-level collection and overall, over docs sorted by relative path. */
export function digestDocuments(docs) {
  const sorted = [...docs].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const seen = new Set();
  const collections = {};
  for (const doc of sorted) {
    if (seen.has(doc.path)) throw new Error(`duplicate document path ${doc.path}`);
    seen.add(doc.path);
    const top = doc.path.split('/')[0];
    (collections[top] ||= []).push(docDigest(doc));
  }
  const perCollection = Object.fromEntries(Object.entries(collections).map(([name, hashes]) => [
    name, { count: hashes.length, sha256: sha256(hashes.join('\n')) },
  ]));
  const digest = sha256(Object.entries(perCollection).sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([name, info]) => `${name}:${info.count}:${info.sha256}`).join('\n'));
  return { count: sorted.length, collections: perCollection, digest };
}

// --- Firestore REST value helpers (synthetic seed only) ---------------------
export function toValue(value) {
  if (value === null || value === undefined) return { nullValue: null };
  if (value instanceof Date) return { timestampValue: value.toISOString() };
  if (typeof value === 'boolean') return { booleanValue: value };
  if (typeof value === 'number') return Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value };
  if (typeof value === 'string') return { stringValue: value };
  if (Array.isArray(value)) return { arrayValue: { values: value.map(toValue) } };
  if (typeof value === 'object') return { mapValue: { fields: toFields(value) } };
  throw new TypeError(`unsupported value ${typeof value}`);
}
export const toFields = (object) => Object.fromEntries(Object.entries(object).map(([k, v]) => [k, toValue(v)]));

export function fromValue(value) {
  if ('nullValue' in value) return null;
  if ('booleanValue' in value) return value.booleanValue;
  if ('integerValue' in value) return Number(value.integerValue);
  if ('doubleValue' in value) return value.doubleValue;
  if ('stringValue' in value) return value.stringValue;
  if ('timestampValue' in value) return value.timestampValue;
  if ('arrayValue' in value) return (value.arrayValue.values || []).map(fromValue);
  if ('mapValue' in value) return fromFields(value.mapValue.fields || {});
  throw new TypeError('unsupported REST value');
}
export const fromFields = (fields) => Object.fromEntries(Object.entries(fields || {}).map(([k, v]) => [k, fromValue(v)]));

// --- Emulator client --------------------------------------------------------
export function emulatorClient(ref, { env = process.env, fetchImpl = globalThis.fetch } = {}) {
  const { emulator, target } = assertIsolatedTarget({ env, target: ref });
  const base = emulatorDocumentsBase(emulator, target);
  const root = base.replace(/\/documents$/, '');
  const { origin } = new URL(base);
  const docName = (relPath) => `projects/${target.projectId}/databases/${target.databaseId}/documents/${relPath}`;
  const headers = { Authorization: 'Bearer owner', 'Content-Type': 'application/json' };
  let requests = 0;

  async function call(url, init = {}) {
    if (!url.startsWith(`${origin}/`)) {
      throw new GuardError(`refusing non-emulator URL ${url}`);
    }
    requests += 1;
    const response = await fetchImpl(url, { ...init, redirect: 'error', headers: { ...headers, ...(init.headers || {}) } });
    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) {
      const error = new Error(`emulator ${init.method || 'GET'} ${response.status}: ${body?.error?.message || text}`);
      error.status = response.status;
      error.body = body;
      throw error;
    }
    return body;
  }

  async function listCollectionIds(parentRel) {
    const url = parentRel ? `${base}/${parentRel}:listCollectionIds` : `${base}:listCollectionIds`;
    const ids = [];
    let pageToken;
    do {
      const body = await call(url, { method: 'POST', body: JSON.stringify({ pageSize: 100, pageToken }) });
      ids.push(...(body.collectionIds || []));
      pageToken = body.nextPageToken;
    } while (pageToken);
    return ids.sort();
  }

  async function listDocuments(collectionRel) {
    const docs = [];
    let pageToken;
    do {
      const qs = new URLSearchParams({ pageSize: '300', showMissing: 'true' });
      if (pageToken) qs.set('pageToken', pageToken);
      const body = await call(`${base}/${collectionRel}?${qs}`);
      docs.push(...(body.documents || []));
      pageToken = body.nextPageToken;
    } while (pageToken);
    const prefix = `${docName('')}`;
    return docs.map((d) => ({ path: d.name.slice(prefix.length), fields: d.fields, exists: Boolean(d.createTime), updateTime: d.updateTime }));
  }

  async function readAll(collections) {
    const out = [];
    async function walk(collectionRel) {
      for (const doc of await listDocuments(collectionRel)) {
        if (doc.exists) out.push({ path: doc.path, fields: doc.fields || {}, updateTime: doc.updateTime });
        for (const sub of await listCollectionIds(doc.path)) await walk(`${doc.path}/${sub}`);
      }
    }
    for (const id of collections || await listCollectionIds('')) await walk(id);
    return out;
  }

  async function getDoc(relPath) {
    try {
      const d = await call(`${base}/${relPath}`);
      return { path: relPath, fields: d.fields || {}, updateTime: d.updateTime };
    } catch (error) {
      if (error.status === 404) return null;
      throw error;
    }
  }

  async function commit(writes) {
    if (writes.length > BATCH_LIMIT) throw new Error('batch too large');
    const body = { writes: writes.map((w) => {
      if (w.delete) return { delete: docName(w.path), ...(w.precondition ? { currentDocument: w.precondition } : {}) };
      return { update: { name: docName(w.path), fields: w.fields }, ...(w.precondition ? { currentDocument: w.precondition } : {}) };
    }) };
    return call(`${root}/documents:commit`, { method: 'POST', body: JSON.stringify(body) });
  }

  return { ref: target, base, commit, getDoc, readAll, listCollectionIds, requests: () => requests };
}

// --- Snapshot / restore -----------------------------------------------------
export async function takeSnapshot(client, { now = new Date() } = {}) {
  const docs = (await client.readAll()).map(({ path, fields }) => ({ path, fields }));
  docs.sort((a, b) => (a.path < b.path ? -1 : 1));
  return { schema: SNAPSHOT_SCHEMA, source: client.ref, createdAt: now.toISOString(), ...digestDocuments(docs), docs };
}

export function verifySnapshot(snapshot) {
  if (snapshot?.schema !== SNAPSHOT_SCHEMA) throw new Error('unknown snapshot schema');
  const recomputed = digestDocuments(snapshot.docs);
  if (recomputed.digest !== snapshot.digest || recomputed.count !== snapshot.count) {
    throw new Error('snapshot digest mismatch: file is corrupt or edited');
  }
  return recomputed;
}

/**
 * Restore into an EMPTY isolated database with `exists:false` preconditions, so
 * no existing document can ever be overwritten. A partially failed restore is
 * resumed: documents already present must match the snapshot byte-for-byte.
 */
export async function restoreSnapshot(snapshot, targetClient, { journal = [], failAfterBatches = Infinity, allowResume = false } = {}) {
  verifySnapshot(snapshot);
  assertIsolatedTarget({ source: snapshot.source, target: targetClient.ref });
  const present = await targetClient.readAll();
  const expected = new Map(snapshot.docs.map((d) => [d.path, docDigest(d)]));
  if (present.length && !allowResume) throw new GuardError(`target ${targetClient.ref.projectId} is not empty (${present.length} docs); restore never overwrites`);
  const done = new Set();
  for (const doc of present) {
    const want = expected.get(doc.path);
    if (!want || want !== docDigest(doc)) throw new GuardError(`target holds foreign or diverging document ${doc.path}; resume refused`);
    done.add(doc.path);
  }
  const pending = snapshot.docs.filter((d) => !done.has(d.path));
  let batches = 0;
  for (let i = 0; i < pending.length; i += BATCH_LIMIT) {
    if (batches >= failAfterBatches) {
      journal.push({ event: 'injected-failure', afterBatches: batches, at: new Date().toISOString() });
      const error = new Error('injected partial failure');
      error.code = 'INJECTED';
      throw error;
    }
    const slice = pending.slice(i, i + BATCH_LIMIT);
    await targetClient.commit(slice.map((d) => ({ path: d.path, fields: d.fields, precondition: { exists: false } })));
    batches += 1;
    journal.push({ event: 'batch-committed', batch: batches, docs: slice.length, first: slice[0].path });
  }
  const readback = digestDocuments((await targetClient.readAll()).map(({ path, fields }) => ({ path, fields })));
  const ok = readback.digest === snapshot.digest && readback.count === snapshot.count;
  journal.push({ event: 'readback', ok, digest: readback.digest, count: readback.count, resumedFrom: done.size });
  if (!ok) throw new Error('restore readback digest mismatch');
  return { readback, resumedFrom: done.size, written: pending.length, batches };
}
