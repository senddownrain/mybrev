import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createReadingSetsSave } from '../functions-catalog/reading-sets-save.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { projectSetToLegacy } from '../src/utils/massReadingSets.js';
import { buildSetsPayload, linkedProjectionUpdates } from '../src/utils/massReadingSetsEditor.js';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const diagnostic = { mark() {} };
const time = { seconds: 1, nanoseconds: 0 };
const request = (data, uid = 'editor') => ({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data }, auth: { uid } });
const mass = { id: 'mass', label: 'Св. Імша', sections: [
  { kind: 'reading', role: 'reading1', bible: 'Іс 1, 1', text: '<p>Сінтэтычнае чытанне.</p>',
    alternatives: [{ bible: 'Іс 1, 2', text: '<p>Варыянт.</p>' }] },
  { kind: 'psalm', role: 'psalm', chorus: 'Сінтэтычны рэфрэн.', verses: ['Страфа першая.'] },
  { kind: 'gospel', role: 'gospel', bible: 'Мк 1, 1', text: '<p>Сінтэтычнае Евангелле.</p>' },
] };
const vigil = { id: 'vigil', label: 'Вігілія', context: 'vigil', sections: [
  { kind: 'reading', role: 'reading1', bible: 'Быц 1, 1', text: '<p>Вігілія.</p>' },
  { kind: 'gospel', role: 'gospel', bible: 'Ян 1, 1', text: '<p>Евангелле вігіліі.</p>' },
] };
const massReadings = { schema: 1, flatSet: 'mass', sets: [mass, vigil] };

