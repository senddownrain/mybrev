/** The real live Publisher profile on the Firestore emulator, with synthetic records and in-memory Hosting. */
import { randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FieldValue } from '@google-cloud/firestore';
import { describeDocuments, publicAppCollections, storedDocument } from '../../scripts/content/lib/app-content.mjs';
import { digest } from '../../scripts/content/publisher/canonical.mjs';
import { prepareFixtureFiles, seedPublisherEmulator } from '../../scripts/content/publisher/emulator-fixture.mjs';
import { openPublisherEmulator, sourceValue } from '../../scripts/content/publisher/emulator-snapshot.mjs';
import { createLivePublication, liveProfile, LIVE_LIMITS, planLiveRelease, readLiveSource, undoLivePublication } from '../../scripts/content/publisher/firestore-live.mjs';
import { openLocalStore } from '../../scripts/content/publisher/local-store.mjs';
import { publisherStatus } from '../../scripts/content/publisher/publisher.mjs';
import { COLLECTIONS } from '../../scripts/content/release-builder/format.mjs';
import { createNovenaJob } from '../../scripts/content/publisher/novenas-job.mjs';
import { runNextJob } from '../../scripts/content/publisher/editorial-worker.mjs';
import { changeKey, EDITORIAL_CHANGES, EDITORIAL_RELEASES } from '../../src/utils/editorial/changes.mjs';

const root = new URL('../../outputs/c12b/', import.meta.url);
const markdown = { textFormat: 'mybrev-markdown', textFormatVersion: 1 };
export const CLOSED_TEXT = 'closed-canary-text';

/** Canonical catalog: one public prayer and category, one closed prayer sharing the tag «Агульны». */
async function seedCatalog(db) {
  const { catalogContentHash } = await import('../../scripts/lib/access-sets-v2-content-values.mjs');
  const batch = db.batch();
  for (const name of ['prayers', 'prayerCategories', 'priestProtectedPrayers', 'priestProtectedCategories', 'protectedPrayers', 'protectedCategories']) {
    for (const doc of (await db.collection(name).get()).docs) batch.delete(doc.ref);
  }
  await batch.commit();
  const next = db.batch();
  next.set(db.doc('prayerCategories/cat-main'), { name: 'Асноўныя', tags: [], order: 1, prayerIds: ['p-existing'] });
  next.set(db.doc('prayers/p-existing'), { title: 'Існая малітва', text: 'Тэкст існай малітвы', ...markdown, source: 'Крыніца', sourceManual: true, tags: ['Агульны'] });
  next.set(db.doc('accessSetsV2/closed'), { status: 'active', name: 'Закрыты' });
  const closed = { title: 'Закрытая', text: CLOSED_TEXT, ...markdown, tags: ['Агульны'], accessSchemaVersion: 2, accessSets: ['closed'], effectiveAccessSets: ['closed'] };
  next.set(db.doc('protectedPrayers/p-closed'), { ...closed, contentHash: catalogContentHash(closed) });
  next.set(db.doc('accessSetsV2/closed/prayers/p-closed'), {});
  next.set(db.doc('priestContentControl/prayerTags'), { tags: [
    { id: 'tag-shared', name: 'Агульны', visibleInFilters: true, reservedNames: [], publicAliases: [], technical: false },
  ] });
  await next.commit();
}

async function seedManifest(db) {
  const names = [...COLLECTIONS, 'priestProtectedPrayers', 'priestProtectedCategories', 'protectedPrayers', 'protectedCategories'];
  const rows = new Map(await Promise.all(names.map(async (name) => [name,
    (await db.collection(name).get()).docs.map((doc) => ({ ...sourceValue(doc.data()), id: doc.id }))])));
  const collections = {};
  const batch = db.batch();
  for (const [name, documents] of publicAppCollections(rows)) {
    if (!COLLECTIONS.includes(name)) continue;
    const { hashes, sizes, ...summary } = describeDocuments(documents.map((row) => storedDocument(row.id, row)));
    batch.set(db.doc(`contentManifest/${name}`), { hashes, sizes, digest: summary.digest, version: 1 });
    collections[name] = { ...summary, version: 1 };
  }
  batch.set(db.doc('contentManifest/current'), { schemaVersion: 1, contentVersion: 1, collections });
  await batch.commit();
}

