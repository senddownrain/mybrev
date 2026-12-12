#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import { closeSync, existsSync, fsyncSync, lstatSync, openSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { canonical, digest, exactKeys, isSha, parseCanonical, PublisherError, requireCondition, same } from './canonical.mjs';
import { collectCorpusReadOnly, firestoreReadTransport } from './corpus-discovery.mjs';
import { planCorpusReadOnly } from './corpus-read-plan.mjs';
import { v1Implementation } from './identity.mjs';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
const target = Object.freeze({ projectId: 'ibreviaryby', databaseId: '(default)' });
export const discoveryLimits = Object.freeze({
  pageSize: 250, maxDocuments: 6500, maxPages: 96, maxReadUnits: 7000,
  maxPrivateBytes: 128 * 1024 * 1024, maxMilliseconds: 20 * 60 * 1000,
});
const quotaFreshnessMs = 15 * 60 * 1000;
const usdMicros = 1_000_000;
const gib = 1024 ** 3;
// Published nam5 read price and highest published internet egress price.
// Include one in-flight page conservatively when the client stops reading.
export const cloudPricing = Object.freeze({ maxResponseBytes: 128 * 1024 ** 2, inFlightResponseBytes: 3 * gib,
  readsPerPriceUnit: 100_000, readPriceUsdMicros: 60_000, egressPriceUsdMicrosPerGiB: 230_000 });
export const cloudEstimatedMaxUsdMicros = Math.ceil(discoveryLimits.maxReadUnits * cloudPricing.readPriceUsdMicros
  / cloudPricing.readsPerPriceUnit) + Math.ceil((cloudPricing.maxResponseBytes + cloudPricing.inFlightResponseBytes)
  * cloudPricing.egressPriceUsdMicrosPerGiB / gib);
const timestamp = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;

export function cloudDiscoveryProposal(implementation) {
  return planCorpusReadOnly({ target, limits: discoveryLimits, implementation,
    estimates: { sourceDocuments: 4044, guardDocuments: 1000 } });
}

export function validateCloudApproval(envelope, approvedSha, { implementation, now = Date.now() }) {
  requireCondition(isSha(approvedSha) && digest(envelope) === approvedSha
    && exactKeys(envelope, ['schemaVersion', 'plan', 'planSha256', 'principal', 'quota', 'targetEvidenceSha256', 'privateDirectory'])
    && envelope.schemaVersion === 1, 'An exact, separately approved discovery envelope is required');
  const proposal = cloudDiscoveryProposal(implementation);
  requireCondition(same(envelope.plan, proposal.plan) && envelope.planSha256 === proposal.planSha256
    && isSha(envelope.targetEvidenceSha256), 'Cloud discovery target, budget or implementation differs');
  const { principal, quota, privateDirectory } = envelope;
  const paid = quota?.mode === 'blaze-paid';
  const principalKeys = ['serviceAccount', 'permissionEvidenceSha256'];
  requireCondition(exactKeys(principal, paid ? [...principalKeys, 'expiresAt'] : principalKeys)
    && typeof principal.serviceAccount === 'string'
    && /^[a-z][a-z0-9-]{4,29}@[a-z][a-z0-9-]{4,29}\.iam\.gserviceaccount\.com$/u.test(principal.serviceAccount)
    && isSha(principal.permissionEvidenceSha256), 'A reviewed read-only service account is required');
  const quotaKeys = ['availableReadUnits', 'observedAt', 'validUntil', 'evidenceSha256'];
  const paidKeys = ['mode', 'billingEnabled', 'billingEvidenceSha256', 'freeReadUnitsRemaining', 'maxSpendUsdMicros', 'estimatedMaxUsdMicros'];
  requireCondition(exactKeys(quota, paid ? [...quotaKeys, ...paidKeys] : quotaKeys)
    && isSha(quota.evidenceSha256) && Number.isSafeInteger(quota.availableReadUnits)
    && quota.availableReadUnits >= discoveryLimits.maxReadUnits && timestamp(quota.observedAt) && timestamp(quota.validUntil)
    && Date.parse(quota.observedAt) <= now && now < Date.parse(quota.validUntil)
    && Date.parse(quota.validUntil) - Date.parse(quota.observedAt) <= quotaFreshnessMs,
  'Available quota has not been verified recently or cannot cover the approved single pass');
  if (paid) {
    requireCondition(quota.billingEnabled === true && isSha(quota.billingEvidenceSha256)
      && Number.isSafeInteger(quota.freeReadUnitsRemaining) && quota.freeReadUnitsRemaining >= 0
      && quota.availableReadUnits === discoveryLimits.maxReadUnits
      && quota.estimatedMaxUsdMicros === cloudEstimatedMaxUsdMicros && Number.isSafeInteger(quota.maxSpendUsdMicros)
      && quota.maxSpendUsdMicros >= quota.estimatedMaxUsdMicros && quota.maxSpendUsdMicros <= usdMicros,
    'Paid discovery requires active billing and an approved all-in budget');
    requireCondition(timestamp(principal.expiresAt)
      && Date.parse(principal.expiresAt) >= Date.parse(quota.validUntil) + discoveryLimits.maxMilliseconds,
    'The temporary reader must cover the whole approved pass');
  }
  requireCondition(typeof privateDirectory === 'string' && isAbsolute(privateDirectory), 'A sealed absolute private directory is required');
  return envelope;
}

