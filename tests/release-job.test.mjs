import assert from 'node:assert/strict';
import test from 'node:test';
import { digest, PublisherError } from '../scripts/content/publisher/canonical.mjs';
import { createReleaseJob } from '../scripts/content/publisher/release-job.mjs';

const MINUTE = 60_000;

/** The Publisher phases of one server: a reservation, a journal per attempt and one live Hosting version. */
function world({ undo } = {}) {
  const w = { time: Date.parse('2026-12-23T10:00:00Z'), files: new Map(), calls: [], head: 'v1', owner: null, journal: {}, fail: null, deploying: false };
  w.publish = createReleaseJob({
    target: { projectId: 't' }, principal: 'p', site: { siteId: 't' }, limits: {}, implementation: 'i', undo, now: () => w.time,
    load: (name) => structuredClone(w.files.get(name) ?? null), save: (name, value) => w.files.set(name, structuredClone(value)),
    observeHosting: async () => ({ versionId: w.head }),
    idleDeploys: async () => { if (w.deploying) throw new Error('A DEV deploy is running'); return 'evidence'; },
    async callPhase(name, phase, request) {
      w.calls.push(phase);
      assert.equal(request.releaseName, name);
      const step = async (at) => { if (w.fail?.[0] === phase && w.fail[1] === at) { const [,, error] = w.fail; w.fail = null; throw error; } };
      await step('before');
      let value = {};
      if (phase === 'plan') {
        assert.equal(digest(request.readApproval), request.readSha);
        assert.equal(request.hosting.baseline.versionId, w.head);
        value = { publisherSha: 'p' + name, hostingSha: 'h' + name };
      }
      if (phase === 'prepare') value = { versionId: 'next' };
      if (phase === 'status') value = { phase: w.journal[name] ?? 'planned' };
      if (phase === 'reserve') { assert.ok(!w.owner || w.owner === name); w.owner = name; }
      if (phase === 'cancel') { if (w.owner !== name) throw new PublisherError('conflict', 'no reservation'); if (w.journal[name]) throw new PublisherError('reconciliation-required', 'has effects'); w.owner = null; }
      if (phase === 'undo') { assert.equal(w.owner, name); assert.equal(digest(request.undoApproval), request.undoSha); w.owner = null; }
      if (phase === 'apply' || phase === 'resume') {
        assert.equal(phase === 'resume', Boolean(w.journal[name]));
        assert.equal(w.owner, name);
        w.journal[name] = 'applying';
        await step('middle');
        Object.assign(w, { owner: null, head: 'next' });
        value = { release: { releaseSeq: 3 } };
      }
      await step('after');
      return value;
    },
  });
  return w;
}
const ID = 'Release_ID-00001';
const lost = () => new PublisherError('unconfirmed', 'lost');

test('one job runs every phase once and a repeat returns the receipt', async () => {
  const w = world();
  assert.deepEqual(await w.publish(ID), { started: true, releaseSeq: 3 });
  assert.deepEqual(w.calls, ['plan', 'prepare', 'reserve', 'status', 'apply']);
  assert.equal((await w.publish(ID)).releaseSeq, 3);
  assert.equal(w.calls.length, 5);
});

test('a refused plan has not started; a lost reservation answer has', async () => {
  const w = world();
  w.fail = ['plan', 'before', new PublisherError('conflict', 'stale')];
  assert.deepEqual([(await w.publish(ID)).started, w.owner], [false, null]);
  w.fail = ['reserve', 'after', lost()];
  assert.equal((await w.publish(ID)).started, true);
  w.calls.length = 0;
  assert.equal((await w.publish(ID)).releaseSeq, 3);
  assert.deepEqual(w.calls, ['reserve', 'status', 'apply']);
});

test('a stop after the first write continues the same release, even much later', async () => {
  const w = world();
  w.fail = ['apply', 'middle', lost()];
  assert.equal((await w.publish(ID)).started, true);
  w.time += 180 * MINUTE;
  assert.equal((await w.publish(ID)).releaseSeq, 3);
  assert.equal(w.calls.filter((phase) => phase === 'plan').length, 1);
});

test('an expired reservation without effects is cancelled and planned again', async () => {
  const w = world();
  w.fail = ['status', 'before', lost()];
  await w.publish(ID);
  w.time += 90 * MINUTE;
  w.calls.length = 0;
  assert.equal((await w.publish(ID)).releaseSeq, 3);
  assert.deepEqual(w.calls, ['cancel', 'plan', 'prepare', 'reserve', 'status', 'apply']);
});

test('an approval that never reserved anything does not block the queue', async () => {
  const w = world();
  w.fail = ['reserve', 'before', lost()];
  await w.publish(ID);
  assert.equal(w.owner, null);
  w.time += 90 * MINUTE;
  assert.equal((await w.publish(ID)).releaseSeq, 3);
});

test('a site deployed after the plan needs a new plan, and a running deploy stops the job before any phase', async () => {
  const w = world();
  w.fail = ['prepare', 'before', lost()];
  await w.publish(ID);
  w.head = 'deployed';
  w.calls.length = 0;
  assert.equal((await w.publish(ID)).releaseSeq, 3);
  assert.equal(w.calls[0], 'plan');
  const busy = world();
  busy.deploying = true;
  const { started, error } = await busy.publish(ID);
  assert.deepEqual([started, error instanceof PublisherError, busy.calls.length], [false, false, 0]);
});

test('a plan of an earlier Publisher code is planned again, a reserved one continues', async () => {
  const w = world();
  const stop = (phase) => { w.fail = [phase, 'before', lost()]; };
  const saved = () => w.files.values().next().value;
  stop('prepare');
  await w.publish(ID);
  saved().implementation = 'older';
  w.calls.length = 0;
  stop('apply');
  await w.publish(ID);
  assert.deepEqual(w.calls, ['plan', 'prepare', 'reserve', 'status', 'apply']);
  saved().implementation = 'older';
  w.calls.length = 0;
  assert.equal((await w.publish(ID)).releaseSeq, 3);
  assert.deepEqual(w.calls, ['status', 'apply']);
});

test('the operator undoes exactly one started release; it is planned again and published', async () => {
  const w = world({ undo: ID });
  w.fail = ['apply', 'middle', new PublisherError('reconciliation-required', 'readback differs')];
  assert.equal((await w.publish(ID)).error.code, 'reconciliation-required');
  w.calls.length = 0;
  assert.deepEqual(await w.publish(ID), { started: true, releaseSeq: 3 });
  assert.deepEqual(w.calls, ['undo', 'plan', 'prepare', 'reserve', 'status', 'apply']);
  await w.publish(ID);
  assert.equal(w.calls.length, 6, 'a finished release is not undone');
});
