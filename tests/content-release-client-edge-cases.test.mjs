import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { canonical, sha256 } from '../scripts/content/publisher/canonical.mjs';
import { COVERAGE_PROTECTED_IDS } from '../scripts/content/client-fixtures/coverage-corpus.mjs';
import { FIXTURE_ROOT } from '../scripts/content/client-fixtures/generate.mjs';
import { fingerprintTrustedInput, readOutsideGit } from '../scripts/content/client-fixtures/import-trusted.mjs';
import { DIOCESES, isoRange, webQueriesFor } from '../scripts/content/client-fixtures/lookup-parity.mjs';
import { getCompletoriumWeekday } from '../src/utils/liturgicalOffice.js';
import { legacyContextOf, optionDescriptor, resolveRuntimeDay } from '../src/utils/ordo/runtime.js';
import { capturedRecords, policyGaps, registryGaps } from '../scripts/content/client-fixtures/registry-gaps.mjs';

const read = (path) => readFileSync(join(FIXTURE_ROOT, path));
const { cases, status, publishable } = JSON.parse(read('edge-cases-v1/CASES.json'));
const plansOf = (name, type, date) => {
  const plans = cases[name].plans.filter((plan) => plan.type === type && plan.date === date);
  assert.deepEqual(plans.map((plan) => plan.diocese), DIOCESES, `${name} covers all four dioceses`);
  return plans;
};
const each = (plans, web, flutter) => plans.forEach((plan) => assert.deepEqual([plan.web, plan.flutter], [web, flutter], plan.diocese));

test('decisions follow the engines: agreement is consistent, any divergence is fail-closed', () => {
  assert.equal(status, 'SYNTHETIC');
  assert.equal(publishable, false);
  assert.deepEqual(Object.fromEntries(Object.entries(cases).map(([name, item]) => [name, item.decision])), {
    'obsolete-days': 'consistent', 'obsolete-readings': 'fail-closed', 'disabled-definitions': 'consistent',
    'readings-period-week': 'consistent', 'days-mixed-period': 'fail-closed',
  });
});

test('_obsolete: both readers hide days and Proper, only Flutter hides readings', () => {
  each(plansOf('obsolete-days', 'days/date', '2026-12-08'), ['eo-08-12'], ['eo-08-12']);
  each(plansOf('obsolete-readings', 'readings/date', '2026-12-08'), ['eo-r-08-12', 'eo-r-08-12-retired'], ['eo-r-08-12']);
  const reached = cases['obsolete-days'].plans.flatMap((plan) => [...plan.web, ...plan.flutter]);
  assert.ok(reached.every((id) => !id.endsWith('retired')));
});

test('enabled:false: the enabled override of each diocese survives alone in both readers', () => {
  const { web, flutter, agree } = cases['disabled-definitions'].calendar;
  assert.ok(agree);
  for (const diocese of DIOCESES) assert.deepEqual(web.yearOverrides[diocese], [`ed-${diocese}-on`]);
  assert.deepEqual(web.celebrations, ['ed-enabled']);
  assert.deepEqual(flutter, web);
});

test('readings without a week are unreachable by period; null and 0 meet only in the week 0 plan', () => {
  each(plansOf('readings-period-week', 'readings/period', '2027-02-11'),
    ['ew-lent-d5-null', 'ew-lent-d5-zero'], ['ew-lent-d5-null', 'ew-lent-d5-zero']);
  let paired = 0;
  for (const diocese of DIOCESES) {
    for (const iso of isoRange('2026-11-29', '2027-12-04')) {
      const weeks = new Map();
      for (const { lookup } of webQueriesFor(iso, diocese)) {
        if (lookup[0] !== 'readings' || lookup[1] !== 'period') continue;
        const key = canonical([lookup[2], lookup[4]]);
        weeks.set(key, (weeks.get(key) ?? new Set()).add(lookup[3]));
      }
      for (const set of weeks.values()) {
        assert.equal(set.has(0), set.has(null), `${iso} ${diocese}`);
        if (set.has(0)) paired++;
      }
    }
  }
  assert.ok(paired > 0);
});

