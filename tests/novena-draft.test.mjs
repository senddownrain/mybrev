import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createNovenaDraftSave, createNovenaUnpublish, validDraftInput } from '../functions-catalog/novena-draft.mjs';
import { createNovenaPublication, novenaDraftDigest } from '../functions-catalog/novena-publication.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';

const diagnostic = { mark() {} };
const request = (data, uid = 'editor') => ({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data }, auth: { uid } });
const text = '**Сінтэтычны тэкст** ✠\n\nДругі абзац з «двукоссем» і апострофам ’.';
const invalidText = '[Сінтэтычная пазнака](#missing)';
const draftOf = (id, overrides = {}) => ({
  schemaVersion: 1, novenaId: id, sourcePrayerId: id, title: 'Сінтэтычная навэнна', durationDays: 2, status: 'draft',
  trackerEnabled: true, template: [{ type: 'daySection' }, { type: 'section', prayerId: '', heading: '', occurrence: 1 }],
  days: [{ number: 1, blocks: [{ type: 'inline', kind: 'text', text }] },
    { number: 2, blocks: [{ type: 'inline', kind: 'rubric', text: '' }, { type: 'prayer', prayerId: '' }] }],
  schedule: { type: 'fixedFeast', enabled: false, extraDates: ['2027-13-01'], month: 3, day: '', offsetDays: -9 },
  blockers: ['day-headings:1,2'], ...overrides,
});
const noFirestore = { collection: () => assert.fail('Unexpected Firestore access'), runTransaction: () => assert.fail('Unexpected transaction') };
const authorize = async ({ auth }) => {
  if (auth.uid !== 'editor') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
};

test('draft request validation, unauthorized calls and unknown policy fail before Firestore', async () => {
  const save = createNovenaDraftSave({ db: noFirestore, authorize, serverTimestamp: () => 'now' });
  const draft = draftOf('synthetic');
  assert.equal(validDraftInput(draft), true);
  await assert.rejects(save(request({ draft, expectedDraftDigest: null }, 'other'), diagnostic), { code: 'permission-denied' });
  await assert.rejects(save(request({ draft, expectedDraftDigest: null, policyVersion: 'unknown' }), diagnostic), { code: 'novena-draft-invalid' });
  for (const field of ['contentVersion', 'everPublished', 'importHash', 'updatedAt', 'updatedBy']) {
    await assert.rejects(save(request({ draft: { ...draft, [field]: 1 }, expectedDraftDigest: null }), diagnostic),
      { code: 'novena-draft-invalid' }, field);
  }
  for (const invalid of [
    { ...draft, status: 'published' }, { ...draft, sourcePrayerId: 'other' }, { ...draft, title: ' ' },
    { ...draft, durationDays: 3 }, { ...draft, days: [draft.days[1], draft.days[0]] },
    { ...draft, template: [{ type: 'inline', kind: 'text', text: 1 }] },
    { ...draft, days: [{ number: 1, blocks: [{ type: 'daySection' }] }, draft.days[1]] },
    { ...draft, schedule: { ...draft.schedule, type: 'unknown' } }, { ...draft, schedule: { ...draft.schedule, extra: 1 } },
    { ...draft, blockers: [{}] }, { ...draft, novenaId: 'a/b', sourcePrayerId: 'a/b' },
  ]) await assert.rejects(save(request({ draft: invalid, expectedDraftDigest: null }), diagnostic), { code: 'novena-draft-invalid' });
  await assert.rejects(save(request({ draft, expectedDraftDigest: 'x' }), diagnostic), { code: 'novena-draft-invalid' });
  await assert.rejects(save(request({ draft, expectedDraftDigest: null, extra: true }), diagnostic), { code: 'novena-draft-invalid' });
  await assert.rejects(save(request({ draft: { ...draft, days: [draft.days[0], { number: 2, blocks: [draft.days[1].blocks[1],
    { type: 'inline', kind: 'text', text: invalidText }] }] }, expectedDraftDigest: null }), diagnostic), (error) => {
    assert.equal(error.code, 'content-policy-rejected');
    assert.deepEqual([...new Set(error.diagnostics.map(({ path }) => path))], ['days[1].blocks[1].text']);
    return true;
  });
});