function assertWindowsAcl(directory) {
  const script = [
    "$ErrorActionPreference = 'Stop'",
    "$target = [System.IO.DirectoryInfo]::new($env:C12B_PRIVATE_ACL_PATH)",
    "$root = $target.Root.FullName",
    "if ($root.StartsWith('\\\\') -or [System.IO.DriveInfo]::new($root).DriveType -ne [System.IO.DriveType]::Fixed) { exit 1 }",
    '$acl = $target.GetAccessControl()',
    "$sid = [System.Security.Principal.SecurityIdentifier]",
    "$me = [System.Security.Principal.WindowsIdentity]::GetCurrent().User.Value",
    "$allowed = @($me, 'S-1-5-18', 'S-1-5-32-544')",
    "if (($allowed -notcontains $acl.GetOwner($sid).Value) -or ($acl.GetAccessRules($true, $true, $sid) | Where-Object { $_.AccessControlType -eq 'Allow' -and $allowed -notcontains $_.IdentityReference.Value })) { exit 1 }",
  ].join('\n');
  try {
    execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script],
      { env: { ...process.env, C12B_PRIVATE_ACL_PATH: directory }, stdio: 'ignore', timeout: 10000 });
  } catch {
    throw new PublisherError('unsafe-output', 'The private output ACL could not be verified');
  }
}

export function checkPrivateDirectory(path, { repository = repo } = {}) {
  const directory = realpathSync(path);
  const inside = (parent, child) => {
    const sub = relative(parent, child);
    return sub === '' || (!isAbsolute(sub) && sub !== '..' && !sub.startsWith('..' + sep));
  };
  requireCondition(relative(resolve(path), directory) === '' && lstatSync(path).isDirectory()
    && !inside(realpathSync(repository), directory), 'Output must be an existing private directory outside the repository');
  // Detect nested repos and gitfile-backed worktrees without relying on an
  // inherited GIT_DIR or printing external paths.
  for (let ancestor = directory;;) {
    requireCondition(!existsSync(join(ancestor, '.git')), 'The private output cannot be in a Git worktree');
    const parent = resolve(ancestor, '..');
    if (parent === ancestor) break;
    ancestor = parent;
  }
  if (process.platform === 'win32') assertWindowsAcl(directory);
  else {
    const stat = lstatSync(directory);
    requireCondition(stat.uid === process.geteuid() && (stat.mode & 0o077) === 0, 'Private output requires owner-only directory permissions');
  }
  return directory;
}

