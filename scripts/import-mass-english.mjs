#!/usr/bin/env node

import { sourceForSave } from '../src/utils/prayerSource.mjs';
// Publishes the bundled English Order of Mass (MCFL.pdf) as the prayer document
// referenced by the Holy Mass ritual. Dry run by default; `--apply` creates the
// document only when it does not exist yet and never overwrites edits.
//
// Guards (C2.3): the final document is checked with the content policy before
// any credential is read; --apply needs the reviewed dry-run planDigest via
// --plan-digest and, for a real project, --confirm-project <id>. The create runs
// in a transaction that refuses an existing target or an existing protected
// mirror (priestProtectedPrayers / protectedPrayers), then reads back.
// Public-catalog membership, the canonical writer and Access Sets V2
// consistency for this document are an OWNER DECISION and are not settled here.
// Apply requires an open release barrier (contentReleaseControl/writers).
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertApplyAllowed, canonicalJson, describeFailure, openTrustedFirestore, RELEASE_BARRIER_STATUS, planCreate,
  portable, summarizePlan, trustedWriteError,
} from './lib/trusted-admin-write.mjs';
import { advanceReleaseBarrier, checkReleaseBarrier } from './lib/release-barrier.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const PROTECTED_PRAYER_MIRRORS = Object.freeze(['priestProtectedPrayers', 'protectedPrayers']);
export const MASS_ENGLISH_OWNER_DECISION = 'Public-catalog membership, canonical writer and Access Sets V2 consistency are an owner decision; not settled by this script.';
const METADATA_FIELDS = ['createdAt', 'updatedAt'];

function parseOptions(argv) {
  const options = {
    output: path.join(ROOT, 'reports/mass-english-import-plan.json'),
    serviceAccount: path.join(ROOT, 'patchs/serviceAccountKey.json'),
    apply: false,
  };
  const names = { '--output': 'output', '--service-account': 'serviceAccount', '--plan-digest': 'planDigest', '--confirm-project': 'confirmProject' };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === '--apply') options.apply = true;
    else if (names[arg]) {
      const value = argv[++index];
      if (!value || value.startsWith('--')) throw new Error(`Missing value for ${arg}`);
      options[names[arg]] = ['--output', '--service-account'].includes(arg) ? path.resolve(value) : value;
    } else throw new Error(`Unknown option: ${arg}`);
  }
  return options;
}

export async function buildMassEnglishDocument(root = ROOT) {
  const ritual = JSON.parse(await readFile(path.join(root, 'src/data/mass/order-of-mass.ritual.json'), 'utf8'));
  const variant = ritual.variants.find((item) => item.language === 'en');
  const text = (await readFile(path.join(root, 'src/data/mass', variant.bundledText), 'utf8')).trim();
  const document = {
    title: variant.title,
    text,
    textFormat: 'mybrev-markdown',
    textFormatVersion: 1,
    tags: ['Святая Імша'],
    source: sourceForSave(variant.source),
  };
  return { id: variant.prayerId, document };
}

export function planMassEnglishCreate(id, document) {
  const item = planCreate({ collection: 'prayers', kind: 'prayers', id, document,
    metadata: Object.fromEntries(METADATA_FIELDS.map((field) => [field, 'serverTimestamp'])) });
  return { item, summary: summarizePlan([item]) };
}

/** Create-if-absent in one transaction; fails closed on any existing target or protected mirror. */
export async function applyMassEnglishCreate(db, item, expectedDigest, { serverTimestamp } = {}) {
  const releaseBarrier = RELEASE_BARRIER_STATUS;
  const summary = summarizePlan([item]);
  if (summary.planDigest !== expectedDigest) {
    throw trustedWriteError('trusted-write-plan-digest-mismatch', { liveDigest: summary.planDigest, expectedDigest, releaseBarrier });
  }
  if (item.blocked) {
    const error = trustedWriteError('content-policy-rejected', { releaseBarrier });
    error.diagnostics = item.blocked;
    throw error;
  }
  const ref = db.collection('prayers').doc(item.entry.id);
  await db.runTransaction(async (transaction) => {
    const ticket = await checkReleaseBarrier(transaction, db);
    const [target, ...mirrors] = await transaction.getAll(ref,
      ...PROTECTED_PRAYER_MIRRORS.map((collection) => db.collection(collection).doc(item.entry.id)));
    if (target.exists) throw trustedWriteError('trusted-write-create-target-exists', { path: ref.path, releaseBarrier });
    const present = mirrors.filter((snapshot) => snapshot.exists).map((snapshot) => snapshot.ref.path);
    if (present.length) throw trustedWriteError('trusted-write-protected-mirror-exists', { paths: present, releaseBarrier });
    const now = serverTimestamp();
    transaction.create(ref, { ...item.document, createdAt: now, updatedAt: now });
    advanceReleaseBarrier(transaction, ticket);
  });
  const readback = await ref.get();
  const stored = readback.exists ? portable(readback.data()) : null;
  if (!stored || METADATA_FIELDS.some((field) => stored[field] == null)
    || canonicalJson(Object.fromEntries(Object.entries(stored).filter(([key]) => !METADATA_FIELDS.includes(key))))
      !== canonicalJson(item.after)) {
    throw trustedWriteError('trusted-write-readback-mismatch', { ids: [item.entry.id], releaseBarrier });
  }
  return { planDigest: summary.planDigest, created: ref.path, releaseBarrier,
    writePrecondition: 'transaction: prayers target and protected mirrors absent; create()',
    readback: 'whole document matches the planned final document' };
}

async function main() {
  const options = parseOptions(process.argv.slice(2));
  assertApplyAllowed(options);
  const { id, document } = await buildMassEnglishDocument();
  const { item, summary } = planMassEnglishCreate(id, document);
  const plan = { collection: 'prayers', documentId: id, policy: 'create-only-never-overwrite', document,
    policyVersion: summary.policyVersion, planDigest: summary.planDigest, policyBlocked: summary.blocked,
    protectedMirrorsMustBeAbsent: PROTECTED_PRAYER_MIRRORS, ownerDecision: MASS_ENGLISH_OWNER_DECISION,
    releaseBarrier: RELEASE_BARRIER_STATUS };
  await mkdir(path.dirname(options.output), { recursive: true });
  await writeFile(options.output, JSON.stringify(plan, null, 2) + '\n');
  console.log(JSON.stringify({ documentId: id, characters: document.text.length, output: options.output, apply: options.apply,
    planDigest: summary.planDigest, policyBlocked: summary.blocked.length, releaseBarrier: RELEASE_BARRIER_STATUS }));
  // Policy is checked on the final document before any credential is read.
  if (item.blocked) throw Object.assign(trustedWriteError('content-policy-rejected'), { diagnostics: item.blocked });
  if (!options.apply) { console.log('Dry run only. No Firestore reads or writes.'); return; }

  const firestore = await openTrustedFirestore({ serviceAccount: options.serviceAccount, confirmProject: options.confirmProject });
  try {
    const result = await applyMassEnglishCreate(firestore.db, item, options.planDigest,
      { serverTimestamp: () => firestore.admin.firestore.FieldValue.serverTimestamp() });
    console.log(JSON.stringify({ target: firestore.target, ...result }));
  } finally { await firestore.close(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.code ? JSON.stringify(describeFailure(error), null, 2) : error.message);
    process.exitCode = 1;
  });
}
