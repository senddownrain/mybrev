import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase/app';
import * as fs from 'firebase/firestore';
import { deleteApp as deleteAdmin, initializeApp as initAdmin } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createDraftActions } from '../src/utils/prayerDraftActions.mjs';
import { createPrayerContentWriter } from '../src/utils/prayerContentWriter.mjs';
import { RELEASE_BARRIER_PATH } from '../scripts/lib/release-barrier.mjs';
import { FROZEN_BARRIER, OPEN_BARRIER, seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const candidate = process.env.G4_C6_CANDIDATE === '1';

test('C6 candidate closes editor and legacy catalog writes only during the release window', { skip: !candidate }, async (t) => {
  assert.match(emulator ?? '', /^(127\.0\.0\.1|localhost):[0-9]+$/u);
  const projectId = process.env.GCLOUD_PROJECT;
  assert.match(projectId ?? '', /^demo-[a-z0-9-]+$/u);
  fs.setLogLevel('silent');
  const [host, port] = emulator.split(':');
  const admin = initAdmin({ projectId }, 'g4-c6-seed');
  const editorApp = initializeApp({ projectId, apiKey: 'synthetic' }, 'g4-c6-editor');
  const readerApp = initializeApp({ projectId, apiKey: 'synthetic' }, 'g4-c6-reader');
  t.after(() => Promise.all([deleteAdmin(admin), deleteApp(editorApp), deleteApp(readerApp)]));
  const seed = getFirestore(admin);
  const editor = fs.getFirestore(editorApp);
  const reader = fs.getFirestore(readerApp);
  const uid = 'g4-editor';
  fs.connectFirestoreEmulator(editor, host, Number(port), { mockUserToken: { sub: uid, user_id: uid } });
  fs.connectFirestoreEmulator(reader, host, Number(port));

  const barrier = seed.doc(RELEASE_BARRIER_PATH);
  const control = seed.doc('priestContentControl/state');
  await barrier.delete();
  await seed.doc('admins/' + uid).set({ role: 'admin' });
  await control.set({ version: 0, lockUid: '', updatedAt: new Date() });
  const clientDoc = (path) => fs.doc(editor, path);
  const denied = (operation) => assert.rejects(operation, { code: 'permission-denied' });
  const writer = createPrayerContentWriter({ db: editor, fs, attempts: 1 });
  const drafts = createDraftActions({ db: editor, fs, writer, actorUid: uid });
  const draft = { title: 'Сінтэтычны чарнавік', text: 'Тэкст малітвы.', tags: ['Літанія'], source: 'Бог добры' };
  const offices = ['days', 'liturgicalProperTexts', 'invitatoriums', 'completoriums'].map((name) => name + '/g4-example');
  const saveOffice = (value) => {
    const batch = fs.writeBatch(editor);
    for (const path of offices) batch.set(clientDoc(path), { title: value }, { merge: true });
    return batch.commit();
  };
  const readings = ['readings/g4-flat', 'readings/g4-set', 'readings/g4-projection'];
  const saveReading = (path, title) => fs.setDoc(clientDoc(path), { title });
  const override = clientDoc('liturgicalYearOverrides/g4-override');
  const addPrayer = (id) => writer.mutate((content) => {
    content.prayers.push({ id, title: 'Сінтэтычная малітва ' + id, text: 'Тэкст.', priestOnly: false });
  });

  await saveOffice('missing');
  for (const path of readings) await saveReading(path, 'missing');
  await fs.setDoc(override, { enabled: true });
  await addPrayer('g4-legacy');
  await drafts.createDraft('g4-draft', draft);
  await seedReleaseBarrier(seed, OPEN_BARRIER);
  await saveOffice('open');
  await saveReading(readings[0], 'open');
  await fs.updateDoc(override, { enabled: false });

  await seedReleaseBarrier(seed, FROZEN_BARRIER);
  await denied(saveOffice('frozen'));
  for (const path of readings) await denied(saveReading(path, 'frozen'));
  await denied(fs.setDoc(clientDoc('liturgicalYearOverrides/g4-new'), { enabled: true }));
  await denied(fs.updateDoc(override, { enabled: true }));
  await denied(fs.deleteDoc(override));
  await denied(addPrayer('g4-blocked'));
  await denied(drafts.publishDraft('g4-draft', { expectedVersion: 1 }));
  await denied(fs.setDoc(clientDoc(RELEASE_BARRIER_PATH), OPEN_BARRIER));
  await denied(fs.deleteDoc(clientDoc(RELEASE_BARRIER_PATH)));
  assert.equal((await control.get()).get('version'), 1);
  assert.equal((await drafts.getDraft('g4-draft')).status, 'draft');
  assert.equal((await drafts.listAudit('g4-draft')).length, 1);
  assert.equal((await seed.doc('prayers/g4-blocked').get()).exists, false);
  await drafts.saveDraft('g4-draft', { text: 'Папраўлены чарнавік.' }, { expectedVersion: 1 });
  for (const path of [...offices, ...readings, override.path, 'prayers/g4-legacy']) {
    assert.ok((await fs.getDocFromServer(fs.doc(reader, path))).exists(), path);
  }
  assert.equal((await fs.getDocFromServer(fs.doc(reader, offices[0]))).get('title'), 'open');

  await seedReleaseBarrier(seed, { ...OPEN_BARRIER, fence: 2 });
  await saveOffice('resumed');
  for (const path of readings) await saveReading(path, 'resumed');
  await fs.deleteDoc(override);
  const published = await drafts.publishDraft('g4-draft', { expectedVersion: 2 });
  assert.equal((await control.get()).get('version'), 2);
  assert.equal((await drafts.getDraft('g4-draft')).status, 'published');
  assert.ok((await fs.getDocFromServer(fs.doc(reader, 'prayers/' + published.id))).exists());
  assert.equal((await barrier.get()).get('revision'), 0, 'legacy client writes are sealed by Rules during freeze');
});
