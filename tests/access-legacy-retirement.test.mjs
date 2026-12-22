import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously } from 'firebase/auth';
import {
  connectFirestoreEmulator, deleteDoc, doc, getDoc, getDocs, collection,
  getFirestore, serverTimestamp, setDoc, updateDoc, writeBatch,
} from 'firebase/firestore/lite';
import { initializeApp as adminApp, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getFirestore as adminDb } from 'firebase-admin/firestore';
import { codeProof } from '../src/utils/priestCode.mjs';
import { accessSetsV2CodeProof, generateAccessSetsV2Code, parseAccessSetsV2Code } from '../src/utils/accessSetsV2Code.mjs';
import { checkSavedCode } from '../src/components/admin/accessSets/codeCheck.mjs';

// Synthetic stand-ins: A = priest only, B = priest + marian, C = an unrelated set.
const profiles = { a: ['priest'], b: ['marian', 'priest'], c: ['other'] };

test('legacy retirement keeps V2 codes, V2 grants and legacy devices working', { skip: !process.env.FIRESTORE_EMULATOR_HOST }, async t => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, /^(127\.0\.0\.1|localhost):\d+$/);
  const [host, port] = process.env.FIRESTORE_EMULATOR_HOST.split(':');
  const projectId = 'demo-rules';
  const owner = adminApp({ projectId }, 'retirement-seed');
  const seed = adminDb(owner);
  const apps = [];
  // Each named client is a separate installation with its own anonymous Auth UID.
  const installations = new Map();
  const client = async (name) => {
    if (installations.has(name)) return installations.get(name);
    const app = initializeApp({ projectId, apiKey: 'demo-key' }, 'retirement-' + name);
    apps.push(app);
    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://' + process.env.FIREBASE_AUTH_EMULATOR_HOST, { disableWarnings: true });
    const db = getFirestore(app);
    connectFirestoreEmulator(db, host, Number(port));
    const { uid } = (await signInAnonymously(auth)).user;
    installations.set(name, { db, uid });
    return installations.get(name);
  };
  const denied = operation => assert.rejects(operation, { code: 'permission-denied' });
  const metadata = uid => ({
    uid, status: 'active', deviceName: 'Synthetic', client: 'Web', platform: 'Test', label: '',
    activatedAt: serverTimestamp(), lastActiveAt: serverTimestamp(), revokedAt: null,
  });
  const codes = {};
  const activate = (db, uid, name) => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'accessActivationClaimsV2', uid), { uid, codeId: codes[name].codeId, activationProof: codes[name].proof, createdAt: serverTimestamp() });
    batch.set(doc(db, 'accessDeviceGrantsV2', uid), { ...metadata(uid), codeId: codes[name].codeId });
    return batch.commit();
  };
  const legacyProof = await codeProof('A2B3-C4D5-E6F7-G8H9-J2K3-L4M5');
  const activateLegacy = (db, uid) => {
    const batch = writeBatch(db);
    batch.set(doc(db, 'priestActivationClaims', uid), { uid, activationProof: legacyProof, createdAt: serverTimestamp() });
    batch.set(doc(db, 'priestDeviceGrants', uid), metadata(uid));
    return batch.commit();
  };
  const readable = async (db, set) => {
    try {
      await getDoc(doc(db, 'protectedPrayers', set));
      return true;
    } catch (error) {
      assert.equal(error.code, 'permission-denied', error.message);
      return false;
    }
  };
  const rights = async db => {
    const result = [];
    for (const set of ['marian', 'other', 'priest']) if (await readable(db, set)) result.push(set);
    return result;
  };
  const registry = async () => Object.fromEntries(await Promise.all(['accessCodesV2', 'accessProfilesV2'].map(async name =>
    [name, (await seed.collection(name).get()).docs.map(row => [row.id, row.data()])])));

  // t.after: the parent body returns before its subtests finish on Node 24.
  t.after(async () => {
    await Promise.all(apps.map(app => deleteApp(app)));
    await deleteAdmin(owner);
  });
  for (const name of ['accessCodesV2', 'accessProfilesV2', 'accessDeviceGrantsV2', 'accessActivationClaimsV2',
    'priestDeviceGrants', 'priestActivationClaims', 'protectedPrayers', 'admins']) {
    await seed.recursiveDelete(seed.collection(name));
  }
  await seed.doc('priestContentControl/accessSetsV2').set({ mode: 'canonical' });
  await seed.doc('admins/' + (await client('manager')).uid).set({ role: 'admin' });
  await seed.doc('priestAccess/settings').set({ activeCodeProof: legacyProof, changedAt: new Date(), helpText: '' });
  await seed.doc('priestProtectedPrayers/mirror').set({ text: 'synthetic', priestOnly: true });
  for (const set of ['marian', 'other', 'priest']) await seed.doc('protectedPrayers/' + set).set({ text: 'synthetic', effectiveAccessSets: [set] });
  for (const [name, allowedSets] of Object.entries(profiles)) {
    const { codeId, code } = generateAccessSetsV2Code('TEST', new Date('2026-12-20T00:00:00Z'));
    codes[name] = { codeId, code, proof: await accessSetsV2CodeProof(parseAccessSetsV2Code(code).canonical) };
    await seed.doc('accessProfilesV2/' + name).set({ name, status: 'active', allowedSets, revision: 1, updatedAt: new Date() });
    await seed.doc(`accessCodesV2/${codeId}`).set({ profileId: name, codeProof: codes[name].proof, label: name, status: 'active', issuedAt: new Date(), disabledAt: null });
  }
  // Devices registered before the change.
  for (const [uid, status] of [['old-legacy', 'active'], ['old-revoked', 'revoked']]) {
    const { uid: id } = await client(uid);
    await seed.doc('priestDeviceGrants/' + id).set({ uid: id, status, deviceName: 'Old', client: 'Flutter', platform: 'ios', label: '', activatedAt: new Date(0), lastActiveAt: new Date(0), revokedAt: status === 'revoked' ? new Date() : null });
  }
  const before = JSON.stringify(await registry());

  await t.test('new devices activate with the same A, B and C codes and get exactly their sets', async () => {
    for (const [name, expected] of [['a', ['priest']], ['b', ['marian', 'priest']], ['c', ['other']]]) {
      for (const generation of ['first', 'second']) {
        const { db, uid } = await client(`${generation}-${name}`);
        await activate(db, uid, name);
        assert.deepEqual(await rights(db), expected);
      }
    }
  });

  await t.test('no device can register with a legacy code, and nothing is written', async () => {
    const { db, uid } = await client('new-legacy');
    await denied(activateLegacy(db, uid));
    await denied(setDoc(doc(db, 'priestDeviceGrants', uid), metadata(uid)));
    for (const path of ['priestDeviceGrants/' + uid, 'priestActivationClaims/' + uid]) {
      assert.equal((await seed.doc(path).get()).exists, false);
    }
    assert.deepEqual(await rights(db), []);
  });

  await t.test('an existing legacy UID keeps canonical and mirror access; a revoked one is not restored', async () => {
    const { db, uid } = await client('old-legacy');
    assert.deepEqual(await rights(db), ['priest']);
    assert.equal((await getDoc(doc(db, 'priestProtectedPrayers/mirror'))).data().text, 'synthetic');
    await updateDoc(doc(db, 'priestDeviceGrants', uid), { lastActiveAt: serverTimestamp() });
    await activate(db, uid, 'c');
    assert.deepEqual(await rights(db), ['other', 'priest']);

    const revoked = await client('old-revoked');
    assert.deepEqual(await rights(revoked.db), []);
    await denied(activateLegacy(revoked.db, revoked.uid));
    await denied(updateDoc(doc(revoked.db, 'priestDeviceGrants', revoked.uid), { status: 'active', revokedAt: null }));
    await denied(deleteDoc(doc(revoked.db, 'priestDeviceGrants', revoked.uid)));
  });

  await t.test('staff can still revoke a legacy device', async () => {
    const old = await client('old-legacy');
    await updateDoc(doc((await client('manager')).db, 'priestDeviceGrants', old.uid), { status: 'revoked', revokedAt: serverTimestamp() });
    assert.deepEqual(await rights(old.db), ['other']);
  });

  await t.test('the saved-code check is read-only, limited to staff and names the right profile', async () => {
    const reader = db => async codeId => (await getDoc(doc(db, 'accessCodesV2', codeId))).data() ?? null;
    const staff = reader((await client('manager')).db);
    assert.deepEqual(await checkSavedCode(codes.b.code, staff), { result: 'match', id: codes.b.codeId, profileId: 'b', status: 'active' });
    const wrongSecret = codes.b.code.slice(0, -1) + (codes.b.code.endsWith('A') ? 'B' : 'A');
    assert.deepEqual(await checkSavedCode(wrongSecret, staff), { result: 'mismatch' });
    assert.deepEqual(await checkSavedCode(generateAccessSetsV2Code('TEST').code, staff), { result: 'mismatch' });
    assert.deepEqual(await checkSavedCode('A2B3-C4D5-E6F7-G8H9-J2K3-L4M5', staff), { result: 'legacy' });
    assert.deepEqual(await checkSavedCode('not a code', staff), { result: 'invalid' });
    for (const name of ['first-a', 'stranger']) {
      const { db } = await client(name);
      await denied(checkSavedCode(codes.a.code, reader(db)));
      await denied(getDocs(collection(db, 'accessCodesV2')));
    }
    assert.equal(JSON.stringify(await registry()), before, 'activation, lookup and revoke leave codes and profiles untouched');
  });

  await t.test('a disabled synthetic code stops new activations only', async () => {
    await seed.doc(`accessCodesV2/${codes.c.codeId}`).update({ status: 'disabled', disabledAt: new Date() });
    const late = await client('late-c');
    await denied(activate(late.db, late.uid, 'c'));
    assert.deepEqual(await rights((await client('first-c')).db), ['other']);
  });
});
