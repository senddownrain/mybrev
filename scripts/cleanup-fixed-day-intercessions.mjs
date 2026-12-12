#!/usr/bin/env node

import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { openFirestoreSnapshot } from './lib/firestore-snapshot.mjs';
import {
  applyTrustedPlan, assertApplyAllowed, describeFailure, openTrustedFirestore, RELEASE_BARRIER_STATUS, planUpdate, summarizePlan,
} from './lib/trusted-admin-write.mjs';

const SCRIPT_DIR = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(SCRIPT_DIR, '..');
const DEFAULT_SNAPSHOT_DIR = path.join(ROOT, 'backups', 'firestore-snapshot');
const DEFAULT_REPORT_PATH = path.join(ROOT, 'reports', 'fixed-days-intercessions-cleanup-report.json');
const DEFAULT_SERVICE_ACCOUNT_PATH = path.join(ROOT, 'patchs', 'serviceAccountKey.json');
const BACKUP_DIR = path.join(ROOT, 'backups', 'firestore-migrations');
const COLLECTION = 'days';

function parseArgs(argv) {
  const options = {
    apply: false,
    snapshot: DEFAULT_SNAPSHOT_DIR,
    report: DEFAULT_REPORT_PATH,
    serviceAccount: DEFAULT_SERVICE_ACCOUNT_PATH,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--apply') options.apply = true;
    else if (argument === '--snapshot') options.snapshot = path.resolve(argv[++index]);
    else if (argument.startsWith('--snapshot=')) options.snapshot = path.resolve(argument.slice('--snapshot='.length));
    else if (argument === '--report') options.report = path.resolve(argv[++index]);
    else if (argument.startsWith('--report=')) options.report = path.resolve(argument.slice('--report='.length));
    else if (argument === '--service-account') options.serviceAccount = path.resolve(argv[++index]);
    else if (argument.startsWith('--service-account=')) {
      options.serviceAccount = path.resolve(argument.slice('--service-account='.length));
    } else if (argument === '--plan-digest') options.planDigest = argv[++index];
    else if (argument === '--confirm-project') options.confirmProject = argv[++index];
    else if (argument === '--help' || argument === '-h') options.help = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }
  return options;
}

function printHelp() {
  console.log(`Remove UI-owned headings and Lord's Prayer conclusions from days intercessions.

Dry-run reads only the local Firestore snapshot. Firestore is contacted only with --apply.

Usage:
  node scripts/cleanup-fixed-day-intercessions.mjs
  node scripts/cleanup-fixed-day-intercessions.mjs --snapshot <directory>
  node scripts/cleanup-fixed-day-intercessions.mjs --apply --plan-digest <sha256> --confirm-project <id>

Options:
  --snapshot <dir>          Local snapshot directory
  --report <file>           Dry-run/apply report path
  --apply                   Verify against Firestore, back up, and write changes
  --plan-digest <sha256>    planDigest of the reviewed dry-run; required with --apply
  --confirm-project <id>    Required to write a real project (not needed for a demo-* emulator)
  --service-account <file>  Firebase service account used only with --apply

Final days documents are validated with the content policy; only *Inter fields
(plus updatedAt) may change; writes use the exact lastUpdateTime of the
verified read, after a private backup, and are read back.
Apply requires an open release barrier (contentReleaseControl/writers).`);
}

function sha256(value) {
  return createHash('sha256').update(value).digest('hex');
}

export function cleanupIntercessionHtml(html) {
  if (typeof html !== 'string') {
    return { html, removedHeading: false, removedPaterNoster: false };
  }

  let cleaned = html;
  let removedHeading = false;
  let removedPaterNoster = false;

  const standaloneHeadingPattern = /^\s*<p\b[^>]*>\s*Просьбы\s*<\/p>\s*/iu;
  cleaned = cleaned.replace(standaloneHeadingPattern, () => {
    removedHeading = true;
    return '';
  });
  if (!removedHeading) {
    const inlineHeadingPattern = /^(\s*<p\b[^>]*>\s*)<span\b[^>]*>\s*Просьбы\s*<\/span>\s*(?:<br\s*\/?\s*>\s*)?/iu;
    cleaned = cleaned.replace(inlineHeadingPattern, (_match, paragraphStart) => {
      removedHeading = true;
      return paragraphStart;
    });
  }

  const paterNosterPattern = /\s*<p\b[^>]*>\s*(?:Ойча|Отче)\s+наш[.!…]?\s*<\/p>\s*$/iu;
  cleaned = cleaned.replace(paterNosterPattern, () => {
    removedPaterNoster = true;
    return '';
  });

  return {
    html: cleaned.trim(),
    removedHeading,
    removedPaterNoster,
  };
}

