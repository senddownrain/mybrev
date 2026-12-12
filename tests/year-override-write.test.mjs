import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { checkYearOverrideBody, createYearOverrideWrite, YEAR_OVERRIDES } from '../functions-catalog/year-override-write.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { yearOverrideDocument } from '../src/utils/ordo/yearOverrideDocument.mjs';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const diagnostic = { mark() {} };
const reason = 'Сінтэтычная прычына: перанос з-за нядзелі Посту.';
const draft = { year: 2026, scope: 'belarus', action: 'move', targetCelebrationId: 'synthetic-celebration',
  originalDate: '2026-03-19', effectiveDate: '2026-03-20', reason };
const request = (data, uid = 'editor') => ({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data }, auth: { uid } });
const time = { seconds: 1, nanoseconds: 0 };

test('the trusted builder stores the same body as the Web editor', () => {
  const body = yearOverrideDocument({ ...draft, id: 'client-id', createdAt: 'client', extra: 'dropped', dioceseId: 'minsk' });
  assert.deepEqual(body, { year: 2026, scope: 'belarus', targetCelebrationId: 'synthetic-celebration', action: 'move',
    originalDate: '2026-03-19', effectiveDate: '2026-03-20', from: '2026-03-19', to: '2026-03-20', reason,
    source: 'manual', status: 'confirmed', enabled: true });
  assert.doesNotThrow(() => checkYearOverrideBody(body));
  assert.throws(() => checkYearOverrideBody({ ...body, reason: ' ' }), { code: 'year-override-rejected' });
  assert.throws(() => checkYearOverrideBody({ ...body, effectiveDate: '2027-01-01' }), { code: 'year-override-rejected' });
  assert.throws(() => checkYearOverrideBody({ ...body, reason: 'a\u0000b' }), { code: 'year-override-rejected' });
  assert.throws(() => checkYearOverrideBody({ ...body, celebration: { 'bad.key': 'x' } }), { code: 'year-override-rejected' });
  assert.throws(() => checkYearOverrideBody({ ...body, createdAt: 'x' }), { code: 'year-override-rejected' });
});

