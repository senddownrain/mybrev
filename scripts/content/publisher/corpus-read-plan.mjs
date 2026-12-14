import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { COLLECTIONS, isId } from '../release-builder/format.mjs';
import { canonical, digest, exactKeys, isSha, PublisherError, requireCondition, same } from './canonical.mjs';
import { BARRIER_PATH, barrierOf } from './release-barrier.mjs';

const controls = Object.freeze([
  BARRIER_PATH, 'priestContentControl/state', 'priestContentControl/accessSetsV2',
  'priestContentControl/publicPrayerTags', 'priestContentControl/legacyPrayerTags',
  'contentManifest/current', ...COLLECTIONS.map((name) => 'contentManifest/' + name),
]);

const count = (value) => Number.isSafeInteger(value) && value >= 0;
export const isFirestoreReadTime = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,9})?Z$/u.test(value)
  && Number.isFinite(Date.parse(value))
  && new Date(Date.parse(value)).toISOString().slice(0, 19) === value.slice(0, 19)
  && /^0*$/u.test(value.slice(26, -1));
const normalizedTime = (value) => value.slice(0, 19) + '.' + (value.slice(19, -1).replace('.', '') + '000000').slice(0, 6);
export const writtenByReadTime = (entry, tick) => isFirestoreReadTime(entry.updateTime) && normalizedTime(entry.updateTime) <= normalizedTime(tick);
export const sameFirestoreReadTime = (a, b) => isFirestoreReadTime(a) && isFirestoreReadTime(b)
  && normalizedTime(a) === normalizedTime(b);
export const compareDocumentIds = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));

export const isCorpusTarget = (target) => exactKeys(target, ['projectId', 'databaseId'])
  && typeof target.projectId === 'string' && /^[a-z][a-z0-9-]{4,29}$/u.test(target.projectId)
  && typeof target.databaseId === 'string' && /^(?:\(default\)|[a-z][a-z0-9-]{2,62})$/u.test(target.databaseId);

export function planCorpusReadOnly({ target, limits, estimates, implementation }) {
  requireCondition(isCorpusTarget(target), 'Invalid snapshot target');
  requireCondition(isSha(implementation), 'An implementation SHA is required');
  requireCondition(exactKeys(limits, ['pageSize', 'maxDocuments', 'maxPages', 'maxReadUnits', 'maxPrivateBytes', 'maxMilliseconds'])
    && Object.values(limits).every((value) => count(value) && value > 0) && limits.pageSize <= 500
    && limits.maxMilliseconds < 60 * 60 * 1000,
  'Invalid read-only budget');
  requireCondition(exactKeys(estimates, ['sourceDocuments', 'guardDocuments']) && Object.values(estimates).every(count),
    'Invalid read estimates');
  const queries = [...COLLECTIONS, ...PRAYER_EXPORT_GUARDS].map((collection) => ({
    collection, orderBy: '__name__ ASC', pageSize: limits.pageSize,
    select: !PRAYER_EXPORT_GUARDS.includes(collection) ? null : collection.endsWith('Categories') ? ['tags', 'prayerIds'] : [],
  }));
  const estimatedReads = estimates.sourceDocuments + estimates.guardDocuments + queries.length + controls.length;
  requireCondition(estimatedReads <= limits.maxReadUnits, 'Snapshot estimate exceeds the proposed read budget');
  const plan = {
    schemaVersion: 1, mode: 'read-only-proposal', target, implementation, limits, estimates, estimatedReads, queries, controls,
    consistency: 'explicit-single-readTime', automaticRetries: 0,
  };
  return { plan, planSha256: digest(plan) };
}

// Access Sets V2 treats a missing rollout control as legacy. Keep its explicit
// read result in the transcript even when no document exists.
// The legacy tag writer starts at revision zero when its marker is absent.
// Public tags still require their own observed revision.
const requiredControls = new Set(['priestContentControl/state',
  'priestContentControl/publicPrayerTags', 'contentManifest/current']);

export function verifyCorpusControls(plan, tick, controlReads) {
  requireCondition(isFirestoreReadTime(tick) && exactKeys(controlReads, plan.controls),
    'Incomplete snapshot control reads', 'control-proof');
  const current = controlReads['contentManifest/current'];
  requireCondition(current?.exists === true, 'Required snapshot control is missing', 'control-missing');
  const touched = current.data?.collections;
  requireCondition(touched && typeof touched === 'object' && !Array.isArray(touched),
    'Invalid legacy index inventory', 'control-inventory');
  for (const [path, entry] of Object.entries(controlReads)) {
    const required = requiredControls.has(path) || (path.startsWith('contentManifest/')
      && Object.hasOwn(touched, path.slice('contentManifest/'.length)));
    requireCondition(!required || entry?.exists === true, 'Required snapshot control is missing', 'control-missing');
    requireCondition(sameFirestoreReadTime(entry?.readTime, tick) && (entry.exists === true
      ? writtenByReadTime(entry, tick) && isSha(entry.sha256) : entry.exists === false),
    'Control read is from a different snapshot or has an invalid proof', 'control-proof');
  }
  const barrier = controlReads[BARRIER_PATH];
  if (barrier.exists) {
    try {
      barrierOf(barrier.data);
      requireCondition(digest(barrier.data) === barrier.sha256, 'Barrier proof bytes differ');
    } catch {
      throw new PublisherError('barrier-proof', 'Invalid release barrier proof');
    }
  }
  // Legacy non-V1 collections remain linked through current; no documents from
  // their index collections are part of this discovery plan.
  return {
    legacyHeldOutsideV1: Object.keys(touched).filter((collection) => !plan.controls.includes('contentManifest/' + collection)).length,
    controlDocumentCount: Object.values(controlReads).filter((entry) => entry.exists).length,
    barrierPresent: barrier.exists,
  };
}

