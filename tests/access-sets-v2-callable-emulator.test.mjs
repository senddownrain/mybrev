import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { initializeApp as initializeAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getAuth as adminAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously, signInWithEmailAndPassword } from 'firebase/auth';
import { catalogContentHash } from '../scripts/lib/access-sets-v2-content-values.mjs';
import { bindCanonicalCatalogCallable } from '../functions-catalog/bind.mjs';
import { canonicalCatalogErrorMessage, catalogSaveNeedsVerification } from '../src/utils/canonicalCatalogErrors.mjs';

const mode = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const projectId = 'demo-s4-catalog';
const loopback = /^(127\.0\.0\.1|localhost):\d+$/;
const staged = '../reports/access-sets-v2-s4/callable-source/functions-catalog/index.mjs';

test('callable diagnostics distinguish runtime access, conflicts and ambiguous commits without logging payloads', async () => {
  class HttpsError extends Error {
    constructor(code, message, details) {
      super(message);
      Object.assign(this, { code, details });
    }
  }
  const logs = [];
  let step = 'snapshot';
  let failure = Object.assign(new Error('synthetic private data'), { code: 7 });
  const call = bindCanonicalCatalogCallable({
    onCall: (_, handler) => handler,
    HttpsError,
    reportError: (record) => logs.push(record),
    loadHandler: async () => (_, diagnostic) => { diagnostic.mark('save', step); throw failure; },
  });
  const request = { data: { action: 'save', edits: [{ kind: 'categories', patch: { name: 'synthetic private data' } }] } };
  await assert.rejects(call(request), (error) => {
    assert.equal(error.code, 'internal');
    assert.equal(error.message, 'catalog-runtime-access-denied');
    assert.equal(error.details.requestId, logs[0].requestId);
    assert.equal(logs[0].backendCode, 'permission-denied');
    assert.match(canonicalCatalogErrorMessage(error), /Сервер каталога не мае патрэбнага доступу/);
    assert.equal(catalogSaveNeedsVerification(error), false);
    return true;
  });
  step = 'plan';
  failure = new TypeError('Do not know how to serialize a BigInt');
  await assert.rejects(call(request), { code: 'internal' });
  assert.equal(logs[1].reason, 'bigint-json-serialization');
  assert.equal(logs[1].exception, 'TypeError');
  step = 'commit';
  failure = Object.assign(new Error('synthetic private data'), { code: 14 });
  await assert.rejects(call(request), (error) => error.code === 'unavailable' && catalogSaveNeedsVerification(error));
  failure = Object.assign(new Error('synthetic private data'), { code: 10 });
  await assert.rejects(call(request), (error) => error.code === 'aborted' && !catalogSaveNeedsVerification(error));
  assert.equal(logs.every((entry) => entry.action === 'save' && entry.operation === 'categories'
    && entry.stage === 'save' && entry.durationMs >= 0), true);
  assert.equal(JSON.stringify(logs).includes('synthetic private data'), false);
});

