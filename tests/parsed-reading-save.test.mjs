import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore, Timestamp } from 'firebase-admin/firestore';
import { createParsedReadingSave, readingMask, trustedReadingDraft, validReadingForm } from '../functions-catalog/parsed-reading-save.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { buildParsedReadingPayload, createParsedReadingDraft } from '../src/utils/parsedReadingEditor.js';
import { rejectedPublisherField } from './fixtures/trusted-publisher-content.mjs';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const diagnostic = { mark() {} };
const request = (data, uid = 'editor') => ({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data }, auth: { uid } });
const editorFields = ['key', 'bible', 'comment', 'title', 'text', 'alternatives', 'italicLines'];
const pick = (section, fields) => Object.fromEntries(Object.entries(section).filter(([key]) => fields.includes(key)));
/** What a client adapter would send: the editor draft without stored fields it does not model. */
const formOf = (draft) => ({ ...draft, readingSections: draft.readingSections.map((section) => pick(section, editorFields)),
  gospel: pick(draft.gospel, editorFields.slice(1)) });
const gospelText = '<p>У той час Езус сказаў: «Сінтэтычны тэкст» — з апострофам ’ і націскам а́.</p>';
const stored = (overrides = {}) => ({
  title: 'Сінтэтычная нядзеля', year: 'A', _dayId: 'synthetic-day', _source: 'synthetic-import', sectionsFound: ['reading1', 'gospel'],
  reading1: { bible: 'Іс 1, 1', comment: 'Каментар', title: 'Чытанне з Кнігі', text: '<p>Першае чытанне.</p>', extra: 'захаваць' },
  reading2: { bible: 'Рым 1, 1', comment: 'Другі', title: 'Чытанне з Ліста', text: '<p>Другое чытанне.</p>' },
  psalm: { bible: 'Пс 1', chorus: 'Рэфрэн.', altChorus: null, verses: ['Страфа.'], layout: 'захаваць' },
  alleluia: { bible: null, verse: 'Алілуя, алілуя.' },
  gospel: { bible: 'Мц 1, 1', comment: 'Евангелле', title: '+ Чытанне святога Евангелля паводле Мацвея', text: gospelText, marker: 1 },
  ...overrides,
});
const noFirestore = { collection: () => assert.fail('Unexpected Firestore access'), runTransaction: () => assert.fail('Unexpected transaction') };
const authorize = async ({ auth }) => {
  if (auth.uid !== 'editor') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
};

test('form validation, unauthorized calls and unknown policy fail before Firestore', async () => {
  const save = createParsedReadingSave({ db: noFirestore, authorize, serverTimestamp: () => 'now', deleteField: () => 'delete' });
  const form = formOf(createParsedReadingDraft(stored()));
  assert.equal(validReadingForm(form), true);
  assert.equal(validReadingForm(createParsedReadingDraft(stored())), false, 'stored section fields are not accepted from the client');
  const update = { id: 'synthetic', expectedUpdateTime: { seconds: 1, nanoseconds: 0 }, form };
  await assert.rejects(save(request(update, 'other'), diagnostic), { code: 'permission-denied' });
  for (const invalid of [{ policyVersion: 'unknown' }, { id: null }, { expectedUpdateTime: undefined }, { id: 'a/b' },
    { expectedUpdateTime: null }, { updatedAt: 1 }, { form: { ...form, createdAt: 1 } }, { form: { ...form, massReadings: {} } },
    { form: { ...form, readingSections: [{ ...form.readingSections[0], key: 'psalm' }] } },
    { form: { ...form, readingSections: [form.readingSections[0], form.readingSections[0]] } },
    { form: { ...form, gospel: { ...form.gospel, text: 1 } } }, { form: { ...form, sourceType: 'other' } }]) {
    await assert.rejects(save(request({ ...update, ...invalid }), diagnostic), { code: 'reading-save-invalid' });
  }
  await assert.rejects(save(request({ ...update, form: { ...form, gospel: { ...form.gospel, text: '' } } }), diagnostic),
    { code: 'reading-form-incomplete' });
});

