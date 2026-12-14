// Retired days/Propers and `_fromDayFields` (#370 builder): activation and rejection
// through the whole client. Display parity with Firestore: content-release-surfaces.
import assert from 'node:assert/strict';
import { after, before, beforeEach, test } from 'node:test';
import { startFixtureServer } from '../scripts/content-release/fixture-server.mjs';
import { createContentReleaseClient } from '../src/utils/contentRelease/client.mjs';
import { ERR } from '../src/utils/contentRelease/format.mjs';
import { canonical } from '../src/utils/contentRelease/jcs.mjs';
import { daysByDate, daysByFeast, daysByPeriod, properTextsByDate } from '../src/utils/contentRelease/selectors.mjs';
import { createTransport } from '../src/utils/contentRelease/transport.mjs';
import { buildRelease, COVERAGE, recordsWithRetired } from './helpers/content-release-forge.mjs';
import { createMemoryStorage } from './helpers/content-release-memory-storage.mjs';

let server;
let storage;
let online;
before(async () => { server = await startFixtureServer({ fixture: COVERAGE, seq: 1 }); });
after(async () => { await server.close(); });
beforeEach(() => { storage = createMemoryStorage(); online = true; server.setSeq(1); server.clearFaults(); });

const client = () => createContentReleaseClient({
  transport: createTransport({ origin: server.origin }), storage, locks: null, channel: null,
  now: () => new Date(2026, 11, 9, 12), isOnline: () => online,
});
const ids = (rows) => rows.map((row) => row.id);

async function publish(records, options) {
  const release = await buildRelease(records, { releaseSeq: 2, parent: null, ...options });
  server.setPointerBytes(release.pointer);
  server.fault(`releases/2-${release.manifestSha}.json`, { type: 'bytes', bytes: release.manifest });
  for (const [hash, bytes] of release.objects) server.fault(`objects/${hash}.json`, { type: 'bytes', bytes });
}

test('a release with a retired day, a retired Proper and _fromDayFields activates and is complete offline', async () => {
  const records = recordsWithRetired();
  assert.equal((await client().update()).status, 'activated');
  await publish(records);
  assert.equal((await client().update()).status, 'activated');
  online = false;
  const generation = await client().open();
  assert.equal(generation.releaseSeq, 2);
  for (const [collection, id] of [['days', '08-12-retired'],
    ['liturgicalProperTexts', 'proper-08-12-retired'], ['days', '09-12-from-day'], ['readings', 'dated-no-week']]) {
    assert.deepEqual(await generation.get(collection, id), records[collection][id], `${id} is kept by ID, unchanged`);
  }
  assert.deepEqual(ids(await generation.query(daysByDate('08.12'))), ['08-12-immaculate']);
  // Outside the fixed-date window of this bare client (the app also warms period and feast days).
  online = true;
  assert.deepEqual(ids(await generation.query(daysByPeriod('advent', 2, 5))), ['advent-w2-d5-legacy']);
  assert.deepEqual(ids(await generation.query(daysByFeast('christking'))), ['christking']);
  assert.deepEqual(ids(await generation.query(properTextsByDate('08.12'))), ['proper-08-12']);
  assert.deepEqual(ids(await generation.query([['readings', 'date', '11.12']])), ['dated-no-week']);
  for (const collection of ['days', 'liturgicalProperTexts', 'readings']) {
    assert.equal((await (await client().open()).all(collection)).length, Object.keys(records[collection]).length);
  }
});

const canonicalDay = 'advent-w2-d5';
const addCanonicalWithoutSelector = (records) => {
  records.days[canonicalDay] = { id: canonicalDay, laudesAnt1: '<p>Canonical</p>' };
};

test('a selectorless canonical day can be read by period when both lookup results are empty', async () => {
  const records = recordsWithRetired();
  delete records.days['advent-w2-d5-legacy'];
  addCanonicalWithoutSelector(records);
  await publish(records);
  const published = await client().openPublished();
  assert.deepEqual(await published.ids(daysByPeriod('advent', 2, 5)), []);
  assert.equal((await published.periodDay('advent', '2', '5')).id, canonicalDay);
});

test('a canonical day with an empty own selector competes with an indexed period day', async () => {
  const records = recordsWithRetired();
  addCanonicalWithoutSelector(records);
  await publish(records);
  const published = await client().openPublished();
  await assert.rejects(published.periodDay('advent', 2, 5), { code: ERR.periodConflict });
  await assert.rejects(published.get('days', 'advent-w2-d5-legacy'), { code: ERR.periodConflict });
});

const listing = (selector, id) => (entries) => {
  const key = canonical(selector);
  entries.set(key, [selector, [...entries.get(key)?.[1] ?? [], id].sort()]);
};
const cases = [
  ['canonical day with no selector still conflicts', ERR.periodConflict, addCanonicalWithoutSelector],
  ['mixed period day types even with a date', ERR.lookup, (records) => {
    Object.assign(records.days['advent-w2-d4'], { _date: '09.12', _periodWeekNumber: '2', _dayOfWeek: 4 });
  }],
  ['feast and complete period even with a date', ERR.lookup, (records) => {
    Object.assign(records.days['advent-w2-d4'], { _date: '09.12', _feast: 'some-feast' });
  }],
  ['lookup offers a retired day', ERR.lookup, () => {}, listing(['days', 'date', '08.12'], '08-12-retired')],
  ['lookup offers a retired Proper', ERR.lookup, () => {},
    listing(['liturgicalProperTexts', 'date', '08.12'], 'proper-08-12-retired')],
  ['a current day outside the window is not listed', ERR.lookup, () => {},
    (entries) => entries.delete(canonical(['days', 'period', 'ordinary', 33, 1]))
      || entries.delete(canonical(['days', 'period', 'ordinary', '33', '1']))],
  ['retired reading', ERR.schema, (records) => { records.readings['dated-no-week']._obsolete = true; }],
  ...['_obsoleteReason', '_supersededBy'].flatMap((field) => ['days', 'liturgicalProperTexts'].map((collection) => [
    `${field} in ${collection}`, ERR.nonPublicField, (records) => {
      records[collection][collection === 'days' ? '08-12-retired' : 'proper-08-12-retired'][field] = 'x';
    }])),
  ...['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides'].map((collection) => [
    `disabled definition in ${collection}`, ERR.schema, (records) => { Object.values(records[collection])[0].enabled = false; }]),
];
for (const [name, code, edit, editLookup] of cases) {
  test(`rejected, previous generation kept: ${name}`, async () => {
    await client().update();
    const records = recordsWithRetired();
    edit(records);
    await publish(records, { editLookup });
    await assert.rejects(client().update(), (error) => { assert.equal(error.code, code, error.message); return true; });
    online = false;
    const generation = await client().open();
    assert.equal(generation.releaseSeq, 1);
    assert.deepEqual(ids(await generation.query(daysByDate('08.12'))), ['08-12-immaculate']);
  });
}
