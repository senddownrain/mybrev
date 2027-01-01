/** An interrupted publication: lost answers, an expired reservation and the narrow way to cancel it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { openEditorialEmulator } from './helpers/editorial-release.mjs';

const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
const LATER = '2026-01-01T01:00:00.000Z';
const barrier = (r) => r.source('contentReleaseControl/writers');

async function start(t) {
  const time = { now: Date.parse('2026-01-01T00:00:00.000Z') };
  const r = await openEditorialEmulator({ clock: () => time.now });
  t.after(() => r.close());
  await r.publish();
  const source = await r.source('prayers/p-existing');
  await r.submit('recover-1', [catalogChange('prayers', 'p-existing', 'update', source, { title: 'Выпраўлена' })]);
  const planned = await r.plan({ release: 'recover-1' }, { reserveUntil: LATER });
  return { r, planned, source, expire: () => { time.now = Date.parse(LATER); } };
}

test('a repeated reserve keeps one window; an expired reservation is cancelled and the same edits are published', { concurrency: true }, async (t) => {
  const { r, planned, source, expire } = await start(t);
  const open = await barrier(r);
  await planned.reserve();
  await planned.reserve();
  const reserved = await barrier(r);
  assert.equal(reserved.fence, open.fence + 1);
  await assert.rejects(planned.cancel(), code('conflict'), 'a valid reservation is not cancelled');
  expire();
  await assert.rejects(planned.apply(), code('conflict'), 'an expired approval never writes');
  assert.deepEqual(await r.source('prayers/p-existing'), source);
  await planned.cancel();
  const cancelled = await barrier(r);
  assert.deepEqual([cancelled.owner, cancelled.directWritesFrozen, cancelled.fence, cancelled.revision], [null, false, open.fence + 2, open.revision]);
  await planned.cancel();
  assert.equal((await barrier(r)).fence, cancelled.fence, 'a repeated cancel changes nothing');
  assert.equal((await r.source('editorialReleases/recover-1')).status, 'submitted');
  assert.equal((await r.publish('recover-1')).receipt.release.releaseSeq, 2);
  assert.equal((await r.source('prayers/p-existing')).title, 'Выпраўлена');
});

test('an executor that wakes up after the cancellation cannot write', { concurrency: true }, async (t) => {
  const { r, planned, source, expire } = await start(t);
  await planned.reserve();
  const running = planned.apply({ beforeEffect: async (step) => {
    if (step !== 'op-0') return;
    expire();
    await planned.cancel();
  } });
  await assert.rejects(running);
  assert.deepEqual(await r.source('prayers/p-existing'), source);
  assert.equal((await barrier(r)).owner, null);
});

test('a release with its first write finishes under a fresh resume approval and is never cancelled', { concurrency: true }, async (t) => {
  const { r, planned, expire } = await start(t);
  await planned.reserve();
  await assert.rejects(planned.apply({ beforeCommit: async (step) => { if (step === 'op-0') throw new Error('The answer was lost'); } }));
  assert.equal((await r.source('prayers/p-existing')).title, 'Выпраўлена');
  expire();
  await assert.rejects(planned.cancel(), code('reconciliation-required'));
  const receipt = await planned.apply({ resume: true });
  assert.equal(receipt.release.releaseSeq, 2);
  assert.equal((await barrier(r)).owner, null);
});

test('a runner that disappears at any step is continued by another one from the stored journal', { concurrency: true }, async (t) => {
  for (const lostAt of ['op-0', 'manifest', 'head', 'receipt']) {
    for (const effect of [false, true]) {
      const { r, planned, expire } = await start(t);
      let stored = planned.journal();
      await planned.reserve();
      await assert.rejects(planned.apply({
        // The cloud worker stores the journal here, before every effect.
        persist: async () => {
          stored = planned.journal();
          const { pendingStep } = planned.status();
          if (!effect && pendingStep === lostAt) throw new Error('The runner disappeared before the effect');
        },
        beforeCommit: async (step) => { if (effect && step === lostAt) throw new Error('The runner disappeared after the effect'); },
      }), undefined, `${lostAt} ${effect}`);
      assert.notEqual(planned.restart(stored), 'planned', 'the new runner must know that the release has started');
      if (effect || lostAt !== 'op-0') expire();
      const receipt = await planned.apply({ resume: true });
      assert.equal(receipt.release.releaseSeq, 2, `${lostAt} ${effect}`);
      assert.equal((await r.source('prayers/p-existing')).title, 'Выпраўлена');
      assert.equal((await barrier(r)).owner, null);
    }
  }
});

test('an empty field that the editor removed disappears, so the readback passes', { concurrency: true }, async (t) => {
  const { r, planned, expire } = await start(t);
  await planned.reserve();
  expire();
  await planned.cancel();
  const id = 'r-empty';
  const row = { _date: '20.11', title: 'Чытанне', _periodWeekNumber: null, _dayOfWeek: null, gospel: { kind: 'gospel', bible: 'Мц 1', text: '<p>Тэкст</p>' } };
  await r.submit('null-create', [documentChange('readings', id, null, row)]);
  await r.publish('null-create');
  const before = await r.source('readings/' + id);
  const { _periodWeekNumber, _dayOfWeek, ...after } = before;
  assert.deepEqual([_periodWeekNumber, _dayOfWeek], [null, null]);
  await r.submit('null-fields', [documentChange('readings', id, before, { ...after, title: 'Праверка' })]);
  assert.equal((await r.publish('null-fields')).receipt.release.releaseSeq, 3);
  const stored = await r.source('readings/' + id);
  assert.deepEqual(['_periodWeekNumber' in stored, '_dayOfWeek' in stored, stored.title], [false, false, 'Праверка']);
});

test('a first write that cannot be finished returns to its preimage and the same edits are published', { concurrency: true }, async (t) => {
  const { r, planned, source } = await start(t);
  const open = await barrier(r);
  await planned.reserve();
  await assert.rejects(planned.undo(), code('reconciliation-required'), 'nothing was written: that is a cancellation');
  await assert.rejects(planned.apply({ beforeCommit: async (step) => { if (step === 'op-0') throw new Error('The answer was lost'); } }));
  assert.equal((await r.source('prayers/p-existing')).title, 'Выпраўлена');
  await planned.undo();
  assert.deepEqual(await r.source('prayers/p-existing'), source);
  const after = await barrier(r);
  assert.deepEqual([after.owner, after.directWritesFrozen, after.revision > open.revision, after.fence > open.fence], [null, false, true, true]);
  await planned.undo();
  assert.deepEqual(await barrier(r), after, 'a repeated undo changes nothing');
  await assert.rejects(planned.apply({ resume: true }), 'the old executor cannot continue');
  assert.equal((await r.publish('recover-1')).receipt.release.releaseSeq, 2);
  assert.equal((await r.source('prayers/p-existing')).title, 'Выпраўлена');
});

test('an undo refuses a document touched by somebody else and a release that went further', { concurrency: true }, async (t) => {
  const one = await start(t);
  const stop = (at) => ({ beforeCommit: async (step) => { if (step === at) throw new Error('The answer was lost'); } });
  await one.planned.reserve();
  await assert.rejects(one.planned.apply(stop('op-0')));
  await one.r.db.doc('prayers/p-existing').update({ title: 'Чужая' });
  await assert.rejects(one.planned.undo(), code('reconciliation-required'));
  assert.equal((await one.r.source('prayers/p-existing')).title, 'Чужая');
  const two = await start(t);
  await two.planned.reserve();
  await assert.rejects(two.planned.apply(stop('manifest')));
  await assert.rejects(two.planned.undo(), code('reconciliation-required'));
  assert.notEqual((await barrier(two.r)).owner, null, 'the window stays closed');
});
