import assert from 'node:assert/strict';
import test from 'node:test';
import { digest } from '../scripts/content/publisher/canonical.mjs';
import { cancelRelease, runRelease } from '../scripts/content/publisher/release-runner.mjs';

/** A server that keeps the first reservation SHA, like the Firestore journal, and can lose any answer. */
function world() {
  const w = { saved: null, time: 0, lose: null, failSave: null, calls: [], journal: 'planned', reserved: null, cancelled: false };
  w.io = {
    now: () => w.time,
    load: () => structuredClone(w.saved),
    save(state) { if (w.failSave?.(state)) { w.failSave = null; throw new Error('disk'); } w.saved = state; },
    approve: (phase, planSha) => ({ phase, planSha, issued: w.time, expiresAt: new Date(w.time + 1000).toISOString() }),
    activation: ({ versionId }) => ({ versionId }),
    async call(phase, request) {
      w.calls.push(phase);
      if (request.reserveApproval) assert.equal(digest(request.reserveApproval), request.reserveSha);
      const lost = () => { if (w.lose === phase) { w.lose = null; throw new Error('lost answer'); } };
      if (phase === 'plan') return { publisherSha: 'p', hostingSha: 'h' };
      if (phase === 'prepare') return { versionId: 'v1' };
      if (phase === 'status') return { phase: w.journal };
      if (phase === 'reserve') { w.reserved ??= request.reserveSha; assert.equal(request.reserveSha, w.reserved); lost(); return {}; }
      assert.equal(request.reserveSha, w.reserved, 'the approval that reserved the window is presented');
      if (phase === 'cancel') { w.cancelled = true; lost(); return { status: 'cancelled' }; }
      assert.equal(phase, w.journal === 'planned' ? 'apply' : 'resume');
      if (w.lose === 'before-journal') { w.lose = null; throw new Error('crash'); }
      w.journal = 'applying'; lost(); w.journal = 'completed';
      return { releaseSeq: 2 };
    },
  };
  return w;
}

test('one run publishes, a second run only returns the receipt', async () => {
  const w = world();
  assert.deepEqual(await runRelease(w.io), { releaseSeq: 2 });
  assert.deepEqual(w.calls, ['plan', 'prepare', 'reserve', 'status', 'apply']);
  assert.deepEqual(await runRelease(w.io), { releaseSeq: 2 });
  assert.equal(w.calls.length, 5);
});

for (const [name, lose, next] of [
  ['a lost reserve answer repeats the same approval', 'reserve', ['reserve', 'status', 'apply']],
  ['a crash before the local journal starts the same plan again', 'before-journal', ['status', 'apply']],
  ['a lost apply answer resumes', 'apply', ['status', 'resume']],
]) {
  test(name, async () => {
    const w = world();
    w.lose = lose;
    await assert.rejects(runRelease(w.io));
    w.calls.length = 0;
    w.time = 500;
    assert.deepEqual(await runRelease(w.io), { releaseSeq: 2 });
    assert.deepEqual(w.calls, next);
  });
}

test('an approval that could not be saved is never used', async () => {
  const w = world();
  w.failSave = (state) => Boolean(state.reserveApproval);
  await assert.rejects(runRelease(w.io), /disk/u);
  assert.equal(w.calls.includes('reserve'), false);
  await runRelease(w.io);
});

test('an expired approval does not reserve; the reservation is cancelled once', async () => {
  const w = world();
  w.lose = 'reserve';
  await assert.rejects(runRelease(w.io));
  w.time = 5000;
  await assert.rejects(runRelease(w.io), { code: 'conflict' });
  w.lose = 'cancel';
  await assert.rejects(cancelRelease(w.io), /lost/u);
  await cancelRelease(w.io);
  assert.equal(w.cancelled, true);
  await assert.rejects(runRelease(w.io), { code: 'conflict' });
});

test('a journal in reconciliation stops the runner', async () => {
  const w = world();
  w.journal = 'reconciliation-required';
  await assert.rejects(runRelease(w.io), { code: 'conflict' });
  assert.equal(w.calls.includes('apply') || w.calls.includes('resume'), false);
});
