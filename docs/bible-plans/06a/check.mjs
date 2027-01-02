// Offline editorial checks only. No catalog export, publication or write to the app.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { inspectCatalog } from '../../../shared/bible-plans/index.mjs';
import { compatibleEditorialRevision } from '../../../shared/bible-plans/editorial-compatibility.mjs';
import { buildCorpusIndex } from '../../../shared/bible-plans/build-corpus.mjs';
import { BUNDLED_HISTORY, loadCorpus, VERIFIED_GAPS } from '../../../shared/bible-plans/edition.mjs';
import { canonical, digest, LIMITS, utf8, VERSIONS } from '../../../shared/bible-plans/profile.mjs';
import { parseJson } from '../../../shared/bible-plans/strict-json.mjs';

const file = name => new URL(name, import.meta.url);
const read = name => parseJson(readFileSync(file(name))).value;
const size = obj => utf8(canonical(obj)).length;
const args = process.argv.slice(2);
const app = args[0] === '--app' ? args.splice(0, 2)[1] : null;
assert(app === null || app, 'Missing Flutter repository path');
const ranges = { B1: [8, 96], B2: [97, 186], B3: [187, 275], B4: [276, 364] };
const mode = args[0] ?? 'base';
assert(args.length <= 1 && ['base', '--write-reference', 'all', 'release', ...Object.keys(ranges)].includes(mode),
  'node check.mjs [--app path/to/ibreviarybyapp] [--write-reference|B1|B2|B3|B4|all]');
const fields = ['title', 'before', 'after', 'question', 'prayer'];
const bytes = readFileSync(file('../../../shared/bible-plans/bundled-catalog.json'));
const catalogSha256 = '9b484a35e908a1f7730e3d9fe649be9a74f6958165b633b59aab02876d67ebb1';
if (mode !== 'release') assert.equal(await digest(bytes), catalogSha256, 'Changed baseline. Use release for revision 3.');
const catalog = parseJson(bytes).value;
const plan = catalog.plans.find(p => p.id === 'bible-365-malitounik');
const pinned = BUNDLED_HISTORY.find(p => p.planId === plan.id && p.revision === plan.revision);
const corpus = await loadCorpus();
assert.equal(corpus.corpusSha256, 'bedd0b35dc24870f460e324844778d1b0a8b840491eb73bf18caaa0530492d06');
const seeds = Object.fromEntries(VERSIONS.map(v => [v, corpus.index[v].seedSha256]));
if (app !== null) {
  const asset = name => readFileSync(join(app, 'assets', name));
  assert(asset('bible_plans/catalog.json').equals(bytes), 'Flutter catalog mismatch');
  assert.equal(await digest(gunzipSync(asset('bible_plans/corpus-bedd0b35.json.gz'))), corpus.corpusSha256);
  await buildCorpusIndex(Object.fromEntries(VERSIONS.map(v => [v, asset('bible_seed_' + v + '.json.gz')])),
    { ...seeds, corpusSha256: corpus.corpusSha256 });
  console.log('Flutter catalog, index and both seeds verified.');
}

