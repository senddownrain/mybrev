import test from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously } from 'firebase/auth';
import { collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, setDoc } from 'firebase/firestore/lite';
import { initializeApp as initAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getFirestore as adminFirestore, FieldValue } from 'firebase-admin/firestore';
import { createExclusiveAccess } from '../functions-catalog/exclusive-access.mjs';
import { createAccessSetsV2Gateway, exclusiveRoot } from '../src/services/accessSetsV2Gateway.mjs';
import { createAccessSetsCatalogSession } from '../src/services/accessSetsCatalogSession.mjs';
import { catalogChange, assertChange } from '../src/utils/editorial/changes.mjs';
import { publicPrayerRows, buildPublicPrayerCatalog } from '../src/utils/publicPrayerCatalog.mjs';
import { accessSetsV2CodeProof, parseAccessSetsV2Code } from '../src/utils/accessSetsV2Code.mjs';

const scope = 'superadmin_only';
const marker = 'synthetic exclusive content';
const denied = promise => assert.rejects(promise, { code: 'permission-denied' });
const device = { deviceName: 'Synthetic device', client: 'Web', platform: 'test' };
const firestore = process.env.FIRESTORE_EMULATOR_HOST;
const auth = process.env.FIREBASE_AUTH_EMULATOR_HOST;
class HttpsError extends Error {
  constructor(code, message) { super(message); this.code = code; }
}

test('Publisher, manifest and Hosting projection exclude even a misplaced exclusive row and its references', () => {
  const prayers = [{ id: 'plain', title: 'Public', text: 'Public' },
    { id: 'hidden', accessLevel: scope, text: marker }, { id: 'sx-' + 'a'.repeat(32), text: marker }];
  const categories = [{ id: 'public', name: 'Public', prayerIds: prayers.map(row => row.id) },
    { id: 'restricted', accessLevel: scope, name: marker }];
  assert.throws(() => catalogChange('prayers', 'hidden', 'create', null, prayers[1]), { code: 'protected-change' });
  assert.throws(() => assertChange({ schemaVersion: 1, type: 'catalog', action: 'create', collection: 'prayers',
    documentId: prayers[2].id, before: null, patch: { text: marker } }), { code: 'protected-change' });
  const safe = publicPrayerRows({ prayers, categories });
  assert.deepEqual(safe.categories[0].prayerIds, ['plain']);
  assert.deepEqual(safe.prayers.map(p => p.id), ['plain']);
  assert.ok(!JSON.stringify(buildPublicPrayerCatalog({ prayers, categories })).includes(marker));
});

