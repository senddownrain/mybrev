import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { createCatalogAuthorization } from '../functions-catalog/authorization.mjs';
import { createNovenaPublication, novenaDraftDigest } from '../functions-catalog/novena-publication.mjs';
import { createOfficeTextPatch } from '../functions-catalog/office-text-patch.mjs';
import { assertReadingCleanup } from '../scripts/cleanup-reading-structures.mjs';
import { planXiSundayPatch, XI_FIELDS } from '../scripts/liturgy/patch-xi-sunday-first-vespers.mjs';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { publisherDay, rejectedPublisherField } from './fixtures/trusted-publisher-content.mjs';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const id = 'synthetic-novena';
const block = { type: 'inline', kind: 'text', text: '**Сінтэтычны тэкст** ✠\n\nДругі абзац.' };
const definition = {
  schemaVersion: 1, novenaId: id, sourcePrayerId: id, title: 'Сінтэтычная навэнна', contentVersion: 1,
  durationDays: 1, status: 'draft', trackerEnabled: true, template: [{ type: 'daySection' }],
  days: [{ number: 1, blocks: [block] }], schedule: { type: 'manual', enabled: false, extraDates: [] },
};

test('shared callable authorization denies missing attestation and a mismatched revoked-token readback identity', async () => {
  class HttpsError extends Error {
    constructor(code, message) { super(message); this.code = code; }
  }
  const authorize = createCatalogAuthorization({ HttpsError,
    appId: 'demo',
    db: { collection: () => ({ doc: () => ({ get: async () => ({ data: () => ({ role: 'admin' }) }) }) }) },
    auth: { verifyIdToken: async (token, checkRevoked) => {
      assert.equal(checkRevoked, true);
      return { uid: token };
    } },
  });
  const request = { auth: { uid: 'editor' }, app: { appId: 'demo' }, data: { action: 'save' },
    rawRequest: { get: () => 'Bearer editor' } };
  const diagnostic = { mark() {} };
  await assert.rejects(authorize({ ...request, app: null }, diagnostic), { message: 'app-check-required' });
  await assert.rejects(authorize({ ...request, app: { appId: 'other-app' } }, diagnostic), { message: 'app-check-required' });
  await assert.rejects(authorize({ ...request, rawRequest: { get: () => 'Bearer other-user' } }, diagnostic),
    { message: 'editor-session-invalid' });
  await authorize(request, diagnostic);
});

function fixture(initial = {}) {
  const state = new Map(Object.entries({ 'admins/editor': { role: 'admin' }, [`prayers/${id}`]: { text: 'Малітва.' }, ...initial }));
  const writes = [];
  const ref = (path) => ({ path, id: path.split('/').at(-1) });
  const snap = (doc) => ({ id: doc.id, exists: state.has(doc.path), data: () => state.get(doc.path) });
  const db = {
    collection: (collection) => ({ collection, doc: (key) => ref(`${collection}/${key}`) }),
    getAll: async (...refs) => refs.map(snap),
    async runTransaction(work) {
      const pending = [];
      const result = await work({
        getAll: db.getAll,
        async get(target) {
          if (target.path) return snap(target);
          return { docs: [...state.keys()].filter((path) => path.startsWith(`${target.collection}/`)).map((path) => snap(ref(path))) };
        },
        set(target, value) { pending.push([target.path, value]); },
      });
      for (const [path, value] of pending) { state.set(path, value); writes.push(path); }
      return result;
    },
  };
  const publish = createNovenaPublication({ db, authorize: async () => {}, serverTimestamp: () => 'timestamp' });
  const invoke = (data = {}, uid = 'editor') => publish({ auth: { uid }, data: {
    action: 'save', definition, policyVersion: POLICY_VERSION, expectedDraftDigest: null, ...data,
  } }, { mark() {} });
  return { invoke, state, writes };
}

test('novena publication preserves the exact nested Markdown and derives private metadata server-side', async () => {
  const draft = { ...definition, importHash: 'synthetic-origin', updatedBy: 'previous-editor' };
  const { invoke, state, writes } = fixture({ [`novenaDrafts/${id}`]: draft });
  const expectedDraftDigest = novenaDraftDigest(draft);
  assert.deepEqual(await invoke({ expectedDraftDigest, definition: { ...definition, contentVersion: 900 } }), { contentVersion: 1 });
  assert.equal(state.get(`novenaDefinitions/${id}`).days[0].blocks[0].text, block.text);
  assert.equal(state.get(`novenaDrafts/${id}`).updatedBy, 'editor');
  assert.equal(state.get(`novenaDrafts/${id}`).importHash, draft.importHash);
  assert.equal(Object.hasOwn(state.get(`novenaDefinitions/${id}`), 'importHash'), false);
  assert.deepEqual(writes, [`novenaDefinitions/${id}`, `novenaDrafts/${id}`]);
  await assert.rejects(invoke({ expectedDraftDigest }), { code: 'draft-conflict' });
  assert.equal(writes.length, 2);
});