test('mixed-type days: the engines disagree and the case names every offending row', () => {
  each(plansOf('days-mixed-period', 'days/period', '2026-12-10'), ['em-feast-period'], ['em-advent-w2-d5-dated']);
  const item = cases['days-mixed-period'];
  assert.deepEqual(item.diagnostics.findings.map(({ path, rule, status: state }) => [path, rule, state]), [
    ['days/em-advent-w2-d5-dated', 'days-mixed-period-types', 'fail-closed'],
    ['days/em-advent-w2-d5-mixed', 'days-mixed-period-types', 'fail-closed'],
    ['days/em-feast-period', 'days-feast-with-period', 'fail-closed'],
  ]);
});

test('the #370 builder applies the decided outcome to every contested row', () => {
  const outcome = (name, path) => {
    const { result, published, selectors, message } = cases[name].c3[path];
    return result === 'built' ? [published, selectors ?? null] : message;
  };
  const obsolete = cases['obsolete-days'].c3;
  for (const path of ['days/eo-08-12-retired', 'days/eo-advent-w2-d5-retired', 'liturgicalProperTexts/eo-proper-08-12-retired']) {
    assert.deepEqual(outcome('obsolete-days', path), [true, []], path);
    assert.equal(obsolete[path].row._obsolete, true);
  }
  for (const path of Object.keys(cases['disabled-definitions'].c3)) {
    const disabled = cases['disabled-definitions'].rows[path].enabled === false;
    assert.deepEqual(outcome('disabled-definitions', path), disabled ? [false, null] : [true, []], path);
  }
  const weeks = cases['readings-period-week'].c3;
  assert.deepEqual(weeks['readings/ew-dated-missing'].selectors, [['readings', 'date', '11.02']]);
  assert.ok(!Object.hasOwn(weeks['readings/ew-dated-missing'].row, '_periodWeekNumber'));
  assert.equal(weeks['readings/ew-lent-d5-null'].row._periodWeekNumber, null);
  assert.deepEqual(weeks['readings/ew-lent-d5-null'].selectors, [['readings', 'period', 'lent', null, 5]]);
  assert.deepEqual(weeks['readings/ew-lent-d5-zero'].selectors, [['readings', 'period', 'lent', 0, 5]]);
  assert.equal(outcome('readings-period-week', 'readings/ew-lent-d5-missing'), 'Record has no supported lookup selector');
  assert.match(outcome('obsolete-readings', 'readings/eo-r-08-12-retired'), /^Obsolete readings have divergent/u);
  assert.match(outcome('days-mixed-period', 'days/em-advent-w2-d5-mixed'), /^Mixed day period types/u);
  assert.match(outcome('days-mixed-period', 'days/em-advent-w2-d5-dated'), /^Mixed day period types/u);
  assert.match(outcome('days-mixed-period', 'days/em-feast-period'), /^Day has divergent feast and period/u);
});

test('compatibility vectors need no object and cover every requires field', () => {
  const index = JSON.parse(read('negative/INDEX.json'));
  const early = index.filter((item) => item.fetchObjects === false);
  assert.deepEqual([...new Set(early.filter((item) => item.client === 'keep-previous').map((item) => item.reason))].sort(),
    ['liturgy-data-version', 'min-reader', 'unknown-codec', 'unknown-schema']);
  for (const { id } of early.filter((item) => !item.id.startsWith('pointer-'))) {
    assert.ok(JSON.parse(read(`negative/${id}/case.json`)).removed.length > 10, id);
  }
  assert.deepEqual(index.filter((item) => item.client === 'accept').map((item) => item.id), ['parent-mismatch', 'manifest-extra-metadata']);
});

const source = read('coverage-v1/source-synthetic-input/1.json');

test('importer fingerprint of the synthetic input equals the committed coverage chain', () => {
  const report = fingerprintTrustedInput(source, sha256(source));
  assert.deepEqual([report.status, report.label, report.full, report.publishable], ['BUILT', 'SYNTHETIC', false, false]);
  for (const profile of ['A', 'B']) {
    const expected = JSON.parse(read(`coverage-v1/profile-${profile.toLowerCase()}/expected/1.json`));
    assert.deepEqual(report.profiles[profile].manifest, expected.manifest);
    assert.equal(report.profiles[profile].contentVersion, expected.contentVersion);
    assert.equal(report.profiles[profile].lookup.sha256, expected.lookup.sha256);
    assert.equal(Object.values(report.profiles[profile].lookup.selectors).reduce((a, b) => a + b), expected.lookupEntries.length);
  }
  const text = JSON.stringify(report);
  for (const marker of ['g1-coverage-protected-canary', ...COVERAGE_PROTECTED_IDS]) assert.ok(!text.includes(marker), marker);
});