test('exclusive V2 callable and SDK isolation in DEV emulators', { skip: !firestore || !auth }, async t => {
  for (const host of [firestore, auth]) assert.match(host, /^(127\.0\.0\.1|localhost):[0-9]+$/);
  const projectId = process.env.ACCESS_DEV_EMULATOR === '1' ? 'malitounik-dev' : 'demo-rules';
  const apps = [];
  const admin = initAdmin({ projectId }, 'exclusive-fixtures');
  const db = adminFirestore(admin);
  db.settings({ useBigInt: true });
  const mode = db.doc('priestContentControl/accessSetsV2');
  const previous = await mode.get();
  t.after(async () => {
    if (previous.exists) await mode.set(previous.data());
    else await mode.delete();
    await Promise.all(apps.map(app => deleteApp(app)));
    await deleteAdmin(admin);
  });
  await db.recursiveDelete(db.doc('accessExclusiveV2/catalog'));
  const key = randomBytes(32).toString('hex');
  const identities = new Map();
  const handler = createExclusiveAccess({ db, HttpsError, appId: 'test-web', timestamp: FieldValue.serverTimestamp,
    secret: () => key, auth: {
      verifyIdToken: async token => identities.get(token),
      getUser: async uid => ({ email: identities.get(uid).email, emailVerified: identities.get(uid).verified ?? true }),
    } });
  async function client(email) {
    const app = initializeApp({ projectId, apiKey: 'demo' }, 'exclusive-' + apps.length);
    apps.push(app);
    const instance = getAuth(app);
    connectAuthEmulator(instance, 'http://' + auth, { disableWarnings: true });
    const [host, port] = firestore.split(':');
    const sdk = getFirestore(app);
    connectFirestoreEmulator(sdk, host, Number(port));
    const uid = (await signInAnonymously(instance)).user.uid;
    identities.set(uid, { uid, email, email_verified: true });
    const call = (data, overrides) => handler({
      auth: { uid, token: { firebase: { sign_in_provider: email ? 'password' : 'anonymous' } } },
      rawRequest: { get: () => 'Bearer ' + uid, res: { set: (_, value) => assert.equal(value, 'private, no-store') } },
      app: { appId: 'test-web' }, data: { scope, ...data }, ...overrides,
    });
    return { uid, sdk, call, gateway: createAccessSetsV2Gateway(sdk, call) };
  }
  const owner = await client('senddownrain@gmail.com');
  const editor = await client('other@example.test');
  const reader = await client();
  const stranger = await client();
  const call = owner.call;
  await db.doc('admins/' + owner.uid).set({ role: 'admin' });
  await db.doc('admins/' + editor.uid).set({ role: 'superadmin' });
  await mode.set({ mode: 'canonical' });
  assert.equal((await call({ action: 'capability' })).authorized, true);
  await denied(editor.call({ action: 'capability' }));
  await denied(editor.call({ action: 'list' }));
  await denied(call({ action: 'list' }, { app: null }));
  identities.get(owner.uid).verified = false;
  await denied(call({ action: 'capability' }));
  identities.get(owner.uid).verified = true;
  identities.get(owner.uid).email_verified = false;
  await denied(call({ action: 'capability' }));
  await denied(call({ action: 'list' }));
  identities.get(owner.uid).email_verified = true;
  await denied(setDoc(doc(editor.sdk, 'admins', owner.uid), { role: 'admin' }));
  const save = (kind, fields) => call({ action: 'save', kind, accessLevel: scope, revision: 0, published: true, ...fields });
  const prayer = (name, published = true) => save('prayers', { name, published, text: marker });
  const { id: first } = await prayer('First');
  const { id: second } = await prayer('Second');
  const { id: hidden } = await prayer('Other');
  const { id: draft } = await prayer('Draft', false);
  const { id: book } = await save('categories', { name: 'Book', prayerIds: [first, draft] });
  const profile = { name: 'Private profile', categories: [book], prayers: [second], status: 'active' };
  const { id: profileId } = await save('profiles', profile);
  const issue = { action: 'issue', label: 'Synthetic', profileId, expiresAt: null, maxActivations: 1 };
  const { codeId } = await call(issue);
  const { code } = await call({ action: 'copy', codeId });
  const path = exclusiveRoot + 'protectedPrayers/' + first;
  const textRef = db.doc(path + '/private/text');
  assert.ok(!(JSON.stringify((await textRef.get()).data())).includes(marker));
  assert.equal((await call({ action: 'editor', id: first })).text, marker);
  assert.ok(!JSON.stringify(await call({ action: 'list' })).includes(marker));
  for (const action of ['list', 'editor', 'copy', 'issue', 'save', 'delete', 'disable', 'read']) {
    await denied(editor.call({ action, codeId, profileId, id: first, kind: 'prayers' }));
  }
  await denied(stranger.gateway.readContent('prayers', first));
  await assert.rejects(reader.call({ action: 'list' }), { code: 'unauthenticated' });
  await denied(reader.call({ action: 'activate', ...device, codeId, activationProof: '0'.repeat(64) }));
  await denied(reader.call({ action: 'read', kind: 'prayers', id: first }, { app: { appId: 'unknown' } }));
  await reader.gateway.activate(reader.uid, code, device);
  const rights = await reader.gateway.readEntitlements(reader.uid);
  assert.equal(rights.profileId, profileId);
  assert.equal(rights.allowedSets.length, 1);
  const session = createAccessSetsCatalogSession({ confirm: async () => ({
    mode: 'canonical', uid: reader.uid, gateway: reader.gateway, allowedSets: rights.allowedSets,
  }) });
  const result = await session.catalog();
  assert.deepEqual(result.content.prayers.map(item => item.id).sort(), [first, second].sort());
  assert.deepEqual(result.content.categories[0].prayerIds, [first]);
  assert.equal(result.content.prayers[0].text, marker);
  for (const id of [hidden, draft]) await denied(reader.gateway.readContent('prayers', id));
  const parsed = parseAccessSetsV2Code(code);
  const activate = { action: 'activate', ...device, codeId, activationProof: await accessSetsV2CodeProof(parsed.canonical) };
  await denied(stranger.call(activate));
  await assert.rejects(reader.call({ action: 'list' }), { code: 'unauthenticated' });
  await denied(setDoc(doc(reader.sdk, 'admins', reader.uid), { role: 'superadmin' }));
  for (const name of [path, textRef.path, exclusiveRoot + 'accessCodesV2/' + codeId,
    exclusiveRoot + 'accessProfilesV2/' + profileId, exclusiveRoot + 'accessDeviceGrantsV2/' + reader.uid,
    'accessActivationClaimsV2/' + reader.uid]) {
    await denied(getDoc(doc(editor.sdk, name)));
    await denied(getDocs(collection(editor.sdk, name.slice(0, name.lastIndexOf('/')))));
    await denied(setDoc(doc(editor.sdk, name), {}));
  }
  await denied(getDoc(doc(reader.sdk, textRef.path)));
  const projection = exclusiveRoot + 'accessProfilesV2/' + profileId + '/client/entitlements';
  await denied(getDoc(doc(stranger.sdk, projection)));
  await denied(getDoc(doc(editor.sdk, projection)));
  await save('profiles', { ...profile, id: profileId, revision: 1, categories: [] });
  await denied(reader.gateway.readContent('prayers', first));
  const changed = await reader.gateway.readEntitlements(reader.uid);
  assert.notDeepEqual(changed.allowedSets, rights.allowedSets);
  session.reconcile({ uid: reader.uid, mode: 'canonical', allowedSets: changed.allowedSets });
  assert.equal(session.retains('prayers', first), false);
  await call({ action: 'disable', codeId });
  await denied(reader.gateway.readEntitlements(reader.uid));
  await denied(reader.gateway.readContent('prayers', second));
  await reader.gateway.revokeOwn(reader.uid);
  assert.equal((await reader.gateway.readGrant(reader.uid)).status, 'revoked');
  const next = await call(issue);
  const original = await call({ action: 'copy', codeId: next.codeId });
  await db.doc(exclusiveRoot + 'accessCodesV2/' + next.codeId).update({ expiresAt: new Date(0) });
  await denied(stranger.call({ ...activate, ...next,
    activationProof: await accessSetsV2CodeProof(parseAccessSetsV2Code(original.code).canonical) }));
  const fresh = await call(issue);
  const copied = await call({ action: 'copy', codeId: fresh.codeId });
  await stranger.gateway.activate(stranger.uid, copied.code, device);
  assert.equal((await stranger.gateway.readContent('prayers', second)).text, marker);
  await call({ action: 'revokeDevice', uid: stranger.uid });
  await denied(stranger.gateway.readContent('prayers', second));
  assert.equal((await stranger.gateway.readGrant(stranger.uid)).status, 'revoked');
  await call({ action: 'delete', kind: 'prayers', id: first, revision: 1 });
  assert.equal((await textRef.get()).exists, false);
  if (process.env.ACCESS_UI_SMOKE === '1') {
    const { smokeExclusivePanel } = await import('./ui/exclusive-admin.mjs');
    await t.test('Chrome: create, publish, assign and issue', () => smokeExclusivePanel(call));
  }
});
