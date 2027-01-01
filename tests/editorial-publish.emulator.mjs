/** «Апублікаваць» in the admin: the server checks the right, seals the batch and the worker publishes it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEditorialContent, validEditorialRequest } from '../functions-catalog/editorial-content.mjs';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { runNextJob } from '../scripts/content/publisher/editorial-worker.mjs';
import { CLOSED_TEXT, openEditorialEmulator } from './helpers/editorial-release.mjs';

async function start(t, options = {}) {
  const r = await openEditorialEmulator();
  t.after(() => r.close());
  await r.publish();
  const handle = createEditorialContent({ db: r.db, authorize: async () => {}, ...options });
  const as = (uid) => (method, params) => {
    const data = { schemaVersion: 1, method, params };
    assert.ok(validEditorialRequest(data));
    return handle({ auth: { uid }, data });
  };
  const rename = async (id, title, by = 'editor') => r.submit(id, [catalogChange('prayers', 'p-existing', 'update', await r.source('prayers/p-existing'), { title })], by);
  return { r, publisher: as('publisher'), editor: as('editor'), manager: as('manager'), rename };
}
const refused = (code) => ({ ok: false, error: { code } });
const job = (r, id) => r.source(`priestContentControl/editorialV1/jobs/${id}`);

test('a typo reaches readers without a release manager; a repeated click changes nothing', { concurrency: true }, async (t) => {
  const { r, publisher, editor, manager, rename } = await start(t);
  await rename('publish-1', 'Без памылкі');
  assert.deepEqual(await editor('publish', { releaseId: 'publish-1' }), refused('forbidden'));
  assert.deepEqual(await manager('publish', { releaseId: 'publish-1' }), refused('forbidden'), 'a role alone does not give the right');
  assert.deepEqual([(await publisher('capabilities', {})).value, (await editor('capabilities', {})).value], [{ publishContent: true }, { publishContent: false }]);
  const queued = { ok: true, value: { releaseId: 'publish-1', status: 'queued' } };
  assert.deepEqual(await Promise.all([publisher('publish', { releaseId: 'publish-1' }), publisher('publish', { releaseId: 'publish-1' })]), [queued, queued]);
  assert.notEqual((await r.source('prayers/p-existing')).title, 'Без памылкі', 'queued is not published');
  assert.deepEqual(await r.work(), { releaseId: 'publish-1', status: 'published', releaseSeq: 2 });
  assert.equal(r.rows('prayers')['p-existing'].title, 'Без памылкі');
  assert.equal((await job(r, 'publish-1')).status, 'published');
  assert.equal((await publisher('publish', { releaseId: 'publish-1' })).value.status, 'published');
  assert.equal(await r.work(), null);
  assert.equal(JSON.stringify(r.files()).includes(CLOSED_TEXT), false);
});

test('changed after confirmation, withdrawn right, withdrawn batch, stale source: nothing is written and edits return', { concurrency: true }, async (t) => {
  const { r, publisher, rename } = await start(t);
  const before = await r.source('prayers/p-existing');
  const fence = (await r.source('contentReleaseControl/writers')).fence;
  const pending = () => r.source('editorialChanges/prayers~p-existing');
  const attempt = async (id, spoil) => {
    await rename(id, 'Новая назва');
    await publisher('publish', { releaseId: id });
    await spoil();
    return r.work();
  };
  assert.deepEqual(await attempt('spoil-batch', () => r.db.doc('editorialReleases/spoil-batch/changes/prayers~p-existing').update({ 'patch.title': 'Падмена' })),
    { releaseId: 'spoil-batch', status: 'failed', problem: 'staleSource' });
  assert.equal((await pending()).releaseId, null, 'the editor may correct and send again');

  const rights = r.db.doc('admins/publisher');
  assert.equal((await attempt('spoil-right', () => rights.update({ 'editorial.publishContent': false }))).status, 'failed');
  await rights.update({ 'editorial.publishContent': true });

  assert.deepEqual(await attempt('spoil-cancel', () => r.db.doc('editorialReleases/spoil-cancel').update({ status: 'cancelled' })),
    { releaseId: 'spoil-cancel', status: 'cancelled' });
  assert.deepEqual(await r.source('prayers/p-existing'), before);

  await rename('spoil-stale', 'Новая назва');
  await publisher('publish', { releaseId: 'spoil-stale' });
  await r.db.doc('prayers/p-existing').update({ title: 'Чужая праўка' });
  assert.deepEqual(await r.work(), { releaseId: 'spoil-stale', status: 'failed', problem: 'staleSource' });
  assert.equal((await r.source('prayers/p-existing')).title, 'Чужая праўка');
  assert.equal((await r.source('contentReleaseControl/writers')).fence, fence, 'no window was opened');
});

test('a worker that stopped after the first write continues the same release before anything else', { concurrency: true }, async (t) => {
  const { r, publisher, rename } = await start(t);
  await rename('resume-1', 'Першая');
  await publisher('publish', { releaseId: 'resume-1' });
  const broken = await r.work({ beforeCommit: async (step) => { if (step === 'op-0') throw new Error('stopped'); } });
  assert.equal(broken.status, 'retry');
  assert.equal((await job(r, 'resume-1')).status, 'publishing');
  assert.deepEqual(await r.work(), { releaseId: 'resume-1', status: 'published', releaseSeq: 2 });
});

test('«Апублікаваць» starts the Publisher once; a failed start is repeated from the next opened page', { concurrency: true }, async (t) => {
  let now = Date.now();
  let fail = true;
  let starts = 0;
  const { r, publisher, editor, rename } = await start(t, { clock: () => new Date(now),
    startPublisher: async () => { starts += 1; if (fail) throw new Error('synthetic'); } });
  await rename('wake-first', 'Першая');
  assert.equal((await publisher('publish', { releaseId: 'wake-first' })).value.status, 'queued', 'the publication does not depend on the start');
  assert.equal(starts, 1);
  fail = false;
  await editor('capabilities', {});
  assert.equal(starts, 1, 'only a publisher may start it');
  await publisher('capabilities', {});
  await publisher('capabilities', {});
  await publisher('publish', { releaseId: 'wake-first' });
  assert.equal(starts, 2, 'a started Publisher is left alone');
  now += 3 * 3_600_000;
  await publisher('capabilities', {});
  assert.equal(starts, 3, 'an unfinished publication is picked up again');
  assert.equal((await r.work()).status, 'published');
  now += 3 * 3_600_000;
  await publisher('capabilities', {});
  assert.equal(starts, 3, 'an empty queue starts nothing');
});

test('a wrong edit returns at once with its field; an edit without effect returns; an unknown failure is repeated a limited number of times', { concurrency: true }, async (t) => {
  const { r, publisher, rename } = await start(t);
  const send = async (id, change) => { await r.submit(id, [change], 'editor'); await publisher('publish', { releaseId: id }); };
  const day = await r.source('days/advent-w2-d4');
  await send('wrong-one', { schemaVersion: 1, type: 'document', collection: 'days', documentId: 'advent-w2-d4', action: 'update', before: {}, set: { allowedAlleluia: 'так' }, remove: [] });
  assert.deepEqual(await r.work(), { releaseId: 'wrong-one', status: 'failed', problem: 'invalid' });
  assert.equal((await r.source('editorialReleases/wrong-one')).problemAt, 'days.allowedAlleluia');
  assert.equal(await r.work(), null);

  await send('bad-prayer', catalogChange('prayers', 'p-existing', 'update', await r.source('prayers/p-existing'), { title: '' }));
  assert.equal((await r.work()).problem, 'invalid', 'the catalog planner refuses it, not the Publisher');

  // An empty feast is stored, but no reader ever gets it.
  await send('no-effect', documentChange('days', 'advent-w2-d4', day, { ...day, _feast: '' }));
  assert.deepEqual(await r.work(), { releaseId: 'no-effect', status: 'failed', problem: 'noChange' });
  assert.equal(await r.work(), null, 'the queue is empty');

  await rename('unknown-one', 'Назва');
  await publisher('publish', { releaseId: 'unknown-one' });
  const failing = () => runNextJob(r.db, async () => ({ started: false, error: new Error('network') }));
  for (let index = 1; index < 12; index += 1) assert.equal((await failing()).status, 'retry');
  assert.deepEqual(await failing(), { releaseId: 'unknown-one', status: 'failed', problem: 'stopped' });
  assert.equal((await r.source('editorialChanges/prayers~p-existing')).releaseId, null);

  // After the first write the same release is kept whatever happens.
  await r.db.doc('editorialChanges/prayers~p-existing').delete();
  await rename('begun-one', 'Іншая назва');
  await publisher('publish', { releaseId: 'begun-one' });
  await r.work({ beforeCommit: async (step) => { if (step === 'op-0') throw new Error('stopped'); } });
  for (let index = 0; index < 13; index += 1) assert.equal((await runNextJob(r.db, async () => ({ started: true, error: new Error('network') }))).status, 'retry');
  assert.deepEqual([(await job(r, 'begun-one')).status, (await r.source('editorialReleases/begun-one')).step], ['publishing', 'stopped']);
  assert.equal((await r.work()).status, 'published');
});
