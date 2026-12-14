import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createOfficeBatchSave, plannedDay, validOfficeBatch } from '../functions-catalog/office-batch-save.mjs';
import { OFFICE_CONTENT_FIELDS } from '../src/constants/officeFields.js';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { sparseUpdatePayload } from '../src/utils/liturgicalEditorSources.js';
import { rejectedPublisherField } from './fixtures/trusted-publisher-content.mjs';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const diagnostic = { mark() {} };
const request = (data, uid = 'editor') => ({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data }, auth: { uid } });
const time = { seconds: 1, nanoseconds: 0 };
const hymn = '<p>Сінтэтычны гімн з апострофам ’ і націскам а́.</p>';
const noFirestore = { collection: () => assert.fail('Unexpected Firestore access'), runTransaction: () => assert.fail('Unexpected transaction') };
const authorize = async ({ auth }) => {
  if (auth.uid !== 'editor') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
};

test('batch validation, unauthorized calls and unknown policy fail before Firestore', async () => {
  const save = createOfficeBatchSave({ db: noFirestore, authorize, deleteField: () => 'delete' });
  const merge = { day: { mode: 'merge', id: 'synthetic', expectedUpdateTime: time, fields: { laudesHymn: hymn } } };
  assert.equal(validOfficeBatch(request(merge).data), true);
  await assert.rejects(save(request(merge, 'other'), diagnostic), { code: 'permission-denied' });
  for (const invalid of [
    { policyVersion: 'unknown' }, {}, { day: null }, { extra: 1, ...merge },
    { day: { ...merge.day, fields: { _celebrationId: 'x' } } }, { day: { ...merge.day, fields: { updatedAt: 1 } } },
    { day: { ...merge.day, fields: { laudesHymn: { nested: 1 } } } }, { day: { ...merge.day, expectedUpdateTime: undefined } },
    { day: { mode: 'create', fields: {} } }, { day: { mode: 'create', id: 'chosen', fields: { laudesHymn: hymn } } },
    { day: { mode: 'sparse', collection: 'readings', id: 'x', expectedUpdateTime: time, fields: {} } },
    { day: { mode: 'sparse', collection: 'liturgicalProperTexts', id: 'x', expectedUpdateTime: time, fields: { _schema: 2 } } },
    { day: { mode: 'sparse', collection: 'liturgicalProperTexts', id: 'x', expectedUpdateTime: time, fields: {},
      fieldRules: { laudesHymn: { source: 'unknown' } } } },
    { day: { mode: 'delete', id: 'x', expectedUpdateTime: time } },
    { invitatoriums: [{ id: 'i', expectedUpdateTime: time, fields: { title: 'x' } }] },
    { invitatoriums: [{ id: 'i', expectedUpdateTime: time, fields: { invitatoriumPs1: hymn } },
      { id: 'i', expectedUpdateTime: time, fields: { invitatoriumPs1: hymn } }] },
    { completorium: { id: 'c', expectedUpdateTime: time, fields: { laudesHymn: hymn } } },
  ]) {
    const data = Object.hasOwn(invalid, 'policyVersion') ? { ...merge, ...invalid } : invalid;
    await assert.rejects(save(request(data), diagnostic), { code: 'office-batch-invalid' }, JSON.stringify(invalid));
  }
});