test('rejects unauthorized and malformed requests before Firestore', async () => {
  const db = { collection: () => assert.fail('Unexpected Firestore access') };
  const write = createYearOverrideWrite({ db, serverTimestamp: () => 'ts', authorize: ({ auth }) => {
    if (auth.uid !== 'editor') throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' });
  } });
  await assert.rejects(write(request({ operation: 'save', id: null, expectedUpdateTime: null, override: draft }, 'other'), diagnostic), { code: 'permission-denied' });
  for (const data of [
    { operation: 'save', id: null, expectedUpdateTime: null, override: draft, policyVersion: 'unknown' },
    { operation: 'save', id: null, expectedUpdateTime: time, override: draft },
    { operation: 'save', id: 'x', expectedUpdateTime: null, override: draft },
    { operation: 'save', id: 'x', expectedUpdateTime: { seconds: 1 }, override: draft },
    { operation: 'save', id: 'a/b', expectedUpdateTime: time, override: draft },
    { operation: 'save', id: null, expectedUpdateTime: null, override: draft, createdAt: 'client' },
    { operation: 'setEnabled', id: 'x', expectedUpdateTime: time, enabled: 'yes' },
    { operation: 'delete', id: null, expectedUpdateTime: null },
    { action: 'delete', operation: 'delete', id: 'x', expectedUpdateTime: time },
    { operation: 'replace', id: 'x', expectedUpdateTime: time },
  ]) await assert.rejects(write(request(data), diagnostic), { code: 'year-override-invalid' }, JSON.stringify(data));
  await assert.rejects(write(request({ operation: 'save', id: null, expectedUpdateTime: null, override: { ...draft, reason: '' } }), diagnostic),
    { code: 'year-override-rejected' });
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('year override candidate on the Firestore Emulator', { skip: !localEmulator }, async (t) => {
  const app = initializeApp({ projectId: 'demo-direct-writer' }, `year-override-${randomUUID()}`);
  const db = getFirestore(app);
  t.after(() => deleteApp(app));
  await seedReleaseBarrier(db);
  await db.doc('admins/editor').set({ role: 'admin' });
  const write = createYearOverrideWrite({ db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp });
  const ref = (id) => db.collection(YEAR_OVERRIDES).doc(id);

  await t.test('creates with a server id and server timestamps only', async () => {
    const result = await write(request({ operation: 'save', id: null, expectedUpdateTime: null,
      override: { ...draft, id: 'client-id', createdAt: '2000-01-01' } }), diagnostic);
    assert.notEqual(result.id, 'client-id');
    const stored = (await ref(result.id).get()).data();
    assert.equal(stored.reason, reason);
    assert.ok(stored.createdAt.toDate() > new Date('2020-01-01'));
    assert.equal(stored.createdAt.isEqual(stored.updatedAt), true);
    assert.ok(Number.isSafeInteger(result.updateTime.seconds));
  });

  async function seed(extra = {}) {
    const id = `synthetic-${randomUUID()}`;
    await ref(id).set({ ...yearOverrideDocument(draft), createdAt: FieldValue.serverTimestamp(), ...extra });
    const snapshot = await ref(id).get();
    return { id, before: snapshot.data(), updateTime: { seconds: snapshot.updateTime.seconds, nanoseconds: snapshot.updateTime.nanoseconds } };
  }

  await t.test('full save replaces the body, keeps the server createdAt and drops stale fields', async () => {
    const { id, before, updateTime } = await seed({ legacyField: 'removed by replacement' });
    await write(request({ operation: 'save', id, expectedUpdateTime: updateTime, override: { ...draft, effectiveDate: '2026-03-21', createdAt: 'client' } }), diagnostic);
    const stored = (await ref(id).get()).data();
    assert.equal(stored.effectiveDate, '2026-03-21');
    assert.equal(stored.to, '2026-03-21');
    assert.ok(stored.createdAt.isEqual(before.createdAt));
    assert.equal(Object.hasOwn(stored, 'legacyField'), false);
  });

  await t.test('stale revision, missing record and invalid body write nothing', async () => {
    const { id, before, updateTime } = await seed();
    const stale = { seconds: updateTime.seconds, nanoseconds: (updateTime.nanoseconds + 1) % 1e9 };
    await assert.rejects(write(request({ operation: 'save', id, expectedUpdateTime: stale, override: draft }), diagnostic), { code: 'content-edit-conflict' });
    await assert.rejects(write(request({ operation: 'delete', id, expectedUpdateTime: stale }), diagnostic), { code: 'content-edit-conflict' });
    await assert.rejects(write(request({ operation: 'setEnabled', id: `${id}-missing`, expectedUpdateTime: updateTime, enabled: false }), diagnostic), { code: 'content-edit-conflict' });
    await assert.rejects(write(request({ operation: 'save', id, expectedUpdateTime: updateTime, override: { ...draft, scope: 'diocese' } }), diagnostic), { code: 'year-override-rejected' });
    const after = await ref(id).get();
    assert.deepEqual(after.data(), before);
    assert.equal(after.updateTime.seconds, updateTime.seconds);
    assert.equal(after.updateTime.nanoseconds, updateTime.nanoseconds);
    assert.equal((await ref(`${id}-missing`).get()).exists, false);
  });

  await t.test('enable toggle changes only enabled and updatedAt; delete is exact', async () => {
    const { id, before, updateTime } = await seed();
    const result = await write(request({ operation: 'setEnabled', id, expectedUpdateTime: updateTime, enabled: false }), diagnostic);
    const stored = (await ref(id).get()).data();
    const { enabled, updatedAt, ...rest } = stored;
    assert.equal(enabled, false);
    assert.ok(updatedAt);
    const { enabled: _was, ...beforeRest } = before;
    assert.deepEqual(rest, beforeRest);
    await write(request({ operation: 'delete', id, expectedUpdateTime: result.updateTime }), diagnostic);
    assert.equal((await ref(id).get()).exists, false);
  });

  await t.test('two concurrent saves from the same revision: exactly one commits', async () => {
    const { id, updateTime } = await seed();
    const results = await Promise.allSettled(['2026-03-22', '2026-03-23'].map((effectiveDate) =>
      write(request({ operation: 'save', id, expectedUpdateTime: updateTime, override: { ...draft, effectiveDate } }), diagnostic)));
    assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal(results.find((item) => item.status === 'rejected').reason.code, 'content-edit-conflict');
  });

  await t.test('role is checked again inside the transaction', async () => {
    const { id, before, updateTime } = await seed();
    await db.doc('admins/revoked').set({ role: 'none' });
    await assert.rejects(write(request({ operation: 'delete', id, expectedUpdateTime: updateTime }, 'revoked'), diagnostic), { code: 'permission-denied' });
    assert.deepEqual((await ref(id).get()).data(), before);
  });
});
