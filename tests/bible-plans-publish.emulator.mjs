/** Bible plans from «Апублікаваць» to the site: the same queue, right and worker as other content. */
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import { Firestore } from '@google-cloud/firestore';
import { createEditorialContent } from '../functions-catalog/editorial-content.mjs';
import { createPlanJob } from '../scripts/content/publisher/bible-plans-job.mjs';
import * as canonicalApi from '../scripts/content/publisher/canonical.mjs';
import { runNextJob } from '../scripts/content/publisher/editorial-worker.mjs';
import { documentPolicy } from '../scripts/content/publisher/v1-profile.mjs';
import { createReleaseBuilder } from '../scripts/content/release-builder/builder.mjs';
import { fixtureInput } from '../scripts/content/release-builder/fixture.mjs';
import { loadCorpus } from '../shared/bible-plans/edition.mjs';
import { planChange } from '../src/utils/biblePlans/changes.mjs';
import { reviewFor } from '../src/utils/biblePlans/editor.mjs';
import { changeKey } from '../src/utils/editorial/changes.mjs';
import { openFakeHosting } from './helpers/fake-hosting.mjs';

const alias = Buffer.from(createReleaseBuilder({ canonicalApi, policy: documentPolicy, partitionProfile: 'A' }).buildArtifacts(fixtureInput()).alias);
const demo = (id, patch = {}) => ({ id, revision: 1, kind: 'thematic', title: 'Тэст', description: 'Праверка',
  days: [{ id: 'day-1', readings: [{ book: 'jn', chapter: 1, firstVerse: 1, lastVerse: 2 }] }], ...patch });

async function start(t) {
  assert.ok(process.env.FIRESTORE_EMULATOR_HOST, 'Runs only against the emulator');
  const db = new Firestore({ projectId: `demo-plans-${randomBytes(5).toString('hex')}` });
  t.after(() => db.terminate());
  await db.doc('admins/publisher').set({ role: 'admin', editorial: { publishContent: true } });
  await db.doc('contentReleaseControl/writers').set({ schemaVersion: 1, revision: 0, fence: 0, directWritesFrozen: false, owner: null });
  const hosting = openFakeHosting({ 'index.html': Buffer.from('app'), 'public-prayers-v1.json': alias });
  const handle = createEditorialContent({ db, authorize: async () => {} });
  const planJob = createPlanJob({ db, openTransport: hosting.open, exclusive: async () => 'e'.repeat(64) });
  const read = async (path) => (await db.doc(path).get()).data();
  return {
    db, hosting, read,
    async queue(id, current, next) {
      const change = await planChange(current, next, next && await reviewFor(next, await loadCorpus()));
      const key = changeKey(change.collection, change.documentId);
      await db.doc(`editorialReleases/${id}`).set({ schemaVersion: 1, status: 'submitted', count: 1, submittedBy: 'publisher', submittedAt: new Date() });
      await db.doc(`editorialReleases/${id}/changes/${key}`).set(change);
      await db.doc(`editorialChanges/${key}`).set({ ...change, releaseId: id });
      return handle({ auth: { uid: 'publisher' }, data: { schemaVersion: 1, method: 'publish', params: { releaseId: id } } });
    },
    work: () => runNextJob(db, (id, kind) => { assert.equal(kind, 'bible-plans'); return planJob(id); }),
    current: () => { const files = hosting.files(); const bytes = files['bible-plans/v1/current.json']; return bytes && JSON.parse(files[`bible-plans/v1/objects/${JSON.parse(bytes).sha256}.json`]); },
  };
}

test('a plan reaches the site by one click, is corrected, archived; everything else stays', async (t) => {
  const r = await start(t);
  const before = r.hosting.files();
  assert.equal((await r.queue('plans-first', null, demo('plan-a'))).value.status, 'queued');
  assert.deepEqual(await r.work(), { releaseId: 'plans-first', status: 'published', releaseSeq: 1 });
  assert.equal(r.hosting.behavior.activations, 2, 'the object first, then the pointer');
  assert.equal(r.current().plans[0].title, 'Тэст');
  for (const [path, bytes] of Object.entries(before)) assert.ok(r.hosting.files()[path].equals(bytes), path);
  assert.equal(await r.read('editorialChanges/biblePlans~plan-a'), undefined);

  await r.queue('plans-second', demo('plan-a'), demo('plan-a', { revision: 2, title: 'Новая' }));
  assert.equal((await r.work()).releaseSeq, 2);
  const release = await r.read('editorialReleases/plans-second');
  assert.deepEqual([release.status, release.kind, r.current().plans[0].title], ['published', 'bible-plans', 'Новая']);
  assert.ok(r.hosting.files()[`bible-plans/v1/objects/${release.parentCatalogSha}.json`], 'the previous catalog stays for a return');

  await r.queue('plans-third', demo('plan-a', { revision: 2, title: 'Новая' }), null);
  assert.equal((await r.work()).releaseSeq, 3);
  assert.deepEqual(r.current().plans, []);
  assert.equal(await r.read('priestContentControl/biblePlansV1/reviews/plan-a'), undefined);
  assert.equal(await r.work(), null);
});

test('a refused plan returns to the editor and the site does not change', async (t) => {
  const r = await start(t);
  await r.queue('plans-broken', null, demo('plan-a', { days: [{ id: 'day-1', readings: [{ book: 'jn', chapter: 99 }] }] }));
  assert.deepEqual(await r.work(), { releaseId: 'plans-broken', status: 'failed', problem: 'invalid' });
  await r.queue('plans-stale', demo('plan-a'), demo('plan-a', { revision: 2 }));
  assert.deepEqual(await r.work(), { releaseId: 'plans-stale', status: 'failed', problem: 'staleSource' });
  assert.equal((await r.read('editorialChanges/biblePlans~plan-a')).releaseId, null);
  await r.queue('plans-spoiled', null, demo('plan-a'));
  await r.db.doc('admins/publisher').update({ 'editorial.publishContent': false });
  assert.equal((await r.work()).status, 'failed');
  assert.equal(r.hosting.behavior.activations, 0);
});

test('a stop after either activation continues the same release without a second one', async (t) => {
  for (const lost of [1, 2]) {
    const r = await start(t);
    r.hosting.behavior.onActivate = (count) => { if (count === lost) throw new Error('lost answer'); };
    await r.queue('plans-lost', null, demo('plan-a'));
    assert.equal((await r.work()).status, 'retry');
    assert.equal((await r.read('priestContentControl/editorialV1/jobs/plans-lost')).status, 'publishing');
    assert.deepEqual(await r.work(), { releaseId: 'plans-lost', status: 'published', releaseSeq: 1 });
    assert.equal(r.hosting.behavior.activations, 2, `answer ${lost}`);
    assert.equal(r.current().plans.length, 1);
  }
});
