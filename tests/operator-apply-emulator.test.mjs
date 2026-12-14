// Real apply path of four operator scripts against the Firestore Emulator (C2.3).
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after, before, beforeEach } from 'node:test';
import { createHash } from 'node:crypto';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';
import { applyPlan as applyPrayers, buildPrayerAutofixPlan } from '../scripts/autofix-prayer-markdown.mjs';
import { applyPlan as applyStructures } from '../scripts/cleanup-reading-structures.mjs';
import { canonicalJson } from '../scripts/content/lib/app-content.mjs';
import { proseReadingPatch } from '../scripts/lib/reading-structural-cleanup.mjs';
import { openOperatorFirestore } from '../scripts/lib/trusted-admin-write.mjs';
import { applyPlan as applyReadingSets } from '../scripts/liturgy/migrate-readings-sets.mjs';
import { applyRepairs } from '../scripts/liturgy/repair-temporal-days.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { barrierRevision, FROZEN_BARRIER, seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const emulator = process.env.FIRESTORE_EMULATOR_HOST;
const NO_KEY = '/nonexistent/key.json'; // The emulator path must never read a credential.
const stamp = new Timestamp(1_700_000_000, 0);

test('an emulator host outside this machine or a real project id is refused before connecting', async () => {
  const saved = { ...process.env };
  try {
    process.env.FIRESTORE_EMULATOR_HOST = 'example.com:8080';
    process.env.GCLOUD_PROJECT = 'demo-x';
    await assert.rejects(openOperatorFirestore(NO_KEY), { code: 'trusted-write-emulator-not-local' });
    process.env.FIRESTORE_EMULATOR_HOST = '127.0.0.1:8080';
    process.env.GCLOUD_PROJECT = 'some-project';
    await assert.rejects(openOperatorFirestore(NO_KEY), { code: 'trusted-write-emulator-project-not-demo' });
    delete process.env.FIRESTORE_EMULATOR_HOST;
    await assert.rejects(openOperatorFirestore(NO_KEY), { code: 'ENOENT' });
  } finally {
    for (const key of ['FIRESTORE_EMULATOR_HOST', 'GCLOUD_PROJECT']) {
      if (saved[key] === undefined) delete process.env[key]; else process.env[key] = saved[key];
    }
  }
});

const longText = Array.from({ length: 8 }, (_, index) => `Абзац ${index}: ${'Захаваны тэкст. '.repeat(8).trim()}`);
const gospel = { bible: 'Ян', title: 'стары ўступ', text: ['+ Чытанне святога Евангелля паводле Яна.', 'У той час:', ...longText, 'а', 'альбо'].join('\n\n') };
const massReadings = { schema: 1, flatSet: null, sets: [{ id: 'day', label: 'Св. Імша', default: true,
  sections: [{ kind: 'reading', role: 'reading1', bible: 'Быц 1, 1', comment: '', title: 'Чытанне', text: 'Напачатку.' }] }] };
const contentHash = (data) => createHash('sha256').update(canonicalJson(data)).digest('hex').slice(0, 16);

/** One row per script: seed, plan, apply, the changed fields and an edit that makes the plan stale. */
const CASES = [
  { name: 'cleanup-reading-structures', ref: 'readings/x', seed: { gospel, keep: 'захавана', updatedAt: stamp },
    fields: ['gospel'], stale: { gospel: { ...gospel, title: 'новая праўка' } },
    apply(backupDir) {
      const source = { id: 'x', gospel };
      const patch = proseReadingPatch(source);
      return applyStructures([{ id: 'x', source, patch, fields: Object.keys(patch) }], { account: NO_KEY, backupDir }, null);
    },
    check: (data) => assert.equal(data.gospel.title, '+ Чытанне святога Евангелля паводле Яна.'),
    onStale: (result) => assert.deepEqual([result.value?.writtenDocuments, result.value?.skipped.length], [0, 1]) },
  { name: 'autofix-prayer-markdown', ref: 'prayers/x', seed: { title: 'Малітва', text: 'Першы\r\nДругі', keep: 'захавана', updatedAt: stamp },
    fields: ['text', 'updatedAt'], stale: { text: 'новая праўка' },
    apply: (backupDir) => applyPrayers(buildPrayerAutofixPlan([{ id: 'x', text: 'Першы\r\nДругі' }]), { serviceAccount: NO_KEY, backupDir }),
    check: (data) => { assert.equal(data.text, 'Першы\nДругі'); assert.notDeepEqual(data.updatedAt, stamp); },
    onStale: (result) => assert.match(result.error?.message, /Snapshot is stale/u) },
  { name: 'repair-temporal-days', ref: 'days/x', seed: { title: 'Дзень', officeOfReadingsPr: '', keep: 'захавана', updatedAt: stamp },
    fields: ['officeOfReadingsPr'], stale: { officeOfReadingsPr: 'новая праўка' },
    apply: (backupDir) => applyRepairs({ repairs: [{ id: 'x', fields: { officeOfReadingsPr: 'Божа, учуй нас.' } }] }, NO_KEY, { backupDir }),
    check: (data) => assert.equal(data.officeOfReadingsPr, 'Божа, учуй нас.'),
    onStale: (result) => assert.deepEqual([result.value?.update, result.value?.conflicts[0]?.reason], [0, 'no longer empty']) },
  { name: 'migrate-readings-sets', ref: 'readings/x', seed: { title: 'Дзень', keep: 'захавана', parsedAt: stamp, updatedAt: stamp },
    fields: ['massReadings', 'updatedAt'], stale: { title: 'новая праўка' },
    apply: (backupDir) => applyReadingSets({ policyVersion: POLICY_VERSION, changes: [{ id: 'x',
      beforeHash: contentHash({ title: 'Дзень', keep: 'захавана' }),
      // As in a real plan.json: the snapshot form of a timestamp, not a Timestamp.
      after: { title: 'Дзень', keep: 'захавана', massReadings, parsedAt: { __firestoreType: 'timestamp', seconds: 1, nanoseconds: 0 } } }] },
    { serviceAccount: NO_KEY, backupDir }),
    check: (data) => assert.deepEqual(data.massReadings, massReadings),
    onStale: (result) => assert.match(result.error?.message, /changed since the dry run/u) },
];

