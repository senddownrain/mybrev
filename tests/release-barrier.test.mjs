// Writer side of the C1.2b release barrier (#370 REVISION_BARRIER.md) on every
// covered candidate route and on the shared Admin SDK helper.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createOfficeBatchSave } from '../functions-catalog/office-batch-save.mjs';
import { createOfficeTextPatch } from '../functions-catalog/office-text-patch.mjs';
import { createParsedReadingSave } from '../functions-catalog/parsed-reading-save.mjs';
import { createReadingSetTextPatch } from '../functions-catalog/reading-set-text-patch.mjs';
import { createReadingSetsSave } from '../functions-catalog/reading-sets-save.mjs';
import { createYearOverrideWrite } from '../functions-catalog/year-override-write.mjs';
import { applyTrustedPlan, planUpdate, summarizePlan } from '../scripts/lib/trusted-admin-write.mjs';
import { advanceReleaseBarrier, checkLegacyReleaseBarrier, checkReleaseBarrier, RELEASE_BARRIER_PATH, validReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { buildSetsPayload } from '../src/utils/massReadingSetsEditor.js';
import { createParsedReadingDraft } from '../src/utils/parsedReadingEditor.js';
import { barrierRevision, FROZEN_BARRIER, OPEN_BARRIER, seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const projectId = 'demo-direct-writer';
const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '');
const sha = 'b'.repeat(64);
const malformed = [undefined, null, {}, { ...OPEN_BARRIER, schemaVersion: 2 }, { ...OPEN_BARRIER, extra: 1 }, { ...OPEN_BARRIER, revision: -1 },
  { ...OPEN_BARRIER, revision: 1.5 }, { ...OPEN_BARRIER, revision: '1' }, { ...OPEN_BARRIER, fence: Number.MAX_SAFE_INTEGER + 1 },
  { ...OPEN_BARRIER, directWritesFrozen: true }, { ...FROZEN_BARRIER, directWritesFrozen: false }, { directWritesFrozen: false },
  { ...FROZEN_BARRIER, owner: { approvedSha: 'B'.repeat(64), releaseSeq: 1 } }, { ...FROZEN_BARRIER, owner: { approvedSha: sha, releaseSeq: 0 } },
  { ...FROZEN_BARRIER, owner: { approvedSha: sha, releaseSeq: 1, extra: 1 } }];

test('only the exact closed barrier schema is accepted', () => {
  assert.equal(validReleaseBarrier(OPEN_BARRIER), true);
  assert.equal(validReleaseBarrier(FROZEN_BARRIER), true);
  for (const value of malformed) assert.equal(validReleaseBarrier(value), false, JSON.stringify(value));
});

test('a ticket is bound to its transaction attempt and is spent once', async () => {
  const updates = [];
  const fake = () => ({ get: async () => ({ data: () => ({ ...OPEN_BARRIER, revision: 4n, fence: 0n, schemaVersion: 1n }) }),
    update: (ref, value) => updates.push([ref, value]) });
  const db = { doc: (path) => path };
  const tx = fake();
  const stale = await checkReleaseBarrier(tx, db);
  const ticket = await checkReleaseBarrier(tx, db); // SDK retry: same object, new attempt
  const invalid = { code: 'release-barrier-ticket-invalid' };
  assert.throws(() => advanceReleaseBarrier(tx, stale), invalid);
  assert.throws(() => advanceReleaseBarrier(fake(), ticket), invalid);
  assert.throws(() => advanceReleaseBarrier(tx, undefined), invalid);
  advanceReleaseBarrier(tx, ticket);
  assert.throws(() => advanceReleaseBarrier(tx, ticket), invalid);
  assert.deepEqual(updates, [[RELEASE_BARRIER_PATH, { revision: 5 }]]);
});

test('pre-seed compatibility reads the missing document and never permits a bad existing barrier', async () => {
  const db = { doc: (path) => path };
  let state;
  const reads = [];
  const tx = { get: async (ref) => {
    reads.push(ref);
    return { exists: state !== undefined, data: () => state };
  } };
  assert.equal(await checkLegacyReleaseBarrier(tx, db, {}), null);
  assert.deepEqual(reads, [RELEASE_BARRIER_PATH]);
  await assert.rejects(checkLegacyReleaseBarrier(tx, db, { CONTENT_RELEASE_BARRIER_REQUIRED: '1' }),
    { code: 'release-barrier-invalid' });
  state = { directWritesFrozen: false };
  await assert.rejects(checkLegacyReleaseBarrier(tx, db, { CONTENT_RELEASE_BARRIER_REQUIRED: '0' }),
    { code: 'release-barrier-invalid' });
  state = FROZEN_BARRIER;
  await assert.rejects(checkLegacyReleaseBarrier(tx, db, {}), { code: 'release-writes-frozen' });
  assert.throws(() => checkLegacyReleaseBarrier(tx, db, { CONTENT_RELEASE_BARRIER_REQUIRED: 'off' }),
    { code: 'release-barrier-mode-invalid' });
});

test('safe counter ceiling permits open-state reads and rejects only an overflowing writer bump', async () => {
  const max = Number.MAX_SAFE_INTEGER;
  const updates = [];
  const db = { doc: (path) => path };
  let state = { ...OPEN_BARRIER, revision: max - 1, fence: BigInt(max) };
  const tx = { get: async () => ({ data: () => state }), update: (ref, value) => updates.push([ref, value]) };
  advanceReleaseBarrier(tx, await checkReleaseBarrier(tx, db));
  assert.deepEqual(updates, [[RELEASE_BARRIER_PATH, { revision: max }]]);
  state = { ...state, revision: max };
  const ticket = await checkReleaseBarrier(tx, db);
  assert.throws(() => advanceReleaseBarrier(tx, ticket), { code: 'release-barrier-invalid' });
  assert.throws(() => advanceReleaseBarrier(tx, ticket), { code: 'release-barrier-ticket-invalid' });
  assert.equal(updates.length, 1);
  for (const field of ['revision', 'fence']) {
    const invalid = { ...state, [field]: BigInt(max) + 1n };
    assert.equal(validReleaseBarrier(invalid), false);
  }
});

test('release barrier on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId }, `barrier-${Date.now()}`);
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await db.doc('admins/editor').set({ role: 'admin' });
  const dependencies = { db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp, deleteField: FieldValue.delete };
  const diagnostic = { mark() {} };
  const invoke = (create, data) => create(dependencies)({ auth: { uid: 'editor' }, data: { action: 'save', policyVersion: POLICY_VERSION, ...data } }, diagnostic);
  const time = async (ref) => { const { seconds, nanoseconds } = (await ref.get()).updateTime; return { seconds, nanoseconds }; };

  const day = db.doc('days/barrier-day');
  const flat = db.doc('readings/barrier-flat');
  const structured = db.doc('readings/barrier-sets');
  const set = { id: 'mass', label: 'Імша', sections: [{ kind: 'reading', role: 'reading1', bible: 'Іс 1, 1', text: '<p>Тэкст.</p>' }] };
  const massReadings = { schema: 1, flatSet: 'mass', sets: [set] };
  const reset = () => Promise.all([
    day.set({ laudesHymn: '<p>Гімн.</p>', allowedAlleluia: true, checked: false }),
    flat.set({ title: 'Сінтэтычныя', _dayId: 'synthetic', psalm: { bible: 'Пс 1', chorus: 'Рэфрэн.', verses: ['Страфа.'] },
      reading1: { bible: 'Іс 1', comment: 'К.', title: 'Чытанне', text: '<p>Першае.</p>' }, alleluia: { bible: null, verse: 'Алілуя.' },
      gospel: { bible: 'Мц 1', comment: 'К.', title: 'Евангелле', text: '<p>Евангелле.</p>' } }),
    structured.set(buildSetsPayload({ _date: '2026-12-24' }, massReadings)),
  ]);
  const override = { year: 2026, scope: 'belarus', action: 'move', targetCelebrationId: 'synthetic', originalDate: '2026-03-19',
    effectiveDate: '2026-03-20', reason: 'Сінтэтычная прычына.' };
  const routes = {
    patchOfficeText: async () => invoke(createOfficeTextPatch, { collection: 'days', id: day.id, fields: [{ field: 'laudesHymn', before: '<p>Гімн.</p>', after: '<p>Новы.</p>' }] }),
    saveOfficeBatch: async () => invoke(createOfficeBatchSave, { day: { mode: 'merge', id: day.id, expectedUpdateTime: await time(day), fields: { laudesHymn: '<p>Новы.</p>' } } }),
    saveParsedReading: async () => {
      const form = createParsedReadingDraft((await flat.get()).data());
      form.gospel.text = '<p>Новае.</p>';
      return invoke(createParsedReadingSave, { id: flat.id, expectedUpdateTime: await time(flat), form });
    },
    patchReadingSetText: async () => invoke(createReadingSetTextPatch, { id: structured.id, expectedUpdateTime: await time(structured), setId: 'mass', sectionIndex: 0, text: '<p>Новы.</p>' }),
    saveReadingSets: async () => invoke(createReadingSetsSave, { id: structured.id, expectedUpdateTime: await time(structured),
      massReadings: { ...massReadings, sets: [{ ...set, label: 'Новая' }] } }),
    writeYearOverride: async () => invoke(createYearOverrideWrite, { operation: 'save', id: null, expectedUpdateTime: null, override }),
    applyTrustedPlan: async () => {
      const planLive = (id, data, updateTime) => planUpdate({ collection: 'days', kind: 'days', id, before: data, updateTime,
        patch: { laudesHymn: '<p>Новы.</p>' }, allowedPath: () => true });
      const plan = summarizePlan([planLive(day.id, (await day.get()).data())]);
      return applyTrustedPlan({ db, collection: 'days', ids: [day.id], planLive, expectedDigest: plan.planDigest,
        backupDir: await mkdtemp(join(tmpdir(), 'release-barrier-')), backupLabel: 'barrier' });
    },
  };
  const content = async () => JSON.stringify((await Promise.all(['days', 'readings', 'liturgicalYearOverrides'].map((name) => db.collection(name).get())))
    .flatMap(({ docs }) => docs.map((doc) => [doc.ref.path, doc.updateTime.toMillis(), doc.data()])));

  for (const [name, write] of Object.entries(routes)) {
    await t.test(`${name}: refused without an open barrier, exactly one revision when committed`, async () => {
      await reset();
      const before = await content();
      await db.doc(RELEASE_BARRIER_PATH).delete();
      await assert.rejects(write(), { code: 'release-barrier-invalid' });
      await seedReleaseBarrier(db, { directWritesFrozen: false });
      await assert.rejects(write(), { code: 'release-barrier-invalid' });
      await seedReleaseBarrier(db, FROZEN_BARRIER);
      await assert.rejects(write(), { code: 'release-writes-frozen' });
      assert.equal(await content(), before);
      await seedReleaseBarrier(db, { ...OPEN_BARRIER, revision: 7, fence: 3 });
      await write();
      assert.notEqual(await content(), before);
      assert.deepEqual((await db.doc(RELEASE_BARRIER_PATH).get()).data(), { ...OPEN_BARRIER, revision: 8, fence: 3 });
    });
  }

  await t.test('a no-op batch and a rejected write keep the revision', async () => {
    await reset();
    await seedReleaseBarrier(db);
    const result = await invoke(createOfficeBatchSave, { day: { mode: 'merge', id: day.id, expectedUpdateTime: await time(day), fields: { laudesHymn: '<p>Гімн.</p>' } } });
    assert.deepEqual(result.written, []);
    await assert.rejects(invoke(createOfficeTextPatch, { collection: 'days', id: day.id,
      fields: [{ field: 'laudesHymn', before: '<p>Гімн.</p>', after: '<p onclick="x()">Не.</p>' }] }), { code: 'content-policy-rejected' });
    assert.equal(await barrierRevision(db), 0);
  });

  await t.test('a retried callback takes a new ticket, and the commit advances once', async () => {
    await seedReleaseBarrier(db);
    const seen = new Set();
    let attempts = 0;
    await db.runTransaction(async (transaction) => {
      attempts += 1;
      seen.add(transaction);
      const ticket = await checkReleaseBarrier(transaction, db);
      if (attempts === 1) throw Object.assign(new Error('synthetic contention'), { code: 10 });
      transaction.update(day, { laudesHymn: '<p>Паўтор.</p>' });
      advanceReleaseBarrier(transaction, ticket);
    });
    assert.equal(attempts, 2);
    assert.equal(seen.size, 1, 'the Admin SDK reuses the Transaction object');
    assert.equal(await barrierRevision(db), 1);
  });

  await t.test('concurrent unrelated writers are serialized with no lost revision', async () => {
    await reset();
    await seedReleaseBarrier(db);
    await Promise.all([routes.patchOfficeText(), routes.saveParsedReading(), routes.writeYearOverride()]);
    assert.equal(await barrierRevision(db), 3);
  });

  await t.test('a window reserved while a writer is planning stops that writer', async () => {
    await reset();
    await seedReleaseBarrier(db);
    const planLive = (id, data, updateTime) => planUpdate({ collection: 'days', kind: 'days', id, before: data, updateTime,
      patch: { laudesHymn: '<p>Позна.</p>' }, allowedPath: () => true });
    const plan = summarizePlan([planLive(day.id, (await day.get()).data())]);
    await assert.rejects(applyTrustedPlan({ db, collection: 'days', ids: [day.id], planLive, expectedDigest: plan.planDigest,
      backupDir: await mkdtemp(join(tmpdir(), 'release-barrier-')), backupLabel: 'barrier',
      hooks: { beforeCommit: () => seedReleaseBarrier(db, FROZEN_BARRIER) } }), { code: 'release-writes-frozen' });
    assert.equal((await day.get()).get('laudesHymn'), '<p>Гімн.</p>');
  });
});