test('importer blocks divergent shapes, an unknown source profile and C3 rejections without leaking IDs', () => {
  const variant = (change) => {
    const input = JSON.parse(source);
    change(input);
    const bytes = Buffer.from(canonical(input));
    return fingerprintTrustedInput(bytes, sha256(bytes));
  };
  const addDay = (input, data) => {
    input.documents['days/secret-row'] = { revision: 1, data: { id: 'secret-row', ...data } };
    input.snapshot.inventory.days++;
  };
  const mixed = variant((input) => addDay(input, { _kind: 'fixed', _date: '10.12', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: '5' }));
  assert.match(mixed.blockers.join(), /Reader semantics diverge/u);
  const profile = variant((input) => { input.snapshot.profile = 'c12b-trusted'; });
  assert.match(profile.blockers.join(), /trusted profile is required/u);
  assert.equal(profile.label, 'UNVERIFIED');
  const unknown = variant((input) => addDay(input, { _kind: 'fixed', _date: '10.12', g1Unregistered: 'secret-text' }));
  assert.match(unknown.blockers.join(), /C3 build rejected/u);
  assert.equal(unknown.registry.gaps['days · unregistered field · g1Unregistered'], 1);
  for (const report of [mixed, profile, unknown]) {
    assert.equal(report.status, 'BLOCKED');
    assert.deepEqual(report.profiles, {});
    assert.doesNotMatch(JSON.stringify(report), /secret-/u);
  }
});

