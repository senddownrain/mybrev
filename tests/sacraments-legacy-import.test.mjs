import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { readback, runLegacy } from '../scripts/import-sacraments.mjs';
import { CATALOG_ROLLOUT } from '../scripts/lib/access-sets-v2-storage-plan.mjs';
import { RELEASE_BARRIER_PATH } from '../scripts/lib/release-barrier.mjs';
import { digest, prepareSacraments, publicInput } from '../scripts/lib/sacraments-import-plan.mjs';
import { sourceForSave } from '../src/utils/prayerSource.mjs';
import { CONTENT_CONTROL } from '../src/utils/prayerStoragePlan.mjs';
import { FROZEN_BARRIER, OPEN_BARRIER, seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;

test('Sacraments legacy import previews, commits and verifies the reviewed scope in the emulator', { skip: !emulator }, async (t) => {
  assert.match(emulator, /^(127\.0\.0\.1|localhost):[0-9]+$/u);
  const app = initializeApp({ projectId: 'demo-g4-sacraments' }, 'g4-sacraments');
  const db = getFirestore(app);
  const previous = process.env.CONTENT_RELEASE_BARRIER_REQUIRED;
  process.env.CONTENT_RELEASE_BARRIER_REQUIRED = '1';
  t.after(async () => {
    if (previous === undefined) delete process.env.CONTENT_RELEASE_BARRIER_REQUIRED;
    else process.env.CONTENT_RELEASE_BARRIER_REQUIRED = previous;
    await deleteApp(app);
  });

  const uid = 'synthetic-operator';
  const control = db.doc(CONTENT_CONTROL);
  const barrier = db.doc(RELEASE_BARRIER_PATH);
  await Promise.all([
    db.doc('admins/' + uid).set({ role: 'admin' }),
    db.doc(CATALOG_ROLLOUT).set({ mode: 'legacy' }),
    control.set({ version: 7, lockUid: '' }),
    barrier.delete(),
  ]);
  const sourceId = 'ojcha-nash-2022';
  const source = sourceForSave('Ойча наш (Мінск, 2022)');
  const entries = new Map(Array.from({ length: 24 }, (_, i) => {
    const id = 'g4-sacrament-' + i;
    return [id, { id, patch: { title: 'Сінтэтычная малітва ' + i, text: 'Сінтэтычны тэкст ' + i,
      sourceId, source, sourceManual: false, textFormat: 'mybrev-markdown', textFormatVersion: 1, tags: [] } }];
  }));
  const keys = [...entries.keys()];
  const tree = Array.from({ length: 8 }, (_, i) => ({
    id: 'g4-sacraments-category-' + i,
    entryKeys: keys.slice(i * 3, i * 3 + 3),
    patch: { name: 'Сінтэтычная катэгорыя ' + i, parentId: i ? 'g4-sacraments-category-0' : null,
      order: i, tags: [], comment: { title: 'Каментар', content: 'Сінтэтычны каментар.', sourceId } },
  }));
  const bundle = { entries, tree, digest: digest({ entries: Object.fromEntries(entries), tree }) };
  const approved = prepareSacraments(bundle, publicInput(new Map())).summary;
  const preview = await runLegacy(db, uid, bundle, approved);
  assert.equal(preview.writes, 32);
  assert.equal(preview.version, 7);
  assert.equal(preview.committedVersion, null);
  const apply = () => runLegacy(db, uid, bundle, approved, preview);
  await assert.rejects(apply(), { code: 'release-barrier-invalid' });
  await seedReleaseBarrier(db, { ...FROZEN_BARRIER, revision: 12 });
  await assert.rejects(apply(), { code: 'release-writes-frozen' });
  assert.equal((await control.get()).get('version'), 7);
  assert.equal((await barrier.get()).get('revision'), 12);
  assert.equal((await db.collection('prayers').get()).size, 0);
  assert.equal((await db.collection('prayerCategories').get()).size, 0);

  await seedReleaseBarrier(db, { ...OPEN_BARRIER, revision: 12, fence: 2 });
  const saved = await apply();
  assert.equal(saved.committedVersion, 8);
  assert.equal(saved.planDigest, preview.planDigest);
  const written = await db.getAll(control, barrier, ...keys.map((id) => db.doc('prayers/' + id)),
    ...tree.map(({ id }) => db.doc('prayerCategories/' + id)));
  assert.equal(written[0].get('lockUid'), '');
  assert.deepEqual(written[1].data(), { ...OPEN_BARRIER, revision: 13, fence: 2 });
  for (const doc of written) assert.ok(written[0].updateTime.isEqual(doc.updateTime), doc.ref.path);
  const verified = await readback(db, bundle, { ...saved, mode: 'legacy' });
  assert.equal(verified.verified, true);
  assert.equal(verified.counts.noOp, 24);
  await assert.rejects(apply(), /Actual release scope differs/u);
  assert.equal((await barrier.get()).get('revision'), 13);
});
