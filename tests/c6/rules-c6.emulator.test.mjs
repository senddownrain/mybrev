// C6 Rules acceptance on the local Firestore Emulator — runs the SAME cases
// against the active firestore.rules and the C6 candidate, so every
// behavioural difference is explicit. Synthetic data only; refuses any
// non-loopback emulator host and any non demo- project.
//
//   npm run test:c6:rules            (both variants, sequentially)
//
// Each case lists the expected outcome for `active` and `candidate`:
// true = allowed, false = permission-denied.

import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  collection, connectFirestoreEmulator, deleteDoc, doc, documentId, getDoc, getDocs, getFirestore,
  limit, query, serverTimestamp, setDoc, setLogLevel, where, writeBatch,
} from 'firebase/firestore/lite';
import { initializeApp as initAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getFirestore as adminFirestore } from 'firebase-admin/firestore';

// C1.2b schema (#370 REVISION_BARRIER.md).
const OPEN_BARRIER = { schemaVersion: 1, revision: 3, fence: 2, directWritesFrozen: false, owner: null };
const FROZEN_BARRIER = { ...OPEN_BARRIER, fence: 3, directWritesFrozen: true, owner: { approvedSha: 'a'.repeat(64), releaseSeq: 2 } };
const variant = process.env.C6_RULES_VARIANT;
const host = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT || 'demo-c6-rules';
const loopback = /^(127\.0\.0\.1|localhost):[0-9]+$/u;

const CODE_OK = 'ABCDEFGHJKLMNPQR';
const CODE_CLOSED_PROFILE = 'BCDEFGHJKLMNPQRS';
const CODE_DISABLED = 'CDEFGHJKLMNPQRST';
const CODE_PAUSED_PROFILE = 'DEFGHJKLMNPQRSTU';

