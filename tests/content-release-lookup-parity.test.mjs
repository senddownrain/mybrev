import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { FIXTURE_ROOT } from '../scripts/content/client-fixtures/generate.mjs';
import {
  DIOCESES, firestoreEval, groupBySelector, isoRange, lookupEval, mergedWebResult, webQueriesFor,
} from '../scripts/content/client-fixtures/lookup-parity.mjs';

const json = (path) => JSON.parse(readFileSync(join(FIXTURE_ROOT, path)));
const SELECTOR_TYPES = new Set(['days/date', 'days/feast', 'days/period', 'liturgicalProperTexts/date',
  'readings/date', 'readings/feast', 'readings/dayId', 'readings/period']);
// Whole liturgical year 2026/27 plus the following Advent start, all four dioceses.
const DATES = isoRange('2026-11-29', '2027-12-04');

let corpusSpecs;
function engineSpecs() {
  if (!corpusSpecs) {
    corpusSpecs = [];
    for (const diocese of DIOCESES) for (const iso of DATES) corpusSpecs.push(...webQueriesFor(iso, diocese));
  }
  return corpusSpecs;
}

test('every Web Firestore query of the Ordo engine maps to a contract lookup selector', () => {
  const specs = engineSpecs();
  assert.ok(specs.length > 10_000);
  const kinds = new Set(specs.map(({ lookup }) => `${lookup[0]}/${lookup[1]}`));
  for (const kind of kinds) assert.ok(SELECTOR_TYPES.has(kind), kind);
  // The engine exercises every selector type of the contract over one year.
  assert.deepEqual([...kinds].sort(), [...SELECTOR_TYPES].sort());
  for (const { lookup } of specs) {
    if (lookup[1] === 'period' && lookup[0] === 'days') {
      assert.equal(typeof lookup[3], typeof lookup[4], 'days period tuple keeps one type');
    }
    if (lookup[1] === 'period' && lookup[0] === 'readings') {
      assert.ok(lookup[3] === null || Number.isSafeInteger(lookup[3]));
      assert.ok(Number.isSafeInteger(lookup[4]));
    }
  }
});

for (const profile of ['a', 'b']) {
  test(`lookup answers equal Firestore results on the coverage corpus (profile ${profile.toUpperCase()})`, () => {
    for (const seq of [1, 2, 3]) {
      const records = json(`coverage-v1/profile-${profile}/expected/${seq}.records.json`);
      const lookup = { entries: json(`coverage-v1/profile-${profile}/expected/${seq}.json`).lookupEntries };
      // Engine-driven specs plus every selector present in the index.
      const specs = [...engineSpecs()];
      const probes = new Map(specs.map((spec) => [JSON.stringify(spec.lookup), spec.lookup]));
      for (const [selector] of lookup.entries) probes.set(JSON.stringify(selector), selector);
      const extra = lookup.entries.map(([selector]) => {
        const [collection, type, ...values] = selector;
        if (type === 'period') {
          const [periodType, week, day] = values;
          return { collection, lookup: selector, where: [['_periodType', '==', periodType], ['_periodWeekNumber', '==', week],
            ['_dayOfWeek', '==', day]] };
        }
        if (type === 'dayId') return [{ collection, lookup: selector, where: [['_dayId', '==', values[0]]] },
          { collection, lookup: selector, where: [['_dayIds', 'array-contains', values[0]]] }];
        return { collection, lookup: selector, where: [[`_${type}`, '==', values[0]]] };
      }).flat();
      const groups = groupBySelector([...specs, ...extra]);
      let nonEmpty = 0;
      for (const selector of probes.values()) {
        const web = mergedWebResult(records, groups, selector);
        const cdn = lookupEval(lookup, selector);
        assert.deepEqual(cdn, web, `seq ${seq} ${JSON.stringify(selector)}`);
        if (web.length) nonEmpty++;
      }
      assert.ok(nonEmpty >= 20, `only ${nonEmpty} non-empty selectors`);
    }
  });
}

test('coverage corpus answers the engine for the fixed checkpoints', () => {
  const records = json('coverage-v1/profile-a/expected/1.records.json');
  const lookup = { entries: json('coverage-v1/profile-a/expected/1.json').lookupEntries };
  const answer = (iso, diocese, collection) => {
    const specs = webQueriesFor(iso, diocese).filter((spec) => spec.collection === collection);
    const ids = new Set(specs.flatMap((spec) => lookupEval(lookup, spec.lookup)));
    assert.deepEqual([...ids].sort(), [...new Set(specs.flatMap((spec) => firestoreEval(records, spec)))].sort());
    return [...ids].sort();
  };
  // 8 Dec 2026 (Tuesday of Advent II): fixed solemnity, both date spellings, proper, readings by date + dayId.
  assert.deepEqual(answer('2026-12-08', 'minsk-mohilev', 'days'), ['08-12-immaculate', '8-12-legacy']);
  assert.deepEqual(answer('2026-12-08', 'pinsk', 'liturgicalProperTexts'), ['proper-08-12']);
  assert.ok(answer('2026-12-08', 'grodno', 'readings').includes('r-08-12'));
  // 3 Dec: the diocesan document is found by date in every diocese; selection by _place is the adapter's job.
  for (const diocese of ['minsk-mohilev', 'pinsk', 'grodno', 'vitebsk']) {
    assert.deepEqual(answer('2026-12-03', diocese, 'days'), ['03-12-xavier-pinsk']);
  }
  // Advent II: Wednesday 9 Dec (dayOfWeek 4) has a numeric tuple, Thursday 10 Dec (5) the legacy string tuple.
  assert.deepEqual(answer('2026-12-09', 'vitebsk', 'days').filter((id) => id.startsWith('advent')), ['advent-w2-d4']);
  assert.deepEqual(answer('2026-12-10', 'vitebsk', 'days'), ['advent-w2-d5-legacy']);
  // 17 Dec: seasonal date document carries _date and _periodType.
  assert.ok(answer('2026-12-17', 'pinsk', 'days').includes('17-12-advent'));
});
