import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { COLLECTIONS, isId } from '../release-builder/format.mjs';
import { canonical, digest, exactKeys, isSha, requireCondition, same } from './canonical.mjs';
import { BARRIER_PATH, barrierOf } from './release-barrier.mjs';

const controls = Object.freeze([
  BARRIER_PATH, 'priestContentControl/state', 'priestContentControl/accessSetsV2',
  'priestContentControl/publicPrayerTags', 'priestContentControl/legacyPrayerTags',
  'contentManifest/current', ...COLLECTIONS.map((name) => 'contentManifest/' + name),
]);

const count = (value) => Number.isSafeInteger(value) && value >= 0;
const isTime = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/u.test(value)
  && Number.isFinite(Date.parse(value))
  && new Date(Date.parse(value)).toISOString().slice(0, 19) === value.slice(0, 19);
const normalizedTime = (value) => value.slice(0, 19) + '.' + (value.slice(19, -1).replace('.', '') + '000000').slice(0, 6);
const sameTime = (a, b) => isTime(a) && normalizedTime(a) === normalizedTime(b);

export function planCorpusReadOnly({ target, limits, estimates, implementation }) {
  requireCondition(exactKeys(target, ['projectId', 'databaseId'])
    && /^[a-z][a-z0-9-]{4,29}$/u.test(target.projectId)
    && /^(?:\(default\)|[a-z][a-z0-9-]{2,62})$/u.test(target.databaseId), 'Invalid snapshot target');
  requireCondition(isSha(implementation), 'An implementation SHA is required');
  requireCondition(exactKeys(limits, ['pageSize', 'maxDocuments', 'maxPages', 'maxReadUnits', 'maxPrivateBytes', 'maxMilliseconds'])
    && Object.values(limits).every((value) => count(value) && value > 0) && limits.pageSize <= 500
    && limits.maxMilliseconds < 60 * 60 * 1000
    && limits.maxReadUnits >= limits.maxDocuments + COLLECTIONS.length + PRAYER_EXPORT_GUARDS.length + controls.length,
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

// Verify the evidence emitted by a future, independently reviewed read-only
// transport. This function has no Firebase client and never approves a capture.
export function verifyCorpusReadTranscript(plan, approvedSha, capture) {
  const { planSha256 } = planCorpusReadOnly(plan);
  requireCondition(planSha256 === approvedSha && digest(plan) === approvedSha, 'Read-only plan approval differs');
  requireCondition(exactKeys(capture, ['target', 'readTime', 'controlReads', 'pages', 'elapsedMs', 'storedPrivateBytes'])
    && same(plan.target, capture.target) && isTime(capture.readTime)
    && Array.isArray(capture.pages) && capture.pages.length <= plan.limits.maxPages
    && count(capture.elapsedMs) && capture.elapsedMs <= plan.limits.maxMilliseconds
    && count(capture.storedPrivateBytes) && capture.storedPrivateBytes <= plan.limits.maxPrivateBytes
    && exactKeys(capture.controlReads, plan.controls), 'Incomplete snapshot transcript');
  const tick = capture.readTime;
  const requiredControls = new Set([BARRIER_PATH, 'priestContentControl/state', 'priestContentControl/accessSetsV2',
    'priestContentControl/publicPrayerTags', 'priestContentControl/legacyPrayerTags', 'contentManifest/current']);
  const touched = capture.controlReads['contentManifest/current']?.data?.collections;
  requireCondition(touched && typeof touched === 'object' && !Array.isArray(touched), 'Invalid legacy index inventory');
  const missingLegacyIndexes = Object.keys(touched).filter((collection) => !plan.controls.includes('contentManifest/' + collection));
  // Legacy non-V1 collections remain linked through current; no documents from
  // their index collections are part of this discovery plan.
  const legacyHeldOutsideV1 = missingLegacyIndexes.length;
  const before = capture.controlReads[BARRIER_PATH];
  barrierOf(before?.data);
  const inventory = {};
  let documentCount = 0;
  let reads = plan.controls.length;
  let pageIndex = 0;
  const matches = (entry) => sameTime(entry?.readTime, tick);
  const writtenByReadTime = (entry) => isTime(entry.updateTime) && normalizedTime(entry.updateTime) <= normalizedTime(tick);
  for (const [path, entry] of Object.entries(capture.controlReads)) {
    const required = requiredControls.has(path) || (path.startsWith('contentManifest/')
      && Object.hasOwn(touched, path.slice('contentManifest/'.length)));
    requireCondition(matches(entry) && (entry.exists === true ? writtenByReadTime(entry) && isSha(entry.sha256)
      : entry.exists === false && !required), 'Control read is missing or from a different snapshot');
    if (path === BARRIER_PATH) requireCondition(digest(entry.data) === entry.sha256, 'Barrier proof bytes differ');
  }
  for (const query of plan.queries) {
    let cursor = null;
    inventory[query.collection] = 0;
    for (;;) {
      const page = capture.pages[pageIndex++];
      requireCondition(exactKeys(page, ['collection', 'cursor', 'readTime', 'rows'])
        && page.collection === query.collection && page.cursor === cursor && matches(page)
        && Array.isArray(page.rows) && page.rows.length <= query.pageSize, 'Missing, over-limit or inconsistent source page');
      reads += Math.max(1, page.rows.length);
      documentCount += page.rows.length;
      requireCondition(reads <= plan.limits.maxReadUnits && documentCount <= plan.limits.maxDocuments,
        'Snapshot transcript exceeded the read budget');
      inventory[query.collection] += page.rows.length;
      for (const row of page.rows) {
        requireCondition(exactKeys(row, ['id', 'updateTime', 'sha256']) && isId(row.id) && isSha(row.sha256)
          && writtenByReadTime(row) && (cursor === null || Buffer.compare(Buffer.from(cursor), Buffer.from(row.id)) < 0),
        'Unordered, repeated or invalid source row');
        cursor = row.id;
      }
      if (page.rows.length < query.pageSize) break;
    }
  }
  requireCondition(pageIndex === capture.pages.length, 'Unexpected source pages');
  return { status: 'shape-verified-owner-gate-pending', readTime: tick, reads, documentCount, inventory, legacyHeldOutsideV1 };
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