test('catalog callable boundary and real Auth/Firestore transactions', { skip: !mode || !authHost }, async (t) => {
  assert.match(mode, loopback);
  assert.match(authHost, loopback);
  process.env.GCLOUD_PROJECT = projectId;
  const { canonicalCatalog } = await import(staged);

  const runtime = canonicalCatalog.__endpoint;
  assert.equal(runtime.minInstances, 0);
  assert.equal(runtime.maxInstances, 2);
  assert.equal(runtime.concurrency, 1);
  assert.equal(runtime.serviceAccountEmail, 'mybrev-catalog-writer@ibreviaryby.iam.gserviceaccount.com');

  const app = initializeAdmin({ projectId }, 'catalog-callable-test-admin');
  const db = getFirestore(app);
  const auth = adminAuth(app);
  const clientApps = [];
  t.after(async () => {
    await Promise.all(clientApps.map((client) => deleteApp(client)));
    await db.terminate();
    await deleteAdmin(app);
  });

  async function signIn(role, anonymous = false) {
    const name = 'callable-' + clientApps.length;
    const client = initializeApp({ projectId, apiKey: 'demo-key' }, name);
    clientApps.push(client);
    const clientAuth = getAuth(client);
    connectAuthEmulator(clientAuth, 'http://' + authHost, { disableWarnings: true });
    const email = name + '@example.test';
    const password = 'Synthetic-password-only';
    if (!anonymous) await auth.createUser({ email, password });
    const { user } = anonymous ? await signInAnonymously(clientAuth) : await signInWithEmailAndPassword(clientAuth, email, password);
    if (role) await db.doc('admins/' + user.uid).set(role);
    const token = await user.getIdToken();
    return { uid: user.uid, token, claims: await auth.verifyIdToken(token) };
  }
  const [editor, ordinary, anon, superadmin] = await Promise.all([
    // Each client app name is allocated synchronously before the first await.
    signIn({ role: 'admin' }),
    signIn(null),
    signIn({ role: 'superadmin' }, true),
    signIn({ role: 'superadmin' }),
  ]);

  const body = { title: 'Synthetic approved catalog row', text: 'Synthetic original' };
  const batch = db.batch();
  for (const [path, payload] of [
    ['accessSetsV2/marian', { status: 'active' }],
    ['priestContentControl/accessSetsV2', { mode: 'legacy' }],
    ['priestContentControl/state', { version: 0, lockUid: '' }],
    ['protectedPrayers/fixture', { ...body, accessSchemaVersion: 2, accessSets: ['marian'],
      effectiveAccessSets: ['marian'], contentHash: catalogContentHash(body) }],
    ['accessSetsV2/marian/prayers/fixture', {}],
  ]) batch.set(db.doc(path), payload);
  await batch.commit();

  const config = JSON.parse(readFileSync(new URL('../firebase.s4-catalog.json', import.meta.url), 'utf8'));
  const callableUrl = `http://127.0.0.1:${config.emulators.functions.port}/${projectId}/europe-west1/canonicalCatalog`;
  // The Functions Emulator decodes the subject into request.app.appId. A
  // production callable verifies App Check's signature and token claims.
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const attestation = `${encode({ alg: 'none', typ: 'JWT' })}.${encode({ sub: 'synthetic-app' })}.local-only`;
  async function invoke(actor, data, appCheck = attestation) {
    const response = await fetch(callableUrl, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(actor && { authorization: 'Bearer ' + actor.token }),
        ...(appCheck && { 'X-Firebase-AppCheck': appCheck }),
      },
      body: JSON.stringify({ data }),
    });
    const reply = await response.json();
    if (response.ok) return reply.result;
    const code = reply.error.status.toLowerCase().replaceAll('_', '-');
    throw Object.assign(new Error(reply.error.message), { code, status: response.status, details: reply.error.details });
  }
  const edits = [{ kind: 'prayers', action: 'update', id: 'fixture', patch: { text: 'Synthetic edited' } }];
  const previewRequest = { action: 'preview', edits };
  await assert.rejects(invoke(undefined, previewRequest), { code: 'unauthenticated', message: 'editor-auth-required' });
  await assert.rejects(invoke(editor, previewRequest, null), { code: 'unauthenticated', status: 401 });
  await assert.rejects(invoke(editor, previewRequest, 'synthetic-invalid-attestation'), { code: 'unauthenticated', status: 401 });
  await assert.rejects(invoke(anon, previewRequest), { code: 'unauthenticated', message: 'editor-auth-required' });
  await assert.rejects(invoke(ordinary, previewRequest), { code: 'permission-denied' });
  await assert.rejects(invoke(editor, { action: 'restore' }), { code: 'invalid-argument' });
  await assert.rejects(invoke(editor, previewRequest), { code: 'failed-precondition', message: 'canonical-writer-locked' });

  await db.doc('priestContentControl/accessSetsV2').update({ mode: 'canonical' });
  const preview = await invoke(editor, previewRequest);
  assert.equal(preview.writes, 1);
  assert.equal(preview.committedVersion, null);
  assert.equal((await db.doc('protectedPrayers/fixture').get()).data().text, body.text);
  const save = { action: 'save', edits, expectedVersion: preview.version, planDigest: preview.planDigest };
  const receipt = await invoke(editor, save);
  assert.equal(receipt.committedVersion, 1);
  assert.deepEqual(await invoke(editor, { action: 'verify', expectedVersion: 1, afterDigest: preview.afterDigest }),
    { version: 1, parity: 'verified' });
  await assert.rejects(invoke(editor, save), { code: 'aborted', message: 'content-snapshot-drift' });
  const raw = (await db.doc('protectedPrayers/fixture').get()).data();
  assert.equal(raw.text, edits[0].patch.text);
  assert.equal(raw.contentHash, catalogContentHash(raw));
  assert.equal((await db.doc('priestProtectedPrayers/fixture').get()).exists, false);

  const categoryEdits = [{ kind: 'categories', id: 's8-category', action: 'create',
    patch: { name: 'Synthetic category', tags: ['s8-marian'], accessSets: ['marian'] } }];
  const category = await invoke(editor, { action: 'preview', edits: categoryEdits });
  await invoke(editor, { action: 'save', edits: categoryEdits, expectedVersion: category.version, planDigest: category.planDigest });
  const draftRef = db.doc('prayerDrafts/s8-draft');
  await draftRef.set({
    draftId: 's8-draft', title: 'Synthetic draft', text: 'Synthetic unsaved draft',
    tags: ['s8-marian'], source: 'Synthetic source', textFormat: 'mybrev-markdown', status: 'draft', version: 1,
  });
  const draft = { id: draftRef.id, expectedVersion: 1, accessSets: ['marian'],
    patch: { text: 'Synthetic confirmed draft text' } };
  const previewDraft = await invoke(editor, { action: 'preview', draft });
  assert.equal(previewDraft.id, 'd_s8-draft');
  assert.equal((await draftRef.get()).data().status, 'draft');
  const saveDraft = { action: 'save', draft, expectedVersion: previewDraft.version, planDigest: previewDraft.planDigest };
  const draftReceipt = await invoke(editor, saveDraft);
  const [publishedDraft, payload, audit, version, catalogAudit] = await db.getAll(
    draftRef, db.doc('protectedPrayers/d_s8-draft'), draftRef.collection('audit').doc('publish-v2-2'),
    db.doc('priestContentControl/state'),
    db.doc('priestContentControl/accessSetsV2/catalogAudit/' + draftReceipt.committedVersion),
  );
  assert.equal(publishedDraft.data().status, 'published');
  assert.equal(publishedDraft.data().version, 2);
  assert.equal(payload.data().text, draft.patch.text);
  assert.equal(payload.data().sourceDraftId, draftRef.id);
  assert.equal(audit.data().targetPrayerId, payload.id);
  assert.equal(catalogAudit.data().action, 'publish-draft');
  for (const sibling of [payload, audit, version, catalogAudit]) assert.ok(publishedDraft.updateTime.isEqual(sibling.updateTime));
  assert.equal((await db.doc('prayers/d_s8-draft').get()).exists, false);
  assert.equal((await db.doc('priestProtectedPrayers/d_s8-draft').get()).exists, false);
  assert.deepEqual(await invoke(editor, { action: 'verify', draft, expectedVersion: draftReceipt.committedVersion,
    planDigest: previewDraft.planDigest, afterDigest: previewDraft.afterDigest }),
  { version: draftReceipt.committedVersion, parity: 'verified', id: payload.id });
  await assert.rejects(invoke(editor, saveDraft), { code: 'aborted' });
  assert.equal((await draftRef.collection('audit').get()).size, 1);
  const staleRef = db.doc('prayerDrafts/s8-stale');
  await staleRef.set({ ...publishedDraft.data(), draftId: 's8-stale', title: 'Synthetic stale draft',
    status: 'draft', version: 1, targetPrayerId: '' });
  const stale = { id: staleRef.id, expectedVersion: 1, accessSets: ['marian'] };
  const stalePreview = await invoke(editor, { action: 'preview', draft: stale });
  await staleRef.update({ version: 2 });
  await assert.rejects(invoke(editor, { action: 'save', draft: stale, expectedVersion: stalePreview.version,
    planDigest: stalePreview.planDigest }), { code: 'aborted', message: 'draft-conflict' });
  assert.equal((await db.doc('protectedPrayers/d_s8-stale').get()).exists, false);
  assert.equal((await staleRef.collection('audit').get()).size, 0);

  async function commit(change, actor = editor) {
    const review = await invoke(actor, { action: 'preview', ...change });
    assert.equal(review.committedVersion, null);
    assert.match(review.planDigest, /^[a-f0-9]{64}$/);
    assert.match(review.afterDigest, /^[a-f0-9]{64}$/);
    const saved = await invoke(actor, { action: 'save', ...change, expectedVersion: review.version, planDigest: review.planDigest });
    assert.equal(saved.planDigest, review.planDigest);
    assert.equal(saved.afterDigest, review.afterDigest);
    assert.equal(saved.committedVersion, review.version + Number(Boolean(change.draft || review.writes)));
    const verified = await invoke(actor, {
      action: 'verify', expectedVersion: saved.committedVersion, afterDigest: review.afterDigest,
      ...(change.draft && { draft: { id: change.draft.id, expectedVersion: change.draft.expectedVersion }, planDigest: review.planDigest }),
    });
    assert.equal(verified.version, saved.committedVersion);
    assert.equal(verified.parity, 'verified');
    return saved;
  }
  const edit = (kind, id, action, patch) => ({ kind, id, action, ...(patch && { patch }) });
  const apply = (...edits) => commit({ edits });
  await db.doc('accessSetsV2/priest').set({ status: 'active' });
  for (const scope of ['public', 'priest', 'marian']) {
    const accessSets = scope === 'public' ? [] : [scope];
    const root = 'p0-root-' + scope;
    const child = 'p0-child-' + scope;
    const spare = 'p0-spare-' + scope;
    const id = 'p0-prayer-' + scope;
    const name = 'Test tag ' + scope;
    const renamed = name + ' renamed';
    const category = db.doc((scope === 'public' ? 'prayerCategories/' : 'protectedCategories/') + child);
    const prayer = db.doc((scope === 'public' ? 'prayers/' : 'protectedPrayers/') + id);
    const { impact: { id: tagId } } = await commit({ tagChange: { type: 'create', name } }, superadmin);
    await apply(edit('categories', root, 'create', { name: root, accessSets }), edit('categories', spare, 'create', { name: spare, accessSets }),
      edit('categories', child, 'create', { name: child, parentId: root, tags: [name] }));
    await assert.rejects(invoke(editor, { action: 'preview', edits: [edit('categories', root, 'delete')] }),
      { code: 'failed-precondition', message: 'category-has-children' });
    const { impact } = await invoke(editor, { action: 'preview', tagChange: { type: 'delete', id: tagId } });
    assert.equal(impact.blocked, false);
    assert.equal(impact.categories[0].losesSelector, true);
    await apply(edit('prayers', id, 'create', { title: id, text: 'Synthetic text for ' + scope, accessSets }));
    await apply(edit('categories', child, 'update', { name: child + ' renamed', prayerIds: [id] }));
    assert.deepEqual((await category.get()).data().prayerIds, [id]);
    await apply(edit('categories', child, 'update', { prayerIds: [], tags: [], parentId: spare }));
    assert.deepEqual((await category.get()).data().prayerIds, []);
    assert.equal((await category.get()).data().parentId, spare);
    await apply(edit('categories', child, 'update', { tags: [name] }),
      edit('prayers', id, 'update', { text: 'Edited ' + scope, tags: [name], categoryIds: [child] }));
    await commit({ tagChange: { type: 'rename', id: tagId, name: renamed } });
    for (const visibleInFilters of [false, true]) {
      await commit({ tagChange: { type: 'visibility', id: tagId, visibleInFilters } });
      assert.equal((await prayer.get()).data().prayerTagRefs[0].visibleInFilters, visibleInFilters);
      assert.deepEqual((await prayer.get()).data().categoryIds, [child]);
      assert.deepEqual((await category.get()).data().tags, [renamed]);
    }
    if (scope !== 'public') {
      assert.equal((await db.doc('prayers/' + id).get()).exists, false);
      assert.equal((await db.doc('accessSetsV2/' + scope + '/prayers/' + id).get()).exists, true);
    }
    assert.equal((await db.doc('priestProtectedPrayers/' + id).get()).exists, scope === 'priest');
    const draftId = 'p0-draft-' + scope;
    const storedDraft = db.doc('prayerDrafts/' + draftId);
    await storedDraft.set({ title: draftId, text: 'Synthetic draft ' + scope, tags: [renamed],
      source: 'Synthetic source', textFormat: 'mybrev-markdown', status: 'draft', version: 1 });
    await storedDraft.update({ text: 'Synthetic updated draft ' + scope, version: 2 });
    const published = await commit({ draft: { id: draftId, expectedVersion: 2, accessSets } });
    assert.equal((await storedDraft.get()).data().status, 'published');
    assert.equal((await db.doc('prayers/' + published.id).get()).exists, scope === 'public');
    assert.equal((await db.doc('priestProtectedPrayers/' + published.id).get()).exists, scope === 'priest');
    await apply(edit('prayers', id, 'delete'), edit('prayers', published.id, 'delete'),
      edit('categories', child, 'delete'), edit('categories', root, 'delete'), edit('categories', spare, 'delete'));
    assert.equal((await prayer.get()).exists, false);
    assert.equal((await category.get()).exists, false);
    assert.equal((await commit({ tagChange: { type: 'delete', id: tagId } })).impact.blocked, false);
  }

  await auth.updateUser(editor.uid, { disabled: true });
  await assert.rejects(invoke(editor, previewRequest), { code: 'unauthenticated', message: 'editor-session-invalid' });
  await auth.updateUser(editor.uid, { disabled: false });
  const revoked = await signIn({ role: 'admin' });
  // Auth compares whole seconds. Revoke at a later second than auth_time.
  const waitMs = (revoked.claims.auth_time + 1) * 1000 - Date.now();
  if (waitMs > 0) await new Promise((resolve) => setTimeout(resolve, waitMs + 25));
  await auth.revokeRefreshTokens(revoked.uid);
  await assert.rejects(invoke(revoked, previewRequest), { code: 'unauthenticated', message: 'editor-session-invalid' });
  await db.doc('admins/' + editor.uid).delete();
  await assert.rejects(invoke(editor, previewRequest), { code: 'permission-denied' });
});
