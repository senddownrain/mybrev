import { Firestore, Timestamp } from '@google-cloud/firestore';
import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { boundJson, COLLECTIONS, FIXTURE_PROFILE, isId } from '../release-builder/format.mjs';
import { createReleaseBuilder } from '../release-builder/builder.mjs';
import * as canonicalApi from './canonical.mjs';
import { BARRIER_PATH, barrierOf } from './release-barrier.mjs';
import { BASE_PATH, CLIENTS_PATH, closedAt, isOpen, openBase, OPEN_COLLECTIONS } from './source-base.mjs';
import { documentPolicy } from './v1-profile.mjs';

const { digest, exactKeys, isSha, requireCondition, same } = canonicalApi;
export const BASE_DIVERGED = 'base-diverged';
const syntheticTargets = new WeakMap();
export const PROFILE_PATH = 'contentReleaseControl/emulatorProfile';
export const HEAD_PATH = 'contentReleaseControl/emulatorHead';
export const CONTROL_PATHS = Object.freeze({
  access: 'priestContentControl/state', accessMode: 'priestContentControl/accessSetsV2',
  publicTags: 'priestContentControl/publicPrayerTags', legacyTags: 'priestContentControl/legacyPrayerTags',
});
export const LIMITS = Object.freeze({ documents: 200, bytes: 1024 * 1024, deadlineMs: 20000, maxAttempts: 1 });
export const C12B_PROFILE = 'v1-isolated-firestore-emulator';
export const emulatorBuilder = createReleaseBuilder({ canonicalApi, policy: documentPolicy, partitionProfile: 'A' });

export function openPublisherEmulator(projectId) {
  const host = process.env.FIRESTORE_EMULATOR_HOST;
  const match = /^(127\.0\.0\.1):(\d{1,5})$/u.exec(host ?? '');
  requireCondition(/^demo-c12b-[a-z0-9]{1,24}$/u.test(projectId) && match
    && Number(match[2]) > 0 && Number(match[2]) <= 65535, 'A loopback Firestore Emulator and a demo-c12b project are required');
  const db = new Firestore({ projectId, databaseId: '(default)', host, ssl: false, useBigInt: true });
  syntheticTargets.set(db, Object.freeze({ profile: C12B_PROFILE, projectId, databaseId: '(default)', host }));
  return db;
}

export function emulatorTarget(db) {
  const target = syntheticTargets.get(db);
  requireCondition(target, 'Publisher transport must be a dedicated loopback Emulator');
  return target;
}

// 50 days are about 5 MB, which one connection reads well within the 30 seconds of a call.
const SCAN_RANGE = 50;
const SCAN_PARALLEL = 8;
// Firestore orders IDs by their UTF-8 bytes.
const byteOrder = (a, b) => Buffer.compare(Buffer.from(a), Buffer.from(b));
const timestamp = (time) => ({ seconds: time.seconds, nanoseconds: time.nanoseconds });
const advanceDeadline = (deadline) => requireCondition(Date.now() < deadline, 'Snapshot deadline exceeded', 'budget');
const positive = (value) => Number.isSafeInteger(value) && value > 0;

export function sourceValue(value, depth = 0) {
  requireCondition(depth <= 20, 'Unsupported Firestore nesting');
  if (value instanceof Timestamp) return { __firestoreType: 'timestamp', ...timestamp(value) };
  if (typeof value === 'bigint') {
    requireCondition(Number.isSafeInteger(Number(value)), 'Unsupported Firestore integer');
    return Number(value);
  }
  if (Array.isArray(value)) return value.map((child) => sourceValue(child, depth + 1));
  if (value && Object.getPrototypeOf(value) === Object.prototype) {
    requireCondition(!Object.hasOwn(value, '__firestoreType'), 'Ambiguous Firestore map');
    return Object.fromEntries(Object.entries(value).map(([field, child]) => [field, sourceValue(child, depth + 1)]));
  }
  requireCondition(value === null || typeof value === 'boolean' || (typeof value === 'string' && value.isWellFormed())
    || (typeof value === 'number' && Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value))),
  'Unsupported Firestore value');
  return value;
}

function observed(row) {
  requireCondition(row.exists && row.updateTime instanceof Timestamp, 'Missing snapshot document');
  return { data: sourceValue(row.data()), updateTime: timestamp(row.updateTime) };
}

function proveReadTime(expected, actual) {
  requireCondition(expected instanceof Timestamp && actual instanceof Timestamp && expected.isEqual(actual),
    'Firestore did not establish a single readTime', 'snapshot-unproven');
}

function verifyProfile(profile, fixtureSha) {
  requireCondition(exactKeys(profile, ['fixtureSha', 'profile', 'guardInventory'])
    && profile.profile === C12B_PROFILE && profile.fixtureSha === fixtureSha
    && exactKeys(profile.guardInventory, PRAYER_EXPORT_GUARDS)
    && Object.values(profile.guardInventory).every((count) => Number.isSafeInteger(count) && count >= 0 && count <= LIMITS.documents),
  'Missing pinned synthetic fixture evidence');
}