function writePrivate(path, value) {
  const fd = openSync(path, 'wx', 0o600);
  try {
    writeFileSync(fd, canonical(value));
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

async function impersonate(serviceAccount) {
  // The resulting access token is minted for the sealed service account,
  // even when a different, existing ADC principal is authorized to impersonate it.
  const { GoogleAuth, Impersonated } = await import('google-auth-library');
  const sourceClient = await new GoogleAuth({ scopes: ['https://www.googleapis.com/auth/cloud-platform'] }).getClient();
  const auth = new Impersonated({ sourceClient, targetPrincipal: serviceAccount, lifetime: 1800,
    targetScopes: ['https://www.googleapis.com/auth/datastore'] });
  const { token } = await auth.getAccessToken();
  requireCondition(typeof token === 'string', 'Read-only impersonation did not return an access token');
  return token;
}

async function beforeTimeout(action, timeoutMs) {
  let timer;
  try {
    return await Promise.race([action, new Promise((resolve, reject) => {
      timer = setTimeout(() => reject(new PublisherError('budget', 'Credential request timed out')), timeoutMs);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

export async function executeCloudDiscovery(envelope, approvedSha) {
  requireCondition(!process.env.FIRESTORE_EMULATOR_HOST, 'Unset the Firestore Emulator target for approved cloud discovery');
  const implementation = v1Implementation(repo, { discovery: true });
  validateCloudApproval(envelope, approvedSha, { implementation });
  const directory = checkPrivateDirectory(envelope.privateDirectory);
  const basename = join(directory, 'discovery-' + approvedSha);
  const started = performance.now();
  // The permanent attempt file precedes authentication and all RPCs. An
  // ambiguous request or process crash cannot become an automatic rerun.
  writePrivate(basename + '.attempt.json', { approvedSha, startedAt: new Date().toISOString(), target, principal: envelope.principal.serviceAccount });
  try {
    const bearer = await beforeTimeout(impersonate(envelope.principal.serviceAccount), 60000);
    validateCloudApproval(envelope, approvedSha, { implementation });
    const port = firestoreReadTransport({ target, origin: 'https://firestore.googleapis.com', bearer, maxResponseBytes: cloudPricing.maxResponseBytes });
    const result = await collectCorpusReadOnly(envelope.plan, envelope.planSha256, port, { started });
    const packet = { approvedSha, implementation, ...result };
    requireCondition(Buffer.byteLength(canonical(packet)) <= discoveryLimits.maxPrivateBytes, 'Private capture exceeds the approved storage cap', 'budget');
    writePrivate(basename + '.private.json', packet);
    requireCondition(performance.now() - started <= discoveryLimits.maxMilliseconds, 'Private capture exceeded the approved time limit', 'budget');
    const receipt = { ...result.report, status: 'complete-discovery', verification: result.report.status,
      approvedSha, planSha256: envelope.planSha256, privateArtifactSha256: digest(packet) };
    writePrivate(basename + '.complete.json', receipt);
    return receipt;
  } catch (error) {
    const code = error instanceof PublisherError ? error.code : 'discovery-stopped';
    const failure = { status: 'incomplete', approvedSha, code, ...(error.evidence && { evidence: error.evidence }) };
    writePrivate(basename + '.incomplete.json', failure);
    return failure;
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    'approval-file': { type: 'string', multiple: true }, 'approved-sha': { type: 'string', multiple: true },
  } });
  requireCondition(values['approval-file']?.length === 1 && values['approved-sha']?.length === 1, 'Expected one approval file and one approved SHA');
  const file = values['approval-file'][0];
  const stat = lstatSync(file);
  requireCondition(stat.isFile() && stat.size <= 64 * 1024, 'Approval file is invalid or too large');
  const result = await executeCloudDiscovery(parseCanonical(readFileSync(file)), values['approved-sha'][0]);
  console.log(JSON.stringify(result));
  if (result.status !== 'complete-discovery') process.exitCode = 1;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(JSON.stringify({ status: 'refused', code: error instanceof PublisherError ? error.code : 'discovery-refused' }));
    process.exitCode = 1;
  });
}
