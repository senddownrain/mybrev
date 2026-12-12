// Every V1 liturgical surface through the real Pinia store and services:
//   legacy = Firestore queries evaluated on G1's logical records (coverage-v1),
//   v1     = G1's wire bytes over HTTP; ANY Firestore call is counted and throws.
// Synthetic corpus, LOCAL ONLY.
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { createPinia } from 'pinia';
import { createServer } from 'vite';
import { startFixtureServer } from '../scripts/content-release/fixture-server.mjs';
import {
  buildRelease, FROM_DAY_FIELD, recordsWithRetired, RETIRED_TEXT, writeRelease,
} from './helpers/content-release-forge.mjs';
import { createMemoryStorage } from './helpers/content-release-memory-storage.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const FIXTURE = fileURLToPath(new URL('./fixtures/content-release-v1/coverage-v1/profile-a/', import.meta.url));
const recordsOf = (seq) => JSON.parse(readFileSync(`${FIXTURE}expected/${seq}.records.json`));
const DIOCESES = ['minsk-mohilev', 'grodno', 'pinsk', 'vitebsk'];
const plain = (value) => JSON.parse(JSON.stringify(value));

function isoRange(from, to) {
  const out = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

const STATE = '__contentReleaseSurfaceTest';
globalThis[STATE] = { records: {}, firestore: [], storages: new Map(), online: true };
const state = globalThis[STATE];
state.createStorage = (name) => {
  if (!state.storages.has(name)) state.storages.set(name, createMemoryStorage());
  return state.storages.get(name);
};

// A tiny Firestore: strict equality, array-contains, document-ID order.
const firestoreStub = (mode) => `
  const state = globalThis[${JSON.stringify(STATE)}];
  const touch = (name) => { if (${JSON.stringify(mode)} === 'v1') { state.firestore.push(name); throw new Error('Firestore used in V1: ' + name); } };
  export const collection = (_db, name) => { touch('collection:' + name); return { name, where: [] }; };
  export const doc = (base, ...path) => { touch('doc:' + path.join('/'));
    return base?.name ? { name: base.name, id: path[0] } : { name: path[0], id: path[1] }; };
  export const where = (...condition) => { touch('where'); return condition; };
  export const query = (base, ...conditions) => { touch('query'); return { ...base, where: conditions }; };
  const meta = { fromCache: false, hasPendingWrites: false };
  const snap = (row, id) => ({ id, exists: () => Boolean(row), data: () => { if (!row) return undefined; const { id: _, ...rest } = structuredClone(row); return rest; }, metadata: meta });
  export const readOne = (ref) => { touch('get:' + ref.name); return snap(state.records[ref.name]?.[ref.id], ref.id); };
  export const readMany = (ref) => { touch('list:' + ref.name);
    const rows = Object.values(state.records[ref.name] || {}).filter((row) => ref.where.every(([field, op, value]) =>
      Object.hasOwn(row, field) && (op === 'array-contains' ? Array.isArray(row[field]) && row[field].includes(value) : row[field] === value)));
    return { docs: rows.sort((a, b) => (a.id < b.id ? -1 : 1)).map((row) => snap(row, row.id)), metadata: meta }; };
  const refuse = (name) => (...args) => { touch(name); throw new Error('unexpected ' + name); };
  ${['getDoc', 'getDocs', 'getDocFromServer', 'getDocsFromServer', 'getDocFromCache', 'getDocsFromCache', 'onSnapshot',
    'setDoc', 'updateDoc', 'deleteDoc', 'addDoc', 'writeBatch', 'runTransaction', 'serverTimestamp', 'deleteField', 'orderBy',
    'limit', 'documentId', 'Timestamp'].map((name) => `export const ${name} = refuse('${name}');`).join('\n  ')}
`;

async function load(mode) {
  const plugin = {
    name: `content-release-${mode}`, enforce: 'pre',
    resolveId(id) {
      if (id.startsWith('\0surface-')) return id;
      if (id === 'firebase/firestore') return '\0surface-firestore';
      if (/plugins\/firebase(\.js)?$/.test(id)) return '\0surface-db';
      if (/utils\/firestoreRead(\.js)?$/.test(id)) return '\0surface-read';
      if (/contentCacheStorage(\.js)?$/.test(id)) return '\0surface-storage';
      return undefined;
    },
    load(id) {
      if (id === '\0surface-firestore') return firestoreStub(mode);
      if (id === '\0surface-db') return 'export const db = {}; export const firestoreCacheRecovery = { recover() {} };';
      if (id === '\0surface-read') {
        return `import { readOne, readMany } from 'firebase/firestore';
          export const getDocOfflineAware = async (ref, session) => { const s = readOne(ref); session?.observe(s); return s; };
          export const getDocsOfflineAware = async (ref, session) => { const s = readMany(ref); session?.observe(s); return s; };`;
      }
      if (id === '\0surface-storage') {
        return `export const createContentCacheStorage = (name) => globalThis[${JSON.stringify(STATE)}].createStorage(${JSON.stringify(mode)} + name);`;
      }
      return undefined;
    },
  };
  const server = await createServer({
    root, configFile: false, cacheDir: `node_modules/.cache/content-release-surfaces-${mode}`, logLevel: 'error',
    resolve: { alias: { '@': `${root}src`, 'firebase/firestore': '\0surface-firestore' } },
    define: { 'import.meta.env.VITE_CONTENT_RELEASE_MODE': JSON.stringify(mode) },
    plugins: [plugin], server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true, entries: [] },
  });
  const m = (path) => server.ssrLoadModule(path);
  return {
    server, m,
    store: (await m('/src/stores/liturgical.js')).useLiturgicalStore(createPinia()),
    statics: await m('/src/services/staticLiturgicalService.js'),
    ordo: await m('/src/services/ordoCalendarService.js'),
    definitions: await m('/src/utils/ordo/definitions.js'),
    cache: await m('/src/utils/publicContentCache.js'),
  };
}

