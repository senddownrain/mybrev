import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const fake = '\0compline-state';
const legacyKey = JSON.stringify(['static', 'completoriums']);
const choice = { _ordo: { complineDay: 1, complineChoice: true } };

test('the Compline reader requests only the selected IDs and reuses saved copies', async (t) => {
  const mocks = new Map([
    [fake, `export const state = { online: true, context: {}, records: new Map(),
      rows: [], requests: [], stopped: [], errors: new Map(), background: [] };`],
    ['@/plugins/firebase', 'export const db = {}; export const firestoreCacheRecovery = { recover() {} };'],
    ['firebase/firestore', `import {state} from ${JSON.stringify(fake)};
      export const collection = (_, name) => ({name});
      export const doc = (_, name, id) => ({name, id});
      function result({name, id}, fromCache = false) {
        const metadata = {fromCache};
        if (id === undefined) {
          return {metadata, docs: state.rows.map(row => ({id: row.id, data: () => row}))};
        }
        const data = name === 'contentManifest' ? {collections:{completoriums:{digest:'synthetic'}}}
          : state.rows.find(row => row.id === id);
        return {metadata, id, exists: () => !!data, data: () => data};
      }
      export function onSnapshot(ref, _, next, error) {
        const path = ref.id ? ref.name + '/' + ref.id : ref.name;
        state.requests.push(path);
        queueMicrotask(() => state.errors.has(path) ? error(state.errors.get(path)) : next(result(ref)));
        return () => state.stopped.push(path);
      }
      export const getDoc = result, getDocs = result;
      export const getDocFromCache = ref => result(ref, true);
      export const getDocsFromCache = ref => result(ref, true);`],
    ['@/utils/publicContentCache', `import {createContentCache} from '/src/utils/contentCache.js';
      import {state} from ${JSON.stringify(fake)};
      export const publicContentKey = (...parts) => JSON.stringify(parts);
      export const publicContentCache = createContentCache({
        storage: {get: async key => state.records.get(key), set: async (key, entry) => state.records.set(key, entry)},
        getRevision: () => 'synthetic-revision', isOnline: () => state.online, maxAgeMs: 900000,
      });`],
    ['@/utils/afterContentPaint', `import {state} from ${JSON.stringify(fake)};
      export const afterContentPaint = task => state.background.push(task);`],
    ['@/composables/useLiturgicalDay', `import {state} from ${JSON.stringify(fake)};
      export const useLiturgicalDay = () => ({computeLiturgicalContextForDate: () => state.context});`],
  ]);
  const virtual = new Map([...mocks].map(([id, source]) => [`\0compline-mock:${id}`, source]));
  const firebase = '\0compline-mock:firebase/firestore';
  const root = fileURLToPath(new URL('../', import.meta.url));
  const server = await createServer({
    root, configFile: false, cacheDir: 'node_modules/.cache/compline-reader-test',
    server: { middlewareMode: true, hmr: false },
    optimizeDeps: { noDiscovery: true, entries: [] },
    plugins: [{
      name: 'compline-read-mocks', enforce: 'pre',
      resolveId(id) {
        if (virtual.has(id)) return id;
        for (const key of mocks.keys()) {
          if (id === key || (key.startsWith('@/') && [key.slice(1), `${key.slice(1)}.js`].some(suffix => id.endsWith(suffix)))) {
            return `\0compline-mock:${key}`;
          }
        }
      },
      load: id => virtual.get(id),
    }],
    resolve: { alias: { '@': `${root}src`, 'firebase/firestore': firebase } },
  });
  t.after(() => server.close());
  const { state } = await server.ssrLoadModule(fake);
  const { getStaticCollection } = await server.ssrLoadModule('/src/services/staticLiturgicalService.js');
  const { useCompletorium } = await server.ssrLoadModule('/src/composables/useCompletorium.js');
  const { getComplineFormulasForDate } = useCompletorium();
  const date = new Date('2026-03-08T12:00:00Z');
  const rows = ['ordinary', 'lent', 'easter', 'christmas', 'advent'].flatMap(period =>
    Array.from({ length: 7 }, (_, index) => ({ id: `${period}-d${index + 1}`, text: `Synthetic text ${index + 1}` })));
  state.rows = rows;
  const payloads = () => state.requests.filter(path => path.startsWith('completoriums'));

  const full = await getStaticCollection('completoriums', { bypassCache: true });
  assert.equal(full.length, 35);
  assert.deepEqual(payloads(), ['completoriums']);
  state.requests.length = 0;

  state.context = { periodType: 'ordinary', dayOfWeek: 3 };
  const weekday = await getComplineFormulasForDate(date);
  assert.deepEqual(weekday, { first: undefined, second: full.find(row => row.id === 'ordinary-d3') });
  assert.deepEqual(payloads(), ['completoriums/ordinary-d3']);
  assert.equal(state.requests.filter(path => path === 'contentManifest/current').length, 1);
  t.diagnostic('Weekday, cold: 35 documents in the former full query → one document get, plus the shared manifest get.');
  state.requests.length = 0;
  assert.deepEqual(await getComplineFormulasForDate(date), weekday);
  assert.deepEqual(state.requests, []);
  t.diagnostic('Same date with the fresh cache: 0 content requests before → 0 after.');

  state.context = { periodType: 'holyweek', dayOfWeek: 1 };
  const both = await getComplineFormulasForDate(date, choice);
  assert.deepEqual([both.first.id, both.second.id], ['lent-d7', 'lent-d1']);
  assert.deepEqual(payloads(), ['completoriums/lent-d1', 'completoriums/lent-d7']);
  state.requests.length = 0;
  const shared = await getComplineFormulasForDate(date, { _ordo: { ...choice._ordo, complineDay: 7 } });
  assert.deepEqual(shared, { first: both.first, second: both.first });
  assert.deepEqual(state.requests, []);
  t.diagnostic('I/II Vespers choice, cold: 35 documents in the former full query → two distinct document gets.');

  state.context = { periodType: 'easter', dayOfWeek: 1 };
  state.rows = [];
  await assert.rejects(getComplineFormulasForDate(date, choice), /easter-d1/);
  assert.deepEqual(payloads(), ['completoriums/easter-d1']);
  assert.ok(state.stopped.includes('completoriums/easter-d1'));
  state.requests.length = 0;
  state.rows = rows;

  state.context = { periodType: 'advent', dayOfWeek: 1 };
  const failure = Object.assign(new Error('synthetic unavailable'), { code: 'unavailable' });
  state.errors.set('completoriums/advent-d1', failure);
  await assert.rejects(getComplineFormulasForDate(date, choice), failure);
  assert.deepEqual(payloads(), ['completoriums/advent-d1']);
  assert.ok(state.stopped.includes('completoriums/advent-d1'));
  assert.ok(!state.records.has(JSON.stringify(['static-completorium', 'advent-d1'])));
  state.requests.length = 0;

  state.online = false;
  state.records.set(legacyKey, { data: full, complete: true, revision: 'previous-release' });
  state.context = { periodType: 'christmas', dayOfWeek: 1 };
  const old = await getComplineFormulasForDate(date, choice);
  assert.deepEqual([old.first.id, old.second.id], ['christmas-d7', 'christmas-d1']);
  assert.deepEqual(state.requests, []);
  assert.deepEqual(state.background, []);
});
