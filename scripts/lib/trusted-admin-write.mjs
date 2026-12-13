// Shared guards for operator Admin SDK writers (C2.3).
//
// Admin SDK bypasses Firestore Rules, so every operator writer must do the
// checks itself:
//   1. compute the final document = live document + narrow masked change;
//   2. prove that only the masked paths differ from the live document;
//   3. validate the final document with the shared content policy;
//   4. bind the reviewed plan to a sha256 digest of a canonical plan and
//      refuse --apply unless that exact digest is passed back;
//   5. write with an exact `lastUpdateTime` precondition (update) or
//      `create()` (create-if-absent), after a private backup;
//   6. read back and compare the whole document.
//
// Every write transaction also takes part in the C1.2b release barrier
// (release-barrier.mjs): a missing barrier document or an open release window
// refuses the apply, and each committed chunk advances the revision once.
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { CatalogError } from '../../src/utils/accessSetsV2Policy.mjs';
import { advanceReleaseBarrier, checkReleaseBarrier } from './release-barrier.mjs';
import { checkDocumentContent, POLICY_VERSION } from '../../src/utils/contentPolicy/documents.mjs';

export { POLICY_VERSION };
export const RELEASE_BARRIER_STATUS = 'REQUIRED IN EVERY WRITE TRANSACTION';
export const DELETE_FIELD = Symbol('trusted-admin-write.delete');
const LOCAL_EMULATOR = /^(?:127\.0\.0\.1|localhost|\[::1\]):[1-9][0-9]{0,4}$/u;
const READ_CHUNK = 100;
const WRITE_CHUNK = 400;

export function trustedWriteError(code, details) {
  const error = new CatalogError(code);
  if (details !== undefined) error.details = details;
  return error;
}

const isTimestamp = (value) => value && typeof value === 'object' && typeof value.toDate === 'function'
  && Number.isFinite(value.seconds) && Number.isFinite(value.nanoseconds);