test('unpublish request validation fails before Firestore', async () => {
  const unpublish = createNovenaUnpublish({ db: noFirestore, authorize, serverTimestamp: () => 'now' });
  const valid = { novenaId: 'synthetic', expectedContentVersion: 1, expectedUpdateTime: { seconds: 1, nanoseconds: 0 }, expectedDraftDigest: null };
  await assert.rejects(unpublish(request(valid, 'other'), diagnostic), { code: 'permission-denied' });
  for (const invalid of [{ policyVersion: 'unknown' }, { expectedContentVersion: 0 }, { expectedUpdateTime: { seconds: 1 } },
    { expectedUpdateTime: { seconds: 1, nanoseconds: 1e9 } }, { expectedDraftDigest: undefined }, { novenaId: '' }, { force: true }]) {
    await assert.rejects(unpublish(request({ ...valid, ...invalid }), diagnostic), { code: 'novena-unpublish-invalid' });
  }
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('novena draft save and unpublish on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId: 'demo-direct-writer' }, 'novena-draft-candidate');
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await db.doc('admins/editor').set({ role: 'admin' });
  const options = { db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp };
  const save = createNovenaDraftSave(options);
  const unpublish = createNovenaUnpublish(options);
  const publish = createNovenaPublication(options);
  const refs = (id) => [db.doc(`novenaDrafts/${id}`), db.doc(`novenaDefinitions/${id}`)];
  async function unchanged(id, run, error) {
    const before = await db.getAll(...refs(id));
    await assert.rejects(run, error);
    const after = await db.getAll(...refs(id));
    after.forEach((snapshot, index) => {
      assert.equal(snapshot.exists, before[index].exists);
      assert.deepEqual(snapshot.data(), before[index].data());
      if (snapshot.exists) assert.ok(snapshot.updateTime.isEqual(before[index].updateTime));
    });
  }

  await t.test('creates and updates an incomplete draft with server metadata and exact bytes', async () => {
    const id = `synthetic-${randomUUID()}`;
    const draft = draftOf(id);
    const created = await save(request({ draft, expectedDraftDigest: null }), diagnostic);
    const [stored, published] = await db.getAll(...refs(id));
    const { updatedAt, ...record } = stored.data();
    assert.ok(updatedAt);
    assert.equal(published.exists, false);
    assert.deepEqual(record, { ...draft, contentVersion: 1, updatedBy: 'editor' });
    assert.equal(record.days[0].blocks[0].text, text);
    assert.equal(created.draftDigest, novenaDraftDigest(stored.data()));
    await stored.ref.update({ importHash: 'synthetic-origin' });
    const next = { ...draft, title: 'Новая назва', blockers: [] };
    await save(request({ draft: next, expectedDraftDigest: novenaDraftDigest((await stored.ref.get()).data()) }), diagnostic);
    const updated = (await stored.ref.get()).data();
    assert.equal(updated.title, next.title);
    assert.equal(updated.importHash, 'synthetic-origin');
    assert.deepEqual(updated.blockers, []);
  });

  await t.test('rejects invalid nested text, stale digests, expected absence and a revoked role without writing', async () => {
    const id = `synthetic-${randomUUID()}`;
    const draft = draftOf(id);
    await save(request({ draft, expectedDraftDigest: null }), diagnostic);
    const digest = novenaDraftDigest((await refs(id)[0].get()).data());
    const invalid = { ...draft, template: [{ type: 'inline', kind: 'text', text: invalidText }] };
    await unchanged(id, () => save(request({ draft: invalid, expectedDraftDigest: digest }), diagnostic),
      (error) => error.code === 'content-policy-rejected' && error.diagnostics[0].path === 'template[0].text');
    await unchanged(id, () => save(request({ draft, expectedDraftDigest: null }), diagnostic), { code: 'draft-conflict' });
    await unchanged(id, () => save(request({ draft, expectedDraftDigest: 'a'.repeat(64) }), diagnostic), { code: 'draft-conflict' });
    await unchanged(id, () => save(request({ draft, expectedDraftDigest: digest }, 'other'), diagnostic), { code: 'permission-denied' });
  });

  await t.test('two concurrent saves from the same revision: exactly one wins', async () => {
    const id = `synthetic-${randomUUID()}`;
    const results = await Promise.allSettled(['Першая', 'Другая'].map((title) =>
      save(request({ draft: draftOf(id, { title }), expectedDraftDigest: null }), diagnostic)));
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'draft-conflict');
  });

  await t.test('unpublish deletes only the definition and keeps tracker versions increasing', async () => {
    const id = `synthetic-${randomUUID()}`;
    await db.doc(`prayers/${id}`).set({ text: 'Сінтэтычны зыходны тэкст.' });
    const complete = { ...draftOf(id), durationDays: 1, template: [{ type: 'daySection' }], days: [draftOf(id).days[0]],
      schedule: { type: 'manual', enabled: false, extraDates: [] }, blockers: [] };
    await save(request({ draft: complete, expectedDraftDigest: null }), diagnostic);
    const { blockers: _blockers, ...definition } = complete;
    let digest = novenaDraftDigest((await refs(id)[0].get()).data());
    await publish(request({ definition, expectedDraftDigest: digest }), diagnostic);
    const [draftRef, publishedRef] = refs(id);
    const published = await publishedRef.get();
    digest = novenaDraftDigest((await draftRef.get()).data());
    const valid = { novenaId: id, expectedContentVersion: 1, expectedDraftDigest: digest,
      expectedUpdateTime: { seconds: published.updateTime.seconds, nanoseconds: published.updateTime.nanoseconds } };
    await unchanged(id, () => unpublish(request({ ...valid, expectedUpdateTime: { ...valid.expectedUpdateTime,
      nanoseconds: (valid.expectedUpdateTime.nanoseconds + 1) % 1e9 } }), diagnostic), { code: 'novena-unpublish-conflict' });
    await unchanged(id, () => unpublish(request({ ...valid, expectedContentVersion: 2 }), diagnostic), { code: 'novena-unpublish-conflict' });
    await unchanged(id, () => unpublish(request({ ...valid, expectedDraftDigest: null }), diagnostic), { code: 'novena-unpublish-conflict' });
    await unchanged(id, () => unpublish(request(valid, 'other'), diagnostic), { code: 'permission-denied' });

    const results = await Promise.allSettled([unpublish(request(valid), diagnostic), unpublish(request(valid), diagnostic)]);
    assert.equal(results.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(results.find(({ status }) => status === 'rejected').reason.code, 'novena-unpublish-conflict');
    assert.equal((await publishedRef.get()).exists, false);
    const draft = (await draftRef.get()).data();
    assert.equal(draft.everPublished, true);
    assert.equal(draft.contentVersion, 1);
    assert.equal(draft.days[0].blocks[0].text, text);
    assert.equal((await db.doc(`prayers/${id}`).get()).get('text'), 'Сінтэтычны зыходны тэкст.');

    // A later save keeps the history and a new publication gets a higher version.
    await save(request({ draft: complete, expectedDraftDigest: novenaDraftDigest(draft) }), diagnostic);
    assert.equal((await draftRef.get()).get('everPublished'), true);
    await publish(request({ definition, expectedDraftDigest: novenaDraftDigest((await draftRef.get()).data()) }), diagnostic);
    assert.equal((await publishedRef.get()).get('contentVersion'), 2);
  });

  await t.test('unpublish without a draft creates one from the published definition', async () => {
    const id = `synthetic-${randomUUID()}`;
    const { blockers: _blockers, ...definition } = { ...draftOf(id), durationDays: 1, days: [draftOf(id).days[0]] };
    const published = { ...definition, status: 'published', contentVersion: 4 };
    const publishedRef = refs(id)[1];
    await publishedRef.set(published);
    const { updateTime } = await publishedRef.get();
    const result = await unpublish(request({ novenaId: id, expectedContentVersion: 4, expectedDraftDigest: null,
      expectedUpdateTime: { seconds: updateTime.seconds, nanoseconds: updateTime.nanoseconds } }), diagnostic);
    assert.equal(result.contentVersion, 4);
    const { updatedAt, ...draft } = (await refs(id)[0].get()).data();
    assert.ok(updatedAt);
    assert.deepEqual(draft, { ...published, status: 'draft', blockers: [], everPublished: true, updatedBy: 'editor' });
    assert.equal(result.draftDigest, novenaDraftDigest(draft));
  });
});