// An open Node BroadcastChannel keeps the test process alive; tabs are covered in Chrome.
delete globalThis.BroadcastChannel;
// The services log every resolved date.
console.log = () => {};
console.info = () => {};

let wire;
let legacy;
let v1;
before(async () => {
  wire = await startFixtureServer({ fixture: FIXTURE, seq: 1 });
  globalThis.location = { origin: wire.origin, pathname: '/' };
  state.records = recordsOf(1);
  legacy = await load('legacy');
  v1 = await load('v1');
});
after(async () => {
  await Promise.all([legacy?.server.close(), v1?.server.close()]);
  await wire?.close();
  delete globalThis.location;
});

const requestsDuring = async (run) => {
  const from = wire.requests.length;
  await run();
  return wire.requests.slice(from).map((item) => item.path ?? item);
};

async function surfaces(app, iso, diocese) {
  const date = new Date(`${iso}T12:00:00`);
  const content = await app.store.fetchContentByDate(date, { diocese });
  const result = {
    content,
    days: await app.store.fetchDaysByDate(date, { diocese }),
    readings: await app.store.fetchReadingsByDate(date, { diocese, includeAlternatives: true }),
    period: await app.store.fetchReadingsByDate(date, { diocese, periodOnly: true }),
    byDay: [],
  };
  for (const { id } of content.itemsDays.slice(0, 3)) {
    result.byDay.push(await app.store.fetchReadingsByDate(date, { diocese, dayId: id }));
  }
  return plain(result);
}

test('cold first visit: one day is read on demand from the verified manifest, nothing from Firestore', async () => {
  const paths = await requestsDuring(() => v1.store.fetchContentByDate(new Date('2026-12-08T12:00:00'), { diocese: 'minsk-mohilev' }));
  assert.equal(paths.filter((path) => path.endsWith('current.json')).length, 1);
  assert.ok(!paths.some((path) => path.includes('public-prayers')));
  assert.deepEqual(state.firestore, []);
});