/** JSON-safe representation of Firestore values, with sorted keys for hashing. */
export function portable(value) {
  if (value === undefined) return null;
  if (isTimestamp(value)) return { __firestoreType: 'timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
  if (value instanceof Date) return { __firestoreType: 'date', iso: value.toISOString() };
  if (Buffer.isBuffer(value)) return { __firestoreType: 'bytes', base64: value.toString('base64') };
  if (Array.isArray(value)) return value.map(portable);
  if (value && typeof value === 'object') {
    if (typeof value.path === 'string' && typeof value.collection === 'function') return { __firestoreType: 'reference', path: value.path };
    if (value.constructor?.name === 'GeoPoint') return { __firestoreType: 'geopoint', latitude: value.latitude, longitude: value.longitude };
    if (value.__firestoreType === 'timestamp') return { __firestoreType: 'timestamp', seconds: value.seconds, nanoseconds: value.nanoseconds };
    if (value.constructor?.name?.endsWith('Transform') || value.constructor?.name === 'DeleteTransform') {
      throw trustedWriteError('trusted-write-sentinel-in-content');
    }
    return Object.fromEntries(Object.keys(value).filter((key) => value[key] !== undefined && typeof value[key] !== 'function')
      .sort().map((key) => [key, portable(value[key])]));
  }
  return value;
}

export function canonicalJson(value) {
  const normalized = portable(value);
  if (Array.isArray(normalized)) return `[${normalized.map(canonicalJson).join(',')}]`;
  if (normalized && typeof normalized === 'object') {
    return `{${Object.keys(normalized).sort().map((key) => `${JSON.stringify(key)}:${canonicalJson(normalized[key])}`).join(',')}}`;
  }
  return JSON.stringify(normalized ?? null);
}

export const digestOf = (value) => createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');

const segments = (fieldPath) => {
  const parts = fieldPath.split('.');
  if (parts.some((part) => !part || ['__proto__', 'prototype', 'constructor'].includes(part))) {
    throw trustedWriteError('trusted-write-field-invalid', fieldPath);
  }
  return parts;
};

export function getPath(record, fieldPath) {
  return segments(fieldPath).reduce((value, part) => (value && typeof value === 'object' ? value[part] : undefined), record);
}

function hasPath(record, fieldPath) {
  const parts = segments(fieldPath);
  let value = record;
  for (const part of parts) {
    if (!value || typeof value !== 'object' || !Object.hasOwn(value, part)) return false;
    value = value[part];
  }
  return true;
}

/** Copy of `before` (portable form) with the masked changes applied; DELETE_FIELD removes a path. */
export function finalDocument(before, patch) {
  const result = structuredClone(portable(before ?? {}));
  for (const [fieldPath, value] of Object.entries(patch)) {
    const parts = segments(fieldPath);
    let target = result;
    for (const part of parts.slice(0, -1)) {
      if (target[part] === undefined && value !== DELETE_FIELD) target[part] = {};
      if (!target[part] || typeof target[part] !== 'object' || Array.isArray(target[part])) {
        if (value === DELETE_FIELD) { target = null; break; }
        throw trustedWriteError('trusted-write-mask-parent-invalid', fieldPath);
      }
      target = target[part];
    }
    if (!target) continue;
    if (value === DELETE_FIELD) delete target[parts.at(-1)];
    else target[parts.at(-1)] = portable(value);
  }
  return result;
}

function withoutPaths(record, paths) {
  const copy = structuredClone(portable(record ?? {}));
  for (const fieldPath of paths) {
    const parts = segments(fieldPath);
    let target = copy;
    for (const part of parts.slice(0, -1)) target = target && typeof target === 'object' ? target[part] : undefined;
    if (target && typeof target === 'object') delete target[parts.at(-1)];
  }
  return copy;
}

/** Everything outside the mask must be byte-for-byte (canonically) unchanged. */
export function assertMaskOnly(before, after, mask) {
  if (canonicalJson(withoutPaths(before, mask)) !== canonicalJson(withoutPaths(after, mask))) {
    throw trustedWriteError('trusted-write-mask-violation', mask);
  }
}

function policyCheck(kind, record) {
  const result = checkDocumentContent(kind, record, { stage: 'write', policyVersion: POLICY_VERSION });
  return result.ok ? null : result.diagnostics.slice(0, 10);
}

export function assertFinalContent(kind, record) {
  const diagnostics = policyCheck(kind, record);
  if (diagnostics) {
    const error = trustedWriteError('content-policy-rejected');
    error.diagnostics = diagnostics;
    throw error;
  }
}

const portableTime = (value) => (isTimestamp(value) || value?.__firestoreType === 'timestamp'
  ? { seconds: value.seconds, nanoseconds: value.nanoseconds } : null);

/**
 * Plan one masked update of an existing document. Returns null when nothing
 * changes. Policy rejection is returned as `{ blocked }` (fail closed at apply).
 */
export function planUpdate({ collection, kind, id, before, updateTime = null, patch, allowedPath, metadata = {} }) {
  const mask = Object.keys(patch).sort();
  if (!mask.length) return null;
  for (const fieldPath of mask) {
    if (!allowedPath(fieldPath)) throw trustedWriteError('trusted-write-field-unregistered', fieldPath);
  }
  if (mask.every((fieldPath) => isDeepStrictEqual(portable(getPath(before, fieldPath)), portable(patch[fieldPath])))) return null;
  const after = finalDocument(before, patch);
  assertMaskOnly(before, after, mask);
  const masked = (record) => Object.fromEntries(mask.map((fieldPath) => [fieldPath,
    hasPath(record, fieldPath) ? getPath(record, fieldPath) : { __absent: true }]));
  const entry = { collection, id, op: 'update', mask, metadataFields: Object.keys(metadata).sort(),
    beforeDocumentHash: digestOf(before), beforeHash: digestOf(masked(before)),
    afterHash: digestOf(masked(after)), afterDocumentHash: digestOf(after), updateTime: portableTime(updateTime) };
  const diagnostics = policyCheck(kind, after);
  return { entry, patch, metadata, before: portable(before), after, ...(diagnostics ? { blocked: diagnostics } : {}) };
}

/** Plan a create-if-absent; the final document is the given document. */
export function planCreate({ collection, kind, id, document, metadata = {} }) {
  const after = portable(document);
  const entry = { collection, id, op: 'create', mask: Object.keys(after).sort(), metadataFields: Object.keys(metadata).sort(),
    beforeDocumentHash: null, beforeHash: null, afterHash: digestOf(after), afterDocumentHash: digestOf(after), updateTime: null };
  const diagnostics = policyCheck(kind, after);
  return { entry, document, metadata, before: null, after, ...(diagnostics ? { blocked: diagnostics } : {}) };
}

/** Public, reviewable form of a plan; updateTime is reported but not part of the digest. */
export function summarizePlan(items) {
  const entries = items.map(({ entry }) => entry);
  const blocked = items.filter((item) => item.blocked).map(({ entry, blocked: diagnostics }) =>
    ({ collection: entry.collection, id: entry.id, diagnostics }));
  const digestInput = { policyVersion: POLICY_VERSION, blocked: blocked.map(({ collection, id }) => ({ collection, id })),
    entries: entries.map(({ updateTime: _updateTime, ...rest }) => rest) };
  return { policyVersion: POLICY_VERSION, planDigest: digestOf(digestInput), entries, blocked };
}

export function assertApplyAllowed({ apply, planDigest }) {
  if (!apply) return;
  if (!/^[0-9a-f]{64}$/u.test(planDigest ?? '')) {
    throw trustedWriteError('trusted-write-plan-digest-required',
      'Run the dry-run, review it and pass its planDigest back via --plan-digest <sha256>.');
  }
}

/** Decide emulator vs real project before any credential is read. */
export function resolveWriteTarget({ confirmProject, env = process.env } = {}) {
  const host = env.FIRESTORE_EMULATOR_HOST;
  if (host) {
    const projectId = env.GCLOUD_PROJECT || env.GOOGLE_CLOUD_PROJECT;
    if (!LOCAL_EMULATOR.test(host)) throw trustedWriteError('trusted-write-emulator-not-local', host);
    if (!/^demo-[a-z0-9-]+$/u.test(projectId ?? '')) throw trustedWriteError('trusted-write-emulator-project-not-demo', projectId ?? null);
    return { mode: 'emulator', projectId };
  }
  if (!confirmProject) {
    throw trustedWriteError('trusted-write-project-confirmation-required',
      'A real Firebase project is written only with --confirm-project <projectId>.');
  }
  return { mode: 'project', projectId: confirmProject };
}

/** Open Admin SDK Firestore; credentials are read only for an explicitly confirmed real project. */
export async function openTrustedFirestore({ serviceAccount, confirmProject, expectedProjectId, appName = `trusted-write-${Date.now()}` }) {
  const target = resolveWriteTarget({ confirmProject });
  if (expectedProjectId && target.mode === 'project' && expectedProjectId !== target.projectId) {
    throw trustedWriteError('trusted-write-project-mismatch');
  }
  const { default: admin } = await import('firebase-admin');
  let app;
  if (target.mode === 'emulator') {
    app = admin.initializeApp({ projectId: target.projectId }, appName);
  } else {
    const account = JSON.parse(await readFile(serviceAccount, 'utf8'));
    if (account.project_id !== target.projectId) throw trustedWriteError('trusted-write-project-mismatch');
    app = admin.initializeApp({ credential: admin.credential.cert(account), projectId: account.project_id }, appName);
  }
  const db = admin.firestore(app);
  return { admin, app, db, target, close: () => app.delete() };
}

/**
 * Connection for operator scripts whose project is named by the --service-account file.
 * With FIRESTORE_EMULATOR_HOST set, only a local demo-* emulator is accepted and no credential is read.
 */
export async function openOperatorFirestore(serviceAccount, appName = `operator-write-${Date.now()}`, { preferRest = false } = {}) {
  if (process.env.FIRESTORE_EMULATOR_HOST) {
    const { app, db, admin, target } = await openTrustedFirestore({ appName });
    // The REST fallback tries ADC even against the emulator. Insecure gRPC
    // uses FIRESTORE_EMULATOR_HOST directly and needs no credentials.
    db.settings({ preferRest: false });
    return { admin, app, db, projectId: target.projectId };
  }
  const account = JSON.parse(await readFile(serviceAccount, 'utf8'));
  const { default: admin } = await import('firebase-admin');
  const app = admin.initializeApp({ credential: admin.credential.cert(account), projectId: account.project_id }, appName);
  const db = admin.firestore(app);
  if (preferRest) db.settings({ preferRest: true });
  return { admin, app, db, projectId: account.project_id };
}

const MAX_IMPORT_BYTES = 8_000_000; // Firestore accepts a commit of at most 10 MiB.

/**
 * Importer writes that must land together: content and its revision in one barrier
 * transaction. `updateTime` is the one of the planning read, or null when the document
 * did not exist; a document changed since then aborts everything.
 * `writes`: [{ ref, op: 'set'|'update'|'delete', data, options, updateTime }]
 */
export async function commitImport(db, writes) {
  if (!writes.length) return;
  const bytes = writes.reduce((sum, { data }) => sum + Buffer.byteLength(JSON.stringify(data ?? null)), 0);
  if (bytes > MAX_IMPORT_BYTES) throw trustedWriteError('trusted-import-too-large', { documents: writes.length, bytes });
  await db.runTransaction(async (tx) => {
    const ticket = await checkReleaseBarrier(tx, db);
    const fresh = await tx.getAll(...writes.map(({ ref }) => ref));
    const changed = writes.filter(({ updateTime }, index) => (updateTime
      ? !fresh[index].exists || !fresh[index].updateTime.isEqual(updateTime) : fresh[index].exists));
    if (changed.length) throw trustedWriteError('trusted-import-source-changed', changed.map(({ ref }) => ref.path));
    for (const { ref, op, data, options } of writes) {
      if (op === 'delete') tx.delete(ref);
      else if (op === 'update') tx.update(ref, data);
      else tx.set(ref, data, options ?? {});
    }
    advanceReleaseBarrier(tx, ticket);
  });
}

async function readAll(db, collection, ids) {
  const result = new Map();
  for (let index = 0; index < ids.length; index += READ_CHUNK) {
    const snapshots = await db.getAll(...ids.slice(index, index + READ_CHUNK).map((id) => db.collection(collection).doc(id)));
    for (const snapshot of snapshots) result.set(snapshot.id, snapshot);
  }
  return result;
}

const stripMetadata = (record, fields) => withoutPaths(record, fields);

/**
 * Re-plan from live documents, require the approved digest, back up, write
 * with preconditions and read back. `planLive(id, data|null, updateTime|null)`
 * must return the same planner output as the dry-run (or null).
 */
export async function applyTrustedPlan({ db, collection, ids, planLive, expectedDigest, backupDir, backupLabel,
  metadataValue = () => ({}), deleteValue, hooks = {} }) {
  const releaseBarrier = RELEASE_BARRIER_STATUS;
  const uniqueIds = [...new Set(ids)].sort();
  const live = await readAll(db, collection, uniqueIds);
  const items = uniqueIds.map((id) => {
    const snapshot = live.get(id);
    return planLive(id, snapshot?.exists ? snapshot.data() : null, snapshot?.exists ? snapshot.updateTime : null);
  }).filter(Boolean);
  const summary = summarizePlan(items);
  if (summary.planDigest !== expectedDigest) {
    throw trustedWriteError('trusted-write-plan-digest-mismatch', { liveDigest: summary.planDigest, expectedDigest, releaseBarrier });
  }
  if (summary.blocked.length) {
    const error = trustedWriteError('content-policy-rejected', { blocked: summary.blocked, releaseBarrier });
    error.diagnostics = summary.blocked.flatMap(({ diagnostics }) => diagnostics).slice(0, 10);
    throw error;
  }
  if (deleteValue === undefined && items.some(({ patch }) => patch && Object.values(patch).includes(DELETE_FIELD))) {
    throw trustedWriteError('trusted-write-delete-unsupported');
  }

  await mkdir(backupDir, { recursive: true });
  const backupPath = path.join(backupDir, `${backupLabel}-${new Date().toISOString().replace(/[:.]/gu, '-')}.json`);
  await writeFile(backupPath, `${JSON.stringify({ createdAt: new Date().toISOString(), collection, policyVersion: POLICY_VERSION,
    planDigest: summary.planDigest, releaseBarrier, documents: items.map(({ entry, before }) => ({ id: entry.id, op: entry.op,
      exists: before !== null, updateTime: entry.updateTime, data: before })) }, null, 2)}\n`, { encoding: 'utf8', mode: 0o600 });

  await hooks.beforeCommit?.();
  let committedDocuments = 0;
  for (let index = 0; index < items.length; index += WRITE_CHUNK) {
    const chunk = items.slice(index, index + WRITE_CHUNK).map((item) => ({ ...item, metadata: metadataValue(item),
      update: item.entry.op === 'create' ? null : Object.fromEntries(Object.entries(item.patch)
        .map(([field, value]) => [field, value === DELETE_FIELD ? deleteValue : value])) }));
    try {
      // The exact preconditions stay on the writes, so a retried callback cannot apply a stale plan.
      await db.runTransaction(async (transaction) => {
        const ticket = await checkReleaseBarrier(transaction, db);
        for (const { entry, document, update, metadata } of chunk) {
          const ref = db.collection(collection).doc(entry.id);
          if (update) transaction.update(ref, { ...update, ...metadata }, { lastUpdateTime: live.get(entry.id).updateTime });
          else transaction.create(ref, { ...document, ...metadata });
        }
        advanceReleaseBarrier(transaction, ticket);
      });
    } catch (error) {
      error.trustedWrite = { committedDocuments, backupPath, releaseBarrier };
      throw error;
    }
    committedDocuments += Math.min(WRITE_CHUNK, items.length - index);
  }
  await hooks.afterCommit?.();

  const readback = await readAll(db, collection, items.map(({ entry }) => entry.id));
  const mismatches = items.filter(({ entry, after }) => {
    const snapshot = readback.get(entry.id);
    if (!snapshot?.exists) return true;
    const data = snapshot.data();
    if (entry.metadataFields.some((field) => getPath(data, field) === undefined)) return true;
    return canonicalJson(stripMetadata(data, entry.metadataFields)) !== canonicalJson(stripMetadata(after, entry.metadataFields));
  }).map(({ entry }) => entry.id);
  if (mismatches.length) {
    throw trustedWriteError('trusted-write-readback-mismatch', { ids: mismatches, backupPath, releaseBarrier,
      note: 'The batch may have committed; re-read before any retry.' });
  }
  return { planDigest: summary.planDigest, policyVersion: POLICY_VERSION, writtenDocuments: items.length,
    writtenFields: items.reduce((sum, { entry }) => sum + entry.mask.length, 0), backupPath, releaseBarrier,
    writePrecondition: 'update: exact lastUpdateTime of the verified live read; create: document must not exist',
    readback: 'whole document matches the planned final document' };
}

/** Uniform failure output for CLI wrappers. */
export function describeFailure(error) {
  return { code: error.code ?? null, message: error.message, details: error.details ?? null,
    diagnostics: error.diagnostics ?? null, releaseBarrier: RELEASE_BARRIER_STATUS };
}
