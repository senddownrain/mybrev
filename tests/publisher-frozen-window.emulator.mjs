/**
 * The whole catalog is read twice per publication: for the plan and once after direct writes are closed.
 * These cases interfere at every later point, where only targeted checks remain.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldValue } from '@google-cloud/firestore';
import { checkReleaseBarrier } from '../scripts/content/publisher/release-barrier.mjs';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { CLOSED_TEXT, openEditorialEmulator } from './helpers/editorial-release.mjs';

const refused = (error) => { assert.equal(error.code, 'reconciliation-required', error.message); return true; };
const days = Object.fromEntries([1, 2, 3].map((n) => [`days/window-${n}`, { _date: `0${n}.12`, _kind: 'fixed', _place: 'pinsk',
  _templates: ['common-pastors'], _defaultTemplate: 'common-pastors', laudesAnt1: '<p>Тэкст</p>' }]));

async function start(t, id = 'window-01') {
  const r = await openEditorialEmulator({ documents: days });
  t.after(() => r.close());
  await r.publish();
  const source = await r.source('prayers/p-existing');
  await r.submit(id, [catalogChange('prayers', 'p-existing', 'update', source, { title: 'Выпраўлена' })]);
  return { r, source, planned: await r.plan({ release: id }) };
}
const journal = (r, planned) => r.db.doc('contentReleaseJournal/' + planned.sealed.approvedSha);

test('a client edit between the plan and the freeze is found before anything is written', { concurrency: true }, async (t) => {
  const { r, source, planned } = await start(t);
  const { revision } = await r.source('contentReleaseControl/writers');
  await r.db.doc('days/window-1').update({ laudesAnt1: '<p>Іншая праўка</p>' });
  assert.equal((await r.source('contentReleaseControl/writers')).revision, revision, 'a direct edit leaves no trace in the revision');
  await assert.rejects(planned.reserve(), refused);
  await assert.rejects(planned.apply(), refused, 'an unproven window never starts');
  assert.deepEqual(await r.source('prayers/p-existing'), source);
});

test('a reservation interrupted before its comparison is compared in full by the next step', { concurrency: true }, async (t) => {
  const { r, source, planned } = await start(t);
  await planned.reserve();
  await journal(r, planned).update({ verified: FieldValue.delete() });
  await r.db.doc('days/window-1').update({ laudesAnt1: '<p>Іншая праўка</p>' });
  await assert.rejects(planned.apply(), refused);
  assert.deepEqual(await r.source('prayers/p-existing'), source);
});

test('a trusted writer is refused while the window is open', { concurrency: true }, async (t) => {
  const { r, planned } = await start(t);
  await planned.reserve();
  await assert.rejects(r.db.runTransaction((tx) => checkReleaseBarrier(tx, r.db)), { code: 'conflict' });
  await planned.apply();
  await r.db.runTransaction((tx) => checkReleaseBarrier(tx, r.db));
});

for (const [name, spoil] of Object.entries({
  'a newly closed prayer': (db) => db.doc('protectedPrayers/p-late').set({ title: 'Закрытая', tags: [] }),
  'access revision': (db) => db.doc('priestContentControl/state').update({ version: FieldValue.increment(1) }),
  'tag revision': (db) => db.doc('priestContentControl/publicPrayerTags').update({ revision: FieldValue.increment(1) }),
  'legacy manifest': (db) => db.doc('contentManifest/days').update({ version: FieldValue.increment(1) }),
  'a published document of this release': (db) => db.doc('prayers/p-existing').update({ title: 'Чужая праўка' }),
  'the barrier': (db) => db.doc('contentReleaseControl/writers').update({ revision: FieldValue.increment(1) }),
})) {
  test(`${name}, changed around every rule after the manifest, stops the activation`, { concurrency: true }, async (t) => {
    const { r, planned } = await start(t);
    const files = r.files();
    await planned.reserve();
    const steps = [];
    await assert.rejects(planned.apply({ beforeCommit: async (step) => { steps.push(step); if (step === 'manifest') await spoil(r.db); } }));
    assert.deepEqual(steps, ['op-0', 'manifest']);
    assert.equal(r.activated(), false);
    assert.deepEqual(r.files(), files);
  });
}

test('an unrelated document changed around every rule never reaches readers and stops the next plan', { concurrency: true }, async (t) => {
  const { r, planned } = await start(t);
  await planned.reserve();
  await planned.apply({ beforeCommit: async (step) => { if (step === 'op-0') await r.db.doc('days/window-1').update({ laudesAnt1: '<p>Абыход</p>' }); } });
  assert.equal(r.rows('prayers')['p-existing'].title, 'Выпраўлена');
  assert.equal(JSON.stringify(r.files()).includes('Абыход'), false, 'only the approved bytes are public');
  assert.equal(JSON.stringify(r.files()).includes(CLOSED_TEXT), false);
  await assert.rejects(r.plan(), { code: 'conflict' });
});

test('one urgent correction is published alone while other edits keep waiting, then they go out as one batch', { concurrency: true }, async (t) => {
  const { r, planned } = await start(t, 'urgent-01');
  const waiting = await Promise.all([1, 2, 3].map(async (n) => {
    const source = await r.source(`days/window-${n}`);
    return documentChange('days', `window-${n}`, source, { ...source, laudesAnt1: `<p>Пакет ${n}</p>` });
  }));
  const pending = (change) => r.db.doc(`editorialChanges/days~${change.documentId}`);
  await Promise.all(waiting.map((change) => pending(change).set({ ...change, releaseId: null })));

  await planned.reserve();
  assert.equal((await planned.apply()).release.releaseSeq, 2);
  assert.equal(r.rows('prayers')['p-existing'].title, 'Выпраўлена');
  for (const change of waiting) {
    assert.equal((await pending(change).get()).data().releaseId, null);
    assert.equal(r.rows('days')[change.documentId].laudesAnt1, '<p>Тэкст</p>');
  }

  await r.submit('batch-01', waiting);
  assert.equal((await r.publish('batch-01')).receipt.release.releaseSeq, 3);
  for (const [index, change] of waiting.entries()) {
    assert.equal(r.rows('days')[change.documentId].laudesAnt1, `<p>Пакет ${index + 1}</p>`);
    assert.equal((await pending(change).get()).exists, false);
  }
});