test('B2 parity: Hours, days and Readings equal the Firestore queries for a liturgical year x 4 dioceses', async (t) => {
  const { updateContentRelease } = await v1.m('/src/utils/contentRelease/index.js');
  assert.equal((await updateContentRelease()).status, 'activated');
  let texts = 0;
  for (const iso of isoRange(...(process.env.SURFACE_RANGE?.split(',') ?? ['2026-11-29', '2027-12-04']))) {
    for (const diocese of DIOCESES) {
      const [expected, actual] = [await surfaces(legacy, iso, diocese), await surfaces(v1, iso, diocese)];
      assert.deepEqual(actual, expected, `${iso} ${diocese}`);
      texts += actual.content.itemsDays.length + actual.readings.items.length;
    }
  }
  assert.ok(process.env.SURFACE_RANGE || texts > 400, `only ${texts} rows compared`);
  t.diagnostic(`${texts} rows compared`);
  assert.deepEqual(state.firestore, []);
});

test('templates, invitatorium and Compline equal Firestore', async () => {
  for (const app of [legacy, v1]) {
    app.result = plain({
      invitatoriums: await app.statics.getInvitatoriums(),
      templates: [...await app.statics.getLiturgicalTemplates()],
      template: await app.statics.getLiturgicalTemplate('common-pastors'),
      compline: await Promise.all(Object.keys(state.records.completoriums).map((id) => app.statics.getCompletoriumById(id))),
      missing: await app.statics.getCompletoriumById('no-such-id') ?? null,
    });
  }
  assert.deepEqual(v1.result, legacy.result);
  assert.equal(v1.result.invitatoriums.length, 2);
  assert.deepEqual(state.firestore, []);
});

test('Ordo notes and calendar follow the release with the legacy bundled/newer rules', async () => {
  for (const bundledRevision of [0, 2, 99]) {
    await legacy.ordo.refreshCalendarDefinitions({ revalidate: true });
    assert.deepEqual(plain(await v1.ordo.loadPublishedOrdoNotes(bundledRevision)),
      plain(await legacy.ordo.loadPublishedOrdoNotes(bundledRevision)), `bundled notes ${bundledRevision}`);
  }
  await v1.ordo.refreshCalendarDefinitions({ revalidate: true });
  // createdAt/updatedAt are editor bookkeeping: not public fields of a release, unused by the engine.
  const shape = ({ revision, celebrations, dioceseOverrides, yearOverrides }) => plain({ revision, celebrations, dioceseOverrides,
    yearOverrides: yearOverrides.map(({ createdAt: _c, updatedAt: _u, ...item }) => item) });
  assert.deepEqual(shape(v1.definitions.getCalendarDefinitions()), shape(legacy.definitions.getCalendarDefinitions()));
  assert.deepEqual(state.firestore, []);
});

