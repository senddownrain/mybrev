#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openFirestoreSnapshot } from './lib/firestore-snapshot.mjs';
import { inspectReadingText } from '../src/utils/readingTextNormalization.js';
import {
  applyTrustedPlan, assertApplyAllowed, describeFailure, openTrustedFirestore, RELEASE_BARRIER_STATUS, planUpdate, summarizePlan,
} from './lib/trusted-admin-write.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEFAULT_SNAPSHOT = path.join(ROOT, 'backups', 'core-collections-migration');
const DEFAULT_REPORT = path.join(ROOT, 'reports', 'reading-paragraphs-cleanup.json');
const DEFAULT_ACCOUNT = path.join(ROOT, 'patchs', 'serviceAccountKey.json');
const BACKUP_DIR = path.join(ROOT, 'backups', 'firestore-migrations');
const TARGET_COLLECTION = 'readings';
const SECTION_PATTERN = /^reading\d+$/u;

function args(argv) {
  const options = { snapshot: DEFAULT_SNAPSHOT, report: DEFAULT_REPORT, serviceAccount: DEFAULT_ACCOUNT, apply: false, id: null };
  for (let i = 0; i < argv.length; i += 1) {
    const item = argv[i];
    if (item === '--apply') options.apply = true;
    else if (item === '--snapshot') options.snapshot = path.resolve(argv[++i]);
    else if (item === '--report') options.report = path.resolve(argv[++i]);
    else if (item === '--service-account') options.serviceAccount = path.resolve(argv[++i]);
    else if (item === '--id') options.id = argv[++i];
    else if (item === '--plan-digest') options.planDigest = argv[++i];
    else if (item === '--confirm-project') options.confirmProject = argv[++i];
    else if (item === '--help' || item === '-h') options.help = true;
    else throw new Error(`Unknown option: ${item}`);
  }
  return options;
}

function previewPair(before, after) {
  let difference = 0;
  while (difference < before.length && before[difference] === after[difference]) difference += 1;
  const start = Math.max(0, difference - 55);
  const preview = (value) => value.slice(start, difference + 90).replace(/\r?\n/gu, '↵');
  return { before: preview(before), after: preview(after) };
}