// Verify the evidence emitted by a future, independently reviewed read-only
// transport. This function has no Firebase client and never approves a capture.
export function verifyCorpusReadTranscript(plan, approvedSha, capture) {
  const { planSha256 } = planCorpusReadOnly(plan);
  requireCondition(planSha256 === approvedSha && digest(plan) === approvedSha, 'Read-only plan approval differs');
  requireCondition(exactKeys(capture, ['target', 'readTime', 'controlReads', 'pages', 'elapsedMs', 'storedPrivateBytes'])
    && same(plan.target, capture.target) && isFirestoreReadTime(capture.readTime)
    && Array.isArray(capture.pages) && capture.pages.length <= plan.limits.maxPages
    && count(capture.elapsedMs) && capture.elapsedMs <= plan.limits.maxMilliseconds
    && count(capture.storedPrivateBytes) && capture.storedPrivateBytes <= plan.limits.maxPrivateBytes, 'Incomplete snapshot transcript');
  const tick = capture.readTime;
  const controlsProof = verifyCorpusControls(plan, tick, capture.controlReads);
  const inventory = {};
  let documentCount = 0;
  let reads = plan.controls.length;
  let pageIndex = 0;
  const matches = (entry) => sameFirestoreReadTime(entry?.readTime, tick);
  for (const query of plan.queries) {
    let cursor = null;
    inventory[query.collection] = 0;
    for (;;) {
      const page = capture.pages[pageIndex++];
      const expected = ['collection', 'cursor', 'readTime', 'rows'];
      const limit = page?.limit ?? query.pageSize;
      requireCondition((exactKeys(page, expected) || exactKeys(page, [...expected, 'limit']))
        && page.collection === query.collection && page.cursor === cursor && matches(page)
        && count(limit) && limit > 0 && limit <= query.pageSize
        && Array.isArray(page.rows) && page.rows.length <= limit, 'Missing, over-limit or inconsistent source page');
      reads += Math.max(1, page.rows.length);
      documentCount += page.rows.length;
      requireCondition(reads <= plan.limits.maxReadUnits && controlsProof.controlDocumentCount + documentCount <= plan.limits.maxDocuments,
        'Snapshot transcript exceeded the read budget');
      inventory[query.collection] += page.rows.length;
      for (const row of page.rows) {
        requireCondition(exactKeys(row, ['id', 'updateTime', 'sha256']) && isId(row.id) && isSha(row.sha256)
          && writtenByReadTime(row, tick) && (cursor === null || compareDocumentIds(cursor, row.id) < 0),
        'Unordered, repeated or invalid source row');
        cursor = row.id;
      }
      if (page.rows.length < limit) break;
    }
  }
  requireCondition(pageIndex === capture.pages.length, 'Unexpected source pages');
  return { status: 'shape-verified-owner-gate-pending', readTime: tick, reads, documentCount, ...controlsProof, inventory };
}

// Content verification is separate so the transcript can be inspected without
// exposing source values. Keeping all verified payloads private is a caller duty.
export function verifyPrivateCorpusPayload(plan, approvedSha, capture, payload) {
  const report = verifyCorpusReadTranscript(plan, approvedSha, capture);
  requireCondition(exactKeys(payload, ['controls', 'records'])
    && Buffer.byteLength(canonical(payload)) === capture.storedPrivateBytes, 'Private snapshot byte count differs');
  const controlPaths = plan.controls.filter((path) => capture.controlReads[path].exists);
  requireCondition(exactKeys(payload.controls, controlPaths), 'Private control inventory differs');
  for (const path of controlPaths) {
    requireCondition(digest(payload.controls[path]) === capture.controlReads[path].sha256, 'Private control digest differs');
  }
  const proofRows = capture.pages.flatMap(({ collection, rows }) =>
    rows.map((row) => ({ ...row, path: collection + '/' + row.id, collection })));
  requireCondition(exactKeys(payload.records, proofRows.map(({ path }) => path)), 'Private source inventory differs');
  const masks = new Map(plan.queries.map(({ collection, select }) => [collection, select]));
  for (const { path, sha256, collection } of proofRows) {
    const data = payload.records[path];
    const select = masks.get(collection);
    requireCondition(data && Object.getPrototypeOf(data) === Object.prototype
      && (select === null || Object.keys(data).every((field) => select.includes(field)))
      && digest(data) === sha256, 'Private source digest or exclusion projection differs');
  }
  return { ...report, status: 'bytes-verified-owner-gate-pending', privateSnapshotSha256: digest(payload) };
}
