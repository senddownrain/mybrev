// C6 release window on the Firestore Emulator: the C1.2b Publisher (#370), the
// C2.3 writers (#363), the candidate Rules (#366) and the Web reader (#368)
// against one barrier document. Synthetic input, loopback only. It proves the
// listed writers; routes still `blocked` in writers.json are not covered, and
// legacy prayer batches are in rules-c6.emulator.test.mjs (the fixture is canonical).
//
//   node scripts/c6/run-release-window.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deleteApp, initializeApp } from 'firebase/app';
import { connectFirestoreEmulator, doc, getDoc, getFirestore, setDoc, setLogLevel, updateDoc } from 'firebase/firestore/lite';
import { deleteApp as deleteAdmin, initializeApp as initAdmin } from 'firebase-admin/app';
import { FieldValue, getFirestore as adminFirestore } from 'firebase-admin/firestore';
import { ALIAS, ROOT } from '../../scripts/c6/e2e/chain.mjs';
import { startHostingPort } from '../../scripts/c6/e2e/hosting-port.mjs';

const repo = new URL('../../', import.meta.url);
const load = (path) => import(new URL(path, repo).href);
const host = process.env.FIRESTORE_EMULATOR_HOST;
const projectId = process.env.GCLOUD_PROJECT;
const input = new URL('outputs/c12b/source-synthetic-input-1.json', repo);
const DAY = 'days/advent-w2-d4';
const CLIENT = { merge: true };
const denied = (error) => error.code === 'permission-denied';
const code = (value) => (error) => error.code === value;