test(`C6 Rules matrix (${variant})`, { skip: !host || !variant }, async (t) => {
  assert.match(host, loopback, 'Local Firestore Emulator required; live tests forbidden');
  assert.match(projectId, /^demo-[a-z0-9-]+$/u, 'demo- project required');
  assert.ok(['active', 'candidate'].includes(variant));
  const [h, p] = host.split(':');
  setLogLevel('silent');

  const adminApp = initAdmin({ projectId }, 'c6-seed');
  const seed = adminFirestore(adminApp);
  const apps = [];
  t.after(async () => {
    await Promise.all(apps.map((app) => deleteApp(app)));
    await deleteAdmin(adminApp);
  });
  let n = 0;
  function client(uid, provider = 'password') {
    const app = initializeApp({ projectId, apiKey: 'synthetic' }, `c6-${n++}`);
    apps.push(app);
    const db = getFirestore(app);
    connectFirestoreEmulator(db, h, Number(p), uid ? {
      mockUserToken: { sub: uid, user_id: uid, firebase: { sign_in_provider: provider } },
    } : undefined);
    return db;
  }
  const anon = client(null);
  const anonUser = client('anon-u', 'anonymous');
  const user = client('someone');
  const editor = client('editor');
  const viewer = client('viewer');
  const priestOk = client('priest-ok');
  const priestRevoked = client('priest-revoked');
  const v2ok = client('v2-ok', 'anonymous');
  const v2revoked = client('v2-revoked', 'anonymous');
  const v2closed = client('v2-closed', 'anonymous');
  const v2disabled = client('v2-disabled', 'anonymous');
  const v2paused = client('v2-paused', 'anonymous');

  const now = new Date('2026-12-11T00:00:00Z');
  const docs = {
    'admins/editor': { role: 'admin' },
    'admins/viewer': { role: 'viewer' },
    'days/d1': { _date: '2026-12-21', title: 'synthetic' },
    'days/d2': { _date: '2026-12-22', title: 'synthetic' },
    'days/d1/privateNotes/n1': { note: 'synthetic-private' },
    'readings/r1': { title: 'synthetic' },
    'liturgicalTemplates/t1': { title: 'synthetic' },
    'completoriums/c1': { title: 'synthetic' },
    'liturgicalCalendarMeta/current': { revision: 1 },
    'contentManifest/current': { contentVersion: 1 },
    'contentManifest/days': { hashes: {} },
    'prayers/p-public': { title: 'synthetic' },
    'prayerCategories/c-public': { title: 'synthetic' },
    'priestContentControl/state': { version: 1, lockUid: '', updatedAt: now },
    'priestContentControl/publicPrayerTags': { assignments: {} },
    'priestProtectedPrayers/pp1': { title: 'synthetic-closed', priestOnly: true },
    'priestProtectedCategories/pc1': { title: 'synthetic-closed', priestOnly: true },
    'priestDeviceGrants/priest-ok': { uid: 'priest-ok', status: 'active' },
    'priestDeviceGrants/priest-revoked': { uid: 'priest-revoked', status: 'revoked' },
    'songs/s1': { title: 'synthetic' },
    'futureUserData/u1': { email: 'private@example.test' },
    'protectedPrayers/pa': { title: 'synthetic-closed', effectiveAccessSets: ['set-a'] },
    'protectedPrayers/pb': { title: 'synthetic-closed', effectiveAccessSets: ['set-b'] },
    'protectedPrayers/ppriest': { title: 'synthetic-closed', effectiveAccessSets: ['priest'] },
    'accessSetsV2/set-a/prayers/pa': { id: 'pa' },
    'accessSetsV2/set-b/prayers/pb': { id: 'pb' },
    [`accessCodesV2/${CODE_OK}`]: { profileId: 'parish', status: 'active' },
    [`accessCodesV2/${CODE_CLOSED_PROFILE}`]: { profileId: 'closed', status: 'active' },
    [`accessCodesV2/${CODE_DISABLED}`]: { profileId: 'parish', status: 'disabled' },
    [`accessCodesV2/${CODE_PAUSED_PROFILE}`]: { profileId: 'paused', status: 'active' },
    'accessProfilesV2/parish': { status: 'active', allowedSets: ['set-a'], revision: 1 },
    'accessProfilesV2/closed': { status: 'revoked', allowedSets: ['set-a'], revision: 2 },
    'accessProfilesV2/paused': { status: 'disabled', allowedSets: ['set-a'], revision: 2 },
    'accessDeviceGrantsV2/v2-ok': { uid: 'v2-ok', status: 'active', codeId: CODE_OK },
    'accessDeviceGrantsV2/v2-revoked': { uid: 'v2-revoked', status: 'revoked', codeId: CODE_OK },
    'accessDeviceGrantsV2/v2-closed': { uid: 'v2-closed', status: 'active', codeId: CODE_CLOSED_PROFILE },
    'accessDeviceGrantsV2/v2-disabled': { uid: 'v2-disabled', status: 'active', codeId: CODE_DISABLED },
    'accessDeviceGrantsV2/v2-paused': { uid: 'v2-paused', status: 'active', codeId: CODE_PAUSED_PROFILE },
  };
  await Promise.all(Object.entries(docs).map(([path, data]) => seed.doc(path).set(data)));

  let stateVersion = 1;
  const catalogEdit = (db, id) => async () => {
    const batch = writeBatch(db);
    batch.set(doc(db, `prayers/${id}`), { title: 'synthetic edit' });
    batch.set(doc(db, 'priestContentControl/state'), { version: stateVersion + 1, lockUid: '', updatedAt: serverTimestamp() });
    await batch.commit();
    stateVersion += 1;
  };
  const barrier = (data) => data === null
    ? seed.doc('contentReleaseControl/writers').delete()
    : seed.doc('contentReleaseControl/writers').set(data);
  const accessMode = (mode) => mode === null
    ? seed.doc('priestContentControl/accessSetsV2').delete()
    : seed.doc('priestContentControl/accessSetsV2').set({ mode });

  const results = [];
  t.after(async () => {
    if (process.env.C6_RULES_REPORT) {
      await writeFile(process.env.C6_RULES_REPORT, JSON.stringify({ variant, projectId, cases: results }, null, 2) + '\n');
    }
    console.log(`C6 rules ${variant}: ${results.length} cases checked`);
  });
  async function check(group, name, run, expected) {
    const want = expected[variant];
    let allowed;
    let detail = '';
    try {
      await run();
      allowed = true;
    } catch (error) {
      if (error?.code !== 'permission-denied') throw new Error(`${name}: unexpected ${error?.code}: ${error?.message}`, { cause: error });
      allowed = false;
      detail = error.code;
    }
    results.push({ group, name, active: expected.active, candidate: expected.candidate, observed: allowed, variant });
    assert.equal(allowed, want, `${group} · ${name}: expected ${want ? 'allow' : 'deny'} on ${variant}, got ${allowed ? 'allow' : detail}`);
  }
  const both = (v) => ({ active: v, candidate: v });
  const onlyActive = { active: true, candidate: false };

  // ---- Phase 1: legacy access mode, no publication barrier --------------------
  await t.test('public reads that CDN replaces stay open for legacy clients (D9 blocked)', async () => {
    await check('legacy-read', 'anon get days/{id} by ID', () => getDoc(doc(anon, 'days/d1')), both(true));
    await check('legacy-read', 'anon list days, no limit (B2: selectors need completeness)', () => getDocs(collection(anon, 'days')), both(true));
    await check('legacy-read', 'anon list days, limit 1', () => getDocs(query(collection(anon, 'days'), limit(1))), both(true));
    await check('legacy-read', 'anon list days, limit 10000 (over any page budget)', () => getDocs(query(collection(anon, 'days'), limit(10000))), both(true));
    await check('legacy-read', 'old Flutter documentId whereIn batch ≤30', () => getDocs(query(collection(anon, 'days'), where(documentId(), 'in', ['d1', 'd2']), limit(30))), both(true));
    await check('legacy-read', 'legacy Web _date selector', () => getDocs(query(collection(anon, 'days'), where('_date', '==', '2026-12-21'))), both(true));
    await check('legacy-read', 'old Flutter contentManifest/current get', () => getDoc(doc(anon, 'contentManifest/current')), both(true));
    await check('legacy-read', 'old Flutter contentManifest/{collection} get', () => getDoc(doc(anon, 'contentManifest/days')), both(true));
    await check('legacy-read', 'publicPrayerTags marker get', () => getDoc(doc(anon, 'priestContentControl/publicPrayerTags')), both(true));
    await check('legacy-read', 'old Flutter full prayers list (B3 exception)', () => getDocs(collection(anon, 'prayers')), both(true));
    await check('legacy-read', 'old Flutter full prayerCategories list (B3 exception)', () => getDocs(collection(anon, 'prayerCategories')), both(true));
    await check('legacy-read', 'songs outside V1 stay on current path', () => getDoc(doc(anon, 'songs/s1')), both(true));
    await check('legacy-read', 'Ordo meta get', () => getDoc(doc(anon, 'liturgicalCalendarMeta/current')), both(true));
  });

  await t.test('overlapping matches never widen private or protected access (OR semantics)', async () => {
    await check('overlap', 'anon get nested private doc under public days', () => getDoc(doc(anon, 'days/d1/privateNotes/n1')), both(false));
    await check('overlap', 'anon list nested private collection under days', () => getDocs(collection(anon, 'days/d1/privateNotes')), both(false));
    await check('overlap', 'anon get unknown future collection', () => getDoc(doc(anon, 'futureUserData/u1')), both(false));
    await check('overlap', 'anon get priestProtectedPrayers by ID', () => getDoc(doc(anon, 'priestProtectedPrayers/pp1')), both(false));
    await check('overlap', 'anon list priestProtectedPrayers', () => getDocs(collection(anon, 'priestProtectedPrayers')), both(false));
    await check('overlap', 'anon get protectedPrayers by ID', () => getDoc(doc(anon, 'protectedPrayers/pa')), both(false));
    await check('overlap', 'signed-in user lists protectedPrayers', () => getDocs(collection(user, 'protectedPrayers')), both(false));
    await check('overlap', 'anon get contentReleaseControl/writers', () => getDoc(doc(anon, 'contentReleaseControl/writers')), both(false));
    await check('overlap', 'admin may get contentReleaseControl/writers', () => getDoc(doc(editor, 'contentReleaseControl/writers')), both(true));
    await check('overlap', 'editor cannot write protectedPrayers (trusted writer only)', () => setDoc(doc(editor, 'protectedPrayers/x'), { title: 'x' }), both(false));
    await check('overlap', 'editor cannot write Access Sets V2 index', () => setDoc(doc(editor, 'accessSetsV2/set-a/prayers/x'), { id: 'x' }), both(false));
    await check('overlap', 'editor cannot bypass grant API', () => setDoc(doc(editor, 'priestDeviceGrants/priest-ok'), { status: 'active' }), both(false));
    await check('overlap', 'editor writes barrier doc through admin catch-all', () => setDoc(doc(editor, 'contentReleaseControl/writers'), { directWritesFrozen: false }), onlyActive);
    await check('overlap', 'signed-in user writes barrier doc', () => setDoc(doc(user, 'contentReleaseControl/writers'), { directWritesFrozen: false }), both(false));
    await seed.doc('contentReleaseControl/writers').delete();
  });

  await t.test('priestProtected* legacy exceptions and legacy grant revocation', async () => {
    await check('legacy-protected', 'active priest grant lists priestProtectedPrayers (kept until D9)', () => getDocs(collection(priestOk, 'priestProtectedPrayers')), both(true));
    await check('legacy-protected', 'active priest grant lists priestProtectedCategories (kept until D9)', () => getDocs(collection(priestOk, 'priestProtectedCategories')), both(true));
    await check('legacy-protected', 'revoked priest grant get priestProtectedPrayers', () => getDoc(doc(priestRevoked, 'priestProtectedPrayers/pp1')), both(false));
    await check('legacy-protected', 'revoked priest grant list priestProtectedCategories', () => getDocs(collection(priestRevoked, 'priestProtectedCategories')), both(false));
  });

  await t.test('anonymous and non-admin writes are denied everywhere protected', async () => {
    for (const [label, db] of [['anon', anon], ['anonymous-auth', anonUser], ['signed-in', user], ['explicit non-admin role', viewer]]) {
      await check('anon-write', `${label} set days/d1`, () => setDoc(doc(db, 'days/d1'), { title: 'x' }), both(false));
      await check('anon-write', `${label} set contentManifest/current`, () => setDoc(doc(db, 'contentManifest/current'), { contentVersion: 99 }), both(false));
      await check('anon-write', `${label} set priestProtectedPrayers/x`, () => setDoc(doc(db, 'priestProtectedPrayers/x'), { title: 'x' }), both(false));
      await check('anon-write', `${label} set protectedPrayers/x`, () => setDoc(doc(db, 'protectedPrayers/x'), { title: 'x' }), both(false));
      await check('anon-write', `${label} set priestContentControl/state`, () => setDoc(doc(db, 'priestContentControl/state'), { version: 99, lockUid: '', updatedAt: serverTimestamp() }), both(false));
      await check('anon-write', `${label} prayer + version batch`, catalogEdit(db, 'p-anon'), both(false));
    }
  });

  await t.test('editor direct writes without a barrier are unchanged (backward compatible)', async () => {
    await check('direct-writer', 'editor set days/d1 (DayEditor)', () => setDoc(doc(editor, 'days/d1'), { _date: '2026-12-21', title: 'edit' }), both(true));
    await check('direct-writer', 'editor set readings/r1 (ParsedReadingEditor)', () => setDoc(doc(editor, 'readings/r1'), { title: 'edit' }), both(true));
    await check('direct-writer', 'editor set contentManifest/days (legacy patch index)', () => setDoc(doc(editor, 'contentManifest/days'), { hashes: {} }), both(true));
    await check('direct-writer', 'editor prayer + version batch (canonicalCatalog legacy path)', catalogEdit(editor, 'p-new'), both(true));
    await barrier(OPEN_BARRIER);
    await check('direct-writer', 'valid open barrier keeps editor writes', () => setDoc(doc(editor, 'days/d1'), { _date: '2026-12-21', title: 'edit2' }), both(true));
    await barrier(null);
  });

  // ---- Phase 2: publication window barrier ------------------------------------
  await t.test('publication barrier closes every direct editor path (candidate only)', async () => {
    await barrier(FROZEN_BARRIER);
    await check('barrier', 'editor set days/d1 while frozen', () => setDoc(doc(editor, 'days/d1'), { title: 'race' }), onlyActive);
    await check('barrier', 'editor creates new days doc while frozen', () => setDoc(doc(editor, 'days/new-one'), { title: 'race' }), onlyActive);
    await check('barrier', 'editor nested write under days while frozen', () => setDoc(doc(editor, 'days/d1/privateNotes/n2'), { note: 'race' }), onlyActive);
    await check('barrier', 'editor deletes readings/r1 while frozen', () => deleteDoc(doc(editor, 'readings/r1')), onlyActive);
    await check('barrier', 'editor set liturgicalTemplates/t1 while frozen', () => setDoc(doc(editor, 'liturgicalTemplates/t1'), { title: 'race' }), onlyActive);
    await check('barrier', 'editor set completoriums/c1 while frozen', () => setDoc(doc(editor, 'completoriums/c1'), { title: 'race' }), onlyActive);
    await check('barrier', 'editor set Ordo meta while frozen', () => setDoc(doc(editor, 'liturgicalCalendarMeta/current'), { revision: 9 }), onlyActive);
    await check('barrier', 'editor set contentManifest/current while frozen', () => setDoc(doc(editor, 'contentManifest/current'), { contentVersion: 9 }), onlyActive);
    await check('barrier', 'editor prayer + version batch while frozen', catalogEdit(editor, 'p-race'), onlyActive);
    await check('barrier', 'editor cannot unfreeze the barrier', () => setDoc(doc(editor, 'contentReleaseControl/writers'), { directWritesFrozen: false }), onlyActive);
    await barrier(FROZEN_BARRIER);
    await check('barrier', 'songs outside V1 stay editable while frozen', () => setDoc(doc(editor, 'songs/s1'), { title: 'edit' }), both(true));
    await check('barrier', 'novena drafts unaffected (admin rule)', () => getDocs(collection(editor, 'novenaDrafts')), both(true));
    await check('barrier', 'public reads unaffected while frozen', () => getDoc(doc(anon, 'days/d1')), both(true));
    await check('barrier', 'Admin SDK still writes while frozen — Rules cannot stop it; IAM + revision barrier must', () => seed.doc('days/d1').set({ title: 'trusted' }), both(true));
    for (const [label, value] of [
      ['non-boolean flag', { ...OPEN_BARRIER, directWritesFrozen: 'yes' }],
      ['flag only, no schema', { directWritesFrozen: false }],
      ['empty document', {}],
      ['open flag with an owner', { ...FROZEN_BARRIER, directWritesFrozen: false }],
      ['unknown schemaVersion', { ...OPEN_BARRIER, schemaVersion: 2 }],
      ['unknown field', { ...OPEN_BARRIER, extra: 1 }],
    ]) {
      await barrier(value);
      await check('barrier', `malformed barrier fails closed: ${label}`, () => setDoc(doc(editor, 'days/d1'), { title: 'race' }), onlyActive);
    }
    for (const field of ['revision', 'fence']) {
      for (const [label, value, expected] of [
        ['zero', 0, both(true)],
        ['maximum safe integer', Number.MAX_SAFE_INTEGER, both(true)],
        ['negative integer', -1, onlyActive],
        ['fractional', 0.5, onlyActive],
        // A BigInt puts an integerValue on the wire, even above the JS safe range.
        ['above maximum safe integer', BigInt(Number.MAX_SAFE_INTEGER) + 1n, onlyActive],
      ]) {
        await barrier({ ...OPEN_BARRIER, [field]: value });
        await check('barrier', `open barrier ${field}: ${label}`, () => setDoc(doc(editor, 'days/d1'), { title: 'boundary' }), expected);
      }
    }
    await barrier(null);
    await check('barrier', 'barrier removed: editor writes resume', () => setDoc(doc(editor, 'days/d1'), { title: 'after' }), both(true));
  });

  // ---- Published texts change only through the Publisher ----------------------
  await t.test('the clients marker closes direct editor writes with an open barrier (candidate only)', async () => {
    const marker = seed.doc('contentReleaseControl/clients');
    await barrier(OPEN_BARRIER);
    await marker.set({ schemaVersion: 1 });
    for (const name of ['days', 'readings', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums',
      'liturgicalCalendarMeta', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalOrdoNotes', 'contentManifest']) {
      await check('clients', `editor creates in ${name}`, () => setDoc(doc(editor, name + '/direct'), { title: 'direct' }), onlyActive);
    }
    await check('clients', 'editor deletes a day', () => deleteDoc(doc(editor, 'days/direct')), onlyActive);
    await check('clients', 'editor prayer + version batch', catalogEdit(editor, 'p-direct'), onlyActive);
    await check('clients', 'year overrides keep their editor', () => setDoc(doc(editor, 'liturgicalYearOverrides/direct'), { enabled: true }), both(true));
    await check('clients', 'the queue of prepared changes stays open', () => setDoc(doc(editor, 'editorialChanges/days~d1'), { action: 'update' }), both(true));
    await check('clients', 'songs outside V1 stay editable', () => setDoc(doc(editor, 'songs/s1'), { title: 'edit' }), both(true));
    await seed.doc('contentReleaseControl/base/parts/x').set({ data: 'private' });
    await check('clients', 'editor cannot read the private copy', () => getDoc(doc(editor, 'contentReleaseControl/base/parts/x')), onlyActive);
    await check('clients', 'visitor cannot read the private copy', () => getDoc(doc(anon, 'contentReleaseControl/base/parts/x')), both(false));
    await check('clients', 'editor cannot replace the private copy', () => setDoc(doc(editor, 'contentReleaseControl/base'), { revision: 1 }), onlyActive);
    await marker.set({ schemaVersion: 1 });
    await check('clients', 'editor cannot reopen direct writes', () => deleteDoc(doc(editor, 'contentReleaseControl/clients')), onlyActive);
    await marker.delete();
    await check('clients', 'marker removed: editor writes resume', () => setDoc(doc(editor, 'days/d1'), { title: 'after' }), both(true));
    await barrier(null);
  });

  // ---- Phase 3: Access Sets V2 canonical mode ---------------------------------
  await t.test('Access Sets V2 canonical mode: grants, revocation, limits, get by ID', async () => {
    await accessMode('canonical');
    await check('access-v2', 'active grant get protectedPrayers in allowed set', () => getDoc(doc(v2ok, 'protectedPrayers/pa')), both(true));
    await check('access-v2', 'active grant get protectedPrayers in other set', () => getDoc(doc(v2ok, 'protectedPrayers/pb')), both(false));
    await check('access-v2', 'get by ID of a missing protected doc', () => getDoc(doc(v2ok, 'protectedPrayers/missing')), both(false));
    await check('access-v2', 'index list limit 25', () => getDocs(query(collection(v2ok, 'accessSetsV2/set-a/prayers'), limit(25))), both(true));
    await check('access-v2', 'index list limit 100 (gateway max)', () => getDocs(query(collection(v2ok, 'accessSetsV2/set-a/prayers'), limit(100))), both(true));
    await check('access-v2', 'index list limit 101 (over limit)', () => getDocs(query(collection(v2ok, 'accessSetsV2/set-a/prayers'), limit(101))), both(false));
    await check('access-v2', 'index list with no limit', () => getDocs(collection(v2ok, 'accessSetsV2/set-a/prayers')), both(false));
    await check('access-v2', 'index list of a set outside the profile', () => getDocs(query(collection(v2ok, 'accessSetsV2/set-b/prayers'), limit(25))), both(false));
    await check('access-v2', 'revoked grant get protectedPrayers', () => getDoc(doc(v2revoked, 'protectedPrayers/pa')), both(false));
    await check('access-v2', 'revoked grant list index', () => getDocs(query(collection(v2revoked, 'accessSetsV2/set-a/prayers'), limit(25))), both(false));
    await check('access-v2', 'revoked profile get protectedPrayers', () => getDoc(doc(v2closed, 'protectedPrayers/pa')), both(false));
    // By contract (docs/access-sets-contract.md, CodesPanel.vue): disabling a code stops only NEW
    // activations; existing access ends by revoking the grant or disabling/revoking the profile.
    await check('access-v2', 'active grant whose code was later disabled keeps access (contract)', () => getDoc(doc(v2disabled, 'protectedPrayers/pa')), both(true));
    await check('access-v2', 'disabled profile closes reads of its existing grants', () => getDoc(doc(v2paused, 'protectedPrayers/pa')), both(false));
    await check('access-v2', 'disabled profile closes its index list', () => getDocs(query(collection(v2paused, 'accessSetsV2/set-a/prayers'), limit(25))), both(false));
    await check('access-v2', 'anonymous-auth without grant get protectedPrayers', () => getDoc(doc(anonUser, 'protectedPrayers/pa')), both(false));
    await check('access-v2', 'legacy priest grant reads priest set', () => getDoc(doc(priestOk, 'protectedPrayers/ppriest')), both(true));
    await check('access-v2', 'revoked legacy priest grant reads priest set', () => getDoc(doc(priestRevoked, 'protectedPrayers/ppriest')), both(false));
    await check('access-v2', 'admin lists protectedPrayers', () => getDocs(collection(editor, 'protectedPrayers')), both(true));
    await check('access-v2', 'priestProtected* legacy list survives canonical mode (until D9)', () => getDocs(collection(priestOk, 'priestProtectedPrayers')), both(true));
    await check('access-v2', 'legacy catalog writes closed in canonical mode', catalogEdit(editor, 'p-canon'), both(false));
    await check('access-v2', 'legacy public reads unaffected in canonical mode', () => getDocs(collection(anon, 'days')), both(true));
    await accessMode(null);
  });

});
