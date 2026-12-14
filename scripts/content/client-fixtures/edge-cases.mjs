// G1 · C3.1 Wave 2 golden cases for decisions 5–7: four contested source shapes ×
// four dioceses × engine-driven dates. Records are synthetic. For each date the Web
// queries come from the real Web Ordo engine (webQueriesFor); results are computed
// with Web and Flutter reader semantics (edge-semantics.mjs), and the outcome of the
// trusted Publisher's C3 builder (#370) is recorded: published or not, with which
// lookup selectors, or why it is blocked. Nothing here changes C3 or C1.2b.
import { canonical } from '../publisher/canonical.mjs';
import { objectPath } from '../release-builder/format.mjs';
import { normalizeCalendarDefinitions } from '../../../src/utils/ordo/definitions.js';
import { selectYearOverrides } from '../../../src/utils/ordo/yearOverrides.js';
import { coverageBuilder, verifyBundle } from './coverage.mjs';
import { coverageInput } from './coverage-corpus.mjs';
import { diagnoseSource, flutterDefinitions, flutterQuery, flutterYearOverrides, webQuery } from './edge-semantics.mjs';
import { DIOCESES, webQueriesFor } from './lookup-parity.mjs';

const p = (text) => `<p>${text}</p>`;
const gospel = (text) => ({ kind: 'gospel', bible: 'Ян 1', text: p(text) });
// 8 Dec 2026 (fixed solemnity), 10 Dec 2026 (Thursday of Advent II, dayOfWeek 5),
// 11 Feb 2027 (Thursday after Ash Wednesday: Lent week 0).
const DATES = Object.freeze(['2026-12-08', '2026-12-10', '2027-02-11']);

export const EDGE_CASES = Object.freeze({
  'obsolete-days': {
    'days/eo-08-12-retired': { _kind: 'fixed', _date: '08.12', _obsolete: true, laudesAnt1: p('Састарэлая копія') },
    'days/eo-08-12': { _kind: 'fixed', _date: '08.12', laudesAnt1: p('Актуальная копія') },
    'days/eo-advent-w2-d5-retired': { _kind: 'period', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 5, _obsolete: true,
      laudesAnt1: p('Састарэлы дзень перыяду') },
    'liturgicalProperTexts/eo-proper-08-12-retired': { _schema: 2, _date: '08.12', _celebrationId: 'immaculate-conception',
      _obsolete: true, vesper1Ant1: p('Састарэлы Proper') },
  },
  'obsolete-readings': {
    'readings/eo-r-08-12-retired': { _date: '08.12', _obsolete: true, gospel: gospel('Састарэлае чытанне') },
    'readings/eo-r-08-12': { _date: '08.12', gospel: gospel('Актуальнае чытанне') },
  },
  'disabled-definitions': {
    'liturgicalCelebrations/ed-disabled': { scope: 'belarus', title: 'Выключанае свята', rank: 'memoria', enabled: false,
      dateRule: { type: 'fixed', day: 10, month: 12 } },
    'liturgicalCelebrations/ed-enabled': { scope: 'belarus', title: 'Уключанае свята', rank: 'memoria',
      dateRule: { type: 'fixed', day: 11, month: 12 } },
    ...Object.fromEntries(DIOCESES.flatMap((diocese) => [
      [`liturgicalYearOverrides/ed-${diocese}-off`, { year: 2026, scope: 'diocese', dioceseId: diocese,
        targetCelebrationId: 'francis-xavier', action: 'suppress', source: 'manual', status: 'confirmed', enabled: false }],
      [`liturgicalYearOverrides/ed-${diocese}-on`, { year: 2026, scope: 'diocese', dioceseId: diocese,
        targetCelebrationId: 'francis-xavier', action: 'changeRank', rank: 'festum', source: 'manual', status: 'confirmed' }],
      [`liturgicalDioceseOverrides/ed-${diocese}-off`, { dioceseId: diocese, celebrationId: 'francis-xavier',
        action: 'modify', rank: 'festum', enabled: false }],
    ])),
  },
  'readings-period-week': {
    'readings/ew-lent-d5-missing': { _periodType: 'lent', _dayOfWeek: 5, gospel: gospel('Без поля тыдня') },
    'readings/ew-dated-missing': { _date: '11.02', _periodType: 'lent', _dayOfWeek: 5, gospel: gospel('З датай, без поля тыдня') },
    'readings/ew-lent-d5-null': { _periodType: 'lent', _periodWeekNumber: null, _dayOfWeek: 5, gospel: gospel('Тыдзень null') },
    'readings/ew-lent-d5-zero': { _periodType: 'lent', _periodWeekNumber: 0, _dayOfWeek: 5, gospel: gospel('Тыдзень 0') },
  },
  'days-mixed-period': {
    'days/em-advent-w2-d5-mixed': { _kind: 'period', _periodType: 'advent', _periodWeekNumber: '2', _dayOfWeek: 5,
      laudesAnt1: p('Тыдзень радком, дзень лікам') },
    'days/em-advent-w2-d5-dated': { _kind: 'fixed', _date: '10.12', _periodType: 'advent', _periodWeekNumber: 2,
      _dayOfWeek: '5', laudesAnt1: p('З датай і змешанымі тыпамі') },
    'days/em-feast-period': { _kind: 'dynamic', _feast: 'feast-em', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 5,
      laudesAnt1: p('Свята з перыядам') },
  },
});