test('the trusted draft reproduces the Web editor payload exactly', () => {
  const original = stored();
  const draft = createParsedReadingDraft(original);
  draft.readingSections[0].text = '<p>Зменены тэкст.</p>';
  draft.readingSections.push({ key: 'reading3', bible: 'Дз 1', comment: '', title: 'Новае', text: '<p>Трэцяе.</p>' });
  draft.gospel.alternatives = [{ bible: 'Мк 1', comment: '', title: 'Кароткая форма', text: '<p>Кароткі.</p>' }];
  assert.deepEqual(buildParsedReadingPayload(trustedReadingDraft(formOf(draft), original), original),
    buildParsedReadingPayload(draft, original));
  const mask = readingMask(original, buildParsedReadingPayload(draft, original));
  assert.deepEqual(Object.keys(mask.set).sort(), ['gospel', 'reading1', 'reading3']);
  assert.deepEqual(mask.remove, []);
  assert.throws(() => readingMask(original, { ...original, _source: 'other' }), { code: 'reading-save-mask-violation' });
  assert.throws(() => trustedReadingDraft(formOf(draft), { ...original, gospel: { ...original.gospel,
    alternatives: [{ text: '<p>a</p>', marker: 1 }] } }), { code: 'reading-structure-unsupported' });
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('parsed reading candidate on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId: 'demo-direct-writer' }, 'parsed-reading-candidate');
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await seedReleaseBarrier(db);
  await db.doc('admins/editor').set({ role: 'admin' });
  const save = createParsedReadingSave({ db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp,
    deleteField: FieldValue.delete });
  const timeOf = (snapshot) => ({ seconds: snapshot.updateTime.seconds, nanoseconds: snapshot.updateTime.nanoseconds });
  async function seed(overrides) {
    const ref = db.doc(`readings/synthetic-${randomUUID()}`);
    await ref.set({ ...stored(overrides), createdAt: Timestamp.fromMillis(1_700_000_000_000) });
    return ref;
  }
  async function unchanged(ref, run, error) {
    const before = await ref.get();
    await assert.rejects(run, error);
    const after = await ref.get();
    assert.equal(after.exists, before.exists);
    assert.deepEqual(after.data(), before.data());
    if (after.exists) assert.ok(after.updateTime.isEqual(before.updateTime));
  }
  const strip = ({ createdAt: _created, updatedAt: _updated, ...fields }) => fields;

  await t.test('creates with the derived ID, server timestamps and payload parity', async () => {
    const day = `synthetic-day-${randomUUID()}`;
    // A new editor draft carries no stored section fields.
    const draft = formOf(createParsedReadingDraft(stored({ _dayId: day })));
    const result = await save(request({ id: null, expectedUpdateTime: null, form: draft }), diagnostic);
    assert.equal(result.id, `${day}--A`);
    assert.equal(result.created, true);
    const snapshot = await db.doc(`readings/${result.id}`).get();
    assert.ok(snapshot.get('createdAt') && snapshot.get('updatedAt'));
    assert.deepEqual(strip(snapshot.data()), buildParsedReadingPayload(draft, {}));
    assert.equal(snapshot.get('gospel').text, gospelText);
    assert.deepEqual(result.updateTime, timeOf(snapshot));

    await unchanged(snapshot.ref, () => save(request({ id: null, expectedUpdateTime: null, form: draft }), diagnostic),
      { code: 'reading-id-exists' });
  });

  await t.test('two concurrent creates of one ID: exactly one wins', async () => {
    const form = formOf(createParsedReadingDraft(stored({ _dayId: `synthetic-day-${randomUUID()}` })));
    const results = await Promise.allSettled([0, 1].map(() => save(request({ id: null, expectedUpdateTime: null, form }), diagnostic)));
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'reading-id-exists');
  });

  await t.test('updates only builder-owned fields and keeps unrelated fields byte for byte', async () => {
    const ref = await seed();
    const before = await ref.get();
    const original = before.data();
    const draft = createParsedReadingDraft(original);
    draft.readingSections = draft.readingSections.filter((section) => section.key !== 'reading2');
    draft.readingSections[0].text = '<p>Зменены тэкст першага чытання.</p>';
    const result = await save(request({ id: ref.id, expectedUpdateTime: timeOf(before), form: formOf(draft) }), diagnostic);
    assert.deepEqual(result.fields, ['reading1', 'reading2']);
    const after = await ref.get();
    const { updatedAt, ...fields } = after.data();
    assert.ok(updatedAt);
    assert.deepEqual(fields, buildParsedReadingPayload(draft, original));
    assert.equal(fields.reading1.extra, 'захаваць');
    assert.equal(fields._source, 'synthetic-import');
    assert.ok(fields.createdAt.isEqual(original.createdAt));
    assert.equal(fields.reading2, undefined);
  });

  await t.test('refuses stale revisions, a revoked role, invalid nested text, missing documents and structured documents', async () => {
    const ref = await seed();
    const before = await ref.get();
    const form = formOf(createParsedReadingDraft(before.data()));
    const time = timeOf(before);
    await unchanged(ref, () => save(request({ id: ref.id, expectedUpdateTime: { ...time, nanoseconds: (time.nanoseconds + 1) % 1e9 },
      form }), diagnostic), { code: 'content-edit-conflict' });
    await unchanged(ref, () => save(request({ id: ref.id, expectedUpdateTime: time, form }, 'other'), diagnostic), { code: 'permission-denied' });
    const invalid = { ...form, readingSections: [{ ...form.readingSections[0], text: rejectedPublisherField }, form.readingSections[1]] };
    await unchanged(ref, () => save(request({ id: ref.id, expectedUpdateTime: time, form: invalid }), diagnostic),
      (error) => error.code === 'content-policy-rejected' && error.diagnostics[0].path === 'reading1.text');
    const missing = db.doc(`readings/missing-${randomUUID()}`);
    await unchanged(missing, () => save(request({ id: missing.id, expectedUpdateTime: time, form }), diagnostic),
      { code: 'content-edit-conflict' });
    for (const overrides of [{ massReadings: { schema: 1, flatSet: 'mass', sets: [] } },
      { _massReadingsRef: { doc: 'source', set: 'mass', projected: true } }]) {
      const structured = await seed(overrides);
      const snapshot = await structured.get();
      await unchanged(structured, () => save(request({ id: structured.id, expectedUpdateTime: timeOf(snapshot),
        form: formOf(createParsedReadingDraft(snapshot.data())) }), diagnostic), { code: 'reading-structure-unsupported' });
    }
  });

  await t.test('two concurrent updates from the same revision: exactly one wins', async () => {
    const ref = await seed();
    const before = await ref.get();
    const forms = ['<p>Першая рэдакцыя.</p>', '<p>Другая рэдакцыя.</p>'].map((text) => {
      const draft = createParsedReadingDraft(before.data());
      draft.readingSections[0].text = text;
      return formOf(draft);
    });
    const results = await Promise.allSettled(forms.map((form) =>
      save(request({ id: ref.id, expectedUpdateTime: timeOf(before), form }), diagnostic)));
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'content-edit-conflict');
  });
});
