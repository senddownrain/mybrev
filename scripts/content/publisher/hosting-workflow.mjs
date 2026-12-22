#!/usr/bin/env node
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { GoogleAuth } from 'google-auth-library';
import { digest, isSha, requireCondition } from './canonical.mjs';
import { checkPrivateDirectory, writePrivate } from './corpus-private.mjs';
import { activateLiveHosting, carryHostingContent, createHostingTransport, planLiveHosting, prepareLiveHosting } from './hosting-live.mjs';
import { validHostingPath } from './hosting-version.mjs';
import { V1_HOSTING_PREFIX } from '../release-builder/format.mjs';

const { HOSTING_PHASE: phase, HOSTING_MODE: mode, HOSTING_PLAN_SHA: approvedSha,
  HOSTING_BASELINE_VERSION: versionId, HOSTING_BASELINE_RELEASE: releaseName,
  HOSTING_PREPARED_VERSION: preparedId, HOSTING_ACTIVATION_SHA: activationSha, HOSTING_I1_SHA: exclusivityEvidenceSha,
  HOSTING_ACTIVATION_EXPIRES: expiresAt, HOSTING_LEGACY_SHA: approvedLegacySha, HOSTING_LEGACY_FILE,
  HOSTING_PRINCIPAL: principal, RUNNER_TEMP: output } = process.env;

export function buildTree(directory) {
  const files = Object.create(null);
  let bytes = 0;
  for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
    requireCondition(entry.isFile() || entry.isDirectory(), 'Hosting build contains a link or unsupported file');
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const path = file.slice(directory.length + 1).replaceAll('\\', '/');
    const stat = lstatSync(file);
    bytes += stat.size;
    requireCondition(stat.nlink === 1 && validHostingPath(path) && bytes <= 256 * 1024 ** 2
      && Object.keys(files).length < 20_000, 'Hosting build path or budget is invalid');
    files[path] = readFileSync(file);
  }
  requireCondition(files['index.html']?.length > 0, 'Hosting build is incomplete');
  return files;
}

async function main() {
  const dev = process.argv[2] === '--dev-legacy-refresh';
  const target = { siteId: dev ? 'malitounik-dev' : 'ibreviaryby', channel: 'live' };
  requireCondition(['plan', 'prepare', 'activate', 'readback'].includes(phase)
    && ['code-only', 'app-rollback', 'legacy-refresh'].includes(mode)
    && typeof versionId === 'string' && typeof releaseName === 'string' && output,
  'Expected an explicit Hosting phase, mode and baseline');
  let auth;
  let journalDirectory = output;
  if (dev) {
    requireCondition(process.argv.length === 3 && mode === 'legacy-refresh'
      && principal === 'dev-publisher@malitounik-dev.iam.gserviceaccount.com', 'Expected DEV legacy refresh with the existing DEV Publisher');
    journalDirectory = checkPrivateDirectory(output);
    const { devImpersonation } = await import('./firestore-live.mjs');
    auth = await devImpersonation({ projectId: target.siteId, databaseId: '(default)' }, principal, 'firebase.hosting');
  } else {
    const credential = JSON.parse(readFileSync(process.env.GOOGLE_APPLICATION_CREDENTIALS, 'utf8'));
    requireCondition(credential.type === 'service_account' && credential.project_id === target.siteId
      && credential.client_email === principal, 'Hosting credential does not match the reviewed principal');
    auth = await new GoogleAuth({ credentials: credential, scopes: ['https://www.googleapis.com/auth/firebase.hosting'] }).getClient();
  }
  const transport = createHostingTransport({ target, bearer: async () => (await auth.getAccessToken()).token });
  const observed = await transport.observe();
  const baselineMatches = observed.head.versionId === versionId && observed.head.releaseName === releaseName;
  const readback = phase === 'readback';
  requireCondition(baselineMatches || (readback && observed.head.versionId === preparedId), 'Hosting baseline changed');
  const baselineFiles = await transport.readTree(observed);
  if (dev || (mode === 'code-only' && process.env.HOSTING_WEB_CONTENT_MODE === 'v1')) {
    requireCondition(Object.hasOwn(baselineFiles, V1_HOSTING_PREFIX + 'current.json'),
      'V1 Web activation requires an already bootstrapped Hosting baseline');
  }
  const siteBuild = mode === 'legacy-refresh' ? {} : buildTree(process.argv[2] ?? 'dist');
  const legacyCatalog = mode === 'legacy-refresh' ? readFileSync(HOSTING_LEGACY_FILE) : undefined;
  const candidateFiles = carryHostingContent(baselineFiles, siteBuild, { mode, legacyCatalog, approvedLegacySha });
  const candidate = planLiveHosting({ observed, baselineFiles, candidateFiles, mode, approvedLegacySha });
  if (phase === 'plan') return { plan: candidate.plan, sha256: candidate.approvedSha };
  requireCondition(isSha(approvedSha), 'A separate reviewed Hosting plan SHA is required');
  if (readback) {
    // The reviewed plan bytes are kept by the release operator. This path
    // checks the already-visible version and never sends an activation.
    const reviewed = JSON.parse(readFileSync(process.env.HOSTING_REVIEWED_PLAN_FILE, 'utf8'));
    const approval = { planSha: approvedSha, versionId: preparedId, exclusivityEvidenceSha, expiresAt };
    requireCondition(digest(reviewed) === approvedSha && digest(approval) === activationSha
      && observed.head.versionId === preparedId && digest(candidate.plan.files) === digest(reviewed.files)
      && digest(candidate.config) === reviewed.configSha, 'Readback does not match the approved tree');
    return { status: 'bytes-verified', head: observed.head };
  }
  requireCondition(approvedSha === candidate.approvedSha, 'Hosting plan differs from approved exact bytes');
  if (phase === 'prepare') return prepareLiveHosting(transport, candidate, approvedSha);
  const approval = { planSha: approvedSha, versionId: preparedId, exclusivityEvidenceSha, expiresAt };
  requireCondition(isSha(activationSha) && digest(approval) === activationSha, 'A separate exact Hosting activation approval is required');
  return activateLiveHosting(transport, candidate, { planSha: approvedSha, versionId: preparedId }, approval, activationSha, {
    markAttempt: (sha) => {
      try { writePrivate(join(journalDirectory, 'hosting-' + sha + '.attempt'), Buffer.from(sha)); return true; }
      catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    },
  });
}

if (process.argv[1] === import.meta.filename) main().then(result => console.log(JSON.stringify(result))).catch(error => {
  console.error(error instanceof Error && typeof error.code === 'string' ? error.code : 'Hosting phase stopped');
  process.exitCode = 1;
});