test('rejects malformed requests, client projections and invalid drafts before Firestore', async () => {
  const db = { collection: () => assert.fail('Unexpected Firestore access') };
  const save = createReadingSetsSave({ db, serverTimestamp: () => 'ts', authorize: ({ auth }) => {
    if (auth.uid !== 'editor') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
  } });
  await assert.rejects(save(request({ id: 'x', expectedUpdateTime: time, massReadings }, 'other'), diagnostic), { code: 'permission-denied' });
  for (const data of [
    { id: 'x', expectedUpdateTime: time, massReadings, policyVersion: 'unknown' },
    { id: 'x', expectedUpdateTime: time, massReadings, projections: [] },
    { id: 'x', expectedUpdateTime: time, massReadings, updatedAt: 'client' },
    { id: 'a/b', expectedUpdateTime: time, massReadings },
    { id: 'x', expectedUpdateTime: null, massReadings },
    { id: 'x', expectedUpdateTime: time, massReadings: [] },
  ]) await assert.rejects(save(request(data), diagnostic), { code: 'reading-sets-invalid' }, JSON.stringify(Object.keys(data)));
  await assert.rejects(save(request({ id: 'x', expectedUpdateTime: time, massReadings: { ...massReadings, sets: [{ ...mass, id: '' }] } }), diagnostic),
    { code: 'reading-sets-rejected' });
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('structured reading sets candidate on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId: 'demo-direct-writer' }, `reading-sets-${randomUUID()}`);
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await seedReleaseBarrier(db);
  await db.doc('admins/editor').set({ role: 'admin' });
  const save = createReadingSetsSave({ db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp });

  async function seed() {
    const id = `synthetic-${randomUUID()}`;
    const source = db.doc(`readings/${id}`);
    const links = { a: db.doc(`readings/${id}-a`), b: db.doc(`readings/${id}-b`), off: db.doc(`readings/${id}-off`) };
    const batch = db.batch();
    batch.set(source, { ...buildSetsPayload({ _date: '2026-12-24', _dayIds: ['synthetic-day'], title: 'Сінтэтычныя', createdAt: 'kept' }, massReadings) });
    batch.set(links.a, { ...projectSetToLegacy(vigil), _massReadingsRef: { doc: id, set: 'vigil', projected: true }, _date: '2026-12-24', _variant: 'vigil', title: 'Вігілія A' });
    batch.set(links.b, { ...projectSetToLegacy(mass), _massReadingsRef: { doc: id, set: 'mass', projected: true, cycle: 'B' }, _feast: 'synthetic-feast', psalm2: { verses: ['Стары псэўданім.'] } });
    batch.set(links.off, { _massReadingsRef: { doc: id, set: 'vigil', projected: false }, title: 'Не праецыруецца', reading1: { text: '<p>Свой тэкст.</p>' } });
    await batch.commit();
    const revision = async () => { const { seconds, nanoseconds } = (await source.get()).updateTime; return { seconds, nanoseconds }; };
    return { id, source, links, revision, refs: [source, ...Object.values(links)] };
  }
  async function unchanged(refs, run, error) {
    const before = await db.getAll(...refs);
    await assert.rejects(run, error);
    const after = await db.getAll(...refs);
    after.forEach((snapshot, index) => {
      assert.deepEqual(snapshot.data(), before[index].data());
      assert.ok(snapshot.updateTime.isEqual(before[index].updateTime));
    });
  }

  await t.test('structural edit: same payloads as the editor, atomically, selectors and unlinked docs kept', async () => {
    const { id, source, links, revision } = await seed();
    const before = Object.fromEntries((await db.getAll(source, links.a, links.b, links.off)).map((s) => [s.id, s.data()]));
    // Reorder sets, add a section to vigil, edit the Mass gospel, add a new set.
    const draft = { schema: 1, flatSet: 'mass', sets: [
      { ...vigil, sections: [...vigil.sections, { kind: 'psalm', role: 'psalm', chorus: 'Новы рэфрэн.', verses: ['Новая страфа.'] }] },
      { ...mass, sections: mass.sections.map((s) => s.kind === 'gospel' ? { ...s, text: '<p>Змененае Евангелле.</p>' } : s) },
      { id: 'day', label: 'Дзень', sections: [{ kind: 'reading', role: 'reading1', bible: 'Дз 1, 1', text: '<p>Новы набор.</p>' }] },
    ] };
    const result = await save(request({ id, expectedUpdateTime: await revision(), massReadings: draft }), diagnostic);
    assert.equal(result.projectedDocuments, 2);
    const expectedSource = buildSetsPayload(before[id], draft);
    const expectedLinks = linkedProjectionUpdates(draft, [{ id: links.a.id, ...before[links.a.id] }, { id: links.b.id, ...before[links.b.id] }]);
    const strip = ({ updatedAt, ...rest }) => { assert.ok(updatedAt); return rest; };
    assert.deepEqual(strip((await source.get()).data()), expectedSource);
    for (const update of expectedLinks) assert.deepEqual(strip((await db.doc(`readings/${update.id}`).get()).data()), update.data);
    assert.equal((await links.b.get()).get('psalm2'), undefined, 'leftover alias owned by the projection is removed as in the editor');
    assert.deepEqual((await links.off.get()).data(), before[links.off.id]);
    assert.equal((await source.get()).get('_date'), '2026-12-24');
    assert.deepEqual((await source.get()).get('_dayIds'), ['synthetic-day']);
  });

  await t.test('stale revision, policy-rejected nested text and a drifted linked projection write nothing', async () => {
    const { id, links, revision, refs } = await seed();
    const stale = await revision();
    stale.nanoseconds = (stale.nanoseconds + 1) % 1e9;
    await unchanged(refs, save(request({ id, expectedUpdateTime: stale, massReadings }), diagnostic), { code: 'content-edit-conflict' });
    // Markup the editor sanitizer cannot neutralize (here: oversized text) must reach the policy and stop the save.
    const unsafe = { ...massReadings, sets: [{ ...mass, sections: [{ ...mass.sections[0], text: `<p>${'а'.repeat(1_000_001)}</p>` }, ...mass.sections.slice(1)] }, vigil] };
    await unchanged(refs, save(request({ id, expectedUpdateTime: await revision(), massReadings: unsafe }), diagnostic), { code: 'content-policy-rejected' });
    await links.a.update({ reading1: { bible: 'Быц 1, 1', text: '<p>Ручная праўка.</p>' } });
    await unchanged(refs, save(request({ id, expectedUpdateTime: await revision(), massReadings }), diagnostic), { code: 'content-edit-conflict' });
  });

  await t.test('removing a set that a projected document follows is refused (links change separately)', async () => {
    const { id, revision, refs } = await seed();
    await unchanged(refs, save(request({ id, expectedUpdateTime: await revision(), massReadings: { schema: 1, flatSet: 'mass', sets: [mass] } }), diagnostic),
      { code: 'reading-set-link-orphaned' });
  });

  await t.test('a linked projection document and changed extra massReadings keys are refused', async () => {
    const { id, links, revision, refs } = await seed();
    const { seconds, nanoseconds } = (await links.a.get()).updateTime;
    await unchanged(refs, save(request({ id: links.a.id, expectedUpdateTime: { seconds, nanoseconds }, massReadings }), diagnostic), { code: 'reading-sets-invalid' });
    await unchanged(refs, save(request({ id, expectedUpdateTime: await revision(), massReadings: { ...massReadings, note: 'client' } }), diagnostic), { code: 'reading-sets-invalid' });
  });

  await t.test('two concurrent saves from one revision: exactly one commits', async () => {
    const { id, revision } = await seed();
    const expectedUpdateTime = await revision();
    const results = await Promise.allSettled(['<p>Першы.</p>', '<p>Другі.</p>'].map((text) => save(request({ id, expectedUpdateTime,
      massReadings: { ...massReadings, sets: [{ ...mass, sections: [{ ...mass.sections[0], text }, ...mass.sections.slice(1)] }, vigil] } }), diagnostic)));
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(results.find((item) => item.status === 'rejected').reason.code, 'content-edit-conflict');
  });

  await t.test('role is checked inside the transaction', async () => {
    const { id, revision, refs } = await seed();
    await db.doc('admins/revoked').set({ role: 'none' });
    await unchanged(refs, save(request({ id, expectedUpdateTime: await revision(), massReadings }, 'revoked'), diagnostic), { code: 'permission-denied' });
  });
});