function digest(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function buildReadingParagraphPlan(documents) {
  const changes = [];
  const review = [];
  for (const document of documents) {
    for (const sectionName of Object.keys(document).filter((key) => SECTION_PATTERN.test(key) || key === 'gospel')) {
      const before = document[sectionName]?.text;
      const result = inspectReadingText(before);
      if (result.kind === 'unchanged') continue;
      const entry = {
        id: document.id,
        date: document._date ?? null,
        title: document.title ?? null,
        type: sectionName === 'gospel' ? 'gospel' : 'reading',
        section: sectionName,
        lineCount: result.lineCount,
        before: result.kind === 'change' ? previewPair(before, result.value).before : before.slice(0, 145).replace(/\r?\n/gu, '↵'),
        beforeSha256: digest(before),
      };
      if (result.kind === 'change') {
        changes.push({ ...entry, after: previewPair(before, result.value).after, afterSha256: digest(result.value) });
      } else {
        review.push({ ...entry, reason: 'Mixed or marked-up paragraphs; no automatic change' });
      }
    }
  }
  return { changes, review };
}

/**
 * Planner shared by the snapshot dry-run and the live apply re-plan. Only
 * `<section>.text` changes; the section structure and every other field must
 * stay identical. Documents with structured `massReadings` are blocked: their
 * legacy flat fields are a projection and must not drift from the sets.
 */
export function planReadingParagraphWrite(id, data, updateTime = null) {
  if (!data) return null;
  const patch = {};
  for (const section of Object.keys(data).filter((key) => SECTION_PATTERN.test(key) || key === 'gospel')) {
    const result = inspectReadingText(data[section]?.text);
    if (result.kind === 'change') patch[`${section}.text`] = result.value;
  }
  const item = planUpdate({ collection: TARGET_COLLECTION, kind: 'readings', id, before: data, updateTime, patch,
    allowedPath: (field) => /^(?:reading\d+|gospel)\.text$/u.test(field) });
  if (item && data.massReadings !== undefined) {
    item.blocked = [...(item.blocked ?? []), { code: 'structured-mass-readings-present', path: 'massReadings', level: 'error' }];
  }
  return item;
}

export function buildReadingParagraphWritePlan(entries) {
  return summarizePlan(entries.map(({ id, data, updateTime }) => planReadingParagraphWrite(id, data, updateTime)).filter(Boolean));
}

export async function applyReadingParagraphCleanup(db, ids, expectedDigest, { backupDir = BACKUP_DIR, hooks } = {}) {
  return applyTrustedPlan({ db, collection: TARGET_COLLECTION, ids, planLive: planReadingParagraphWrite, expectedDigest,
    backupDir, backupLabel: 'reading-paragraphs', hooks });
}

async function applyPlan(writePlan, options, projectId) {
  const firestore = await openTrustedFirestore({ serviceAccount: options.serviceAccount,
    confirmProject: options.confirmProject, expectedProjectId: projectId });
  try {
    const result = await applyReadingParagraphCleanup(firestore.db, writePlan.entries.map(({ id }) => id), options.planDigest);
    return { candidateReads: writePlan.entries.length, target: firestore.target, ...result };
  } finally {
    await firestore.close();
  }
}

async function main() {
  const options = args(process.argv.slice(2));
  if (options.help) {
    console.log('Usage: node scripts/cleanup-reading-paragraphs.mjs [--snapshot DIR] [--report FILE] [--id DOCUMENT_ID] [--apply --plan-digest SHA256 [--confirm-project ID]] [--service-account FILE]');
    console.log('Default: local snapshot dry run. --apply reads only candidate IDs and writes matching fields in readings.');
    console.log('--apply needs the reviewed dry-run planDigest; a real project also needs --confirm-project. Final readings are');
    console.log('policy-checked, only <section>.text may change, writes use lastUpdateTime, backup + readback. apply requires an open release barrier.');
    return;
  }
  assertApplyAllowed(options);
  const snapshot = await openFirestoreSnapshot(options.snapshot);
  const collection = snapshot.collectionPaths.includes(TARGET_COLLECTION) ? TARGET_COLLECTION : 'parsedData';
  const allDocuments = await snapshot.collection(collection);
  if (!allDocuments) throw new Error(`Snapshot needs readings or parsedData: ${snapshot.root}`);
  const documents = options.id ? allDocuments.filter((document) => document.id === options.id) : allDocuments;
  if (options.id && !documents.length) throw new Error(`Document absent from snapshot: ${options.id}`);
  const plan = buildReadingParagraphPlan(documents);
  const entries = (await snapshot.collectionEntries(collection)).filter(({ id }) => !options.id || id === options.id);
  const writePlan = buildReadingParagraphWritePlan(entries);
  const report = {
    mode: options.apply ? 'apply' : 'dry-run', analysisSource: snapshot.root,
    snapshotVersion: snapshot.manifest.snapshotVersion, sourceCollection: collection,
    targetCollection: TARGET_COLLECTION, scannedDocuments: documents.length,
    candidateFields: plan.changes.length,
    candidateDocuments: new Set(plan.changes.map((item) => item.id)).size,
    reviewFields: plan.review.length, changes: plan.changes, review: plan.review,
    policyVersion: writePlan.policyVersion, planDigest: writePlan.planDigest, writePlan: writePlan.entries,
    policyBlocked: writePlan.blocked, releaseBarrier: RELEASE_BARRIER_STATUS,
  };
  if (options.apply) report.apply = await applyPlan(writePlan, options, snapshot.manifest.projectId);
  await mkdir(path.dirname(options.report), { recursive: true });
  await writeFile(options.report, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ mode: report.mode, scannedDocuments: report.scannedDocuments,
    candidateFields: report.candidateFields, candidateDocuments: report.candidateDocuments,
    reviewFields: report.reviewFields, reportPath: options.report, planDigest: report.planDigest,
    policyBlocked: report.policyBlocked.length, releaseBarrier: report.releaseBarrier,
    ...(report.apply ?? {}) }, null, 2));
  for (const change of plan.changes) console.log(`${change.id} ${change.section}: ${change.before} -> ${change.after}`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.code ? JSON.stringify(describeFailure(error), null, 2) : error.stack || error.message);
    process.exitCode = 1;
  });
}