test('one barrier closes every connected writer for the whole publication', { skip: !host && 'Firestore Emulator only' }, async (t) => {
  assert.match(host, /^127\.0\.0\.1:\d+$/u);
  assert.match(projectId, /^demo-c12b-[a-z0-9]+$/u);
  assert.ok(existsSync(input), 'run scripts/c6/run-release-window.mjs');

  const publisher = await load('scripts/content/publisher/emulator-publication.mjs');
  const snapshots = await load('scripts/content/publisher/emulator-snapshot.mjs');
  const { seedPublisherEmulator } = await load('scripts/content/publisher/emulator-fixture.mjs');
  const { emulatorProfile, readEmulatorFixture, EMULATOR_FIXTURE_SHA } = await load('scripts/content/publisher/emulator-profile.mjs');
  const { openLocalStore, readSnapshot } = await load('scripts/content/publisher/local-store.mjs');
  const c12b = await load('scripts/content/publisher/release-barrier.mjs');
  const g4 = await load('scripts/lib/release-barrier.mjs');
  const { applyTrustedPlan, planUpdate, summarizePlan } = await load('scripts/lib/trusted-admin-write.mjs');
  const { createOfficeTextPatch } = await load('functions-catalog/office-text-patch.mjs');
  const { createOfficeBatchSave } = await load('functions-catalog/office-batch-save.mjs');
  const { createYearOverrideWrite } = await load('functions-catalog/year-override-write.mjs');
  const { POLICY_VERSION } = await load('src/utils/contentPolicy/documents.mjs');
  const { documentHash, storedDocument } = await load('scripts/content/lib/app-content.mjs');
  const { createReferenceClient } = await load('scripts/c6/e2e/reference-client.mjs');

  const db = snapshots.openPublisherEmulator(projectId);
  const adminApp = initAdmin({ projectId }, 'c6-window');
  const admin = adminFirestore(adminApp);
  setLogLevel('silent');
  const app = initializeApp({ projectId, apiKey: 'synthetic' }, 'c6-window-editor');
  const editor = getFirestore(app);
  const [address, port] = host.split(':');
  connectFirestoreEmulator(editor, address, Number(port), { mockUserToken: { sub: 'editor', user_id: 'editor',
    firebase: { sign_in_provider: 'password' } } });
  const work = await mkdtemp(join(tmpdir(), 'c6-window-'));
  const fixture = readEmulatorFixture(readFileSync(input));
  const store = openLocalStore(':memory:', 'emu-window', { create: true, profile: emulatorProfile(fixture) });
  t.after(async () => {
    store.close();
    await Promise.all([db.terminate(), deleteAdmin(adminApp), deleteApp(app)]);
    await rm(work, { recursive: true, force: true });
  });

  await seedPublisherEmulator(db, readFileSync(input));
  await admin.doc('admins/editor').set({ role: 'admin' });
  const barrier = async () => (await admin.doc(c12b.BARRIER_PATH).get()).data();
  const snapshot = () => snapshots.readPublisherSnapshot(db, EMULATOR_FIXTURE_SHA);
  const liveDay = async () => (await admin.doc(DAY).get()).data();

  // Writers. Each uses its production code path and one synthetic document.
  const dependencies = { db: admin, authorize: async () => {}, serverTimestamp: FieldValue.serverTimestamp, deleteField: FieldValue.delete };
  const call = (create, data) => create(dependencies)({ auth: { uid: 'editor' },
    data: { action: 'save', policyVersion: POLICY_VERSION, ...data } }, { mark() {} });
  const time = async (path) => { const { seconds, nanoseconds } = (await admin.doc(path).get()).updateTime; return { seconds, nanoseconds }; };
  let turn = 0;
  const g4Writers = {
    patchOfficeText: async () => call(createOfficeTextPatch, { collection: 'days', id: DAY.split('/')[1],
      fields: [{ field: 'laudesAnt2', before: (await liveDay()).laudesAnt2 ?? null, after: `<p>Праўка ${++turn}.</p>` }] }),
    saveOfficeBatch: async () => call(createOfficeBatchSave, { day: { mode: 'merge', id: DAY.split('/')[1],
      expectedUpdateTime: await time(DAY), fields: { laudesAnt2: `<p>Праўка ${++turn}.</p>` } } }),
    writeYearOverride: async () => call(createYearOverrideWrite, { operation: 'save', id: null, expectedUpdateTime: null,
      override: { year: 2026, scope: 'belarus', action: 'move', targetCelebrationId: 'synthetic', originalDate: '2026-03-19',
        effectiveDate: '2026-03-20', reason: 'Сінтэтычная прычына.' } }),
    applyTrustedPlan: async () => {
      const patch = { laudesAnt2: `<p>Праўка ${++turn}.</p>` };
      const planLive = (id, data, updateTime) => planUpdate({ collection: 'days', kind: 'days', id, before: data, updateTime,
        patch, allowedPath: (path) => path === 'laudesAnt2' });
      const id = DAY.split('/')[1];
      return applyTrustedPlan({ db: admin, collection: 'days', ids: [id], planLive,
        expectedDigest: summarizePlan([planLive(id, await liveDay())]).planDigest, backupDir: work, backupLabel: 'c6' });
    },
  };
  const clientWriters = {
    'days (DayEditor)': () => setDoc(doc(editor, DAY), { laudesAnt2: 'race' }, CLIENT),
    'readings (ParsedReadingEditor)': () => setDoc(doc(editor, 'readings/c6-window'), { title: 'race' }),
    'liturgicalYearOverrides (YearOverrides)': () => setDoc(doc(editor, 'liturgicalYearOverrides/c6-window'), { year: 2026 }),
    'contentManifest (legacy index)': () => setDoc(doc(editor, 'contentManifest/days'), { version: 99 }, CLIENT),
    'barrier itself': () => updateDoc(doc(editor, c12b.BARRIER_PATH), { directWritesFrozen: false, owner: null }),
  };
  const expectClosed = async () => {
    const before = await snapshot();
    for (const [name, write] of Object.entries(g4Writers)) await assert.rejects(write(), code('release-writes-frozen'), name);
    for (const [name, write] of Object.entries(clientWriters)) await assert.rejects(write(), denied, name);
    assert.equal((await snapshot()).baselineSha, before.baselineSha, 'refused writers changed nothing');
  };

  await t.test('C1.2b and C2.3 name the same document and accept the same seed', async () => {
    assert.equal(g4.RELEASE_BARRIER_PATH, c12b.BARRIER_PATH);
    assert.equal(c12b.BARRIER_PATH, 'contentReleaseControl/writers');
    const value = await barrier();
    assert.ok(g4.validReleaseBarrier(value));
    assert.equal(c12b.barrierOf(value), value);
    assert.deepEqual((await admin.collection('contentReleaseControl').get()).docs.map(({ id }) => id).sort(),
      ['emulatorHead', 'emulatorProfile', 'writers']);
  });

  const implementation = 'c'.repeat(64);
  const plan = (value) => publisher.planEmulatorRelease(db, store, fixture, implementation, { task: { schemaVersion: 1,
    edits: [{ path: DAY, kind: 'set', field: 'laudesAnt1', value }] } });
  const apply = (sealed, options) => publisher.applyEmulatorRelease(db, store, fixture, sealed.plan, sealed.approvedSha,
    { apply: true, implementation, ...options });

  await t.test('CAS: a G4 write after planning refuses the reservation and leaves the window open', async () => {
    const day = await liveDay();
    const sealed = await plan('<p>Састарэлы план.</p>');
    const { revision, fence } = await barrier();
    await g4Writers.applyTrustedPlan();
    assert.equal((await barrier()).revision, revision + 1, 'a committed writer advances the shared revision once');
    await assert.rejects(apply(sealed), (error) => ['conflict', 'unconfirmed', 'reconciliation-required'].includes(error.code));
    assert.deepEqual(await barrier(), { schemaVersion: 1, revision: revision + 1, fence, directWritesFrozen: false, owner: null });
    assert.equal((await liveDay()).laudesAnt1, day.laudesAnt1);
    // Restore the fixture bytes: the isolated Publisher profile starts from them.
    await admin.doc(DAY).set(day);
  });

  // Node 24 does not block on t.test(), so shared state is set up here.
  // A refused apply leaves a local journal behind: the release gets its own store.
  const clean = openLocalStore(':memory:', 'emu-window-release', { create: true, profile: emulatorProfile(fixture) });
  const files = () => Object.fromEntries(Object.entries(clean.read((tx) => readSnapshot(tx, clean.stateId, clean.profile)).cdn.files)
    .map(([path, text]) => [path, Buffer.from(text)]));
  const tree = files();
  const hosting = await startHostingPort(tree);
  const reference = createReferenceClient(hosting.base);
  t.after(async () => { clean.close(); await hosting.close(); });

  const antiphon = '<p>Антыфон выпуску.</p>';
  const steps = [];
  let before;
  let forwardReceipt;
  let web;
  await t.test('reserve, freeze and resume keep G4 writers and editor clients out of the window', async () => {
    assert.equal((await reference.sync()).seq, 1);
    before = await snapshot();
    const sealed = await publisher.planEmulatorRelease(db, clean, fixture, implementation, { task: { schemaVersion: 1,
      edits: [{ path: DAY, kind: 'set', field: 'laudesAnt1', value: antiphon }] } });
    const run = ({ resume = false, interruptAfter }) => publisher.applyEmulatorRelease(db, clean, fixture, sealed.plan, sealed.approvedSha, {
      apply: true, implementation, resume,
      beforeCommit: async (step) => {
        const { owner, directWritesFrozen } = await barrier();
        if (!directWritesFrozen) { steps.push(`${step}:open`); return; }
        assert.deepEqual(owner, { approvedSha: sealed.approvedSha, releaseSeq: 2 });
        await expectClosed();
        steps.push(`${step}:closed`);
        if (step === interruptAfter) throw new Error('test interruption after the Firestore commit');
      },
    });
    await assert.rejects(run({ interruptAfter: 'op-0' }), code('unconfirmed'));
    const interrupted = await snapshot();
    assert.deepEqual(interrupted.barrier.owner, { approvedSha: sealed.approvedSha, releaseSeq: 2 });
    assert.equal(interrupted.barrier.fence, before.barrier.fence + 1);
    await expectClosed();
    forwardReceipt = await run({ resume: true });
    assert.equal(forwardReceipt.release.releaseSeq, 2);
    assert.deepEqual((await snapshot()).baseline.documents[DAY].updateTime,
      interrupted.baseline.documents[DAY].updateTime, 'resume does not repeat the committed write');
    assert.ok(steps.includes('op-0:closed') && steps.includes('manifest:closed') && steps.includes('head:closed'), steps.join());
  });

  await t.test('SAFE CONTENT PATCH readback: document, legacy index and current manifest agree', async () => {
    const after = await snapshot();
    assert.equal(after.barrier.owner, null);
    assert.equal(after.barrier.fence, before.barrier.fence + 3, 'reserve, resume and finalize');
    assert.equal(after.barrier.revision, before.barrier.revision + 2, 'content and legacy manifest');
    const changed = Object.keys(after.baseline.documents).filter((path) =>
      JSON.stringify(after.baseline.documents[path]) !== JSON.stringify(before.baseline.documents[path]));
    assert.deepEqual(changed, [DAY]);
    const { data } = after.baseline.documents[DAY];
    assert.deepEqual(data, { ...before.baseline.documents[DAY].data, laudesAnt1: antiphon });
    const index = after.baseline.controls['contentManifest/days'].data;
    assert.equal(index.hashes[DAY.split('/')[1]], documentHash(storedDocument(DAY.split('/')[1], data)));
    const current = after.baseline.controls['contentManifest/current'].data;
    assert.equal(current.collections.days.version, index.version);
    assert.equal(current.collections.days.digest, index.digest);
    assert.equal((await getDoc(doc(editor, 'contentManifest/current'))).data().contentVersion, current.contentVersion);
  });

  await t.test('published bytes reach the reference reader and the Web client over HTTP', async () => {
    hosting.deploy({ ...tree, ...files() });
    assert.deepEqual(await reference.sync(), { outcome: 'activated', seq: 2 });
    const id = DAY.split('/')[1];
    assert.equal(reference.active.records.days.get(id).laudesAnt1, antiphon);
    const { createContentReleaseClient } = await load('src/utils/contentRelease/client.mjs');
    const { createTransport } = await load('src/utils/contentRelease/transport.mjs');
    const { createMemoryStorage } = await load('tests/helpers/content-release-memory-storage.mjs');
    web = createContentReleaseClient({ transport: createTransport({ origin: hosting.base }), storage: createMemoryStorage(),
      channel: null, locks: { request: (_name, _options, run) => run({}) }, isOnline: () => true });
    const from = hosting.log.length;
    assert.equal((await web.update()).releaseSeq, 2);
    assert.equal((await (await web.open()).get('days', id)).laudesAnt1, antiphon);
    assert.deepEqual(hosting.log.slice(from).filter((path) => !path.startsWith(ROOT)), [], 'no fallback');
  });

  await t.test('approved compensation restores content at N+2 while keeping N and N+1 immutable', async () => {
    const forwardFiles = files();
    const forward = await snapshot();
    const inverse = await publisher.planEmulatorRelease(db, clean, fixture, implementation,
      { receiptSha: forwardReceipt.approvedSha });
    const receipt = await publisher.applyEmulatorRelease(db, clean, fixture, inverse.plan, inverse.approvedSha,
      { apply: true, implementation });
    assert.equal(receipt.release.releaseSeq, 3);
    assert.equal(receipt.release.restoresReleaseSeq, 1);
    const restored = await snapshot();
    assert.deepEqual(restored.baseline.documents[DAY].data, before.baseline.documents[DAY].data);
    assert.equal(restored.barrier.revision, forward.barrier.revision + 2);
    assert.equal(restored.barrier.fence, forward.barrier.fence + 2);
    assert.equal(restored.baseline.controls['contentManifest/days'].data.version,
      forward.baseline.controls['contentManifest/days'].data.version + 1);
    const restoredFiles = { ...tree, ...forwardFiles, ...files() };
    for (const [path, bytes] of [...Object.entries(tree), ...Object.entries(forwardFiles)]) {
      if (path.startsWith(ROOT + 'objects/') || path.startsWith(ROOT + 'releases/')) {
        assert.deepEqual(restoredFiles[path], bytes, path);
      }
    }
    assert.deepEqual(JSON.parse(restoredFiles[ALIAS]).prayers, JSON.parse(tree[ALIAS]).prayers);
    hosting.deploy(restoredFiles);
    assert.deepEqual(await reference.sync(), { outcome: 'activated', seq: 3 });
    const update = await web.update();
    assert.equal(update.releaseSeq, 3);
    assert.equal((await (await web.open()).get('days', DAY.split('/')[1])).laudesAnt1,
      before.baseline.documents[DAY].data.laudesAnt1);
    hosting.deploy({ ...restoredFiles, [ROOT + 'current.json']: forwardFiles[ROOT + 'current.json'] });
    assert.equal((await web.update()).status, 'stale-ignored');
  });

  await t.test('after finalization every writer works again and advances the revision', async () => {
    for (const [name, write] of Object.entries(g4Writers)) {
      const { revision } = await barrier();
      await write();
      assert.equal((await barrier()).revision, revision + 1, name);
    }
    for (const [name, write] of Object.entries(clientWriters)) {
      if (name === 'barrier itself') await assert.rejects(write(), denied, name);
      else await write();
    }
  });

  // Tripwire: Rules-side editor writes do not advance the revision, so only the
  // frozen baseline comparison of the Publisher can notice them.
  await t.test('KNOWN LIMIT: a client editor write leaves the revision unchanged and the next plan refuses', async () => {
    const { revision } = await barrier();
    await setDoc(doc(editor, DAY), { laudesAnt2: 'client' }, CLIENT);
    assert.equal((await barrier()).revision, revision);
    await assert.rejects(publisher.planEmulatorRelease(db, clean, fixture, implementation, { task: { schemaVersion: 1,
      edits: [{ path: DAY, kind: 'set', field: 'laudesAnt1', value: '<p>Далей.</p>' }] } }));
  });
});