export async function openEditorialEmulator({ manager = 'manager', editor = 'editor', publisher = 'publisher', projectId = `demo-c12b-${randomBytes(5).toString('hex')}`, documents = {}, clock = Date.now } = {}) {
  prepareFixtureFiles();
  const db = openPublisherEmulator(projectId);
  await seedPublisherEmulator(db, readFileSync(new URL('source-synthetic-input-1.json', root)));
  await db.doc('contentReleaseControl/emulatorHead').delete();
  await db.doc('contentReleaseControl/emulatorProfile').delete();
  await seedCatalog(db);
  for (const [path, data] of Object.entries(documents)) await db.doc(path).set(data);
  await seedManifest(db);
  await db.doc(`admins/${manager}`).set({ role: 'superadmin' });
  await db.doc(`admins/${editor}`).set({ role: 'admin' });
  await db.doc(`admins/${publisher}`).set({ role: 'admin', editorial: { publishContent: true } });

  const binding = { target: { projectId: db.projectId, databaseId: '(default)' }, principal: 'isolated-test-principal' };
  const implementation = 'b'.repeat(64);
  const dir = mkdtempSync(join(tmpdir(), 'editorial-'));
  let cdn = { release: null, files: {} };
  let rootAlias = null;
  let hosting = null;
  let count = 0;
  let lastPlanned = null;
  const unfinished = new Map();

  async function plan(input, { reserveUntil = '2099-01-01T00:00:00.000Z' } = {}) {
    const read = await readLiveSource(db, binding, undefined, input);
    count += 1;
    const profile = liveProfile(read, cdn, [], { sha: 'a'.repeat(64) });
    let file = join(dir, `${count}.sqlite`);
    let store = openLocalStore(file, 'live-editorial', { create: true, profile });
    const sealed = planLiveRelease(store, { schemaVersion: 1, edits: read.batch?.changes ?? [] }, implementation);
    if (sealed.noChange) { store.close(); return { noChange: true }; }
    lastPlanned = sealed.approvedSha;
    const grant = (phase, expiresAt = '2099-01-01T00:00:00.000Z') => ({ phase, ...binding, planSha: sealed.approvedSha, implementation, expiresAt, limits: LIVE_LIMITS });
    let effectHook;
    const reserveApproval = grant('reserve', reserveUntil);
    const reserveSha = digest(reserveApproval);
    const connect = () => createLivePublication(db, store, sealed.plan, sealed.approvedSha, { binding, implementation, clock, checkPreparedHosting: async () => { await effectHook?.('op-0'); },
      assertNotActivated: async () => { if (hosting === sealed.approvedSha) throw new Error('Hosting is active'); },
      verifyHosting: async (activate) => {
        if (activate) hosting = sealed.approvedSha;
        if (hosting !== sealed.approvedSha) throw new Error('Hosting is not active');
        return { status: 'bytes-verified', hosting };
      } });
    let live = connect();
    return {
      sealed,
      journal: () => readFileSync(file),
      status: () => publisherStatus(store, sealed.approvedSha),
      /** A new runner that has only these bytes of the private journal. */
      restart(bytes) {
        store.close();
        file = join(dir, `${count += 1}.sqlite`);
        writeFileSync(file, bytes);
        store = openLocalStore(file, 'live-editorial', { create: true, profile });
        live = connect();
        return publisherStatus(store, sealed.approvedSha).phase;
      },
      reserve: () => live.reserve(reserveApproval, reserveSha),
      cancel() {
        const cancelApproval = grant('cancel');
        return live.cancel({ reserveApproval, reserveSha, cancelApproval, cancelSha: digest(cancelApproval) });
      },
      /** A newer Publisher returns the first write to its preimage. */
      undo() {
        const newer = 'c'.repeat(64);
        const undoApproval = { ...grant('undo'), implementation: newer };
        return undoLivePublication(db, sealed, { binding, implementation: newer, reserveApproval, reserveSha, undoApproval, undoSha: digest(undoApproval),
          assertNotActivated: async () => { if (hosting === sealed.approvedSha) throw new Error('Hosting is active'); } });
      },
      async apply({ resume = false, persist, beforeCommit, beforeEffect } = {}) {
        effectHook = beforeEffect;
        const applyApproval = grant(resume ? 'resume' : 'apply');
        const receipt = await live.apply({ reserveApproval, reserveSha, applyApproval, applySha: digest(applyApproval), resume, persist, beforeCommit });
        cdn = sealed.candidate.cdn;
        rootAlias = sealed.candidate.legacyAlias?.data ?? rootAlias;
        store.close();
        return receipt;
      },
    };
  }

  async function publish(release) {
    const planned = await plan(release && { release });
    if (planned.noChange) return planned;
    await planned.reserve();
    return { ...planned, receipt: await planned.apply() };
  }

  return {
    db, plan, publish,
    /** One turn of the server worker with the same release phases. */
    work: ({ beforeCommit, plans, novenas = createNovenaJob({ db }) } = {}) => runNextJob(db, async (id, kind) => {
      if (kind !== 'content') return (kind === 'novenas' ? novenas : plans)(id);
      let started = Boolean(unfinished.get(id));
      try {
        const planned = unfinished.get(id) ?? await plan({ release: id });
        if (planned.noChange) return { started, noChange: true };
        if (!started) await planned.reserve();
        unfinished.set(id, planned);
        const resume = started;
        started = true;
        const { release } = await planned.apply({ resume, beforeCommit });
        unfinished.delete(id);
        return { started, releaseSeq: release.releaseSeq };
      } catch (error) { return { started, error }; }
    }),
    files: () => cdn.files,
    /** The complete source, scanned document by document even when the Publisher trusts its copy. */
    scan: () => readLiveSource(db, binding, undefined, undefined, undefined, { full: true }),
    /** What the next plan would read. `base` is set when it trusts the copy. */
    read: () => readLiveSource(db, binding),
    /** What the owner does after the Rules that honour this document are released. */
    closeClients: () => db.doc('contentReleaseControl/clients').set({ schemaVersion: 1 }),
    /** Whether a planned release reached the public site. */
    activated: () => hosting !== null && hosting === lastPlanned,
    rootAlias: () => rootAlias,
    /** Public rows of the active generation, read from its immutable objects. */
    rows(collection) {
      const pointer = JSON.parse(cdn.files['content-release/v1/current.json']);
      const manifest = JSON.parse(cdn.files[`content-release/v1/releases/${pointer.releaseSeq}-${pointer.manifest.sha256}.json`]);
      return Object.assign({}, ...manifest.collections[collection].objects.map(({ sha256 }) => JSON.parse(cdn.files[`content-release/v1/objects/${sha256}.json`]).docs));
    },
    /** What the admin client stores when a manager submits changes. */
    async submit(id, changes, uid = manager) {
      const batch = db.batch();
      batch.create(db.doc(`${EDITORIAL_RELEASES}/${id}`), { schemaVersion: 1, status: 'submitted', count: changes.length, submittedBy: uid, submittedAt: FieldValue.serverTimestamp() });
      for (const change of changes) {
        const key = changeKey(change.collection, change.documentId);
        batch.set(db.doc(`${EDITORIAL_CHANGES}/${key}`), { ...change, releaseId: id });
        batch.create(db.doc(`${EDITORIAL_RELEASES}/${id}/changes/${key}`), change);
      }
      await batch.commit();
    },
    source: async (path) => { const row = await db.doc(path).get(); return row.exists ? { ...sourceValue(row.data()), id: row.id } : null; },
    async close() { rmSync(dir, { recursive: true, force: true }); await db.terminate(); },
  };
}
