import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { deleteApp as deleteClient, initializeApp as initializeClient } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDocFromServer, getFirestore as clientFirestore, updateDoc } from 'firebase/firestore';
import { createReadingSetTextPatch } from '../functions-catalog/reading-set-text-patch.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { projectSetToLegacy } from '../src/utils/massReadingSets.js';
import { rejectedPublisherField } from './fixtures/trusted-publisher-content.mjs';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const diagnostic = { mark() {} };
const newText = '<p>Зменены сінтэтычны тэкст.</p>\n\n';
const validRequest = { action: 'save', id: 'candidate', expectedUpdateTime: { seconds: 123, nanoseconds: 0 },
  policyVersion: POLICY_VERSION, setId: 'mass', sectionIndex: 0, text: newText };
const request = (data, uid = 'editor') => ({ data, auth: { uid } });

test('rejects unauthorized calls, client projections and unknown policy before accessing Firestore', async () => {
  const db = { collection: () => assert.fail('Unexpected Firestore access') };
  const patch = createReadingSetTextPatch({ db, authorize: ({ auth }) => {
    if (auth.uid !== 'editor') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
  } });
  await assert.rejects(patch(request(validRequest, 'other'), diagnostic), { code: 'permission-denied' });
  await assert.rejects(patch(request({ ...validRequest, projected: {} }), diagnostic), { code: 'reading-set-request-invalid' });
  await assert.rejects(patch(request({ ...validRequest, policyVersion: 'unknown' }), diagnostic), { code: 'reading-set-request-invalid' });
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('reading set candidate on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId: 'demo-direct-writer' }, 'reading-set-candidate');
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await seedReleaseBarrier(db);
  await db.doc('admins/editor').set({ role: 'admin' });
  const patch = createReadingSetTextPatch({ db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp });

  async function seed() {
    const id = `synthetic-${randomUUID()}`;
    const source = db.doc(`readings/${id}`);
    const a = db.doc(`readings/${id}-a`);
    const b = db.doc(`readings/${id}-b`);
    const unprojected = db.doc(`readings/${id}-unprojected`);
    const set = { id: 'mass', label: 'Сінтэтычная назва', sections: [
      { kind: 'reading', role: 'reading1', text: '<p>Чытанне.</p>',
        alternatives: [{ bible: '1:2', text: '<p>Варыянт.</p>' }], conclusion: 'Захаваць' },
      { kind: 'psalm', role: 'psalm', chorus: 'Рэфрэн.', verses: ['Страфа.'] },
      { kind: 'acclamation', role: 'alleluia', verse: 'Верш.' },
    ] };
    const projection = projectSetToLegacy(set);
    const batch = db.batch();
    batch.set(source, { ...projection, massReadings: { schema: 1, flatSet: set.id, sets: [set] },
      _dayId: 'synthetic-day', sectionsFound: ['reading1', 'psalm', 'alleluia'] });
    for (const [ref, cycle] of [[a, 'A'], [b, 'B']]) {
      batch.set(ref, { ...projection, _massReadingsRef: { doc: id, set: set.id, projected: true, cycle },
        title: `Сінтэтычная назва ${cycle}`, _variant: 'synthetic', psalm2: { verses: ['Іншая страфа.'] } });
    }
    batch.set(unprojected, { _massReadingsRef: { doc: id, set: set.id, projected: false }, title: 'Пакінуць' });
    await batch.commit();
    const invoke = async (overrides = {}, uid) => {
      const { seconds, nanoseconds } = (await source.get()).updateTime;
      return patch(request({ ...validRequest, id, expectedUpdateTime: { seconds, nanoseconds }, ...overrides }, uid), diagnostic);
    };
    return { source, a, b, unprojected, invoke };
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

  await t.test('preserves bytes and updates the source and linked projections together', async () => {
    const { source, a, b, unprojected, invoke } = await seed();
    const before = await db.getAll(source, a, b, unprojected);
    assert.deepEqual(await invoke({ alternativeIndex: 0 }), { projectedDocuments: 2 });
    const [main, linkedA, linkedB, untouched] = await db.getAll(source, a, b, unprojected);
    assert.equal(main.get('massReadings').sets[0].sections[0].alternatives[0].text, newText);
    assert.equal(main.get('massReadings').sets[0].sections[0].conclusion, 'Захаваць');
    for (const [snapshot, index] of [[main, 0], [linkedA, 1], [linkedB, 2]]) {
      const expected = before[index].data();
      expected.reading1.alternatives[0].text = newText.trim();
      const { updatedAt, ...fields } = snapshot.data();
      if (snapshot.id === source.id) expected.massReadings.sets[0].sections[0].alternatives[0].text = newText;
      assert.deepEqual(fields, expected);
      assert.ok(updatedAt.isEqual(main.get('updatedAt')));
    }
    assert.ok(untouched.updateTime.isEqual(before[3].updateTime));
  });

  await t.test('rejects invalid nested markup without writing', async () => {
    const { source, a, b, invoke } = await seed();
    await unchanged([source, a, b], () => invoke({ alternativeIndex: 0, text: rejectedPublisherField }),
      (error) => error.code === 'content-policy-rejected'
        && error.diagnostics[0].path === 'massReadings.sets[0].sections[0].alternatives[0].text');
  });

  await t.test('rejects stale exact updateTime and checks the administrator again in the transaction', async () => {
    const { source, a, b, invoke } = await seed();
    const { seconds, nanoseconds } = (await source.get()).updateTime;
    await unchanged([source, a, b], () => invoke({ expectedUpdateTime: { seconds, nanoseconds: nanoseconds + 1 } }),
      { code: 'content-edit-conflict' });
    await unchanged([source, a, b], () => invoke({}, 'other'), { code: 'permission-denied' });
  });

  await t.test('refuses the whole transaction if one projection is stale or retains an invalid legacy alias', async () => {
    const stale = await seed();
    await stale.b.update({ 'reading1.text': '<p>Тэкст з іншай рэдакцыі.</p>' });
    await unchanged([stale.source, stale.a, stale.b], () => stale.invoke(), { code: 'content-edit-conflict' });
    const unsafe = await seed();
    await unsafe.b.update({ 'psalm2.text': rejectedPublisherField });
    await unchanged([unsafe.source, unsafe.a, unsafe.b], () => unsafe.invoke(),
      (error) => error.code === 'content-policy-rejected' && error.diagnostics[0].path === 'psalm2.text');
  });

  await t.test('existing Rules allow public reads and deny direct anonymous writes', async () => {
    const { source } = await seed();
    const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
    const client = initializeClient({ projectId: 'demo-direct-writer', apiKey: 'demo-key' }, 'reading-set-client');
    try {
      const firestore = clientFirestore(client);
      connectFirestoreEmulator(firestore, host, Number(port));
      const ref = doc(firestore, source.path);
      assert.equal((await getDocFromServer(ref)).get('_dayId'), 'synthetic-day');
      await assert.rejects(updateDoc(ref, { title: 'Сінтэтычная назва' }), { code: 'permission-denied' });
    } finally {
      await deleteClient(client);
    }
  });
});
