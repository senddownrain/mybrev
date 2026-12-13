import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { canonical } from '../scripts/content/publisher/canonical.mjs';
import { flutterQuery, webQuery } from '../scripts/content/client-fixtures/edge-semantics.mjs';
import { FIXTURE_ROOT, verifyState } from '../scripts/content/client-fixtures/generate.mjs';
import { DIOCESES, webQueriesFor } from '../scripts/content/client-fixtures/lookup-parity.mjs';
import { V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../scripts/content/release-builder/format.mjs';

const read = (path) => readFileSync(join(FIXTURE_ROOT, 'positive-v1', path), 'utf8');
const expected = JSON.parse(read('expected/1.json'));
const records = JSON.parse(read('expected/1.records.json'));
const source = JSON.parse(read('source-synthetic-input/1.json')).documents;
const lookup = new Map(expected.lookupEntries.map(([selector, ids]) => [canonical(selector), ids]));
const at = (path) => {
  const [collection, id] = path.split('/');
  return records[collection][id];
};
const idOf = (path) => path.split('/')[1];
const DATES = ['2026-12-08', '2026-12-09', '2026-12-10', '2026-12-27'];

test('the positive release passes the C3 verifier with every collection present', () => {
  const cdn = V1_HOSTING_PREFIX;
  const files = { [`${cdn}current.json`]: read(`states/1/${cdn}current.json`), [V1_HOSTING_ALIAS]: read(`states/1/${V1_HOSTING_ALIAS}`) };
  const paths = [`releases/1-${expected.manifest.sha256}.json`, `objects/${expected.lookup.sha256}.json`,
    ...Object.values(expected.collections).flatMap((spec) => spec.objects.map((ref) => `objects/${ref.sha256}.json`))];
  for (const path of paths) files[cdn + path] = read(`hosting/${cdn}${path}`);
  const verified = verifyState(files, null);
  assert.equal(verified.manifest.contentVersion, expected.contentVersion);
  assert.equal(Object.keys(expected.collections).length, 13);
  for (const [name, spec] of Object.entries(expected.collections)) assert.ok(spec.count > 0, name);
});

test('retired records stay readable by ID and are absent from every lookup answer', () => {
  assert.equal(expected.retired.length, 5);
  const selected = new Set(expected.lookupEntries.flatMap(([[collection], ids]) => ids.map((id) => `${collection}/${id}`)));
  for (const path of expected.retired) {
    assert.equal(at(path)._obsolete, true, path);
    assert.ok(!selected.has(path), path);
    assert.ok(!Object.hasOwn(at(path), '_obsoleteReason') && !Object.hasOwn(at(path), '_supersededBy'), path);
  }
  assert.ok(expected.retired.some((path) => source[path].data._supersededBy));
  const answers = Object.fromEntries(expected.lookupQueries.map(({ selector, ids }) => [canonical(selector), ids]));
  assert.deepEqual(answers, {
    '["days","date","08.12"]': ['pos-08-12'], '["days","date","09.12"]': [], '["days","feast","feast-holyfamily"]': [],
    '["days","feast","holyfamily"]': [], '["days","period","advent",2,4]': ['advent-w2-d4'],
    '["days","period","advent","2","4"]': [], '["days","period","advent","2",4]': [],
    '["liturgicalProperTexts","date","08.12"]': ['pos-proper-08-12'], '["readings","date","08.12"]': ['pos-r-no-week'],
    '["readings","date","10.12"]': ['pos-r-null-in-set'], '["readings","period","advent",2,4]': ['pos-r-null-section'],
    '["readings","period","advent",2,3]': [], '["readings","period","advent",0,3]': [], '["readings","period","advent",null,3]': [],
    '["liturgicalProperTexts","date","22.08"]': [], '["readings","date","22.08"]': ['pos-r-22-08'],
    '["readings","dayId","22-08-our-lady-lahishyn-pinsk"]': [],
    '["readings","dayId","16-05-sv-andrei-bobola-minsk-mohilev"]': ['pos-r-bobola'],
    '["readings","dayId","16-05-sv-andrei-bobola-vitebsk"]': [],
    '["readings","dayId","16-05-sv-andrei-bobola-minsk-mohilev--vitebsk"]': ['pos-r-bobola'],
  });
});

test('both reader semantics select what the lookup says, on engine queries for four dioceses', () => {
  const reached = new Set();
  for (const diocese of DIOCESES) {
    for (const iso of DATES) {
      for (const spec of webQueriesFor(iso, diocese)) {
        const ids = lookup.get(canonical(spec.lookup)) ?? [];
        assert.deepEqual(webQuery(records, spec), ids, `${iso} ${diocese} ${canonical(spec.lookup)}`);
        ids.forEach((id) => reached.add(`${spec.collection}/${id}`));
        // Flutter coerces the week to a number, so the string query finds the numeric record too.
        const flutter = flutterQuery(records, spec);
        assert.ok(expected.retired.every((path) => !path.startsWith(`${spec.collection}/`) || !flutter.includes(idOf(path))));
      }
    }
  }
  for (const path of ['days/pos-08-12', 'days/advent-w2-d4', 'liturgicalProperTexts/pos-proper-08-12', 'readings/pos-r-no-week', 'readings/pos-r-null-section']) {
    assert.ok(reached.has(path), path);
  }
});

test('forms the trusted builder newly publishes are present exactly', () => {
  for (const [form, paths] of Object.entries(expected.forms)) paths.forEach((path) => assert.ok(at(path), `${form}: ${path}`));
  assert.deepEqual(at('days/advent-w2-d4')._fromDayFields, ['laudesHymn', 'vesperPr']);
  assert.deepEqual(at('liturgicalProperTexts/pos-proper-08-12')._fromDayFields, ['laudesHymn']);
  for (const path of ['days/pos-08-12', 'liturgicalProperTexts/pos-proper-08-12', 'readings/pos-r-no-week']) assert.equal(at(path)._obsolete, false);
  assert.ok(!Object.hasOwn(at('readings/pos-r-no-week'), '_periodWeekNumber'));
  const set = at('readings/pos-r-null-in-set').massReadings.sets[0].sections[0];
  const { reading1, psalm, alleluia } = at('readings/pos-r-null-section');
  for (const section of [reading1, alleluia, set, set.alternatives[0]]) {
    assert.deepEqual([section.title, section.bible, section.comment], [null, null, null]);
  }
  assert.ok(!Object.hasOwn(psalm, 'text') && !Object.hasOwn(alleluia, 'text'));
  assert.equal(at('liturgicalYearOverrides/pos-needs-review').status, 'needs-review');
  assert.equal(at('days/office-for-dead')._kind, 'office-for-dead');
  const office = at('days/advent-w2-d4');
  assert.equal(office.laudesAnt2, null);
  assert.equal(office.monday, source['days/advent-w2-d4'].data.monday);
  const { validFrom, validUntil, contentStatus } = at('liturgicalCelebrations/pos-optional-memorial');
  assert.deepEqual({ validFrom, validUntil, contentStatus },
    { validFrom: '2026-01-01', validUntil: '2028-12-31', contentStatus: { proper: 'missing' } });
  const common = at('liturgicalProperTexts/pos-common-only');
  const fallback = at('liturgicalProperTexts/pos-day-fallback');
  assert.deepEqual([common._contentStatus.hours, common._defaultTemplate, fallback._contentStatus.hours],
    ['common-only', 'pos-common', 'day-fallback']);
  assert.equal(fallback._defaultTemplate, undefined);
  assert.equal(fallback._fieldRules, undefined);
});

test('disabled source definitions are in the input and nowhere in the release', () => {
  const disabled = expected.absent.filter((path) => source[path].data.enabled === false);
  assert.equal(disabled.length, 9);
  for (const path of disabled) {
    assert.equal(source[path].data.enabled, false);
    assert.equal(at(path), undefined, path);
  }
  const bytes = Object.values(expected.collections).flatMap((spec) => spec.objects)
    .map((ref) => read(`hosting/content-release/v1/objects/${ref.sha256}.json`)).join('');
  for (const path of disabled) assert.ok(!bytes.includes(idOf(path)), path);
});

test('editorial projection removes just the linked Lahishyn fixture and repairs one Bobola reference', () => {
  const lahishyn = '22-08-our-lady-lahishyn-pinsk';
  const deferred = [`liturgicalProperTexts/${lahishyn}`, `readings/${lahishyn}`];
  assert.equal(expected.absent.length, 11);
  for (const path of deferred) {
    assert.ok(source[path]);
    assert.ok(expected.absent.includes(path));
    assert.equal(at(path), undefined);
  }
  assert.equal(at('readings/pos-r-22-08')._date, '22.08');
  const bobola = 'readings/pos-r-bobola';
  const { id, ...projected } = at(bobola);
  const { id: sourceId, _dayIds, ...untouched } = source[bobola].data;
  assert.equal(id, sourceId);
  assert.deepEqual(_dayIds, ['16-05-sv-andrei-bobola-minsk-mohilev', '16-05-sv-andrei-bobola-vitebsk']);
  assert.deepEqual(projected, {
    ...untouched, _dayIds: ['16-05-sv-andrei-bobola-minsk-mohilev', '16-05-sv-andrei-bobola-minsk-mohilev--vitebsk'],
  });
});
