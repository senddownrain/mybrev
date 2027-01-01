import test from 'node:test';
import assert from 'node:assert/strict';
import { initializeApp, deleteApp } from 'firebase/app';
import { connectAuthEmulator, getAuth, signInAnonymously } from 'firebase/auth';
import {
  collection, connectFirestoreEmulator, doc, getDoc, getDocs, getFirestore, limit, query,
  serverTimestamp, setDoc, updateDoc, where, writeBatch,
} from 'firebase/firestore/lite';
import { initializeApp as initAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getFirestore as adminFirestore } from 'firebase-admin/firestore';
import { createAccessSetsV2Admin } from '../src/services/accessSetsV2Admin.mjs';
import { codeFixture } from './fixtures/access-codes-callable.mjs';
import { createAccessSetsV2Gateway } from '../src/services/accessSetsV2Gateway.mjs';
import { accessSetsV2CodeProof, parseAccessSetsV2Code } from '../src/utils/accessSetsV2Code.mjs';

const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const projectId = 'demo-rules';
const loopback = /^(127\.0\.0\.1|localhost):[0-9]+$/;
const deny = promise => assert.rejects(promise, { code: 'permission-denied' });
const device = { deviceName: 'Synthetic test device', client: 'Web', platform: 'test' };

async function readStatus(client, status) {
  assert.equal((await client.gateway.readGrant(client.uid))?.status, status);
}

