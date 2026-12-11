#!/usr/bin/env node
/**
 * One bounded release-time Firestore read, NEVER on a visitor's first load.
 * Usage (CI): node scripts/export-public-prayers-hosting.mjs --live --project ibreviaryby --out dist/public-prayers-v1.json
 * Strict local candidate: --candidate --snapshot <private-local-snapshot> --out <new-local-path>
 * No protected prayers, drafts, grant records, user records or arbitrary Firestore fields are published.
 */
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildPublicPrayerCatalog, validatePublicPrayerCatalog } from '../src/utils/publicPrayerCatalog.mjs';
import { PUBLIC_PRAYER_TAG_REVISION } from '../src/utils/prayerTags.mjs';
import { CONTENT_CONTROL } from '../src/utils/prayerStoragePlan.mjs';
import { assertPublicPrayerCandidate } from './content/lib/public-prayer-candidate.mjs';

const catalogPaths = ['prayers', 'prayerCategories', 'priestProtectedCategories',
  'protectedCategories', 'protectedPrayers', 'priestProtectedPrayers'];

function inputCollections([prayers, categories, legacyCategories, canonicalCategories, canonicalPrayers, legacyPrayers]) {
  return { prayers, categories, protectedCategories: [...legacyCategories, ...canonicalCategories],
    protectedPrayers: [...legacyPrayers, ...canonicalPrayers] };
}

export function parseArgs(argv) {
  const opts = { live: false, candidate: false, snapshot: null, project: '', out: '' };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--live') opts.live = true;
    else if (argv[i] === '--candidate') opts.candidate = true;
    else if (['--snapshot', '--project', '--out'].includes(argv[i])) {
      const value = argv[++i];
      if (!value) throw new Error('Missing value for ' + argv[i - 1]);
      opts[argv[i - 1].slice(2)] = value;
    } else throw new Error('Unknown argument: ' + argv[i]);
  }
  if (!opts.out || Number(Boolean(opts.live)) + Number(Boolean(opts.snapshot)) !== 1) {
    throw new Error('Specify exactly one of --live or --snapshot and --out');
  }
  if (opts.live && opts.project !== 'ibreviaryby') throw new Error('Production export requires explicit ibreviaryby project');
  if (opts.candidate && !opts.snapshot) throw new Error('Strict candidate requires a local snapshot');
  return opts;
}

export async function readLocalCatalog(snapshotDir, { candidate = false } = {}) {
  const { openFirestoreSnapshot } = await import('./lib/firestore-snapshot.mjs');
  const snapshot = await openFirestoreSnapshot(snapshotDir);
  const rows = await Promise.all(catalogPaths.map(async (name) => {
    const docs = await snapshot.collectionEntries(name);
    return docs?.map(({ id, data }) => ({ ...data, id }));
  }));
  if (rows.slice(0, 3).some((row) => !row)) {
    throw new Error('Local snapshot must include prayers, prayerCategories and priestProtectedCategories');
  }
  const rollout = await snapshot.document('priestContentControl', 'accessSetsV2');
  if ((candidate || ['canonical', 'suspended'].includes(rollout?.mode)) && rows.slice(3).some((row) => !row)) {
    throw new Error('Canonical snapshot must include both protected paths and the legacy mirror');
  }
  const [markerCollection, markerId] = PUBLIC_PRAYER_TAG_REVISION.split('/');
  const marker = await snapshot.document(markerCollection, markerId);
  return { ...inputCollections(rows.map((row) => row || [])), tagRevision: marker?.revision };
}

export async function readLiveCatalog(project) {
  const { initializeApp, applicationDefault, deleteApp } = await import('firebase-admin/app');
  const { getFirestore } = await import('firebase-admin/firestore');
  const app = initializeApp({ credential: applicationDefault(), projectId: project }, 'hosting-public-prayers-export');
  try {
    const db = getFirestore(app);
    // Protected collections are exclusion inputs. Version brackets stop a
    // transfer racing the export from exposing the older public copy.
    const before = (await db.doc(CONTENT_CONTROL).get()).data();
    const snapshots = [];
    let total = 0;
    for (const name of catalogPaths) {
      const page = await db.collection(name).limit(2501 - total).get();
      total += page.size;
      if (total > 2500) throw new Error('Export exceeded 2500 document guard; review before deployment');
      snapshots.push(page);
    }
    const [control, marker] = await db.getAll(db.doc(CONTENT_CONTROL), db.doc(PUBLIC_PRAYER_TAG_REVISION));
    const after = control.data();
    if (before?.lockUid || after?.lockUid || before?.version !== after?.version) {
      throw new Error('Prayer storage changed during Hosting export');
    }
    const collections = inputCollections(snapshots.map((snap) => snap.docs.map((doc) => ({ ...doc.data(), id: doc.id }))));
    return { ...collections, tagRevision: marker.data()?.revision };
  } finally {
    await deleteApp(app);
  }
}

async function writeCatalog(catalog, out, flag) {
  validatePublicPrayerCatalog(catalog);
  const payload = JSON.stringify(catalog) + '\n';
  if (Buffer.byteLength(payload) > 12 * 1024 * 1024) throw new Error('Public catalog is unexpectedly large');
  await fs.mkdir(path.dirname(out), { recursive: true });
  await fs.writeFile(out, payload, { flag, mode: 0o644 });
  return { prayers: catalog.prayers.length, categories: catalog.categories.length, bytes: Buffer.byteLength(payload) };
}

export async function exportCatalog({ collections, out }) {
  return writeCatalog(buildPublicPrayerCatalog(collections), out, 'w');
}

export async function exportCandidate({ collections, out }) {
  if (!['prayers', 'categories', 'protectedPrayers', 'protectedCategories'].every(name => Array.isArray(collections?.[name]))) {
    throw new Error('Strict candidate requires complete public input and exclusion inventories');
  }
  const catalog = buildPublicPrayerCatalog(collections);
  const validation = assertPublicPrayerCandidate(catalog);
  return { ...await writeCatalog(catalog, out, 'wx'), ...validation };
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const collections = options.live ? await readLiveCatalog(options.project) : await readLocalCatalog(options.snapshot, options);
  const exporter = options.candidate ? exportCandidate : exportCatalog;
  const result = await exporter({ collections, out: options.out });
  console.log('PUBLIC Hosting catalog:', JSON.stringify({ ...result, destination: options.out, firestoreWrites: 0 }));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error); process.exitCode = 1; });
}