test('importer refuses a wrong SHA, noncanonical bytes, a wrong inventory and files inside git', () => {
  assert.throws(() => fingerprintTrustedInput(source, '0'.repeat(64)), /differs from the approved/u);
  const pretty = Buffer.from(JSON.stringify(JSON.parse(source), null, 1));
  assert.throws(() => fingerprintTrustedInput(pretty, sha256(pretty)), /canonical JCS/u);
  const short = JSON.parse(source);
  short.snapshot.inventory.days++;
  const bytes = Buffer.from(canonical(short));
  assert.throws(() => fingerprintTrustedInput(bytes, sha256(bytes)), /Inventory disagrees/u);
  assert.throws(() => readOutsideGit(join(FIXTURE_ROOT, 'coverage-v1/source-synthetic-input/1.json')), /outside every git/u);
  const dir = mkdtempSync(join(tmpdir(), 'g1-import-'));
  try {
    writeFileSync(join(dir, 'input.json'), source);
    assert.ok(readOutsideGit(join(dir, 'input.json')).equals(source));
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test('registry gaps report schema names and counts only', () => {
  const day = { _kind: 'fixed', _date: '10.12' };
  // #370 registers _obsolete for days; _id stays unregistered.
  assert.deepEqual(registryGaps({ days: { 'secret-id': { ...day, _obsolete: true } } }), { rejected: {}, skipped: {}, gaps: {} });
  assert.deepEqual(registryGaps({ days: { 'secret-id': { ...day, _obsolete: true, _id: 'secret-id' } } }),
    { rejected: { days: 1 }, skipped: {}, gaps: { 'days · unregistered field · _id': 1 } });
  assert.deepEqual(registryGaps({ readings: { 'secret-id': { _date: '10.12', _obsolete: true,
    gospel: { kind: 'gospel', bible: 'Ян 1', text: '<p>Тэкст</p>' } } } }),
    { rejected: { readings: 1 }, skipped: {}, gaps: { 'readings · lookup · Obsolete readings have divergent client semantics': 1 } });
  assert.deepEqual(registryGaps({ liturgicalYearOverrides: { 'secret-id': { year: 2026, scope: 'universal', action: 'suppress', enabled: false } } }),
    { rejected: {}, skipped: { liturgicalYearOverrides: 1 }, gaps: {} });
});

test('captured rows lose known import fields, while policy and registry failures stay visible', () => {
  const rows = capturedRecords({
    days: { 'secret-id': { _date: '10.12', _id: 'secret-id', _feast: '', laudesHymn: '<p style="margin: 3px">Тэкст</p>' } },
    prayers: { 'secret-id': { title: 'Малітва', text: 'Тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1, sourceUrl: 'x', createdAt: { __firestoreType: 'timestamp', seconds: 1, nanoseconds: 5 } } },
    prayerCategories: { 'secret-id': { name: 'Катэгорыя', other: 1 } },
  });
  assert.deepEqual(Object.keys(rows.days['secret-id']).sort(), ['_date', 'id', 'laudesHymn']);
  assert.deepEqual(rows.prayers['secret-id'].createdAt, { __firestoreType: 'timestamp', seconds: 1, nanoseconds: 5 });
  assert.deepEqual(registryGaps(rows).gaps, { 'prayerCategories · unregistered field · other': 1 });
  assert.deepEqual(policyGaps(rows), { rejected: { days: 1 }, codes: { 'days · style-disallowed': 1 } });
});

test('lookup-missing: releases 1 and 2 share the lookup, while object-missing removes a new object', () => {
  const [first, second] = [1, 2].map((seq) => JSON.parse(read(`synthetic-c12a/expected/${seq}.json`)));
  const stored = new Set([first.lookup.sha256, ...first.objects.map((item) => item.sha256)]);
  const removed = (id) => JSON.parse(read(`negative/${id}/case.json`)).removed.map((path) => path.split('/').pop().replace('.json', ''));
  assert.deepEqual(removed('lookup-missing'), [second.lookup.sha256]);
  assert.ok(stored.has(second.lookup.sha256));
  assert.ok(removed('object-missing').every((sha) => !stored.has(sha)));
  assert.deepEqual(JSON.parse(read('negative/lookup-missing/case.json')).expect.byStoredObjects, { none: 'reject', 'release-1': 'accept' });
});

// The app's own ID builder; its module needs Vite aliases, so only the pure function is evaluated.
function appCompletoriumId() {
  const source = readFileSync(new URL('../src/composables/useCompletorium.js', import.meta.url), 'utf8');
  const body = source.slice(source.indexOf('const COMPLETORIUM_PERIOD_ALIASES'), source.indexOf('export function useCompletorium'));
  assert.match(body, /export function getCompletoriumId/u);
  return new Function('getCompletoriumWeekday', `${body.replace('export function', 'function')}\nreturn getCompletoriumId;`)(getCompletoriumWeekday);
}

test('every Compline the Web app asks for in a year exists in coverage', () => {
  const getCompletoriumId = appCompletoriumId();
  const records = JSON.parse(read('coverage-v1/profile-a/expected/1.records.json')).completoriums;
  assert.equal(Object.keys(records).length, 35);
  const used = new Set();
  for (const diocese of DIOCESES) {
    for (const iso of isoRange('2026-11-29', '2027-12-04')) {
      const day = resolveRuntimeDay(iso, { diocese });
      const { periodType, dayOfWeek } = legacyContextOf(day);
      const ids = day.options.flatMap((option) => {
        const ordo = { _ordo: optionDescriptor(day, option) };
        return [false, true].map((first) => getCompletoriumId(periodType, dayOfWeek, ordo, first));
      });
      assert.ok(ids.length > 0);
      for (const id of ids) {
        assert.ok(records[id]?.compHymn.includes(id), `${iso} ${diocese} ${id}`);
        used.add(id);
      }
    }
  }
  assert.ok(used.size > 30);
});

test('checked comparison holds raw sizes only', () => {
  assert.doesNotMatch(read('coverage-v1/PROFILE_COMPARISON.json').toString('utf8'), /gzip/u);
});

test('the Ordo engine reaches every selectable coverage record within two liturgical years', () => {
  const records = JSON.parse(read('coverage-v1/profile-a/expected/1.records.json'));
  const entries = JSON.parse(read('coverage-v1/profile-a/expected/1.json')).lookupEntries;
  const lookup = new Map(entries.map(([selector, ids]) => [canonical(selector), ids]));
  const unreached = new Set(['days', 'liturgicalProperTexts', 'readings'].flatMap((name) => Object.keys(records[name]).map((id) => `${name}/${id}`)));
  for (const diocese of DIOCESES) {
    for (const iso of isoRange('2026-11-29', '2028-12-02')) {
      for (const { lookup: selector } of webQueriesFor(iso, diocese)) {
        for (const id of lookup.get(canonical(selector)) ?? []) unreached.delete(`${selector[0]}/${id}`);
      }
    }
  }
  // Read by ID only; and the N+1 deletion, which is checked as a record, not on a screen.
  assert.deepEqual([...unreached], ['days/office-for-dead', 'readings/r-delete-me']);
});