test('Access Sets V2 authorization in local Auth and Firestore emulators', {
  skip: !firestoreHost || !authHost,
}, async t => {
  assert.match(firestoreHost, loopback, 'Firestore must be local');
  assert.match(authHost, loopback, 'Auth must be local');
  const [host, port] = firestoreHost.split(':');
  const apps = [];
  const seedApp = initAdmin({ projectId }, 'access-sets-v2-fixtures');
  const seed = adminFirestore(seedApp);
  t.after(async () => {
    await Promise.all(apps.map(app => deleteApp(app)));
    await deleteAdmin(seedApp);
  });

  async function client(anonymous = true) {
    const app = initializeApp({ projectId, apiKey: 'demo-key' }, 'access-sets-client-' + apps.length);
    apps.push(app);
    const auth = getAuth(app);
    connectAuthEmulator(auth, 'http://' + authHost, { disableWarnings: true });
    const db = getFirestore(app);
    connectFirestoreEmulator(db, host, Number(port));
    const uid = anonymous ? (await signInAnonymously(auth)).user.uid : null;
    return { db, uid, gateway: createAccessSetsV2Gateway(db) };
  }

  const [guest, ordinary, oldPriest, priest, marian, combined, manager, editor, wrong, afterRotation] =
    await Promise.all([client(false), ...Array.from({ length: 9 }, () => client())]);
  await Promise.all([
    seed.doc('admins/' + manager.uid).set({ role: 'admin' }),
    seed.doc('admins/' + editor.uid).set({ name: 'Legacy admin fixture' }),
    seed.doc('priestDeviceGrants/' + oldPriest.uid).set({ uid: oldPriest.uid, status: 'active' }),
  ]);
  const invoke = codeFixture(seed);
  const admin = createAccessSetsV2Admin(manager.db, data => invoke(manager.uid, data));
  async function issue(input) {
    const { codeId } = await admin.issueCode(input);
    return { codeId, ...await admin.copyCode(codeId) };
  }
  const setMode = mode => seed.doc('priestContentControl/accessSetsV2').set({ mode });
  const get = (actor, path) => getDoc(doc(actor.db, path));
  const list = (actor, path) => getDocs(collection(actor.db, path));
  const readerPaths = ['protectedPrayers', 'protectedCategories'];

  await admin.saveSet('priest', { name: 'Synthetic Priest' });
  await admin.saveSet('marian', { name: 'Synthetic Marian' });
  for (const [id, allowedSets] of [['priest', ['priest']], ['marian', ['marian']], ['both', ['priest', 'marian']]]) {
    assert.equal(await admin.saveProfile(id, { name: id, status: 'active', allowedSets }), 1);
  }
  const priestCode = await issue({ profileId: 'priest', prefix: 'PRST' });
  const marianCode = await issue({ profileId: 'marian', prefix: 'MARI' });
  const combinedCode = await issue({ profileId: 'both', prefix: 'BOTH' });

  const content = seed.batch();
  content.set(seed.doc('prayers/s1-public'), { text: 'Synthetic public prayer' });
  content.set(seed.doc('priestProtectedPrayers/s1-priest'), { text: 'Synthetic legacy prayer' });
  for (const [kind, path] of [['prayers', 'protectedPrayers'], ['categories', 'protectedCategories']]) {
    for (const [id, sets] of [['s1-priest', ['priest']], ['s1-marian', ['marian']], ['s1-multi', ['priest', 'marian']]]) {
      content.set(seed.doc(path + '/' + id), { title: 'Synthetic content', effectiveAccessSets: sets });
      for (const setId of sets) content.set(seed.doc('accessSetsV2/' + setId + '/' + kind + '/' + id), {});
    }
  }
  await content.commit();

  await t.test('default rollout uses legacy and requires explicit canonical mode for V2', async () => {
    assert.equal(await oldPriest.gateway.readMode(), 'legacy');
    assert.ok((await get(oldPriest, 'priestProtectedPrayers/s1-priest')).exists());
    await deny(get(oldPriest, 'protectedPrayers/s1-priest'));
    await assert.rejects(priest.gateway.activate(priest.uid, priestCode.code, device), { code: 'activation-denied' });
    assert.equal(await priest.gateway.readGrant(priest.uid), null);
    const publicPrayer = doc(editor.db, 'prayers/s1-public');
    const state = doc(editor.db, 'priestContentControl/state');
    const legacyWrite = (version) => {
      const batch = writeBatch(editor.db);
      batch.update(publicPrayer, { text: 'Synthetic revised prayer' });
      batch.set(state, { version, lockUid: '', updatedAt: serverTimestamp() });
      return batch.commit();
    };
    await legacyWrite(1);
    await seed.doc('priestContentControl/accessSetsV2').set({ mode: 'legacy', legacyWritesFrozen: true });
    assert.equal(await oldPriest.gateway.readMode(), 'legacy');
    assert.ok((await get(oldPriest, 'priestProtectedPrayers/s1-priest')).exists());
    assert.ok((await get(guest, 'prayers/s1-public')).exists());
    await deny(legacyWrite(2));
    await setMode('legacy');
    await legacyWrite(2);
    await setMode('canonical');
    assert.equal(await oldPriest.gateway.readMode(), 'canonical');
  });

  await t.test('ordinary users get the public collection and no protected collection, index or metadata', async () => {
    for (const actor of [guest, ordinary]) {
      assert.ok((await get(actor, 'prayers/s1-public')).exists());
      for (const path of readerPaths) {
        await deny(get(actor, path + '/s1-marian'));
        await deny(list(actor, path));
      }
      await deny(actor.gateway.listIds('prayers', 'marian'));
      await deny(list(actor, 'accessSetsV2'));
      await deny(get(actor, 'accessCodesV2/' + marianCode.codeId + '/client/profile'));
    }
    assert.equal(await ordinary.gateway.readEntitlements(ordinary.uid), null);
  });

  await t.test('legacy, V2 priest, V2 marian and multi-set profiles get only their canonical sets', async () => {
    for (const [actor, code] of [[priest, priestCode], [marian, marianCode], [combined, combinedCode]]) {
      assert.deepEqual(await actor.gateway.activate(actor.uid, code.code, device), { codeId: code.codeId });
      await readStatus(actor, 'active');
      assert.deepEqual(await actor.gateway.activate(actor.uid, code.code, device), { codeId: code.codeId });
    }
    assert.deepEqual((await priest.gateway.readEntitlements(priest.uid)).allowedSets, ['priest']);
    assert.deepEqual((await marian.gateway.readEntitlements(marian.uid)).allowedSets, ['marian']);
    assert.deepEqual((await combined.gateway.readEntitlements(combined.uid)).allowedSets, ['marian', 'priest']);
    assert.equal(await oldPriest.gateway.readEntitlements(oldPriest.uid), null);
    for (const path of readerPaths) {
      for (const actor of [oldPriest, priest, combined]) assert.ok((await get(actor, path + '/s1-priest')).exists());
      for (const actor of [marian, combined]) assert.ok((await get(actor, path + '/s1-marian')).exists());
      for (const actor of [oldPriest, priest, marian, combined]) assert.ok((await get(actor, path + '/s1-multi')).exists());
      await deny(get(marian, path + '/s1-priest'));
      await deny(get(oldPriest, path + '/s1-marian'));
      await deny(get(priest, path + '/s1-marian'));
      await deny(list(combined, path));
    }
    assert.deepEqual((await marian.gateway.listIds('prayers', 'marian')).ids, ['s1-marian', 's1-multi']);
    assert.deepEqual((await oldPriest.gateway.listIds('categories', 'priest')).ids, ['s1-multi', 's1-priest']);
    const firstPage = await combined.gateway.listIds('prayers', 'marian', { pageSize: 1 });
    assert.deepEqual(firstPage, { ids: ['s1-marian'], cursor: 's1-marian' });
    assert.deepEqual(await combined.gateway.listIds('prayers', 'marian', { after: firstPage.cursor }), {
      ids: ['s1-multi'], cursor: null,
    });
    assert.equal((await marian.gateway.readContent('prayers', 's1-marian')).id, 's1-marian');
    await deny(marian.gateway.listIds('prayers', 'priest'));
    await deny(list(marian, 'accessSetsV2/marian/prayers'));
    await deny(get(priest, 'priestProtectedPrayers/s1-priest'));

    await oldPriest.gateway.activate(oldPriest.uid, marianCode.code, device);
    assert.deepEqual((await oldPriest.gateway.readEntitlements(oldPriest.uid)).allowedSets, ['marian']);
    assert.ok((await get(oldPriest, 'protectedPrayers/s1-priest')).exists());
    assert.ok((await get(oldPriest, 'protectedPrayers/s1-marian')).exists());
    await oldPriest.gateway.revokeOwn(oldPriest.uid);
    await oldPriest.gateway.revokeOwn(oldPriest.uid);
    assert.ok((await get(oldPriest, 'priestProtectedPrayers/s1-priest')).exists());
    assert.ok((await get(oldPriest, 'protectedPrayers/s1-priest')).exists());
    await deny(get(oldPriest, 'protectedPrayers/s1-marian'));
  });

  await t.test('a separate closed collection added later opens only with its own code and changes no active device', async () => {
    const sister = await client();
    const before = await Promise.all([priest, marian, combined].map(actor => actor.gateway.readGrant(actor.uid)));
    await admin.saveSet('sisters', { name: 'Synthetic Sisters' });
    assert.equal(await admin.saveProfile('sisters', { name: 'sisters', status: 'active', allowedSets: ['sisters'] }), 1);
    const code = await issue({ profileId: 'sisters', prefix: 'SIST' });
    const batch = seed.batch();
    for (const [kind, path] of [['prayers', 'protectedPrayers'], ['categories', 'protectedCategories']]) {
      batch.set(seed.doc(path + '/s1-sisters'), { title: 'Synthetic content', effectiveAccessSets: ['sisters'] });
      batch.set(seed.doc('accessSetsV2/sisters/' + kind + '/s1-sisters'), {});
    }
    await batch.commit();

    await deny(get(sister, 'protectedPrayers/s1-sisters'));
    await sister.gateway.activate(sister.uid, code.code, device);
    assert.deepEqual((await sister.gateway.readEntitlements(sister.uid)).allowedSets, ['sisters']);
    assert.deepEqual((await sister.gateway.listIds('prayers', 'sisters')).ids, ['s1-sisters']);
    for (const path of readerPaths) {
      assert.ok((await get(sister, path + '/s1-sisters')).exists());
      for (const id of ['s1-priest', 's1-marian', 's1-multi']) await deny(get(sister, path + '/' + id));
      for (const actor of [guest, ordinary, oldPriest, priest, marian, combined]) await deny(get(actor, path + '/s1-sisters'));
    }
    for (const actor of [guest, ordinary, oldPriest, priest, marian, combined]) {
      await deny(actor.gateway.listIds('prayers', 'sisters'));
    }
    for (const id of ['priest', 'marian']) await deny(sister.gateway.listIds('prayers', id));
    await deny(get(sister, 'priestProtectedPrayers/s1-priest'));

    assert.deepEqual(await Promise.all([priest, marian, combined].map(actor => actor.gateway.readGrant(actor.uid))), before);
    assert.deepEqual((await combined.gateway.readEntitlements(combined.uid)).allowedSets, ['marian', 'priest']);
    await sister.gateway.revokeOwn(sister.uid);
    await deny(get(sister, 'protectedPrayers/s1-sisters'));
    assert.ok((await get(marian, 'protectedPrayers/s1-marian')).exists());
    await Promise.all(readerPaths.map(path => seed.doc(path + '/s1-sisters').delete()));
  });

  await t.test('grants omit proof and clients cannot change their authoritative rights', async () => {
    const grant = await marian.gateway.readGrant(marian.uid);
    assert.deepEqual(Object.keys(grant).sort(), [
      'activatedAt', 'client', 'codeId', 'deviceName', 'label', 'lastActiveAt', 'platform', 'revokedAt', 'status', 'uid',
    ]);
    const grantRef = doc(marian.db, 'accessDeviceGrantsV2', marian.uid);
    await deny(updateDoc(grantRef, { codeId: combinedCode.codeId }));
    await deny(updateDoc(grantRef, { profileId: 'both', allowedSets: ['priest'] }));
    await deny(get(marian, 'accessProfilesV2/both/client/entitlements'));
    await deny(get(marian, 'accessDeviceGrantsV2/' + combined.uid));
    await deny(setDoc(doc(marian.db, 'accessSetsV2', 'priest'), { status: 'active' }));
    await deny(setDoc(doc(marian.db, 'admins', marian.uid), { accessSetsV2: true }));
    await deny(updateDoc(doc(marian.db, 'accessProfilesV2', 'marian'), { allowedSets: ['priest'] }));
    await deny(updateDoc(doc(marian.db, 'accessProfilesV2/marian/client/entitlements'), { allowedSets: ['priest'] }));
    await deny(get(marian, 'accessCodesV2/' + marianCode.codeId));
    await deny(get(marian, 'accessActivationClaimsV2/' + marian.uid));
    await deny(get(manager, 'accessActivationClaimsV2/' + marian.uid));
    await deny(list(manager, 'accessActivationClaimsV2'));
    for (const path of [
      'accessCodesV2/' + marianCode.codeId + '/private/original',
      'accessCodesV2/id/internal/item', 'accessProfilesV2/marian/internal/item',
      'accessDeviceGrantsV2/device/internal/item', 'accessSetsV2/marian/private/item',
      'accessActivationClaimsV2/device/internal/item', 'protectedPrayers/s1-marian/internal/item',
      'protectedCategories/s1-marian/internal/item',
    ]) {
      await deny(get(editor, path));
      await deny(setDoc(doc(editor.db, path), { synthetic: true }));
      await deny(get(manager, path));
    }
    for (const allowedSets of [['priest!marian'], ['marian', true], ['marian', 'marian']]) {
      const batch = writeBatch(manager.db);
      batch.set(doc(manager.db, 'accessProfilesV2/malformed'), {
        name: 'Synthetic profile', status: 'active', revision: 1, updatedAt: serverTimestamp(), allowedSets,
      });
      batch.set(doc(manager.db, 'accessProfilesV2/malformed/client/entitlements'), { allowedSets, revision: 1 });
      await deny(batch.commit());
    }
    assert.ok((await get(editor, 'accessProfilesV2/marian')).exists());
    assert.ok((await get(editor, 'accessCodesV2/' + marianCode.codeId)).exists());
    await deny(setDoc(doc(manager.db, 'admins', manager.uid), { role: 'superadmin' }));
    await deny(setDoc(doc(manager.db, 'admins', ordinary.uid), { role: 'admin' }));
    await deny(setDoc(doc(editor.db, 'protectedPrayers', 's1-direct-write'), { effectiveAccessSets: ['marian'] }));
    await deny(setDoc(doc(manager.db, 'priestContentControl/accessSetsV2'), { mode: 'suspended' }));
    for (const path of ['prayers', 'prayerCategories', 'priestProtectedPrayers', 'priestProtectedCategories']) {
      const batch = writeBatch(editor.db);
      batch.set(doc(editor.db, 'priestContentControl/state'), {
        version: 1, lockUid: '', updatedAt: serverTimestamp(),
      });
      batch.set(doc(editor.db, path, 's1-private-guard'), {
        accessSchemaVersion: 2, effectiveAccessSets: ['marian'],
      });
      await deny(batch.commit());
    }
  });

  await t.test('registration requires a valid atomic pair and rejects mislabeled claims, invalid and disabled codes', async () => {
    const parsed = parseAccessSetsV2Code(marianCode.code);
    const claim = {
      uid: wrong.uid, codeId: parsed.codeId, activationProof: await accessSetsV2CodeProof(parsed.canonical),
      createdAt: serverTimestamp(),
    };
    const grant = {
      uid: wrong.uid, codeId: parsed.codeId, status: 'active', ...device, label: '',
      activatedAt: serverTimestamp(), lastActiveAt: serverTimestamp(), revokedAt: null,
    };
    const claimRef = doc(wrong.db, 'accessActivationClaimsV2', wrong.uid);
    const grantRef = doc(wrong.db, 'accessDeviceGrantsV2', wrong.uid);
    await deny(setDoc(claimRef, claim));
    await deny(setDoc(grantRef, grant));
    for (const patch of [
      { codeId: priestCode.codeId }, { profileId: 'both' }, { allowedSets: ['priest'] },
    ]) {
      const batch = writeBatch(wrong.db);
      batch.set(claimRef, claim);
      batch.set(grantRef, { ...grant, ...patch });
      await deny(batch.commit());
    }

    const incorrect = marianCode.code.slice(0, -1) + (marianCode.code.endsWith('A') ? 'B' : 'A');
    await assert.rejects(wrong.gateway.activate(wrong.uid, incorrect, device), { code: 'activation-denied' });
    const disabled = await issue({ profileId: 'marian', prefix: 'MARI' });
    await admin.disableCode(disabled.codeId);
    await assert.rejects(wrong.gateway.activate(wrong.uid, disabled.code, device), { code: 'activation-denied' });
    assert.equal(await wrong.gateway.readGrant(wrong.uid), null);

    const rotated = await issue({ profileId: 'marian', prefix: 'MARI', replacesCodeId: marianCode.codeId });
    await assert.rejects(afterRotation.gateway.activate(afterRotation.uid, marianCode.code, device), { code: 'activation-denied' });
    await afterRotation.gateway.activate(afterRotation.uid, rotated.code, device);
    assert.ok((await get(marian, 'protectedPrayers/s1-marian')).exists());
    assert.deepEqual((await marian.gateway.readEntitlements(marian.uid)).allowedSets, ['marian']);
  });

  await t.test('individual and profile revocation take effect on the next server read', async () => {
    await admin.revokeDevice(priest.uid);
    await readStatus(priest, 'revoked');
    await deny(get(priest, 'protectedPrayers/s1-priest'));
    await deny(updateDoc(doc(priest.db, 'accessDeviceGrantsV2', priest.uid), { status: 'active', revokedAt: null }));
    await combined.gateway.revokeOwn(combined.uid);
    await readStatus(combined, 'revoked');

    const newCombined = await client();
    await newCombined.gateway.activate(newCombined.uid, combinedCode.code, device);
    await admin.saveProfile('both', { name: 'both', status: 'active', allowedSets: ['marian'] }, 1);
    assert.deepEqual(await newCombined.gateway.readEntitlements(newCombined.uid), {
      profileId: 'both', allowedSets: ['marian'], revision: 2,
    });
    await deny(get(newCombined, 'protectedPrayers/s1-priest'));
    assert.ok((await get(newCombined, 'protectedPrayers/s1-marian')).exists());

    await admin.saveProfile('marian', { name: 'marian', status: 'disabled', allowedSets: ['marian'] }, 1);
    for (const actor of [marian, afterRotation]) {
      await deny(get(actor, 'protectedPrayers/s1-marian'));
      await deny(actor.gateway.readEntitlements(actor.uid));
      await deny(actor.gateway.listIds('prayers', 'marian'));
    }
    await admin.saveProfile('marian', { name: 'marian', status: 'active', allowedSets: ['marian'] }, 2);
    assert.ok((await get(marian, 'protectedPrayers/s1-marian')).exists());
    await admin.saveProfile('marian', { name: 'marian', status: 'revoked', allowedSets: [] }, 3);
    await deny(get(marian, 'protectedPrayers/s1-marian'));
    await deny(get(afterRotation, 'protectedPrayers/s1-marian'));
    await assert.rejects(admin.saveProfile('marian', { name: 'marian', status: 'active', allowedSets: ['marian'] }, 4), {
      code: 'profile-revoked',
    });
    assert.ok((await get(oldPriest, 'priestProtectedPrayers/s1-priest')).exists());
  });

  await t.test('publication jobs and the right to publish stay on the server', async () => {
    const job = 'priestContentControl/editorialV1/jobs/r1';
    await seed.doc(job).set({ status: 'queued', uid: editor.uid });
    await seed.doc('priestContentControl/editorialV1').set({ schemaVersion: 1 });
    for (const actor of [guest, ordinary, editor, manager]) {
      await deny(get(actor, job));
      await deny(list(actor, 'priestContentControl/editorialV1/jobs'));
      await deny(get(actor, 'priestContentControl/editorialV1'));
      await deny(setDoc(doc(actor.db, 'priestContentControl/editorialV1/jobs/r2'), { status: 'queued' }));
      await deny(updateDoc(doc(actor.db, job), { status: 'published' }));
      await deny(setDoc(doc(actor.db, 'admins', editor.uid), { editorial: { publishContent: true } }, { merge: true }));
    }
    assert.equal((await seed.doc(job).get()).data().status, 'queued');
  });

  await t.test('canonical collection queries are reserved for staff and emergency suspension preserves legacy', async () => {
    const canonicalQuery = query(collection(oldPriest.db, 'protectedPrayers'), where('effectiveAccessSets', 'array-contains', 'priest'), limit(10));
    await deny(getDocs(canonicalQuery));
    assert.equal((await list(editor, 'protectedPrayers')).size, 3);
    await setMode('suspended');
    await deny(get(oldPriest, 'protectedPrayers/s1-priest'));
    assert.ok((await get(oldPriest, 'priestProtectedPrayers/s1-priest')).exists());
    assert.equal(await oldPriest.gateway.readMode(), 'suspended');
  });
});
