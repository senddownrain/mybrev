import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import {
  assertApplyAllowed, assertMaskOnly, canonicalJson, digestOf, finalDocument, planCreate, planUpdate,
  resolveWriteTarget, summarizePlan,
} from '../scripts/lib/trusted-admin-write.mjs';
import {
  applyPsalmCadenceCleanup, buildPsalmBreakCleanupPlan, buildPsalmCadenceWritePlan, cleanupPsalmField,
} from '../scripts/cleanup-psalm-cadence-breaks.mjs';
import {
  applyIntercessionCleanup, buildCleanupPlan, buildIntercessionWritePlan, cleanupIntercessionHtml,
} from '../scripts/cleanup-fixed-day-intercessions.mjs';
import { FieldPath, FieldValue } from 'firebase-admin/firestore';
import {
  applyPrayerNormalization, assertPrayerFinalPolicy, firestorePrayerAdapter,
} from '../scripts/lib/prayer-normalization-apply.mjs';
import {
  applyReadingParagraphCleanup, buildReadingParagraphPlan, buildReadingParagraphWritePlan,
} from '../scripts/cleanup-reading-paragraphs.mjs';
import {
  applyMassEnglishCreate, buildMassEnglishDocument, planMassEnglishCreate,
} from '../scripts/import-mass-english.mjs';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const projectId = 'demo-direct-writer';
const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '');
const invalidHtml = '<p>Сінтэтычны тэкст <img src="x" onerror="alert(1)"></p>';
const tempDir = () => mkdtemp(path.join(os.tmpdir(), 'g4b-trusted-write-'));

async function emulatorDb(name) {
  const app = initializeApp({ projectId }, `${name}-${Date.now()}-${Math.random()}`);
  const db = getFirestore(app);
  await seedReleaseBarrier(db);
  return { app, db, close: () => deleteApp(app) };
}

// ---------- shared helper (pure) ----------

test('canonical digest is key-order independent and covers nested values', () => {
  assert.equal(canonicalJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }), '{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
  assert.equal(digestOf({ a: 1, b: 2 }), digestOf({ b: 2, a: 1 }));
  assert.notEqual(digestOf({ a: 1 }), digestOf({ a: '1' }));
});

test('final document applies dotted masks and the mask guard rejects any other difference', () => {
  const before = { title: 'Дзень', reading1: { text: 'Стары', title: 'Чытанне' } };
  const after = finalDocument(before, { 'reading1.text': 'Новы' });
  assert.deepEqual(after, { title: 'Дзень', reading1: { text: 'Новы', title: 'Чытанне' } });
  assertMaskOnly(before, after, ['reading1.text']);
  assert.throws(() => assertMaskOnly(before, { ...after, title: 'Іншы' }, ['reading1.text']),
    { code: 'trusted-write-mask-violation' });
  assert.throws(() => finalDocument(before, { '__proto__.x': 1 }), { code: 'trusted-write-field-invalid' });
});

test('planUpdate rejects unregistered fields, ignores no-ops and blocks policy-rejected final documents', () => {
  const allowedPath = (field) => field === 'laudesPs1';
  const before = { laudesPs1: '<p>Псальм †<br>далей</p>', laudesAnt1: '<p>Антыфон.</p>' };
  assert.throws(() => planUpdate({ collection: 'days', kind: 'days', id: 'x', before, patch: { title: 'x' }, allowedPath }),
    { code: 'trusted-write-field-unregistered' });
  assert.equal(planUpdate({ collection: 'days', kind: 'days', id: 'x', before, patch: { laudesPs1: before.laudesPs1 }, allowedPath }), null);
  const ok = planUpdate({ collection: 'days', kind: 'days', id: 'x', before, patch: { laudesPs1: '<p>Псальм † далей</p>' }, allowedPath });
  assert.equal(ok.blocked, undefined);
  assert.deepEqual(ok.entry.mask, ['laudesPs1']);
  assert.equal(ok.entry.beforeDocumentHash, digestOf(before));
  // A retained invalid unrelated field also blocks: the whole final document is checked.
  const blocked = planUpdate({ collection: 'days', kind: 'days', id: 'x', before: { ...before, laudesAnt1: invalidHtml },
    patch: { laudesPs1: '<p>Псальм † далей</p>' }, allowedPath });
  assert.equal(blocked.blocked[0].path, 'laudesAnt1');
});