test('novena refusals leave both documents intact and identify the block', async () => {
  const { invoke, state, writes } = fixture();
  await assert.rejects(invoke({}, 'other-user'), { code: 'permission-denied' });
  await assert.rejects(invoke({ policyVersion: 'unknown' }), { code: 'novena-request-invalid' });
  await assert.rejects(invoke({ definition: { ...definition, updatedBy: 'other-user' } }), { code: 'novena-request-invalid' });
  await assert.rejects(invoke({ definition: { ...definition, days: [{ number: 1,
    blocks: [{ ...block, text: '[Сінтэтычная пазнака](#missing)' }],
  }] } }), (error) => {
    assert.equal(error.code, 'content-policy-rejected');
    assert.ok(error.diagnostics.length);
    for (const { code, path } of error.diagnostics) {
      assert.deepEqual({ code, path }, { code: 'anchor-invalid', path: 'days[0].blocks[0].text' });
    }
    return true;
  });
  for (const collection of ['priestProtectedPrayers', 'protectedPrayers']) {
    state.set(`${collection}/${id}`, { text: 'Закрыты запіс.' });
    await assert.rejects(invoke(), { code: 'novena-publication-blocked' });
    state.delete(`${collection}/${id}`);
  }
  state.set(`priestProtectedCategories/closed`, { prayerIds: [id] });
  await assert.rejects(invoke(), { code: 'novena-publication-blocked' });
  assert.deepEqual(writes, []);
});

test('reading cleanup checks retained structured variants and rejects unknown update fields', () => {
  const text = '<p>Сінтэтычнае чытанне.</p>';
  const fixed = { reading1: { text } };
  const document = { massReadings: { sets: [{ sections: [{ alternatives: [{ text }] }] }] } };
  assert.doesNotThrow(() => assertReadingCleanup(document, fixed));
  assert.throws(() => assertReadingCleanup(document, { ...fixed, unexpected: text }), { code: 'reading-cleanup-field-unregistered' });
  document.massReadings.sets[0].sections[0].alternatives[0].text = rejectedPublisherField;
  assert.throws(() => assertReadingCleanup(document, fixed), (error) =>
    error.code === 'content-policy-rejected' && error.diagnostics[0].path === 'massReadings.sets[0].sections[0].alternatives[0].text');
});

test('first Vespers patch keeps its mask and refuses a retained invalid seasonal variant', () => {
  const source = Object.fromEntries(XI_FIELDS.map((field) => [field, publisherDay.laudesAnt1]));
  assert.deepEqual(planXiSundayPatch(publisherDay, source).updates, source);
  assert.throws(() => planXiSundayPatch({ ...publisherDay,
    _seasonalVariants: { advent: { laudesAnt1: rejectedPublisherField } },
  }, source), (error) => error.code === 'content-policy-rejected'
    && error.diagnostics[0].path === '_seasonalVariants.advent.laudesAnt1');
});

const localEmulator = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u.test(process.env.FIRESTORE_EMULATOR_HOST);
test('Firestore Emulator commits both novena records and serializes Office text patches', { skip: !localEmulator }, async () => {
  const projectId = 'demo-direct-writer';
  const app = initializeApp({ projectId }, projectId);
  const db = getFirestore(app);
  const doc = (path) => db.doc(path);
  const createRequest = (data, uid = 'editor') => ({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data }, auth: { uid } });
  const diagnostic = { mark() {} };
  const options = { db, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp };
  try {
    await seedReleaseBarrier(db);
    await doc('admins/editor').set({ role: 'admin' });
    await doc(`prayers/${id}`).set({ text: 'Сінтэтычны зыходны тэкст.' });
    const publish = createNovenaPublication(options);
    await publish(createRequest({ definition, expectedDraftDigest: null }), diagnostic);
    assert.equal((await doc(`novenaDefinitions/${id}`).get()).get('days')[0].blocks[0].text, block.text);
    const draft = (await doc(`novenaDrafts/${id}`).get()).data();
    assert.equal(draft.updatedBy, 'editor');
    assert.ok(draft.updatedAt instanceof Object);

    const proper = doc('liturgicalProperTexts/synthetic-proper');
    const original = { _schema: 2, checked: false, ...publisherDay };
    await proper.set(original);
    const patch = createOfficeTextPatch(options);
    const body = { collection: 'liturgicalProperTexts', id: proper.id,
      fields: [{ field: 'laudesAnt1', before: original.laudesAnt1, after: '<p>Зменены антыфон.</p>' }] };
    await assert.rejects(patch(createRequest(body, 'another-user'), diagnostic), { code: 'permission-denied' });
    await assert.rejects(patch(createRequest({ ...body, fields: [{ field: 'checked', before: null, after: 'true' }] }), diagnostic),
      { code: 'office-patch-invalid' });
    await assert.rejects(patch(createRequest({ ...body, fields: [{ ...body.fields[0], after: rejectedPublisherField }] }), diagnostic),
      { code: 'content-policy-rejected' });
    assert.deepEqual((await proper.get()).data(), original);
    const patchResults = await Promise.allSettled([patch(createRequest(body), diagnostic), patch(createRequest(body), diagnostic)]);
    assert.equal(patchResults.filter(({ status }) => status === 'fulfilled').length, 1);
    assert.equal(patchResults.find(({ status }) => status === 'rejected').reason.code, 'content-edit-conflict');
    assert.deepEqual((await proper.get()).data(), { ...original, laudesAnt1: body.fields[0].after });
  } finally {
    await deleteApp(app);
  }
});