export async function readPublisherSnapshot(db, fixtureSha, points) {
  const target = emulatorTarget(db);
  requireCondition(isSha(fixtureSha), 'A pinned synthetic fixture SHA is required');
  return readTransactionalSource(db, { target, fixtureSha, headPath: HEAD_PATH, limits: LIMITS, points });
}

/**
 * The whole source at one readTime, or with `points` ({ documents, guards }) only its controls, the named
 * documents and, on request, the closed-prayer lists with the collections clients still edit. With `base`
 * the last verified copy replaces the scan when nothing could have changed around it.
 */
export async function readTransactionalSource(db, { target, fixtureSha, headPath, limits, spend = () => {}, readCatalog, points, base = false }) {
  const deadline = Date.now() + limits.deadlineMs;
  return db.runTransaction(async (tx) => {
    const paths = [BARRIER_PATH, ...(fixtureSha ? [PROFILE_PATH] : []), headPath, ...Object.values(CONTROL_PATHS), 'contentManifest/current',
      ...COLLECTIONS.map((name) => 'contentManifest/' + name)];
    spend(paths.length);
    const controlRows = await tx.getAll(...paths.map((path) => db.doc(path)));
    const tick = controlRows[0].readTime;
    const controls = {};
    for (const [index, row] of controlRows.entries()) {
      proveReadTime(tick, row.readTime);
      if (row.exists) controls[paths[index]] = observed(row);
    }
    const get = (path) => controls[path]?.data;
    const barrier = barrierOf(get(BARRIER_PATH));
    const profile = get(PROFILE_PATH);
    if (fixtureSha) verifyProfile(profile, fixtureSha);
    const head = get(headPath);
    requireCondition((!fixtureSha && head === undefined) || (exactKeys(head, ['releaseSeq', 'sha256'])
      && positive(head.releaseSeq) && isSha(head.sha256)), 'Missing or invalid release head');
    const { access, accessMode, publicTags, legacyTags } = CONTROL_PATHS;
    requireCondition(positive(get(access)?.version) && get(access)?.lockUid === ''
      && (fixtureSha ? get(accessMode)?.mode === 'canonical'
        : get(accessMode) === undefined || ['canonical', 'legacy', 'suspended'].includes(get(accessMode).mode))
      && positive(get(publicTags)?.revision)
      && ((!fixtureSha && get(legacyTags) === undefined) || positive(get(legacyTags)?.revision))
      && get('contentManifest/current')?.schemaVersion === 1,
    'Missing or incompatible grouped revisions or legacy manifest');
    const documents = {};
    const guards = {};
    const inventory = {};
    if (!fixtureSha) {
      const current = get('contentManifest/current');
      requireCondition(current.collections && Object.getPrototypeOf(current.collections) === Object.prototype
        && Object.keys(current.collections).length <= 40, 'Invalid legacy index inventory');
      const extra = Object.keys(current.collections).map(name => {
        requireCondition(isId(name), 'Invalid legacy collection name');
        return 'contentManifest/' + name;
      }).filter(path => !paths.includes(path));
      if (extra.length) {
        spend(extra.length);
        const rows = await tx.getAll(...extra.map(path => db.doc(path)));
        rows.forEach((row, i) => { proveReadTime(tick, row.readTime); controls[extra[i]] = observed(row); });
      }
    }
    let clients;
    let trusted = null;
    if (!fixtureSha) {
      spend(2);
      const [baseRow, clientsRow] = await tx.getAll(db.doc(BASE_PATH), db.doc(CLIENTS_PATH));
      clients = closedAt(clientsRow);
      trusted = base && !points && await openBase(tx, db, { baseRow, clientsRow, barrier, release: head, spend,
        now: tick.toMillis(), prove: row => proveReadTime(tick, row.readTime) });
    }
    let remaining = limits.documents;
    // Firestore ends a transaction after 270 seconds, too soon for one large collection after another over
    // an ordinary connection. The published index only chooses where to cut: the first and the last range
    // are open, so every document is read whatever the index says.
    const ranges = (name) => {
      const ids = Object.keys(controls['contentManifest/' + name]?.data.hashes ?? {}).sort(byteOrder);
      const cuts = ids.filter((id, index) => index && index % SCAN_RANGE === 0 && isId(id));
      return [...cuts, undefined].map((to, index) => ({ name, from: cuts[index - 1], to, size: cuts.length ? SCAN_RANGE + 10 : limits.pageSize }));
    };
    const scanRange = async ({ name, projection, from, to, size: page }) => {
      const rows = [];
      let cursor;
      for (;;) {
        advanceDeadline(deadline);
        const size = Math.min(page ?? remaining + 1, remaining + 1);
        let query = db.collection(name).orderBy('__name__');
        if (cursor) query = query.startAfter(cursor); else if (from) query = query.startAt(from);
        if (to) query = query.endBefore(to);
        query = query.limit(size);
        spend(size);
        const response = await tx.get(projection ? query.select(...projection) : query);
        proveReadTime(tick, response.readTime);
        requireCondition(response.size <= remaining, 'Snapshot document budget exceeded', 'budget');
        remaining -= response.size;
        for (const row of response.docs) {
          proveReadTime(tick, row.readTime);
          requireCondition(isId(row.id), 'Invalid snapshot document ID');
          rows.push([row.id, observed(row)]);
        }
        if (response.size < size) return rows;
        cursor = response.docs.at(-1).id;
      }
    };
    /** Rows of each collection in ID order. */
    const scan = async (requests) => {
      const parts = requests.flatMap(({ name, projection }) => ranges(name).map((range) => ({ ...range, projection })));
      const results = new Array(parts.length);
      let next = 0;
      await Promise.all(Array.from({ length: SCAN_PARALLEL }, async () => {
        while (next < parts.length) { const index = next++; results[index] = await scanRange(parts[index]); }
      }));
      return requests.map(({ name }) => {
        const rows = parts.flatMap((part, index) => part.name === name ? results[index] : []);
        requireCondition(rows.every(([id], index) => !index || byteOrder(rows[index - 1][0], id) < 0), 'Snapshot ranges overlap');
        return rows;
      });
    };
    const pick = async (paths) => {
      if (!paths.length) return {};
      spend(paths.length);
      const picked = {};
      for (const row of await tx.getAll(...paths.map(path => db.doc(path)))) {
        proveReadTime(tick, row.readTime);
        if (!row.exists) continue;
        const record = observed(row);
        picked[row.ref.path] = { ...record, data: { ...record.data, id: row.id } };
      }
      return picked;
    };
    if (points) Object.assign(documents, await pick(points.documents));
    if (trusted) {
      Object.assign(documents, trusted.documents);
      for (const name of COLLECTIONS) inventory[name] = 0;
      for (const path of Object.keys(documents)) inventory[path.split('/')[0]] += 1;
    }
    // The fixture has no such split: there every collection is scanned.
    const open = fixtureSha ? [] : OPEN_COLLECTIONS;
    const names = points ? (points.guards ? open : []) : trusted ? open : COLLECTIONS;
    const closed = !points || points.guards ? PRAYER_EXPORT_GUARDS : [];
    const scanned = await scan([...names.map((name) => ({ name })),
      ...closed.map((name) => ({ name, projection: name.endsWith('Categories') ? ['tags', 'prayerIds'] : [] }))]);
    for (const [index, name] of names.entries()) {
      const rows = scanned[index];
      if (!points) inventory[name] = rows.length;
      for (const [id, record] of rows) {
        requireCondition(record.data.id === undefined || record.data.id === id, 'Source document ID disagrees with its path');
        documents[name + '/' + id] = { ...record, data: { ...record.data, id } };
      }
    }
    for (const [index, name] of closed.entries()) {
      const rows = scanned[names.length + index];
      requireCondition(!fixtureSha || rows.length === profile.guardInventory[name], 'Incomplete synthetic exclusion source');
      guards[name] = rows;
    }
    const baseline = { controls, documents, guards, inventory };
    // Documents this release touches are read live even when the copy is trusted. A difference means that
    // somebody wrote around every rule, so the copy is not used at all.
    const confirmed = new Set();
    const confirm = trusted ? async (paths) => {
      const next = [...new Set(paths)].filter(path => !isOpen(path) && !confirmed.has(path));
      const live = await pick(next);
      requireCondition(next.every(path => same(live[path] ?? null, documents[path] ?? null)),
        'A document changed around the release barrier', BASE_DIVERGED);
      next.forEach(path => confirmed.add(path));
    } : undefined;
    const batch = readCatalog && await readCatalog(tx, { documents, confirm });
    boundJson(baseline, limits.bytes);
    advanceDeadline(deadline);
    return { target, ...(batch && { batch }), ...(trusted && { base: trusted.binding }), ...(points && { clients }), ...(fixtureSha && { fixtureSha }), method: 'firestore-read-only-transaction', readTime: timestamp(tick),
      barrier, baseline, baselineSha: digest(baseline) };
  }, { readOnly: true });
}

export function builderSnapshot(read, revision = Math.max(1, read.barrier.revision)) {
  const { baseline, readTime } = read;
  const documentRows = Object.fromEntries(Object.entries(baseline.documents).map(([path, row]) =>
    [path, { revision, data: row.data }]));
  const exclusions = Object.fromEntries(Object.entries(baseline.guards).map(([name, rows]) =>
    [name, rows.map(([id, row]) => ({ id, ...row.data }))]));
  return {
    documents: documentRows,
    snapshot: { profile: FIXTURE_PROFILE, provenance: 'c3-synthetic', schemaVersion: 1, revision,
      readTime: new Timestamp(readTime.seconds, readTime.nanoseconds).toDate().toISOString(), inventory: baseline.inventory,
      guards: { version: 'v1-fixture-guards', exclusions, accessRevision: baseline.controls[CONTROL_PATHS.access].data.version,
        tagRevision: baseline.controls[CONTROL_PATHS.publicTags].data.revision } },
  };
}

export function sameFrozenSource(before, after) {
  const stable = ({ controls, ...baseline }) => ({ ...baseline,
    controls: Object.fromEntries(Object.entries(controls).filter(([path]) => path !== BARRIER_PATH)) });
  return same(stable(before.baseline), stable(after.baseline));
}