const toRecords = (rows) => {
  const records = {};
  for (const [path, data] of Object.entries(rows)) {
    const [collection, id] = path.split('/');
    (records[collection] ??= {})[id] = { id, ...data };
  }
  return records;
};

function verifiedBuild(input) {
  const bundle = coverageBuilder('A').buildArtifacts(input);
  const { records, manifest } = verifyBundle(bundle, 'A', null);
  return { records, lookup: JSON.parse(bundle.objects[objectPath(manifest.lookup.sha256)]) };
}

// The C3 builder on the coverage corpus with one case row added.
function c3Outcome(path, data) {
  const input = coverageInput(1);
  const [collection, id] = path.split('/');
  input.documents[path] = { revision: 1, data: { id, ...data } };
  input.snapshot.inventory[collection]++;
  try {
    const { records, lookup } = verifiedBuild(input);
    const row = records[collection].get(id);
    if (!row) return { result: 'built', published: false };
    return { result: 'built', published: true, row, selectors: lookup.entries.filter(([selector, ids]) =>
      selector[0] === collection && ids.includes(id)).map(([selector]) => selector) };
  } catch (error) {
    return { result: 'rejected', message: error.message };
  }
}

// The real Web normalizer and selector against the Flutter port, per diocese.
function calendarOutcome(records) {
  const list = (collection) => Object.values(records[collection]);
  const ids = (rows) => rows.map((row) => row.id).sort();
  const normalized = normalizeCalendarDefinitions({ celebrations: list('liturgicalCelebrations'),
    dioceseOverrides: list('liturgicalDioceseOverrides'), yearOverrides: list('liturgicalYearOverrides') });
  const web = { celebrations: ids(normalized.celebrations), dioceseOverrides: ids(normalized.dioceseOverrides) };
  const flutter = { celebrations: flutterDefinitions(list('liturgicalCelebrations')),
    dioceseOverrides: flutterDefinitions(list('liturgicalDioceseOverrides')) };
  web.yearOverrides = {};
  flutter.yearOverrides = {};
  for (const diocese of DIOCESES) {
    web.yearOverrides[diocese] = ids(selectYearOverrides(normalized.yearOverrides, 2026, { country: 'BY', diocese }));
    flutter.yearOverrides[diocese] = flutterYearOverrides(list('liturgicalYearOverrides'), 2026, diocese);
  }
  return { web, flutter, agree: canonical(web) === canonical(flutter) };
}

const union = (lists) => [...new Set(lists.flat())].sort();

export function buildEdgeCases() {
  const cases = {};
  for (const [name, rows] of Object.entries(EDGE_CASES)) {
    const records = toRecords(rows);
    const plans = [];
    for (const diocese of DIOCESES) {
      for (const iso of DATES) {
        // A reader unites all queries of one selector type (string + number, week 0 + null),
        // so agreement is judged on that union; single queries are kept for diagnosis.
        const groups = new Map();
        const seen = new Set();
        for (const spec of webQueriesFor(iso, diocese)) {
          const key = canonical(spec.lookup) + canonical(spec.where);
          if (!records[spec.collection] || seen.has(key)) continue;
          seen.add(key);
          const type = `${spec.collection}/${spec.lookup[1]}`;
          if (!groups.has(type)) groups.set(type, []);
          groups.get(type).push({ selector: spec.lookup, where: spec.where, web: webQuery(records, spec), flutter: flutterQuery(records, spec) });
        }
        for (const [type, queries] of groups) {
          const hits = queries.filter(({ web, flutter }) => web.length || flutter.length);
          if (!hits.length) continue;
          const web = union(hits.map((item) => item.web));
          const flutter = union(hits.map((item) => item.flutter));
          plans.push({ diocese, date: iso, type, queries: hits, web, flutter, agree: canonical(web) === canonical(flutter) });
        }
      }
    }
    const item = { rows, diagnostics: diagnoseSource(rows), plans };
    if (records.liturgicalYearOverrides) item.calendar = calendarOutcome(records);
    item.c3 = Object.fromEntries(Object.entries(rows).map(([path, data]) => [path, c3Outcome(path, data)]));
    const agree = plans.every((plan) => plan.agree) && (item.calendar?.agree ?? true);
    item.decision = item.diagnostics.failClosed > 0 || !agree ? 'fail-closed' : 'consistent';
    cases[name] = item;
  }
  return [['edge-cases-v1/CASES.json', canonical({ status: 'SYNTHETIC', publishable: false, dates: DATES, dioceses: DIOCESES,
    flutterSemantics: 'JS port of ibreviarybyapp@619f5a03 (Dart not executed)', cases }) + '\n']];
}