export function buildCleanupPlan(documents) {
  const changes = [];
  for (const document of documents) {
    for (const [field, value] of Object.entries(document)) {
      if (!/Inter$/u.test(field) || typeof value !== 'string') continue;
      const cleaned = cleanupIntercessionHtml(value);
      if (cleaned.html === value) continue;
      changes.push({
        id: document.id,
        date: document._date || null,
        field,
        before: value,
        after: cleaned.html,
        removedHeading: cleaned.removedHeading,
        removedPaterNoster: cleaned.removedPaterNoster,
      });
    }
  }
  return changes;
}

function reportChanges(changes) {
  return changes.map((change) => ({
    id: change.id,
    date: change.date,
    field: change.field,
    removedHeading: change.removedHeading,
    removedPaterNoster: change.removedPaterNoster,
    beforeSha256: sha256(change.before),
    afterSha256: sha256(change.after),
  }));
}

/** Planner shared by the snapshot dry-run and the live apply re-plan. */
export function planIntercessionWrite(id, data, updateTime = null) {
  if (!data) return null;
  const patch = Object.fromEntries(buildCleanupPlan([{ ...data, id }]).map((change) => [change.field, change.after]));
  return planUpdate({ collection: COLLECTION, kind: 'days', id, before: data, updateTime, patch,
    metadata: { updatedAt: 'serverTimestamp' }, allowedPath: (field) => !field.includes('.') && /Inter$/u.test(field) });
}

export function buildIntercessionWritePlan(entries) {
  return summarizePlan(entries.map(({ id, data, updateTime }) => planIntercessionWrite(id, data, updateTime)).filter(Boolean));
}

export async function applyIntercessionCleanup(db, ids, expectedDigest, { serverTimestamp, backupDir = BACKUP_DIR, hooks } = {}) {
  return applyTrustedPlan({ db, collection: COLLECTION, ids, planLive: planIntercessionWrite, expectedDigest,
    backupDir, backupLabel: 'days-intercessions', metadataValue: () => ({ updatedAt: serverTimestamp() }), hooks });
}

async function applyPlan(writePlan, options) {
  const firestore = await openTrustedFirestore({ serviceAccount: options.serviceAccount, confirmProject: options.confirmProject });
  try {
    const result = await applyIntercessionCleanup(firestore.db, writePlan.entries.map(({ id }) => id), options.planDigest,
      { serverTimestamp: () => firestore.admin.firestore.FieldValue.serverTimestamp() });
    return { target: firestore.target, ...result, verification: 'passed' };
  } finally {
    await firestore.close();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) return printHelp();
  assertApplyAllowed(options);

  const snapshot = await openFirestoreSnapshot(options.snapshot);
  const documents = await snapshot.collection(COLLECTION);
  if (!documents) throw new Error(`Snapshot does not contain ${COLLECTION}: ${snapshot.root}`);
  const changes = buildCleanupPlan(documents);
  const documentIds = [...new Set(changes.map((change) => change.id))].sort();
  const writePlan = buildIntercessionWritePlan(await snapshot.collectionEntries(COLLECTION));

  const report = {
    generatedAt: new Date().toISOString(),
    mode: options.apply ? 'apply' : 'dry-run',
    analysisSource: 'local-firestore-snapshot',
    snapshot: {
      directory: snapshot.root,
      version: snapshot.manifest.snapshotVersion,
      exportedAt: snapshot.manifest.exportedAt,
    },
    collection: COLLECTION,
    scannedDocuments: documents.length,
    affectedDocuments: documentIds.length,
    affectedFields: changes.length,
    removedHeadings: changes.filter((change) => change.removedHeading).length,
    removedPaterNosters: changes.filter((change) => change.removedPaterNoster).length,
    changes: reportChanges(changes),
    policyVersion: writePlan.policyVersion,
    planDigest: writePlan.planDigest,
    writePlan: writePlan.entries,
    policyBlocked: writePlan.blocked,
    releaseBarrier: RELEASE_BARRIER_STATUS,
  };

  if (options.apply) Object.assign(report, await applyPlan(writePlan, options));
  await fs.mkdir(path.dirname(options.report), { recursive: true });
  await fs.writeFile(options.report, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
  console.log(JSON.stringify({ reportPath: options.report, ...report }, null, 2));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(error.code ? JSON.stringify(describeFailure(error), null, 2) : error.stack || error.message);
    process.exitCode = 1;
  });
}