test('a newer release calendar is adopted, a compensating older one is restored, and a staged one never leaks', async () => {
  const { releaseCalendar } = await v1.m('/src/utils/contentRelease/reader.mjs');
  const { definitionsFromCache } = await v1.m('/src/utils/ordoCalendarCache.js');
  const defs = v1.definitions;
  const bundled = defs.getBundledCalendarDefinitions();
  const reader = (revision, title) => {
    const rows = { liturgicalCelebrations: bundled.celebrations.map((item, index) => (index ? item : { ...item, title })),
      liturgicalDioceseOverrides: bundled.dioceseOverrides, liturgicalYearOverrides: bundled.yearOverrides };
    return { get: async () => ({ id: 'current', schemaVersion: 1, revision, notesRevision: 0 }), all: async (name) => structuredClone(rows[name]) };
  };
  const of = async (...args) => definitionsFromCache({ ...await releaseCalendar(reader(...args)), bundled });
  const [newer, newest] = [await of(bundled.revision + 1, 'N'), await of(bundled.revision + 2, 'N+1')];
  const title = () => defs.getCalendarDefinitions().celebrations[0].title;
  const original = title();
  defs.replaceCalendarDefinitions(newer);
  assert.equal(title(), 'N');
  const epoch = defs.getDefinitionsEpoch();
  let events = 0;
  const stop = defs.onCalendarDefinitionsChange(() => { events += 1; });
  let inner;
  assert.equal(defs.withCalendarDefinitions(newest, () => { inner = defs.getDefinitionsEpoch(); return title(); }), 'N+1');
  assert.equal(title(), 'N');
  assert.equal(defs.getDefinitionsEpoch(), epoch);
  assert.equal(events, 0);
  defs.replaceCalendarDefinitions(newest);
  assert.notEqual(defs.getDefinitionsEpoch(), inner, 'engine caches of the staged run are never reused');
  assert.equal(title(), 'N+1');
  defs.replaceCalendarDefinitions(newer);
  assert.equal(title(), 'N', 'N+2 restoring N restores its calendar');
  defs.replaceCalendarDefinitions(null);
  assert.equal(title(), original);
  stop();
});

test('offline after one update: every surface of the nine-day window, all dioceses, with zero requests', async (t) => {
  // Fixture texts live in December: install a window there with a fresh device.
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-12-09T12:00:00') });
  state.storages.clear();
  const app = await load('v1');
  try {
    const { updateContentRelease } = await app.m('/src/utils/contentRelease/index.js');
    assert.equal((await updateContentRelease()).status, 'activated');
    // A second page load: no decoded shard is shared with the installing one.
    const offline = await load('v1');
    wire.fault('*', { type: 'reset' });
    try {
      const paths = await requestsDuring(async () => {
        await (await offline.m('/src/utils/ordoCalendarCache.js')).restoreCalendarCache();
        for (const iso of isoRange('2026-12-08', '2026-12-16')) {
          for (const diocese of DIOCESES) {
            assert.deepEqual(await surfaces(offline, iso, diocese), await surfaces(legacy, iso, diocese), `${iso} ${diocese}`);
          }
        }
        await offline.statics.getInvitatoriums();
        await offline.statics.getLiturgicalTemplates();
        await offline.ordo.loadPublishedOrdoNotes(0);
      });
      assert.deepEqual(paths, []);
      assert.deepEqual(state.firestore, []);
    } finally {
      wire.clearFaults();
      await offline.server.close();
    }
  } finally { await app.server.close(); }
});

test('network failure on a first visit is a clear error, never a Firestore read', async () => {
  state.storages.clear();
  const app = await load('v1');
  wire.fault('*', { type: 'reset' });
  try {
    const date = new Date('2026-12-08T12:00:00');
    await assert.rejects(app.store.fetchContentByDate(date));
    await assert.rejects(app.store.fetchReadingsByDate(date));
    await assert.rejects(app.statics.getInvitatoriums());
    await assert.rejects(app.statics.getCompletoriumById('comp-easter'));
    await assert.rejects(app.ordo.loadPublishedOrdoNotes(0));
    assert.ok(app.store.error);
    assert.equal(app.store.isLoading, false);
    assert.deepEqual(state.firestore, []);
    wire.clearFaults();
    assert.ok((await app.store.fetchContentByDate(date)).itemsDays.length, 'recovers without a reload');
  } finally { wire.clearFaults(); await app.server.close(); }
});

