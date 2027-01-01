#!/usr/bin/env node
/**
 * Targeted app-content manifest for a reviewed field patch: only the patched
 * documents get new hashes; every other published entry stays as it is, even
 * when live content has other unpublished changes. No collection scans.
 *
 *   node scripts/content/publish-patch-manifest.mjs --patch f --service-account k          # dry run
 *   node scripts/content/publish-patch-manifest.mjs --patch f --service-account k --apply  # one transaction
 *
 * Reads: the patched documents + contentManifest/current + one index per collection.
 * Run it only after the patch is applied (every field must equal `after`).
 */
import fs from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  CONTENT_SCHEMA_VERSION, classifyPatch, collectionDigest, diffCollection, documentHash, storedDocument, validateCollection,
} from './lib/app-content.mjs';
import { documentPath, valueHash } from '../liturgy/lib/field-patch.mjs';
import { advanceReleaseBarrier, checkLegacyReleaseBarrier } from '../lib/release-barrier.mjs';
import { openOperatorFirestore } from '../lib/trusted-admin-write.mjs';
import { reconciliation510 } from './publisher/reconcile-510.mjs';
import { digest as sourceDigest } from './publisher/canonical.mjs';

const check = (value, message) => { if (!value) throw new Error(message); };

/** `documents`: Map path → live data; `indexes`: Map collection → published index. */
export function planPatchManifest({ patch, documents, current, indexes, now = Date.now() }) {
  check(current?.schemaVersion === CONTENT_SCHEMA_VERSION, 'Content schema mismatch');
  for (const change of patch.changes) {
    check(valueHash(documents.get(documentPath(change))?.[change.field]) === change.afterSha256,
      `Patch is not applied: ${documentPath(change)} ${change.field}`);
  }
  return planDocumentManifest({ changes: patch.changes, documents, current, indexes, now });
}

// Only a fenced batch plan (`catalog`) supplies whole-document preimages, so it may create and delete. The field
// patch CLI above retains its existing-update-only contract.
export function planDocumentManifest({ changes, documents, current, indexes, now, catalog = false, source }) {
  const reconciliation = source && reconciliation510(source);
  check(current?.schemaVersion === CONTENT_SCHEMA_VERSION, 'Content schema mismatch');
  const patched = [...new Set(changes.map((change) => change.collection))].sort();
  // Collections the published manifest does not carry yet (the Ordo calendar) stay out of it,
  // as in the full publisher: installed apps only get them with an app release.
  const heldBack = patched.filter((name) => !current.collections?.[name]);
  const names = patched.filter((name) => current.collections?.[name]);
  const nextIndexes = new Map();
  const collections = { ...current.collections };
  const diffs = [];
  for (const name of names) {
    const index = indexes.get(name);
    const advertised = current.collections?.[name];
    check(index?.hashes && index.sizes && advertised, `Missing published manifest for ${name}`);
    check(index.digest === collectionDigest(index.hashes) && advertised.digest === index.digest,
      `Published digests disagree for ${name}`);
    const ids = [...new Set(changes.filter((c) => c.collection === name).map((c) => c.document))].sort();
    const stored = ids.filter(id => !catalog || documents.has(name + '/' + id)).map((id) => storedDocument(id, documents.get(`${name}/${id}`)));
    const invalid = validateCollection(name, stored);
    check(!invalid.length, `Invalid documents in ${name}: ${JSON.stringify(invalid.slice(0, 3))}`);
    const hashes = { ...index.hashes };
    const sizes = { ...index.sizes };
    if (catalog) for (const change of changes.filter(change => change.collection === name)) {
      const { document: id, before } = change;
      const reviewed = reconciliation?.records.find(([path]) => path === name + '/' + id);
      check(reviewed ? (hashes[id] ?? null) === reviewed[1] && before !== null && sourceDigest({ ...before, id }) === reviewed[2]
        : before === null ? !(id in hashes) : hashes[id] === documentHash(storedDocument(id, before)),
        'Batch baseline disagrees with published index');
      if (!documents.has(name + '/' + id)) {
        delete hashes[id];
        delete sizes[id];
      }
    }
    for (const doc of stored) {
      check(catalog || doc.id in hashes, `${name}/${doc.id} is not published yet; use the full manifest`);
      hashes[doc.id] = documentHash(doc);
      sizes[doc.id] = Buffer.byteLength(JSON.stringify(doc));
    }
    const digest = collectionDigest(hashes);
    if (digest === index.digest) continue;
    const bytes = Object.values(sizes).reduce((a, b) => a + b, 0);
    const version = index.version + 1;
    diffs.push(diffCollection(name, { hashes, sizes, digest, count: Object.keys(hashes).length }, index));
    nextIndexes.set(name, { ...index, hashes, sizes, digest, version });
    collections[name] = { ...advertised, digest, bytes, version, count: Object.keys(hashes).length };
  }
  if (!diffs.length) return { changed: false, nextIndexes, nextCurrent: current, diffs, heldBack, verdict: 'NOTHING' };
  const { verdict, reasons } = classifyPatch(diffs, { publishedSchema: current.schemaVersion });
  check(verdict === 'SAFE CONTENT PATCH', `Refused: ${verdict} ${reasons.join('; ')}`);
  const contentVersion = Math.max(now, Number(current.contentVersion || 0) + 1);
  return {
    changed: true, nextIndexes, diffs, verdict, heldBack,
    nextCurrent: { ...current, contentVersion, publishedAt: new Date(contentVersion).toISOString(), collections },
  };
}

