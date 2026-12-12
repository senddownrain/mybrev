// Ordo importers against the Firestore Emulator: content, revision and barrier commit together (C2.3).
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { commitImport } from '../scripts/lib/trusted-admin-write.mjs';
import { COLLECTIONS, main as importCalendar } from '../scripts/ordo/import-calendar.mjs';
import { main as importFeasts } from '../scripts/ordo/import-feasts.mjs';
import { main as materializeTransfers } from '../scripts/ordo/materialize-transfer-overrides.mjs';
import { barrierRevision, FROZEN_BARRIER, seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

test('Ordo importers on the emulator', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async (t) => {
  let app; let db; let dir;
  const meta = () => db.doc('liturgicalCalendarMeta/current');
  before(() => { app = initializeApp({ projectId: process.env.GCLOUD_PROJECT }, 'ordo-import-test'); db = getFirestore(app); });
  after(async () => { await deleteApp(app); });
  beforeEach(async () => {
    if (dir) rmSync(dir, { recursive: true, force: true });
    dir = mkdtempSync(path.join(tmpdir(), 'ordo-import-'));
    for (const name of [...Object.values(COLLECTIONS), 'liturgicalTemplates', 'liturgicalProperTexts']) await db.recursiveDelete(db.collection(name));
    await seedReleaseBarrier(db);
  });
  after(() => rmSync(dir, { recursive: true, force: true }));
  const files = () => ['--output', path.join(dir, 'plan.json'), '--backup-dir', path.join(dir, 'backup')];
  const calendar = () => importCalendar(['--apply', '--service-account', '/nonexistent', ...files()]);
  const transfers = () => materializeTransfers(['--live', '--apply', '--from', '2027', '--to', '2030', '--no-doc', '--service-account', '/nonexistent', ...files()]);

  await t.test('calendar: a full import is one commit and keeps the other revisions', async () => {
    await meta().set({ revision: 1, templatesRevision: 4, properTextsRevision: 6 });
    const report = await calendar();
    const total = (await Promise.all(['celebrations', 'dioceseOverrides', 'notes', 'yearOverrides'].map((key) => db.collection(COLLECTIONS[key]).count().get())))
      .reduce((sum, item) => sum + item.data().count, 0);
    assert.equal(total, Object.values(report.summary).reduce((sum, item) => sum + item.create, 0));
    assert.ok(total > 1000, `${total} documents`);
    const data = (await meta().get()).data();
    assert.deepEqual([data.templatesRevision, data.properTextsRevision, data.revision], [4, 6, report.meta.target.revision]);
    assert.equal(await barrierRevision(db), 1);
  });

  await t.test('a frozen barrier leaves neither content nor the revision behind', async () => {
    await meta().set({ revision: 1 });
    await seedReleaseBarrier(db, FROZEN_BARRIER);
    await assert.rejects(calendar(), { code: 'release-writes-frozen' });
    await assert.rejects(transfers(), { code: 'release-writes-frozen' });
    await assert.rejects(importFeasts(['--apply', '--only', 'templates', '--ids', 'apostles', '--service-account', '/nonexistent', ...files()],
      { recordRoot: dir }), /release-writes-frozen/u);
    assert.equal((await db.collection(COLLECTIONS.celebrations).get()).size, 0);
    assert.equal((await db.collection('liturgicalTemplates').get()).size, 0);
    assert.equal((await meta().get()).get('revision'), 1);
  });

  await t.test('templates and transfers write once; a second run changes nothing', async () => {
    await meta().set({ templatesRevision: 4 });
    await importFeasts(['--apply', '--only', 'templates', '--ids', 'apostles', '--service-account', '/nonexistent', ...files()], { recordRoot: dir });
    assert.ok((await db.doc('liturgicalTemplates/apostles').get()).exists);
    assert.equal((await meta().get()).get('templatesRevision'), 5);
    assert.equal(await barrierRevision(db), 1);
    const first = await transfers();
    assert.ok(first.summary.create > 0);
    assert.equal(await barrierRevision(db), 2);
    const second = await transfers();
    assert.deepEqual([second.summary.create, second.summary.update], [0, 0]);
    assert.equal(await barrierRevision(db), 2);
  });

  await t.test('a document changed, removed or created since planning aborts the whole commit', async () => {
    const [a, b, c] = ['a', 'b', 'c'].map((id) => db.doc(`liturgicalCelebrations/${id}`));
    await a.set({ title: 'а' }); await b.set({ title: 'б' });
    const [first, second] = await Promise.all([a.get(), b.get()]);
    const write = (ref, updateTime) => ({ ref, updateTime, op: 'set', data: { title: 'новы' } });
    const changed = { code: 'trusted-import-source-changed' };
    await b.update({ title: 'праўка рэдактара' });
    await assert.rejects(commitImport(db, [write(a, first.updateTime), write(b, second.updateTime)]), changed);
    await b.delete();
    await assert.rejects(commitImport(db, [write(a, first.updateTime), write(b, second.updateTime)]), changed);
    await c.set({ title: 'створаны пазней' });
    await assert.rejects(commitImport(db, [write(a, first.updateTime), write(c, null)]), changed);
    await assert.rejects(commitImport(db, [{ ...write(a, first.updateTime), data: { title: 'я'.repeat(5_000_000) } }]), { code: 'trusted-import-too-large' });
    assert.equal((await a.get()).get('title'), 'а');
    assert.equal(await barrierRevision(db), 0);
  });
  assert.equal(existsSync('/nonexistent'), false);
});