const approvedGaps = VERIFIED_GAPS.map(key => {
  const [bookId, chapter, verse] = key.split('/');
  return { version: 'bel', bookId, chapter: +chapter, firstVerse: +verse, lastVerse: +verse };
});
async function fullCheck(input, target) {
  // Technical coverage profile only. No human sign-off or approval record is produced.
  const review = {
    planId: target.id, revision: target.revision, planSha256: await digest(utf8(canonical(target))),
    corpusSha256: corpus.corpusSha256, profile: 'full', approvedGaps,
    scope: { bel: { include: 'all' }, ru: { include: 'all', exclude: [{ bookId: 'ps', chapter: 151 }] } },
  };
  const report = await inspectCatalog(input, {
    corpus, requireCanonical: true, history: BUNDLED_HISTORY, reviews: { [target.id]: review },
  });
  assert(report.ok, JSON.stringify(report.issues.filter(i => i.severity === 'blocker').slice(0, 5)));
  const annual = report.plans.find(p => p.planId === target.id);
  assert.deepEqual(annual.issues.map(i => {
    assert.equal(i.code, 'NUMBER_GAP');
    assert.equal(i.version, 'bel');
    assert.equal(i.firstVerse, i.lastVerse);
    return [i.bookId, i.chapter, i.firstVerse].join('/');
  }).sort(), [...VERIFIED_GAPS].sort());
  assert.equal(annual.coverage.repeats.length, 0);
  return annual;
}
const base = await fullCheck(bytes, plan);
assert.equal(base.planSha256, pinned.planSha256);
assert.equal(plan.days.length, 365);
if (mode === 'release') {
  assert.equal(plan.revision, 3);
  assert.deepEqual(plan, read('candidate.json'));
  // Reconstruct the historical snapshot from its sparse day texts. The
  // original catalog digest protects every other field, including book maps.
  const previous = structuredClone(catalog);
  const old = previous.plans.find(p => p.id === plan.id);
  const texts = read('annual-r2-texts.json');
  old.revision = 2;
  for (const day of old.days) {
    for (const key of fields) delete day[key];
    Object.assign(day, texts[day.id]);
  }
  assert.equal(await digest(utf8(canonical(previous))), catalogSha256);
  const ref = read('reference.json');
  assert(compatibleEditorialRevision(
    { catalog: previous, corpusSha256: ref.corpusSha256 },
    { catalog, corpusSha256: corpus.corpusSha256 }, plan.id,
  ), 'BIBLE-07 incompatible editorial update');
  assert.equal(ref.corpusSha256, corpus.corpusSha256);
  assert.equal(plan.days.flatMap(d => d.readings).length, 1433);
  plan.days.forEach((day, i) => {
    assert(fields.every(k => day[k]?.trim()));
    assert.equal(day.id, ref.days[i].id);
    assert.deepEqual(day.readings, ref.days[i].readings);
    assert.deepEqual(day.groups, ref.days[i].groups);
  });
  console.log({days: plan.days.length, readings: 1433, plan: base.planSha256, catalog: await digest(bytes)});
  process.exit(0);
}
const examples = read('examples.json');
assert.deepEqual(examples.map(x => x.id), ['d001','d041','d133','d184','d224','d310','d365']);
const examplesById = new Map(examples.map(x => [x.id, x]));
const part = ({bookId, chapter, numbers}) => {
  const gaps = [];
  for (let n = numbers[0]; n <= numbers.at(-1); n++) if (!numbers.includes(n)) gaps.push(n);
  return {bookId, chapter, firstVerse: numbers[0], lastVerse: numbers.at(-1), ...(gaps.length && {gaps})};
};
const days = plan.days.map((d, index) => {
  const n = index + 1;
  assert.equal(d.id, 'd' + String(n).padStart(3, '0'));
  const missing = fields.filter(f => !d[f]);
  const status = !missing.length ? 'complete' : missing.length === fields.length ? 'readingsOnly' : 'partial';
  const owner = examplesById.has(d.id) ? '06A' : !missing.length ? 'locked' :
    Object.keys(ranges).find(k => ranges[k][0] <= n && n <= ranges[k][1]);
  assert(owner);
  const resolved = base.days[index].readings.map(r => ({bel:r.bel.map(part), ru:r.ru.map(part)}));
  return { id:d.id, status, missing, owner, groups:d.groups, readings:d.readings, resolved };
});
const counts = key => Object.fromEntries(Object.entries(Object.groupBy(days, d => d[key])).map(([k,a]) => [k,a.length]));
assert.deepEqual(counts('status'), { complete:7, partial:52, readingsOnly:306 });
assert.deepEqual(counts('owner'), { '06A':7, locked:6, B1:88, B2:88, B3:88, B4:88 });
const summary = {
  status: counts('status'), owner: counts('owner'),
  populated: Object.fromEntries(fields.map(f => [f, plan.days.filter(d => d[f]).length])),
  readings: days.flatMap(d => d.readings).length,
  ...Object.fromEntries(VERSIONS.map(v => [v, {
    books: Object.keys(corpus.index[v].books).length,
    chapters: new Set(days.flatMap(d => d.resolved.flatMap(r => r[v].map(p => p.bookId + '/' + p.chapter)))).size,
    parts: days.flatMap(d => d.resolved.flatMap(r => r[v])).length,
    distinctVerses: base.coverage.distinctVerses[v],
  }])),
};
const header = {
  referenceVersion: 1, catalogSha256, ...pinned, corpusSha256: corpus.corpusSha256, seeds,
  schemaVersion: catalog.schemaVersion, locale: catalog.locale, bookIdScheme: catalog.bookIdScheme,
  bookIdsByVersion: catalog.bookIdsByVersion, fields, ranges, summary,
};
if (mode === '--write-reference') {
  const lines = days.map(d => '    ' + JSON.stringify(d)).join(',\n');
  writeFileSync(file('reference.json'), JSON.stringify(header, null, 2).slice(0,-2) + ',\n  "days": [\n' + lines + '\n  ]\n}\n');
}
assert.deepEqual(read('reference.json'), {...header, days}, 'Reference drift');
console.log(summary);
const candidate = structuredClone(catalog);
const draft = candidate.plans.find(p => p.id === plan.id);
draft.revision++; // In-memory size/schema simulation against the pinned history only.
const seen = Object.fromEntries(fields.map(f => [f, new Set()]));
const key = s => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
for (const day of plan.days) for (const f of fields) if (day[f]) seen[f].add(key(day[f]));
function merge(row, example) {
  const index = days.findIndex(d => d.id === row.id);
  assert(index >= 0);
  const {id, missing} = days[index];
  const day = draft.days[index];
  assert.deepEqual(Object.keys(row).sort(), ['id', ...(example ? fields : missing)].sort(), id + ' fields');
  const before = size(day);
  for (const f of fields) {
    if (!missing.includes(f)) {
      if (example) assert.equal(row[f], day[f], id + ' ' + f);
      continue;
    }
    const s = row[f];
    assert(typeof s === 'string' && s === s.trim() && /[а-яіўё]/iu.test(s) && s === s.normalize('NFC'), id + ' ' + f);
    assert(!/https?:|TODO|TBD|\.\.\.|[ъищ]/iu.test(s), id + ' check wording in ' + f);
    if (f === 'question') assert(s.endsWith('?') && s.split('?').length === 2, id + ' question');
    if (f === 'prayer') assert(s.endsWith('Амэн.'), id + ' prayer');
    assert(!seen[f].has(key(s)), id + ' duplicated ' + f);
    seen[f].add(key(s));
    day[f] = s;
  }
  assert(size(day) - before <= 1100, id + ' exceeds editorial budget of 1100 added bytes');
}
for (const row of examples) merge(row, true);
const batches = mode === 'all' ? Object.keys(ranges) : Object.hasOwn(ranges, mode) ? [mode] : [];
for (const batch of batches) {
  const rows = read('parts/' + batch + '.json');
  assert.deepEqual(rows.map(x => x.id), days.filter(d => d.owner === batch).map(d => d.id), batch + ' expected IDs in order');
  for (const row of rows) merge(row, false);
}
const filled = draft.days.filter(d => fields.every(f => d[f])).length;
assert.equal(filled, 13 + batches.length * 88);
assert(size(draft) + (365 - filled) * 1100 <= LIMITS.planBytes);
const result = await fullCheck(utf8(canonical(candidate)), draft);
assert.deepEqual(result.days, base.days);
console.log({ filled, planBytes:size(draft), limit:LIMITS.planBytes, simulatedPlanSha256:result.planSha256 });