test('plan digest binds content, ignores updateTime and changes with blocked entries', () => {
  const allowedPath = () => true;
  const item = (updateTime) => planUpdate({ collection: 'days', kind: 'days', id: 'x', before: { laudesPs1: '<p>a</p>' },
    patch: { laudesPs1: '<p>b</p>' }, allowedPath, updateTime });
  const a = summarizePlan([item({ seconds: 1, nanoseconds: 0, toDate() {} })]);
  const b = summarizePlan([item(null)]);
  assert.equal(a.planDigest, b.planDigest);
  assert.deepEqual(a.entries[0].updateTime, { seconds: 1, nanoseconds: 0 });
  const c = summarizePlan([planUpdate({ collection: 'days', kind: 'days', id: 'x', before: { laudesPs1: '<p>a</p>' },
    patch: { laudesPs1: '<p>c</p>' }, allowedPath })]);
  assert.notEqual(a.planDigest, c.planDigest);
  const created = planCreate({ collection: 'prayers', kind: 'prayers', id: 'p', document: { title: 'x', text: invalidHtml } });
  assert.ok(created.blocked.length);
  assert.equal(summarizePlan([created]).blocked.length, 1);
});

test('apply requires a reviewed digest and real projects require explicit confirmation before credentials', () => {
  assertApplyAllowed({ apply: false });
  assert.throws(() => assertApplyAllowed({ apply: true }), { code: 'trusted-write-plan-digest-required' });
  assert.throws(() => assertApplyAllowed({ apply: true, planDigest: 'abc' }), { code: 'trusted-write-plan-digest-required' });
  assertApplyAllowed({ apply: true, planDigest: 'a'.repeat(64) });
  assert.throws(() => resolveWriteTarget({ env: {} }), { code: 'trusted-write-project-confirmation-required' });
  assert.deepEqual(resolveWriteTarget({ env: {}, confirmProject: 'p' }), { mode: 'project', projectId: 'p' });
  assert.throws(() => resolveWriteTarget({ env: { FIRESTORE_EMULATOR_HOST: 'example.com:8080', GCLOUD_PROJECT: 'demo-x' } }),
    { code: 'trusted-write-emulator-not-local' });
  assert.throws(() => resolveWriteTarget({ env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8089', GCLOUD_PROJECT: 'ibreviaryby' } }),
    { code: 'trusted-write-emulator-project-not-demo' });
  assert.deepEqual(resolveWriteTarget({ env: { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8089', GCLOUD_PROJECT: 'demo-x' } }),
    { mode: 'emulator', projectId: 'demo-x' });
});

// ---------- 1. psalm cadence breaks ----------

test('psalm cadence transformation output is unchanged for known inputs', () => {
  assert.equal(cleanupPsalmField('<p>першы †<br>другі *<br>трэці &dagger;</span><br />чацвёрты</p>').value,
    '<p>першы † другі *<br>трэці &dagger;</span> чацвёрты</p>');
  assert.equal(cleanupPsalmField('<p>А &#8224;&nbsp;<br/><br>Б</p>').value, '<p>А &#8224;&nbsp; Б</p>');
  const legacy = buildPsalmBreakCleanupPlan([{ id: 'd', laudesPs1: '<p>а †<br>б</p>', vesperPs2: '<p>без</p>' }]);
  assert.deepEqual(legacy.map(({ id, fields }) => [id, fields.map(({ field, removedBreaks }) => [field, removedBreaks])]),
    [['d', [['laudesPs1', 1]]]]);
});

test('psalm write plan validates the final day and blocks invalid retained HTML', () => {
  const plan = buildPsalmCadenceWritePlan([
    { id: 'a', data: { laudesPs1: '<p>а †<br>б</p>', laudesAnt1: '<p>Антыфон.</p>' } },
    { id: 'b', data: { vesperPs1: '<p>а †<br>б</p>', vesperAnt1: invalidHtml } },
    { id: 'c', data: { vesperPs1: '<p>без змен</p>' } },
  ]);
  assert.deepEqual(plan.entries.map(({ id }) => id), ['a', 'b']);
  assert.deepEqual(plan.blocked.map(({ id }) => id), ['b']);
});

test('Firestore Emulator: psalm cleanup writes with preconditions, refuses stale/invalid plans and detects readback drift',
  { skip: !localEmulator }, async () => {
    const { db, close } = await emulatorDb('psalm');
    const backupDir = await tempDir();
    const col = db.collection('fixedDays');
    try {
      const good = { laudesPs1: '<p>Хвала Пану †<br>усе народы</p>', laudesAnt1: '<p>Антыфон.</p>', title: 'Сінтэтычны дзень' };
      await col.doc('psalm-good').set(good);
      const entries = [{ id: 'psalm-good', data: good }];
      const plan = buildPsalmCadenceWritePlan(entries);

      // Wrong digest: nothing written.
      await assert.rejects(applyPsalmCadenceCleanup(db, ['psalm-good'], 'f'.repeat(64), { backupDir }),
        { code: 'trusted-write-plan-digest-mismatch' });
      assert.deepEqual((await col.doc('psalm-good').get()).data(), good);

      // Live drift after review changes the digest: refused, nothing written.
      await col.doc('psalm-good').update({ laudesPs2: '<p>Новы †<br>радок</p>' });
      await assert.rejects(applyPsalmCadenceCleanup(db, ['psalm-good'], plan.planDigest, { backupDir }),
        { code: 'trusted-write-plan-digest-mismatch' });
      await col.doc('psalm-good').set(good);

      // Stale updateTime between the verified read and the commit: the precondition rejects the batch.
      await assert.rejects(applyPsalmCadenceCleanup(db, ['psalm-good'], plan.planDigest, { backupDir,
        hooks: { beforeCommit: () => col.doc('psalm-good').update({ title: 'Паралельная праўка' }) } }),
      (error) => error.code === 9 || /FAILED_PRECONDITION/u.test(error.message));
      assert.equal((await col.doc('psalm-good').get()).get('laudesPs1'), good.laudesPs1);
      await col.doc('psalm-good').set(good);

      const result = await applyPsalmCadenceCleanup(db, ['psalm-good'], plan.planDigest, { backupDir });
      assert.equal(result.releaseBarrier, 'REQUIRED IN EVERY WRITE TRANSACTION');
      assert.equal(result.writtenDocuments, 1);
      assert.deepEqual((await col.doc('psalm-good').get()).data(), { ...good, laudesPs1: '<p>Хвала Пану † усе народы</p>' });
      const backup = JSON.parse(await readFile(result.backupPath, 'utf8'));
      assert.equal(backup.documents[0].data.laudesPs1, good.laudesPs1);

      // Invalid nested HTML retained in the document: refused with nothing written.
      const bad = { vesperPs1: '<p>а †<br>б</p>', vesperAnt1: invalidHtml };
      await col.doc('psalm-bad').set(bad);
      const badPlan = buildPsalmCadenceWritePlan([{ id: 'psalm-bad', data: bad }]);
      await assert.rejects(applyPsalmCadenceCleanup(db, ['psalm-bad'], badPlan.planDigest, { backupDir }),
        { code: 'content-policy-rejected' });
      assert.deepEqual((await col.doc('psalm-bad').get()).data(), bad);

      // Readback mismatch is detected.
      await col.doc('psalm-rb').set(good);
      const rbPlan = buildPsalmCadenceWritePlan([{ id: 'psalm-rb', data: good }]);
      await assert.rejects(applyPsalmCadenceCleanup(db, ['psalm-rb'], rbPlan.planDigest, { backupDir,
        hooks: { afterCommit: () => col.doc('psalm-rb').update({ title: 'Паралельная праўка' }) } }),
      { code: 'trusted-write-readback-mismatch' });
    } finally {
      await close();
    }
  });

test('psalm cleanup --apply is closed for every target: fixedDays has no proven V1 consumer', () => {
  const result = spawnSync(process.execPath, ['scripts/cleanup-psalm-cadence-breaks.mjs', '--apply', '--plan-digest', 'a'.repeat(64),
    '--confirm-project', projectId], { encoding: 'utf8', env: { PATH: process.env.PATH, GCLOUD_PROJECT: projectId, FIRESTORE_EMULATOR_HOST: '127.0.0.1:9' } });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /psalm-cleanup-apply-closed/u);
});

// ---------- 2. fixed-day intercessions ----------

const intercession = '<p style="text-align: justify;"><span style="color: #ff0000;">Просьбы</span><br />Уступ</p>\n<p>Прашэнне.</p>\n<p>Ойча наш.</p>';

test('intercession transformation output and legacy plan are unchanged for known inputs', () => {
  assert.equal(cleanupIntercessionHtml(intercession).html, '<p style="text-align: justify;">Уступ</p>\n<p>Прашэнне.</p>');
  assert.equal(cleanupIntercessionHtml('<p>Просьбы</p><p>Уступ.</p><p>Ойча наш.</p>').html, '<p>Уступ.</p>');
  assert.deepEqual(buildCleanupPlan([{ id: 'd', laudesInter: intercession, laudesAnt1: '<p>Просьбы</p>' }])
    .map(({ field }) => field), ['laudesInter']);
});

test('intercession write plan masks only *Inter fields, records updatedAt metadata and blocks invalid days', () => {
  const plan = buildIntercessionWritePlan([
    { id: 'a', data: { laudesInter: intercession, vesperInter: intercession } },
    { id: 'b', data: { laudesInter: intercession, laudesAnt1: invalidHtml } },
  ]);
  assert.deepEqual(plan.entries[0].mask, ['laudesInter', 'vesperInter']);
  assert.deepEqual(plan.entries[0].metadataFields, ['updatedAt']);
  assert.deepEqual(plan.blocked.map(({ id }) => id), ['b']);
});

test('Firestore Emulator: intercession cleanup keeps unrelated fields and refuses stale or invalid writes',
  { skip: !localEmulator }, async () => {
    const { db, close } = await emulatorDb('intercessions');
    const backupDir = await tempDir();
    const col = db.collection('days');
    const serverTimestamp = () => FieldValue.serverTimestamp();
    try {
      const day = { laudesInter: intercession, laudesAnt1: '<p>Антыфон.</p>', _date: '01-01', checked: true };
      await col.doc('inter-good').set(day);
      const plan = buildIntercessionWritePlan([{ id: 'inter-good', data: day }]);
      await assert.rejects(applyIntercessionCleanup(db, ['inter-good'], plan.planDigest, { serverTimestamp, backupDir,
        hooks: { beforeCommit: () => col.doc('inter-good').update({ checked: false }) } }),
      (error) => error.code === 9 || /FAILED_PRECONDITION/u.test(error.message));
      assert.equal((await col.doc('inter-good').get()).get('laudesInter'), intercession);
      await col.doc('inter-good').set(day);
      const result = await applyIntercessionCleanup(db, ['inter-good'], plan.planDigest, { serverTimestamp, backupDir });
      const { updatedAt, ...stored } = (await col.doc('inter-good').get()).data();
      assert.ok(updatedAt);
      assert.deepEqual(stored, { ...day, laudesInter: '<p style="text-align: justify;">Уступ</p>\n<p>Прашэнне.</p>' });
      assert.equal(result.releaseBarrier, 'REQUIRED IN EVERY WRITE TRANSACTION');

      const bad = { vesperInter: intercession, vesperAnt1: invalidHtml };
      await col.doc('inter-bad').set(bad);
      const badPlan = buildIntercessionWritePlan([{ id: 'inter-bad', data: bad }]);
      await assert.rejects(applyIntercessionCleanup(db, ['inter-bad'], badPlan.planDigest, { serverTimestamp, backupDir }),
        { code: 'content-policy-rejected' });
      assert.deepEqual((await col.doc('inter-bad').get()).data(), bad);
    } finally {
      await close();
    }
  });

// ---------- 3. reading paragraphs ----------

const poemLines = ['Пан мой пастыр', 'нічога мне не бракуе', 'на зялёных пашах', 'дае мне адпачыць',
  'да ціхіх водаў', 'мяне вядзе', 'душу маю ўмацоўвае', 'вядзе мяне сцежкамі'];
const poem = poemLines.join('\n\n');

test('reading paragraph transformation output is unchanged for known inputs', () => {
  const { changes, review } = buildReadingParagraphPlan([{ id: 'r', reading1: { text: poem } }]);
  assert.equal(changes.length, 1);
  assert.equal(review.length, 0);
  const plan = buildReadingParagraphWritePlan([{ id: 'r', data: { reading1: { text: poem, title: 'Пс 23' } } }]);
  assert.deepEqual(plan.entries[0].mask, ['reading1.text']);
});

test('reading paragraph plan keeps section structure and blocks structured massReadings or invalid sections', () => {
  const plan = buildReadingParagraphWritePlan([
    { id: 'sets', data: { reading1: { text: poem }, massReadings: { sets: [{ sections: [{ text: poem }] }] } } },
    { id: 'html', data: { reading1: { text: poem }, gospel: { text: invalidHtml } } },
  ]);
  assert.deepEqual(plan.blocked.map(({ id, diagnostics }) => [id, diagnostics[0].code]),
    [['sets', 'structured-mass-readings-present'], ['html', 'element-disallowed']]);
});

test('Firestore Emulator: reading paragraph cleanup merges section.text only and refuses stale or invalid writes',
  { skip: !localEmulator }, async () => {
    const { db, close } = await emulatorDb('readings');
    const backupDir = await tempDir();
    const col = db.collection('readings');
    try {
      const reading = { title: 'Сінтэтычныя чытанні', reading1: { text: poem, title: 'Пс 23', verse: 'Пан мой пастыр' },
        gospel: { text: 'Евангелле.', title: 'Ян 10' } };
      await col.doc('reading-good').set(reading);
      const plan = buildReadingParagraphWritePlan([{ id: 'reading-good', data: reading }]);
      await assert.rejects(applyReadingParagraphCleanup(db, ['reading-good'], plan.planDigest, { backupDir,
        hooks: { beforeCommit: () => col.doc('reading-good').update({ 'gospel.title': 'Ян 11' }) } }),
      (error) => error.code === 9 || /FAILED_PRECONDITION/u.test(error.message));
      await col.doc('reading-good').set(reading);
      await applyReadingParagraphCleanup(db, ['reading-good'], plan.planDigest, { backupDir });
      assert.deepEqual((await col.doc('reading-good').get()).data(),
        { ...reading, reading1: { ...reading.reading1, text: poemLines.join('\n') } });

      const bad = { reading1: { text: poem }, gospel: { text: invalidHtml } };
      await col.doc('reading-bad').set(bad);
      const badPlan = buildReadingParagraphWritePlan([{ id: 'reading-bad', data: bad }]);
      await assert.rejects(applyReadingParagraphCleanup(db, ['reading-bad'], badPlan.planDigest, { backupDir }),
        { code: 'content-policy-rejected' });
      assert.deepEqual((await col.doc('reading-bad').get()).data(), bad);
    } finally {
      await close();
    }
  });

// ---------- 4. English Order of Mass (create-only) ----------

const scriptEnv = () => Object.fromEntries(Object.entries(process.env).filter(([key]) =>
  !['FIRESTORE_EMULATOR_HOST', 'GOOGLE_APPLICATION_CREDENTIALS', 'GCLOUD_PROJECT', 'GOOGLE_CLOUD_PROJECT'].includes(key)));

test('English Mass final document passes policy before credentials and the CLI refuses unconfirmed apply', async () => {
  const { id, document } = await buildMassEnglishDocument();
  assert.equal(id, 'order-of-mass-en');
  const { item, summary } = planMassEnglishCreate(id, document);
  assert.equal(item.blocked, undefined);
  assert.equal(item.entry.op, 'create');
  const out = path.join(await tempDir(), 'plan.json');
  const noDigest = spawnSync(process.execPath, ['scripts/import-mass-english.mjs', '--apply', '--output', out],
    { env: scriptEnv(), encoding: 'utf8' });
  assert.equal(noDigest.status, 1);
  assert.match(noDigest.stderr, /trusted-write-plan-digest-required/u);
  const noProject = spawnSync(process.execPath, ['scripts/import-mass-english.mjs', '--apply', '--plan-digest', summary.planDigest,
    '--output', out, '--service-account', path.join(await tempDir(), 'absent.json')], { env: scriptEnv(), encoding: 'utf8' });
  assert.equal(noProject.status, 1);
  assert.match(noProject.stderr, /trusted-write-project-confirmation-required/u);
  const invalid = planMassEnglishCreate(id, { ...document, text: invalidHtml, textFormat: 'html' });
  assert.ok(invalid.item.blocked.length);
});

test('Firestore Emulator: English Mass create refuses existing ids, protected mirrors and invalid HTML',
  { skip: !localEmulator }, async () => {
    const { db, close } = await emulatorDb('mass');
    const serverTimestamp = () => FieldValue.serverTimestamp();
    try {
      const document = { title: 'Synthetic Mass', text: 'Сінтэтычны **тэкст**.', textFormat: 'mybrev-markdown',
        textFormatVersion: 1, tags: ['Святая Імша'] };
      const fresh = planMassEnglishCreate('mass-fresh', document);
      await assert.rejects(applyMassEnglishCreate(db, fresh.item, 'f'.repeat(64), { serverTimestamp }),
        { code: 'trusted-write-plan-digest-mismatch' });
      const result = await applyMassEnglishCreate(db, fresh.item, fresh.summary.planDigest, { serverTimestamp });
      assert.equal(result.releaseBarrier, 'REQUIRED IN EVERY WRITE TRANSACTION');
      const { createdAt, updatedAt, ...stored } = (await db.doc('prayers/mass-fresh').get()).data();
      assert.ok(createdAt && updatedAt);
      assert.deepEqual(stored, document);

      await db.doc('prayers/mass-existing').set({ title: 'Існуючая', text: 'Не чапаць.' });
      const existing = planMassEnglishCreate('mass-existing', document);
      await assert.rejects(applyMassEnglishCreate(db, existing.item, existing.summary.planDigest, { serverTimestamp }),
        { code: 'trusted-write-create-target-exists' });
      assert.deepEqual((await db.doc('prayers/mass-existing').get()).data(), { title: 'Існуючая', text: 'Не чапаць.' });

      await db.doc('protectedPrayers/mass-protected').set({ title: 'Абаронены' });
      const mirrored = planMassEnglishCreate('mass-protected', document);
      await assert.rejects(applyMassEnglishCreate(db, mirrored.item, mirrored.summary.planDigest, { serverTimestamp }),
        { code: 'trusted-write-protected-mirror-exists' });
      assert.equal((await db.doc('prayers/mass-protected').get()).exists, false);

      const invalid = planMassEnglishCreate('mass-invalid', { ...document, text: invalidHtml, textFormat: 'html' });
      await assert.rejects(applyMassEnglishCreate(db, invalid.item, invalid.summary.planDigest, { serverTimestamp }),
        { code: 'content-policy-rejected' });
      assert.equal((await db.doc('prayers/mass-invalid').get()).exists, false);
    } finally {
      await close();
    }
  });

// ---------- 5. prayer normalization apply/restore ----------

const prayerDocument = (id, before, after) => ({ id, before,
  updates: [{ field: 'text', locale: null, before: before.text, after, beforeExists: true }] });

test('prayer normalization refuses policy-rejected final fields and restore payloads before any read or write', async () => {
  const clean = prayerDocument('p1', { title: 'Малітва', text: 'С.: Пане.', textFormat: 'mybrev-markdown', textFormatVersion: 1 }, '**С.:** Пане.');
  assert.equal(assertPrayerFinalPolicy([clean]).checkedDocuments, 1);
  assert.equal(assertPrayerFinalPolicy([clean], { restore: true }).checkedDocuments, 1);
  const badAfter = prayerDocument('p2', { title: 'Малітва', text: '<p>Пане.</p>', textFormat: 'html' }, invalidHtml);
  assert.throws(() => assertPrayerFinalPolicy([badAfter]), { code: 'prayer-normalization-policy-rejected' });
  const badRestore = prayerDocument('p3', { title: 'Малітва', text: invalidHtml, textFormat: 'html' }, '<p>Пане.</p>');
  assert.throws(() => assertPrayerFinalPolicy([badRestore], { restore: true }), { code: 'prayer-restore-policy-rejected' });
  let reads = 0;
  const adapter = { read: async () => { reads += 1; return []; }, commit: async () => { throw new Error('must not write'); } };
  await assert.rejects(applyPrayerNormalization([badRestore], adapter, { planHash: 'x', restore: true, persist: async () => {} }),
    { code: 'prayer-restore-policy-rejected' });
  assert.equal(reads, 0);
});

test('Firestore Emulator: prayer normalization applies with lastUpdateTime and restore refuses a policy-rejected payload',
  { skip: !localEmulator }, async () => {
    const { db, close } = await emulatorDb('prayers');
    const adapter = firestorePrayerAdapter(db, { firestore: { FieldPath, FieldValue } });
    try {
      const good = { title: 'Сінтэтычная малітва', text: 'С.: Пане, пачуй нас.', textFormat: 'mybrev-markdown', textFormatVersion: 1, priestOnly: true };
      await db.doc('prayers/norm-good').set(good);
      const document = prayerDocument('norm-good', good, '**С.:** Пане, пачуй нас.');
      const journal = await applyPrayerNormalization([document], adapter, { planHash: 'selection', persist: async () => {} });
      assert.equal(journal.status, 'verified');
      assert.deepEqual((await db.doc('prayers/norm-good').get()).data(), { ...good, text: '**С.:** Пане, пачуй нас.' });

      const legacy = { title: 'Сінтэтычная', text: invalidHtml, textFormat: 'html' };
      const current = { ...legacy, text: '<p>Сінтэтычны тэкст</p>' };
      await db.doc('prayers/norm-restore').set(current);
      await assert.rejects(applyPrayerNormalization([prayerDocument('norm-restore', legacy, current.text)], adapter,
        { planHash: 'restore', restore: true, persist: async () => {} }), { code: 'prayer-restore-policy-rejected' });
      assert.deepEqual((await db.doc('prayers/norm-restore').get()).data(), current);
    } finally {
      await close();
    }
  });

// ---------- 6. hours sources import (NO-GO) ----------

test('hours sources --apply fails closed before any Firestore access; dry-run flags remain allowed', async () => {
  const { assertHoursSourcesApplyAllowed } = await import('../scripts/liturgy/import-hours-sources.mjs');
  assertHoursSourcesApplyAllowed(['node', 'x']);
  assertHoursSourcesApplyAllowed(['node', 'x', '--write-sources']);
  assert.throws(() => assertHoursSourcesApplyAllowed(['node', 'x', '--apply']), { code: 'hours-sources-apply-no-go' });
  const run = spawnSync(process.execPath, ['scripts/liturgy/import-hours-sources.mjs', '--apply', '--service-account',
    path.join(await tempDir(), 'absent.json')], { env: scriptEnv(), encoding: 'utf8' });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /hours-sources-apply-no-go/u);
});