async function main() {
  const args = process.argv.slice(2);
  const arg = (name) => (args.includes(name) ? args[args.indexOf(name) + 1] : undefined);
  const bytes = fs.readFileSync(arg('--patch'));
  const patch = JSON.parse(bytes);
  const apply = args.includes('--apply');
  const { app, db, projectId } = await openOperatorFirestore(arg('--service-account'), 'patch-manifest', { preferRest: true });
  try {
    check(projectId === patch.project, 'Wrong Firebase project');
    const paths = [...new Set(patch.changes.map(documentPath))];
    const names = [...new Set(patch.changes.map((change) => change.collection))].sort();
    const refs = [...paths.map((p) => db.doc(p)), db.doc('contentManifest/current'), ...names.map((n) => db.doc(`contentManifest/${n}`))];
    // A held-back collection has no index document; every other reference must exist.
    let reads = 0;
    const plan = await db.runTransaction(async (transaction) => {
      const ticket = apply ? await checkLegacyReleaseBarrier(transaction, db) : null;
      if (apply) reads += 1;
      const snapshots = await transaction.getAll(...refs);
      reads += refs.length;
      const published = snapshots[paths.length].data()?.collections || {};
      check(snapshots.every((snap, i) => snap.exists || (i > paths.length && !published[names[i - paths.length - 1]])),
        'A required document is missing');
      const planned = planPatchManifest({
        patch,
        documents: new Map(paths.map((p, i) => [p, snapshots[i].data()])),
        current: snapshots[paths.length].data(),
        indexes: new Map(names.map((n, i) => [n, snapshots[paths.length + 1 + i].data()])),
      });
      if (apply && planned.changed) {
        for (const [name, index] of planned.nextIndexes) transaction.set(db.doc(`contentManifest/${name}`), index);
        transaction.set(db.doc('contentManifest/current'), planned.nextCurrent);
        if (ticket) advanceReleaseBarrier(transaction, ticket);
      }
      return planned;
    });
    if (apply && plan.changed) {
      const after = (await db.doc('contentManifest/current').get()).data();
      reads += 1;
      check(after.contentVersion === plan.nextCurrent.contentVersion, 'Readback failed');
    }
    console.log(JSON.stringify({
      mode: apply ? 'apply' : 'dry-run', patchSha256: createHash('sha256').update(bytes).digest('hex'),
      verdict: plan.verdict, contentVersion: plan.nextCurrent.contentVersion, heldBack: plan.heldBack,
      changed: plan.diffs.map((d) => ({ collection: d.collection, documents: d.changed.length, added: d.added.length, removed: d.removed.length })),
      reads, writes: apply && plan.changed ? plan.nextIndexes.size + 1 : 0,
    }, null, 2));
  } finally {
    await app.delete();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main().catch((error) => { console.error(error.message || error); process.exitCode = 1; });
}
