import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { applicationDefault, initializeApp, deleteApp } from 'firebase-admin/app';
import { initializeFirestore } from 'firebase-admin/firestore';
import { parseArgs } from 'node:util';
import { collectionDigest, describeDocuments } from '../content/lib/app-content.mjs';
import { planManifest } from '../content/publish-manifest.mjs';
import { validCatalogId } from '../../src/utils/accessSetsV2Policy.mjs';
import { catalogContentHash } from '../lib/access-sets-v2-content-values.mjs';
import { generateAccessSetsV2Code, parseAccessSetsV2Code, accessSetsV2CodeProof } from '../../src/utils/accessSetsV2Code.mjs';
import { snapshot, download, cdn } from './snapshot.mjs';

const { values: options } = parseArgs({ options: {
  snapshot: { type: 'string', default: 'outputs/dev-snapshot' },
  bundle: { type: 'string', default: '../ibreviarybyapp/assets/content' },
  diff: { type: 'boolean' }, fetch: { type: 'boolean' }, apply: { type: 'boolean' }, site: { type: 'boolean' },
} });

const projectId = 'malitounik-dev';
assert(!options.apply || (!options.fetch && !options.site && !options.diff), 'Run local preparation separately');
if (options.fetch) await download(options.snapshot, 'https://malitounik.by/');
const { records, manifest, files } = snapshot(options.snapshot, options.bundle);
const content = new Map(), stats = {};
for (const [name, rows] of Object.entries(records)) {
  stats[name] = describeDocuments([...rows.values()]);
  for (const [id, row] of rows) {
    assert(validCatalogId(id) && row.id === id);
    const { id: ignored, ...data } = row;
    assert(Buffer.byteLength(JSON.stringify(data)) < 950000);
    content.set(name + '/' + id, data);
  }
}
console.log(projectId, Object.keys(stats).length, 'collections,', content.size, 'public documents, V1', manifest.releaseSeq);
if (options.site) {
  // A clean directory prevents stale or unrelated local files reaching Hosting.
  mkdirSync('outputs/dev-site');
  files.set(cdn + 'public-prayers-v1.json', files.get('public-prayers-v1.json'));
  files.set('index.html', '<!doctype html><meta charset=utf-8><meta name=robots content=noindex><title>Malitounik DEV</title><h1>Malitounik DEV</h1><a href="/content-release/v1/current.json">Content Release V1</a>');
  for (const [path, bytes] of files) {
    const file = join('outputs/dev-site', path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
}
if (!options.apply && !options.diff) process.exit(0);
assert(!process.env.FIRESTORE_EMULATOR_HOST && !process.env.GOOGLE_APPLICATION_CREDENTIALS, 'Use local owner ADC');
process.env.GOOGLE_CLOUD_QUOTA_PROJECT = projectId;
const app = initializeApp({ projectId, credential: applicationDefault() });
const db = initializeFirestore(app, { preferRest: true });
assert.equal(db.projectId, projectId);

async function apply() {
  // The Publisher compares the whole catalog once and then relies on closed writes.
  assert(!(await db.doc('contentReleaseControl/writers').get()).data()?.owner, 'A publication is running. Seed after it finishes');
  const ref = db.doc('contentManifest/current');
  const previous = (await ref.get()).data();
  const { current, changed } = planManifest(stats, previous, Date.parse(manifest.publishedAt));
  // Only previously seeded public IDs can be retired. Never enumerate other collections.
  const ops = [];
  for (const name of changed) {
    const index = (await db.doc('contentManifest/' + name).get()).data();
    const before = index?.hashes ?? {};
    if (previous?.collections[name]) {
      assert.equal(index?.digest, previous.collections[name].digest);
      assert.equal(collectionDigest(before), index.digest);
    } else assert(!index, 'Orphan manifest index');
    for (const [id, value] of Object.entries(stats[name].hashes)) {
      if (before[id] !== value) ops.push([name + '/' + id, content.get(name + '/' + id)]);
    }
    for (const id of Object.keys(before)) {
      assert(validCatalogId(id));
      if (!records[name].has(id)) ops.push([name + '/' + id, null]);
    }
  }
  console.log(ops.length, 'public mutations,', changed.length, 'manifest changes');
  assert(ops.length < 19000);
  if (!options.apply) return;
  // This writer goes around the barrier, so the Publisher must compare the whole catalog next time.
  await db.doc('contentReleaseControl/base').delete();
  while (ops.length) {
    const batch = db.batch();
    let bytes = 0;
    for (let n = 0; n < 120 && ops.length && bytes < 3500000; n++) {
      const [path, data] = ops.shift();
      bytes += Buffer.byteLength(JSON.stringify(data));
      if (data === null) batch.delete(db.doc(path));
      else batch.set(db.doc(path), data);
    }
    await batch.commit();
  }
  if (changed.length) {
    const batch = db.batch();
    for (const name of changed) {
      const { digest, hashes, sizes } = stats[name];
      batch.set(db.doc('contentManifest/' + name), { collection: name, digest, hashes, sizes, version: current.collections[name].version });
    }
    batch.set(ref, current);
    batch.set(db.doc('priestContentControl/publicPrayerTags'), { revision: manifest.catalogTagRevision });
    await batch.commit();
  }
  assert.equal((await ref.get()).data().contentVersion, current.contentVersion);
  await fixtures();
}

async function fixtures() {
  const dir = join(homedir(), '.malitounik-dev');
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, 'codes.json');
  const profiles = ['dev-alpha', 'dev-beta'];
  const control = db.doc('priestContentControl/accessSetsV2');
  if ((await control.get()).exists) return;
  if (!existsSync(file)) {
    const codes = Object.fromEntries(profiles.map(id => [id, generateAccessSetsV2Code('DEV').code]));
    writeFileSync(file, JSON.stringify(codes), { mode: 0o600, flag: 'wx' });
  }
  const codes = JSON.parse(readFileSync(file));
  const batch = db.batch(), now = new Date();
  const put = (path, data) => batch.create(db.doc(path), data);
  batch.create(control, { mode: 'canonical' });
  for (const id of profiles) {
    const parsed = parseAccessSetsV2Code(codes[id]);
    assert(parsed?.canonical.startsWith('DEV-'));
    const codeProof = await accessSetsV2CodeProof(parsed.canonical);
    const projection = { allowedSets: [id], revision: 1 };
    const meta = { name: id, status: 'active', updatedAt: now };
    put('accessSetsV2/' + id, meta);
    put('accessProfilesV2/' + id, { ...meta, ...projection });
    put('accessProfilesV2/' + id + '/client/entitlements', projection);
    put('accessCodesV2/' + parsed.codeId, { profileId: id, codeProof, status: 'active', issuedAt: now, disabledAt: null, label: id });
    put('accessCodesV2/' + parsed.codeId + '/client/profile', { profileId: id });
    for (const [kind, collection, data] of [
      ['prayers', 'protectedPrayers', { title: id, text: 'Тэставы тэкст ' + id }],
      ['categories', 'protectedCategories', { name: id, prayerIds: [id] }],
    ]) {
      put(collection + '/' + id, { ...data, accessSchemaVersion: 2, accessSets: [id], effectiveAccessSets: [id], contentHash: catalogContentHash(data) });
      put('accessSetsV2/' + id + '/' + kind + '/' + id, {});
    }
  }
  await batch.commit();
  console.log('Created two isolated synthetic profiles. Codes saved outside Git.');
}
try { await apply(); } catch (e) {
  console.error('DEV seed failed:', e.code ?? e.name, e.message?.slice(0, 140));
  process.exitCode = 1;
} finally { await deleteApp(app); }