test('operator apply on the emulator', { skip: !emulator }, async (t) => {
  let app; let db; let dir;
  before(() => { app = initializeApp({ projectId: process.env.GCLOUD_PROJECT }, 'operator-apply-test'); db = getFirestore(app); });
  after(async () => { await deleteApp(app); });
  const settle = (promise) => promise.then((value) => ({ value }), (error) => ({ error }));
  // repair-temporal-days reports errors in `failures` instead of throwing.
  const failure = (result) => result.error?.code ?? result.error?.message ?? result.value?.failures?.join();

  for (const item of CASES) {
    await t.test(item.name, async (s) => {
      const ref = db.doc(item.ref);
      const reset = async () => { await ref.set(item.seed); await seedReleaseBarrier(db); };
      beforeEach(() => { dir = mkdtempSync(path.join(tmpdir(), 'operator-apply-')); });
      s.afterEach(() => rmSync(dir, { recursive: true, force: true }));

      await s.test('writes the planned fields only, backs up and advances the barrier once', async () => {
        await reset();
        const result = await settle(item.apply(dir));
        assert.equal(failure(result) || undefined, undefined);
        const data = (await ref.get()).data();
        item.check(data);
        for (const field of Object.keys(item.seed).filter((key) => !item.fields.includes(key))) assert.deepEqual(data[field], item.seed[field], field);
        assert.deepEqual(Object.keys(data).sort(), [...new Set([...Object.keys(item.seed), ...item.fields])].sort());
        assert.equal(await barrierRevision(db), 1);
        const files = readdirSync(dir, { recursive: true }).filter((name) => String(name).endsWith('.json'));
        assert.equal(files.length, 1);
        assert.match(readFileSync(path.join(dir, String(files[0])), 'utf8'), /"x"/u);
      });

      await s.test('leaves a document edited since the plan untouched', async () => {
        await reset();
        await ref.update(item.stale);
        const snapshot = await ref.get();
        item.onStale(await settle(item.apply(dir)));
        assert.ok((await ref.get()).updateTime.isEqual(snapshot.updateTime));
        assert.equal(await barrierRevision(db), 0);
      });

      for (const [label, barrier, code] of [['frozen', FROZEN_BARRIER, 'release-writes-frozen'], ['missing', null, 'release-barrier-invalid']]) {
        await s.test(`refuses with a ${label} barrier`, async () => {
          await reset();
          if (barrier) await seedReleaseBarrier(db, barrier); else await db.doc('contentReleaseControl/writers').delete();
          const snapshot = await ref.get();
          assert.match(String(failure(await settle(item.apply(dir)))), new RegExp(code, 'u'));
          assert.ok((await ref.get()).updateTime.isEqual(snapshot.updateTime));
        });
      }
    });
  }

  await t.test('policy rejection and a missing document write nothing', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'operator-apply-'));
    await seedReleaseBarrier(db);
    await db.doc('days/x').set({ title: 'Дзень', officeOfReadingsPr: '' });
    await db.doc('days/gone').delete();
    const unsafe = await applyRepairs({ repairs: [{ id: 'x', fields: { officeOfReadingsPr: '<script>alert(1)</script>' } }] }, NO_KEY, { backupDir: dir });
    assert.equal(unsafe.update, 0);
    assert.equal(unsafe.failures.length, 1);
    const missing = await applyRepairs({ repairs: [{ id: 'gone', fields: { officeOfReadingsPr: 'Божа.' } }] }, NO_KEY, { backupDir: dir });
    assert.deepEqual([missing.update, missing.conflicts[0].reason], [0, 'document is missing']);
    assert.equal((await db.doc('days/gone').get()).exists, false);
    assert.equal((await db.doc('days/x').get()).get('officeOfReadingsPr'), '');
    assert.equal(await barrierRevision(db), 0);
    rmSync(dir, { recursive: true, force: true });
  });

  await t.test('readings sets: a stale second document keeps the first one unwritten', async () => {
    dir = mkdtempSync(path.join(tmpdir(), 'operator-apply-'));
    await seedReleaseBarrier(db);
    await Promise.all(['a', 'b'].map((id) => db.doc(`readings/${id}`).set({ title: id })));
    const change = (id, title) => ({ id, beforeHash: contentHash({ title }), after: { title: id, massReadings } });
    await assert.rejects(applyReadingSets({ policyVersion: POLICY_VERSION, changes: [change('a', 'a'), change('b', 'іншая')] },
      { serviceAccount: NO_KEY, backupDir: dir }), /b changed since the dry run/u);
    assert.equal((await db.doc('readings/a').get()).get('massReadings'), undefined);
    assert.equal(await barrierRevision(db), 0);
    rmSync(dir, { recursive: true, force: true });
  });
});
