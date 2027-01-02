import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { compatibleEditorialRevision } from '../shared/bible-plans/editorial-compatibility.mjs';
import { BUNDLED_HISTORY, CORPUS_SHA256 } from '../shared/bible-plans/edition.mjs';
import { canonical, digest, utf8 } from '../shared/bible-plans/profile.mjs';

const read = path => JSON.parse(readFileSync(new URL(path, import.meta.url)));
const current = { catalog: read('../shared/bible-plans/bundled-catalog.json'), corpusSha256: CORPUS_SHA256 };
const id = 'bible-365-malitounik';
const annual = release => release.catalog.plans.find(p => p.id === id);
const compatible = (a, b) => compatibleEditorialRevision(a, b, id);

test('BIBLE-07 – exact shipped r2 and r3 have identical reading structure', async () => {
  const previous = structuredClone(current);
  const plan = annual(previous);
  const texts = read('../docs/bible-plans/06a/annual-r2-texts.json');
  plan.revision = 2;
  for (const day of plan.days) {
    for (const key of ['title','before','after','question','prayer']) delete day[key];
    Object.assign(day, texts[day.id]);
  }
  for (const snapshot of [plan, annual(current)]) {
    const sha = await digest(utf8(canonical(snapshot)));
    assert.equal(sha, BUNDLED_HISTORY.find(h => h.planId === id && h.revision === snapshot.revision).planSha256);
    assert.equal(snapshot.days.length, 365);
    assert.equal(snapshot.days.flatMap(d => d.readings).length, 1433);
  }
  assert(compatible(previous, current));
  assert(!compatible(current, previous));
  assert(!compatible(current, current));
});

test('BIBLE-07 – r3 to r4 allows only day copy, including removals', () => {
  const next = structuredClone(current);
  const plan = annual(next);
  plan.revision++;
  for (const key of ['title', 'before', 'after', 'question', 'prayer']) {
    delete plan.days[0][key];
    assert(compatible(current, next));
  }
  for (const mutate of [
    r => { r.corpusSha256 = '0'.repeat(64); },
    r => { r.catalog.locale = 'ru'; },
    r => { r.catalog.schemaVersion++; },
    r => { r.catalog.bookIdScheme = 'other'; },
    r => { r.catalog.bookIdsByVersion.ru.jn = 'lk'; },
    r => { r.catalog.plans = []; },
    r => { annual(r).title += '!'; },
    r => { annual(r).description += '!'; },
    r => { annual(r).days.reverse(); },
    r => { annual(r).days.pop(); },
    r => { annual(r).days[0].id = 'changed'; },
    r => { annual(r).days[1].groups = []; },
    r => { annual(r).days[2].unknown = { title: 'new' }; },
    r => { annual(r).days.at(-1).readings[0].chapter++; },
    r => { annual(r).days[0].readings[0].book = 'lk'; },
    r => { annual(r).days[0].readings[0].firstVerse = 2; },
    r => { annual(r).days[0].readings[0].byVersion = {}; },
  ]) {
    const changed = structuredClone(next);
    mutate(changed);
    assert(!compatible(current, changed), String(mutate));
  }
});
