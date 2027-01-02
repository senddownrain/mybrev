import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as canonicalApi from '../scripts/content/publisher/canonical.mjs';
import { documentPolicy } from '../scripts/content/publisher/v1-profile.mjs';
import { createReleaseBuilder } from '../scripts/content/release-builder/builder.mjs';
import { fixtureInput } from '../scripts/content/release-builder/fixture.mjs';
import { buildPlanRelease, publishedPlans } from '../scripts/content/publisher/bible-plans.mjs';
import { carryHostingContent, planLiveHosting } from '../scripts/content/publisher/hosting-live.mjs';
import { PLANS_POINTER, plansObject, verifyDeployPreserves } from '../scripts/backup-recovery/hosting-retention.mjs';
import { BUNDLED_HISTORY, CORPUS_SHA256, loadCorpus } from '../shared/bible-plans/edition.mjs';
import { inspectCatalog } from '../shared/bible-plans/index.mjs';
import { orderChange, planChange, planSha } from '../src/utils/biblePlans/changes.mjs';
import { reviewFor } from '../src/utils/biblePlans/editor.mjs';
import { assertBatch, assertChange, missingCompanions } from '../src/utils/editorial/changes.mjs';

const bundled = JSON.parse(readFileSync(new URL('../shared/bible-plans/bundled-catalog.json', import.meta.url)));
const demo = (id, patch = {}) => ({ id, revision: 1, kind: 'thematic', title: 'Тэст', description: 'Праверка',
  days: [{ id: 'day-1', readings: [{ book: 'jn', chapter: 1, firstVerse: 1, lastVerse: 2 }], before: 'Уступ' }], ...patch });
const review = async (plan) => reviewFor(plan, await loadCorpus());
const change = async (current, next) => assertChange(await planChange(current, next, next && await review(next)));
const code = (expected) => (error) => error.code === expected;
const catalogAlias = Buffer.from(createReleaseBuilder({ canonicalApi, policy: documentPolicy, partitionProfile: 'A' }).buildArtifacts(fixtureInput()).alias);
const site = { 'index.html': Buffer.from('app'), 'public-prayers-v1.json': catalogAlias };
async function release(files, changes, reviews = {}) {
  const built = await buildPlanRelease({ files, changes, reviews });
  return { built, reviews: built.reviews, files: { ...files, [plansObject(built.pointer.sha256)]: built.catalogBytes, [PLANS_POINTER]: built.pointerBytes } };
}

test('the plans of the app are imported byte for byte and their revisions stay used', async () => {
  const changes = await Promise.all(bundled.plans.map((plan) => change(null, plan)));
  const first = await release(site, changes);
  assert.deepEqual(JSON.parse(first.built.catalogBytes), bundled);
  assert.deepEqual([first.built.pointer.releaseSeq, first.built.pointer.corpusSha256, first.built.parent], [1, CORPUS_SHA256, null]);
  const latest = new Map(BUNDLED_HISTORY.map(row => [row.planId, row]));
  assert.deepEqual(first.built.plans, [...latest.values()]);
  assert(BUNDLED_HISTORY.some(row => row.planId === 'bible-365-malitounik' && row.revision === 2 &&
    row.planSha256 === '88fee121b8105c541fba5087a35066be10e07b7c2451f246f3570b5a1295485b'));
  assert.equal((await inspectCatalog(first.built.catalogBytes, { corpus: await loadCorpus(), requireCanonical: true })).ok, false, 'verified gaps still need the private report');

  const [plan] = bundled.plans;
  const edited = { ...plan, title: 'Новая назва' };
  await assert.rejects(change(plan, edited).then((row) => release(first.files, [row], first.reviews)), /REVISION_REUSE mary/u);
  const second = await release(first.files, [await change(plan, { ...edited, revision: 2 })], first.reviews);
  assert.deepEqual([second.built.pointer.releaseSeq, second.built.parent.sha256], [2, first.built.pointer.sha256]);
  assert.deepEqual(second.built.catalog.plans[1], bundled.plans[1], 'the annual plan is untouched');
  const history = publishedPlans(second.files).history;
  assert.deepEqual(history, [...BUNDLED_HISTORY, {
    planId: plan.id, revision: 2, planSha256: await planSha(second.built.catalog.plans[0]),
  }]);
});