test('old publicContentCache entries are neither read, changed nor deleted in V1 mode', async () => {
  state.storages.clear();
  const app = await load('v1');
  try {
    const { contentKey } = await app.m('/src/utils/readerCacheKeys.js');
    const key = contentKey('2026-12-08', 'minsk-mohilev');
    const old = { data: { itemsDays: [{ id: 'old-cached' }] }, complete: true, revision: '2026-12-01:x', fetchedAt: 1 };
    const name = [...state.storages.keys()].find((item) => item.includes('mybrev-public-'));
    const storage = state.storages.get(name);
    await storage.set(key, old);
    const content = await app.store.fetchContentByDate(new Date('2026-12-08T12:00:00'));
    assert.ok(!content.itemsDays.some((item) => item.id === 'old-cached'));
    assert.deepEqual(await storage.get(key), old);
    assert.deepEqual(await storage.keys(), [key]);
  } finally { await app.server.close(); }
});

test('editor reads stay on Firestore in V1 mode', async () => {
  state.firestore.length = 0;
  await assert.rejects(v1.statics.getLiturgicalTemplates({ editor: true, revalidate: true }));
  assert.ok(state.firestore.length > 0);
  state.firestore.length = 0;
});

/** Fresh legacy and V1 apps over the same records; Firestore rows also carry the private retirement notes. */
async function withRecords(records, run) {
  const directory = writeRelease(await buildRelease(records));
  const own = await startFixtureServer({ fixture: directory, seq: 1 });
  const before = { records: state.records, storages: state.storages };
  state.records = structuredClone(records);
  for (const row of Object.values(state.records.days)) if (row._obsolete) row._obsoleteReason = 'duplicate';
  state.storages = new Map();
  globalThis.location = { origin: own.origin, pathname: '/' };
  const apps = [await load('legacy'), await load('v1')];
  try {
    const { updateContentRelease } = await apps[1].m('/src/utils/contentRelease/index.js');
    assert.equal((await updateContentRelease()).status, 'activated');
    await run(...apps);
    assert.deepEqual(state.firestore, []);
  } finally {
    await Promise.all(apps.map((app) => app.server.close()));
    await own.close();
    rmSync(directory, { recursive: true });
    Object.assign(state, before);
    globalThis.location = { origin: wire.origin, pathname: '/' };
  }
}
// `_obsoleteReason` is never public; nothing displays it.
const withoutNotes = (value) => JSON.parse(JSON.stringify(value, (key, item) => (key === '_obsoleteReason' ? undefined : item)));

test('retired records are never offered and _fromDayFields resolves as from Firestore', async () => {
  await withRecords(recordsWithRetired(), async (oldApp, newApp) => {
    for (const iso of ['2026-11-22', '2026-12-03', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11']) {
      for (const diocese of DIOCESES) {
        const [expected, actual] = [await surfaces(oldApp, iso, diocese), await surfaces(newApp, iso, diocese)];
        assert.deepEqual(actual, expected, `${iso} ${diocese}`);
        assert.ok(!JSON.stringify(actual).includes(RETIRED_TEXT), `${iso} ${diocese}: retired text`);
      }
    }
    const { content } = await surfaces(newApp, '2026-12-09', 'grodno');
    const fixed = content.itemsDays.find((day) => day.id === '09-12-from-day');
    assert.ok(fixed, 'the current fixed day is offered');
    assert.equal(fixed[FROM_DAY_FIELD], recordsWithRetired().days['advent-w2-d4'][FROM_DAY_FIELD]);
    assert.deepEqual(fixed._fromDayFields, [FROM_DAY_FIELD]);
  });
});

test('a retired record under a canonical day ID is read by ID exactly as from Firestore', async () => {
  const records = recordsWithRetired();
  records.days['advent-w2-d4']._obsolete = true;
  await withRecords(records, async (oldApp, newApp) => {
    const [expected, actual] = [await surfaces(oldApp, '2026-12-09', 'grodno'), await surfaces(newApp, '2026-12-09', 'grodno')];
    assert.deepEqual(actual, withoutNotes(expected));
// Existing Web rule, unchanged: only queries skip retired documents, a canonical-ID read does not.
    assert.equal(actual.content.itemsDays.find((day) => day.id === 'advent-w2-d4')?._obsolete, true);
  });
});
