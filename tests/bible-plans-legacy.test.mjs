import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { inspectSchema } from '../shared/bible-plans/schema.mjs';
import { emptyCatalog } from '../src/utils/biblePlans/changes.mjs';
import { plansFromFile } from '../src/utils/biblePlans/editor.mjs';
import { compatibleEditorialRevision } from '../shared/bible-plans/editorial-compatibility.mjs';
import { CORPUS_SHA256 } from '../shared/bible-plans/edition.mjs';

const text = readFileSync(new URL('../docs/bible-plans/08/dev-plans.json', import.meta.url), 'utf8');
const plans = JSON.parse(text);
const catalog = plans => ({ ...emptyCatalog(), plans });
const check = plan => inspectSchema(catalog([plan]), false).issues;

test('Legacy import preserves all six schedules and all rest IDs', () => {
  assert.deepEqual(plansFromFile(JSON.stringify(catalog(plans))), plans);
  assert.deepEqual(plans.map(p => p.days.length), [92, 364, 365, 1092, 727, 1328]);
  const rest = plans[4].days.filter(d => d.rest);
  assert.equal(rest.length, 103);
  assert(rest.every((d,i) => Number(d.id.slice(1)) === (i+1)*7 && !d.readings.length));
  assert.equal(inspectSchema(catalog(plans), false).issues.length, 0);
});

test('All 92 New Testament days have five distinct editorial fields', () => {
  const { days } = plans.find(plan => plan.id === 'legacy-nt-chronological-92');
  for (const key of ['title', 'before', 'after', 'question', 'prayer']) {
    const values = days.map(day => day[key].trim());
    assert(values.every(Boolean), key);
    assert.equal(new Set(values).size, 92, key);
  }
});

test('Reject accidental empty readings, mixed rest days and broken tracks', () => {
  const rest = structuredClone(plans[4]);
  rest.days[0].rest = true;
  assert(check(rest).length);
  delete rest.days[0].rest;
  delete rest.days[6].rest;
  assert(check(rest).length);
  const cyclic = structuredClone(plans[5]);
  cyclic.days.splice(1,1);
  assert(check(cyclic).length);
  cyclic.days = cyclic.days.filter(d => !d.id.startsWith('g1-'));
  assert(check(cyclic).length);
});

test('BIBLE-07 permits only editorial changes in the six new plans', () => {
  const current = {catalog: catalog(plans),corpusSha256: CORPUS_SHA256};
  for (const plan of plans) {
    const next = structuredClone(plan);
    const proposed = {catalog: catalog([next]),corpusSha256: CORPUS_SHA256};
    next.revision++;
    next.days[0].title = 'Зменены загаловак';
    assert(compatibleEditorialRevision(current,proposed,plan.id));
    next.days[0].readings[0].chapter++;
    assert(!compatibleEditorialRevision(current,proposed,plan.id));
  }
});

test('v2 packages round-trip a large schedule without relaxing v1 limits', async () => {
  const { buildPlanPackages } = await import('../shared/bible-plans/packages.mjs');
  const { loadCorpus } = await import('../shared/bible-plans/edition.mjs');
  const { digest } = await import('../shared/bible-plans/profile.mjs');
  const corpus = await loadCorpus();
  const large = structuredClone(plans[3]);
  for (const day of large.days) day.after = 'x'.repeat(900);
  assert(check(large).some(issue => issue.code === 'LIMIT'));
  const {root, objects, index} = await buildPlanPackages(catalog([large]), corpus);
  for (const [key, data] of objects) assert.equal(await digest(data), key);
  const read = key => JSON.parse(new TextDecoder().decode(objects.get(key)));
  assert.deepEqual(read(root), index);
  const manifest = read(index.plans[0].manifest);
  assert(manifest.parts.length > 1);
  const schedule = read(manifest.schedule);
  const rows = manifest.parts.flatMap(key => {
    assert(objects.get(key).length <= 65536);
    return read(key);
  });
  assert.equal(rows.length, 1092);
  schedule.days.forEach((day,i) => Object.assign(day, rows[i]));
  assert.deepEqual(schedule, large);
  large.days[1].after = '<script>bad</script>';
  await assert.rejects(buildPlanPackages(catalog([large]), corpus));
});

test('DEV channel accepts complete plans only, hashes every object and preserves the v1 channel', async () => {
  const { buildDevPackages, packagePointer, packagePath } = await import('../scripts/content/publisher/bible-packages.mjs');
  const { sha256 } = await import('../scripts/content/publisher/canonical.mjs');
  const base = JSON.parse(readFileSync(new URL('../shared/bible-plans/bundled-catalog.json', import.meta.url)));
  const input = {project:'malitounik-dev', catalog:base};
  await assert.rejects(buildDevPackages({...input, project:'other'}));
  const incomplete = structuredClone(plans[0]);
  delete incomplete.days[91].prayer;
  await assert.rejects(buildDevPackages({...input,legacy:[incomplete]}),/Incomplete/);
  const old = await buildDevPackages(input);
  const previous = old[packagePointer];
  const output = await buildDevPackages({...input, previous, legacy:[plans[0]]});
  assert(Object.keys(output).every(k=>k.startsWith('bible-plans/v2/')));
  const pointer = JSON.parse(output[packagePointer]);
  assert.equal(pointer.seq,2);
  assert.equal(JSON.parse(output[packagePath(pointer.root)]).plans.length,3);
  for(const [path,bytes] of Object.entries(output)){
    if(path!==packagePointer) assert.equal(path,packagePath(sha256(bytes)));
  }
  assert.deepEqual((await buildDevPackages({...input,previous}))[packagePointer], previous);
});