test('order, season, archive, return and an empty catalog', async () => {
  const [a, b] = [demo('plan-a'), demo('plan-b')];
  let state = await release(site, [await change(null, a), await change(null, b)]);
  const order = assertChange(await orderChange(state.built.catalog, ['plan-b', 'plan-a'], [{ planId: 'plan-a', from: '12-28', through: '01-07' }]));
  const stale = state;
  state = await release(state.files, [order], state.reviews);
  assert.deepEqual([state.built.catalog.plans.map(({ id }) => id), state.built.catalog.recommendations.length], [['plan-b', 'plan-a'], 1]);
  await assert.rejects(release(state.files, [order], state.reviews), code('conflict'), 'the order moved');
  const archive = await change(a, null);
  const archived = await release(state.files, [archive], state.reviews);
  assert.deepEqual([archived.built.catalog.plans.length, archived.built.catalog.recommendations], [1, undefined], 'a season without its plan disappears');
  const back = await release(archived.files, [await change(null, a)], archived.reviews);
  assert.equal(back.built.pointer.releaseSeq, 4, 'the same revision may return');
  await assert.rejects(change(null, { ...a, title: 'Іншы' }).then((row) => release(archived.files, [row], archived.reviews)), /REVISION_REUSE/u);
  const empty = await release(archived.files, [await change(b, null)], archived.reviews);
  assert.deepEqual([empty.built.pointer.allowEmpty, empty.built.catalog.plans], [true, []]);
  await assert.rejects(release(stale.files, [await change({ ...a, title: 'х' }, { ...a, revision: 2 })], stale.reviews), code('conflict'));
});

test('an unchecked, broken or unreviewed plan never becomes public', async () => {
  const wrong = demo('plan-a', { days: [{ id: 'day-1', readings: [{ book: 'jn', chapter: 99 }] }] });
  await assert.rejects(release(site, [assertChange(await planChange(null, wrong))]), /CHAPTER plan-a day-1/u);
  await assert.rejects(release(site, [assertChange(await planChange(null, demo('plan-a')))]), /REVIEW_REQUIRED/u);
  const old = await review(demo('plan-a'));
  await assert.rejects(release(site, [assertChange(await planChange(null, demo('plan-a', { title: 'Пасля вычыткі' }), old))]), /REVIEW_REQUIRED/u);
  const first = await release(site, [await change(null, demo('plan-a'))]);
  await assert.rejects(release(first.files, [await change(null, demo('plan-b'))]), /REVIEW_REQUIRED plan-a/u, 'the stored report of another plan is required');
});

test('plans travel alone and only in their own shape', async () => {
  const plan = await change(null, demo('plan-a'));
  assert.throws(() => assertBatch([plan, { schemaVersion: 1, type: 'document', collection: 'days', documentId: 'd', action: 'create', before: null, set: { title: 'x' }, remove: [] }]),
    code('mixed-kinds'));
  for (const patch of [{ documentId: 'plan-b' }, { plan: plan.plan + ' ' }, { collection: 'days' }, { action: 'update' }, { before: {} }, { order: [] }, { documentId: '../x' }]) {
    assert.throws(() => assertChange({ ...plan, ...patch }), code('invalid-change'), JSON.stringify(Object.keys(patch)));
  }
  const order = await orderChange(null, ['plan-a'], []);
  assert.deepEqual(missingCompanions([order], [order, plan]), [plan]);
  assert.equal(await planChange(demo('a'), demo('a')), null);
  assert.equal((await planSha(demo('a'))).length, 64);
});

test('site deploys and content releases keep the plans; a plan release changes one file at a time', async () => {
  const { files, built } = await release(site, [await change(null, demo('plan-a'))]);
  const object = plansObject(built.pointer.sha256);
  const violations = (candidate, mode, previous = files) => verifyDeployPreserves({ previous, candidate, mode, retained: { objects: new Set(), seqs: [] }, releases: [] });
  const web = carryHostingContent(files, { 'index.html': Buffer.from('new') }, { mode: 'code-only' });
  assert.ok(web[object] && web[PLANS_POINTER]);
  assert.deepEqual(violations(web, 'code-only'), []);
  assert.throws(() => carryHostingContent(files, { [PLANS_POINTER]: Buffer.from('{}') }, { mode: 'code-only' }), /managed content/u);
  for (const mode of ['code-only', 'app-rollback', 'retain', 'content']) {
    const { [object]: _lost, ...without } = files;
    assert.ok(violations(without, mode).some((text) => /Bible plans/u.test(text)), mode);
  }
  const withObject = { ...site, [object]: files[object] };
  assert.deepEqual(violations(withObject, 'bible-plans', site), []);
  assert.deepEqual(violations(files, 'bible-plans', withObject), []);
  assert.ok(violations(files, 'bible-plans', site).length, 'the pointer never comes before or with its object');
  assert.ok(violations({ ...files, 'index.html': Buffer.from('x') }, 'bible-plans', withObject).length);
  assert.ok(violations({ ...files, [PLANS_POINTER]: Buffer.from(built.pointerBytes) , [plansObject('a'.repeat(64))]: Buffer.from('x') }, 'bible-plans').length);
  const { config } = planLiveHosting({ observed: { head: { siteId: 'demo-hosting', channel: 'live', versionId: 'v' }, config: { headers: [] },
    inventory: Object.keys(withObject).sort().map((path) => ({ path })) }, baselineFiles: withObject, candidateFiles: files, mode: 'bible-plans' });
  assert.deepEqual(config.headers.map(({ headers }) => headers['Cache-Control']), ['no-cache, max-age=0, must-revalidate', 'public, max-age=31536000, immutable']);
});