test('planned records match DayEditor semantics', () => {
  const stored = { _schema: 2, laudesHymn: '<p>Old</p>', vesperPr: '<p>Пр</p>', _fieldRules: { vesperHymn: { ref: 'laudesHymn' } }, _templates: ['a'] };
  const edited = { ...stored, laudesHymn: '<p>New</p>', vesperPr: '', _fieldRules: {} };
  const { set, remove } = sparseUpdatePayload(stored, edited, ['feastComment', ...OFFICE_CONTENT_FIELDS]);
  const final = plannedDay({ mode: 'sparse', fields: { laudesHymn: '<p>New</p>', vesperPr: '' }, fieldRules: {} }, stored);
  assert.deepEqual(final, { _schema: 2, _templates: ['a'], ...set });
  assert.deepEqual(remove, ['vesperPr']);
  assert.deepEqual(plannedDay({ mode: 'merge', fields: { laudesHymn: '<p>x</p>' } }, { checked: 'yes', vesperPr: 'p' }),
    { checked: false, vesperPr: 'p', laudesHymn: '<p>x</p>', allowedAlleluia: true });
  assert.deepEqual(plannedDay({ mode: 'create', fields: { laudesHymn: '' } }), { laudesHymn: '', allowedAlleluia: true, checked: false });
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('Office batch candidate on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId: 'demo-direct-writer' }, 'office-batch-candidate');
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await seedReleaseBarrier(db);
  await db.doc('admins/editor').set({ role: 'admin' });
  const save = createOfficeBatchSave({ db, authorize: async () => {}, deleteField: FieldValue.delete });
  const timeOf = (snapshot) => ({ seconds: snapshot.updateTime.seconds, nanoseconds: snapshot.updateTime.nanoseconds });

  async function seed() {
    const key = randomUUID();
    const day = db.doc(`days/synthetic-${key}`);
    const proper = db.doc(`liturgicalProperTexts/synthetic-${key}`);
    const inv = db.doc(`invitatoriums/synthetic-${key}`);
    const comp = db.doc(`completoriums/synthetic-${key}`);
    const batch = db.batch();
    batch.set(day, { _periodType: 'ordinary', _dayOfWeek: 2, laudesHymn: '<p>Гімн.</p>', vesperPr: '<p>Малітва.</p>',
      sectionsFound: ['laudes'], _source: 'synthetic', allowedAlleluia: true });
    batch.set(proper, { _schema: 2, _celebrationId: 'synthetic', _templates: ['pastors'], laudesHymn: '<p>Уласны гімн.</p>',
      vesperPr: '<p>Уласная малітва.</p>', _fieldRules: { vesperHymn: { ref: 'laudesHymn' } }, checked: false });
    batch.set(inv, { title: 'Псальм 95', invitatoriumPs1: '<p>Прыйдзіце.</p>', invitatoriumPs2: '<p>Бо Пан.</p>' });
    batch.set(comp, { compHymn: '<p>Вячэрні гімн.</p>', compPr: '<p>Малітва.</p>', order: 3 });
    await batch.commit();
    const snapshots = await db.getAll(day, proper, inv, comp);
    const times = Object.fromEntries(['day', 'proper', 'inv', 'comp'].map((name, index) => [name, timeOf(snapshots[index])]));
    return { day, proper, inv, comp, times, refs: [day, proper, inv, comp] };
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

  await t.test('saves a merged day, an invitatorium and a completorium together with masks and readback', async () => {
    const s = await seed();
    const result = await save(request({
      day: { mode: 'merge', id: s.day.id, expectedUpdateTime: s.times.day, fields: { laudesHymn: hymn, checked: true } },
      invitatoriums: [{ id: s.inv.id, expectedUpdateTime: s.times.inv, fields: { invitatoriumPs2: '<p>Зменена.</p>' } }],
      completorium: { id: s.comp.id, expectedUpdateTime: s.times.comp, fields: { compHymn: hymn } },
    }), diagnostic);
    assert.deepEqual(result.written.map(({ path, fields }) => [path, fields]), [
      [s.day.path, ['checked', 'laudesHymn']], [s.inv.path, ['invitatoriumPs2']], [s.comp.path, ['compHymn']]]);
    const [day, , inv, comp] = await db.getAll(...s.refs);
    assert.deepEqual(day.data(), { _periodType: 'ordinary', _dayOfWeek: 2, laudesHymn: hymn, vesperPr: '<p>Малітва.</p>',
      sectionsFound: ['laudes'], _source: 'synthetic', allowedAlleluia: true, checked: true });
    assert.deepEqual(inv.data(), { title: 'Псальм 95', invitatoriumPs1: '<p>Прыйдзіце.</p>', invitatoriumPs2: '<p>Зменена.</p>' });
    assert.deepEqual(comp.data(), { compHymn: hymn, compPr: '<p>Малітва.</p>', order: 3 });
    assert.deepEqual(result.written[0].updateTime, timeOf(day));
  });

  await t.test('sparse Proper changes only own overrides and rules, with explicit removals', async () => {
    const s = await seed();
    const result = await save(request({ day: { mode: 'sparse', collection: 'liturgicalProperTexts', id: s.proper.id,
      expectedUpdateTime: s.times.proper, fields: { laudesHymn: hymn, vesperPr: '' }, fieldRules: { laudesPr: { source: 'common' } } } }),
    diagnostic);
    assert.deepEqual(result.written[0].fields, ['_fieldRules', 'laudesHymn', 'vesperPr']);
    assert.deepEqual((await s.proper.get()).data(), { _schema: 2, _celebrationId: 'synthetic', _templates: ['pastors'],
      laudesHymn: hymn, _fieldRules: { laudesPr: { source: 'common' } }, checked: false });
    const day = await s.day.get();
    await unchanged([s.day], () => save(request({ day: { mode: 'sparse', collection: 'days', id: s.day.id,
      expectedUpdateTime: timeOf(day), fields: { laudesHymn: hymn } } }), diagnostic), { code: 'office-batch-invalid' });
  });

  await t.test('creates a new day with an auto ID and normalized flags', async () => {
    const fields = { _periodType: 'lent', _periodWeekNumber: null, _dayOfWeek: 3, _feastName: '', laudesHymn: hymn, vesperPr: '' };
    const result = await save(request({ day: { mode: 'create', fields } }), diagnostic);
    assert.equal(result.written[0].created, true);
    const created = await db.doc(result.written[0].path).get();
    assert.match(created.id, /^[A-Za-z0-9]{20}$/u);
    assert.deepEqual(created.data(), { ...fields, allowedAlleluia: true, checked: false });
  });

  await t.test('a failing part leaves every document unwritten', async () => {
    const s = await seed();
    const day = { mode: 'merge', id: s.day.id, expectedUpdateTime: s.times.day, fields: { laudesHymn: hymn } };
    await unchanged(s.refs, () => save(request({ day,
      completorium: { id: s.comp.id, expectedUpdateTime: s.times.comp, fields: { compPr: rejectedPublisherField } } }), diagnostic),
    (error) => error.code === 'content-policy-rejected' && error.diagnostics[0].path === 'compPr');
    await unchanged(s.refs, () => save(request({ day, invitatoriums: [{ id: s.inv.id,
      expectedUpdateTime: { ...s.times.inv, nanoseconds: (s.times.inv.nanoseconds + 1) % 1e9 }, fields: { invitatoriumPs1: hymn } }] }),
    diagnostic), { code: 'content-edit-conflict' });
    const missing = `missing-${randomUUID()}`;
    await unchanged(s.refs, () => save(request({ day, completorium: { id: missing, expectedUpdateTime: s.times.comp,
      fields: { compHymn: hymn } } }), diagnostic), { code: 'content-edit-conflict' });
    await unchanged(s.refs, () => save(request({ day: { ...day, fields: { laudesHymn: rejectedPublisherField } } }), diagnostic),
      (error) => error.code === 'content-policy-rejected' && error.diagnostics[0].path === 'laudesHymn');
    await unchanged(s.refs, () => save(request({ day }, 'other'), diagnostic), { code: 'permission-denied' });
  });

  await t.test('two concurrent batches from the same revisions: exactly one wins', async () => {
    const s = await seed();
    const results = await Promise.allSettled(['<p>Першы.</p>', '<p>Другі.</p>'].map((text) => save(request({
      day: { mode: 'merge', id: s.day.id, expectedUpdateTime: s.times.day, fields: { laudesHymn: text } },
      completorium: { id: s.comp.id, expectedUpdateTime: s.times.comp, fields: { compHymn: text } },
    }), diagnostic)));
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'content-edit-conflict');
    const [day, , , comp] = await db.getAll(...s.refs);
    assert.equal(day.get('laudesHymn'), comp.get('compHymn'));
  });
});
