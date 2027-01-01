import { readFileSync } from 'node:fs';
import { Firestore, Timestamp } from '@google-cloud/firestore';
import { Compute, GoogleAuth, Impersonated, UserRefreshClient } from 'google-auth-library';
import { OFFICE_CONTENT_FIELDS } from '../../../src/constants/officeFields.js';
import { collectionDigest, documentHash, storedDocument } from '../lib/app-content.mjs';
import { packProjection, releaseFields } from '../release-builder/builder.mjs';
import { budget, COLLECTIONS, objectPath, PROFILES, releasePath, V1_HOSTING_PREFIX } from '../release-builder/format.mjs';
import { parentOf, readPointer } from '../release-builder/verify.mjs';
import * as canonicalApi from './canonical.mjs';
import { normalizeCapturedSource } from './corpus-local.mjs';
import { isCorpusTarget } from './corpus-read-plan.mjs';
import { cancelReservation, firestorePublicationTransport, legacyChanges, proofPath, undoFirstWrite } from './emulator-publication.mjs';
import { BASE_DIVERGED, CONTROL_PATHS, readTransactionalSource, sourceValue } from './emulator-snapshot.mjs';
import { validateCapturedProjection } from '../release-builder/projection.mjs';
import { preparePlan, validateApproval } from './plan.mjs';
import { BASE_PARTS } from './source-base.mjs';
import { withLegacyManifest } from './profile.mjs';
import { readReleaseBarrier } from './release-barrier.mjs';
import { prepareRollback, publishWithTransport, verifyAgainstSnapshot } from './publisher.mjs';
import { readSnapshot } from './local-store.mjs';
import { documentPolicy, readV1Cdn, V1, verifyV1Files, writeV1Cdn } from './v1-profile.mjs';

import { buildPublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';
import { captureBatch, prayerOperations, projectBatch } from './prayer-batch.mjs';
import { captureEditorial, editorialOperations, projectEditorial } from './editorial-batch.mjs';
import { reconciliation510 } from './reconcile-510.mjs';

const { canonical, digest, exactKeys, isSha, PublisherError, requireCondition, same } = canonicalApi;
export const LIVE_PROFILE = 'v1-trusted-firestore';
export const LIVE_HEAD = 'contentReleaseControl/head';
const configs = new WeakMap();
const MiB = 1024 ** 2;
const prefix = V1_HOSTING_PREFIX;
const pointerPath = prefix + 'current.json';
const firestoreLimits = Object.freeze({ documents: 6500, pageSize: 400, bytes: 128 * MiB, deadlineMs: 120_000 });
export const LIVE_LIMITS = Object.freeze({
  ...V1.limits, documents: firestoreLimits.documents, operations: 4, snapshotBytes: 240 * MiB, planBytes: 160 * MiB,
  artifactBytes: 96 * MiB, files: 1024, releases: Number.MAX_SAFE_INTEGER, millisecondsPerRun: 20 * 60_000,
  readUnits: 550_000, sdkReadAttempts: 5, writes: 220 + 2 * BASE_PARTS, transactionBytes: 8 * MiB,
});
const legacyGuard = 'v1-trusted-guards';
const fieldCollections = new Set(['days', 'liturgicalProperTexts', 'liturgicalTemplates', 'invitatoriums']);
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');

export function authorizeFirestore(envelope, approvedSha, { phase, target, principal, planSha, implementation, now = Date.now() }) {
  requireCondition(isSha(approvedSha) && digest(envelope) === approvedSha
    && exactKeys(envelope, ['phase', 'target', 'principal', 'planSha', 'implementation', 'limits', 'expiresAt'])
    && envelope.phase === phase && same(envelope.target, target) && envelope.principal === principal
    && isSha(planSha) && envelope.planSha === planSha && isSha(implementation) && envelope.implementation === implementation
    && same(envelope.limits, LIVE_LIMITS) && now < Date.parse(envelope.expiresAt), 'Wrong Firestore target, approval, identity or budget');
}

export function publisherFirestore({ target, principal, credential }) {
  requireCondition(isCorpusTarget(target) && !process.env.FIRESTORE_EMULATOR_HOST
    && credential?.type === 'service_account' && credential.project_id === target.projectId
    && credential.client_email === principal && typeof credential.private_key === 'string',
  'Expected the reviewed project and a matching explicit service account credential');
  return boundFirestore(target, principal, { credentials: { client_email: principal, private_key: credential.private_key } });
}

export function federatedFirestore(target, principal, filename) {
  requireCondition(isCorpusTarget(target) && target.projectId === 'ibreviaryby' && target.databaseId === '(default)'
    && !process.env.FIRESTORE_EMULATOR_HOST && filename && filename === process.env.GOOGLE_APPLICATION_CREDENTIALS
    && /^prod-(reader|publisher)@ibreviaryby\.iam\.gserviceaccount\.com$/u.test(principal),
  'Expected the production federated Firestore target');
  return boundFirestore(target, principal, { keyFilename: filename });
}

const DEV_PUBLISHER = 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';

export const PRODUCTION_WORKER = 'mybrev-publisher@ibreviaryby.iam.gserviceaccount.com';
export const PRODUCTION_STATE = 'ibreviaryby-editorial-state';
export async function productionRuntime(target, principal, scope, request = fetch) {
  requireCondition(isCorpusTarget(target) && target.projectId === 'ibreviaryby' && target.databaseId === '(default)'
    && !process.env.FIRESTORE_EMULATOR_HOST && !process.env.GOOGLE_APPLICATION_CREDENTIALS
    && process.env.CLOUD_RUN_JOB === 'mybrev-publisher' && process.env.CLOUD_RUN_EXECUTION
    && process.env.PUBLISHER_CLOUD === 'ibreviaryby' && process.env.PUBLISHER_STATE_BUCKET === PRODUCTION_STATE
    && principal === PRODUCTION_WORKER, 'Expected the production Publisher job');
  const response = await request('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email',
    { headers: { 'Metadata-Flavor': 'Google' }, redirect: 'error', signal: globalThis.AbortSignal.timeout(10_000) });
  requireCondition(response.ok && (await response.text()).trim() === principal, 'Unexpected production runtime account');
  return new Compute({ scopes: ['https://www.googleapis.com/auth/' + scope] });
}

export async function productionFirestore(target, principal) {
  const authClient = await productionRuntime(target, principal, 'datastore');
  return boundFirestore(target, principal, { authClient, preferRest: true });
}
const DEV_POOL = '//iam.googleapis.com/projects/1014733316034/locations/global/workloadIdentityPools/';

// GitHub Actions: a short-lived federated token of dev-publisher, never a key.
export function devFederation(target, principal, scope, filename = process.env.GOOGLE_APPLICATION_CREDENTIALS) {
  const config = typeof filename === 'string' ? JSON.parse(readFileSync(filename, 'utf8')) : null;
  requireCondition(isCorpusTarget(target) && target.projectId === 'malitounik-dev' && target.databaseId === '(default)'
    && !process.env.FIRESTORE_EMULATOR_HOST && principal === DEV_PUBLISHER && config?.type === 'external_account'
    && config.audience?.startsWith(DEV_POOL) && !config.private_key
    && config.service_account_impersonation_url === 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/'
      + DEV_PUBLISHER + ':generateAccessToken', 'Expected the federated DEV Publisher');
  return new GoogleAuth({ keyFilename: filename, scopes: ['https://www.googleapis.com/auth/' + scope] }).getClient();
}

// The Cloud Run job runs as dev-publisher itself; the platform confirms who it is. It is asked once per
// process: a phase computes for minutes, and a connection left open meanwhile is dead afterwards.
const confirmed = new WeakSet();
export async function devRuntime(target, principal, scope, request = fetch) {
  requireCondition(isCorpusTarget(target) && target.projectId === 'malitounik-dev' && target.databaseId === '(default)'
    && !process.env.FIRESTORE_EMULATOR_HOST && !process.env.GOOGLE_APPLICATION_CREDENTIALS && principal === DEV_PUBLISHER,
  'Expected the DEV Publisher job');
  if (!confirmed.has(request)) {
    const answer = await request('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/email',
      { headers: { 'Metadata-Flavor': 'Google' }, signal: globalThis.AbortSignal.timeout(10_000) });
    requireCondition(answer.ok && (await answer.text()).trim() === DEV_PUBLISHER, 'The job runs under another account');
    confirmed.add(request);
  }
  return new Compute({ scopes: ['https://www.googleapis.com/auth/' + scope] });
}

/** The identity of dev-publisher in either cloud runner. */
export const devCloudClient = (target, principal, scope) => (process.env.CLOUD_RUN_JOB ? devRuntime : devFederation)(target, principal, scope);

// DEV issues no service account keys. The operator's own ADC login impersonates
// a DEV service account and every token is short-lived. Production is refused.
export async function devImpersonation(target, principal, scope, loadSource = () => new GoogleAuth({
  scopes: ['https://www.googleapis.com/auth/cloud-platform'],
}).getClient()) {
  if (process.env.PUBLISHER_CLOUD === 'malitounik-dev') return devCloudClient(target, principal, scope);
  requireCondition(isCorpusTarget(target) && target.projectId === 'malitounik-dev' && target.databaseId === '(default)'
    && !process.env.FIRESTORE_EMULATOR_HOST && !process.env.GOOGLE_APPLICATION_CREDENTIALS
    && /^[a-z][a-z0-9-]{4,28}[a-z0-9]@malitounik-dev\.iam\.gserviceaccount\.com$/u.test(principal),
  'Expected the DEV target, a DEV service account and no credential file');
  const sourceClient = await loadSource();
  requireCondition(sourceClient instanceof UserRefreshClient, 'DEV impersonation requires an operator ADC login');
  sourceClient.quotaProjectId = target.projectId;
  return new Impersonated({ sourceClient, targetPrincipal: principal, delegates: [], lifetime: 3600,
    targetScopes: ['https://www.googleapis.com/auth/' + scope] });
}

export async function devFirestore(target, principal, loadSource) {
  const authClient = await devImpersonation(target, principal, 'datastore', loadSource);
  // Operator connections are often proxied, where gRPC streaming is several
  // times slower than REST. Deadlines and budgets stay the same.
  return boundFirestore(target, principal, { authClient, preferRest: true });
}

function boundFirestore(target, principal, options) {
  const db = new Firestore({ ...target, ...options,
    useBigInt: true, maxIdleChannels: 0, clientConfig: { interfaces: { 'google.firestore.v1.Firestore': {
      retry_codes: { never: [] },
      methods: Object.fromEntries(['BeginTransaction', 'BatchGetDocuments', 'RunQuery', 'Commit', 'Rollback']
        .map(method => [method, { timeout_millis: 30_000, retry_codes_name: 'never', retry_params_name: 'default' }])),
    } } } });
  configs.set(db, Object.freeze({ target: { ...target }, principal }));
  return db;
}

export function accounting(now = Date.now) {
  const started = now();
  let readUnits = 0;
  let writes = 0;
  return (reads, changes = 0, payload) => {
    // The pinned SDK can reconnect a streaming read up to five times even
    // when the transaction callback and GAPIC commit have no retries.
    readUnits += reads * LIVE_LIMITS.sdkReadAttempts;
    writes += changes;
    requireCondition(readUnits <= LIVE_LIMITS.readUnits && writes <= LIVE_LIMITS.writes
      && now() - started <= LIVE_LIMITS.millisecondsPerRun
      && (payload === undefined || Buffer.byteLength(canonical(payload)) <= LIVE_LIMITS.transactionBytes),
    'Firestore publication budget exhausted', 'budget');
  };
}

function assertBoundClient(db, binding) {
  const live = configs.get(db);
  requireCondition(binding && isCorpusTarget(binding.target) && db.projectId === binding.target.projectId
    && db.databaseId === binding.target.databaseId && (live ? same(live, binding)
      : /^127\.0\.0\.1:[0-9]+$/u.test(process.env.FIRESTORE_EMULATOR_HOST ?? '') && db.projectId.startsWith('demo-c12b-')),
  'Firestore client does not match the reviewed target and principal');
}

// `batchInput` is an import batch ({ uid, edits }) or an admin publication ({ release }).
// `full` scans every collection even when the last verified copy is trusted.
export async function readLiveSource(db, binding = configs.get(db), spend = accounting(), batchInput, points, { full = false } = {}) {
  assertBoundClient(db, binding);
  const readSource = base => readTransactionalSource(db, { target: binding.target, headPath: LIVE_HEAD, limits: firestoreLimits, spend, points, base,
    readCatalog: batchInput && ((tx, source) => batchInput.release ? captureEditorial(db, tx, batchInput, sourceValue, spend, source)
      : captureBatch(db, tx, batchInput, sourceValue, spend)) });
  let result;
  try { result = await readSource(!points && !full); } catch (error) {
    if (error?.code !== BASE_DIVERGED) throw error;
    result = await readSource(false);
  }
  const current = result.baseline.controls['contentManifest/current'].data;
  const legacyDrift = {};
  for (const [collection, spec] of Object.entries(current.collections)) {
    const index = result.baseline.controls['contentManifest/' + collection]?.data;
    requireCondition(index?.hashes && index?.sizes && index.version === spec.version
      && Object.keys(index.hashes).length === spec.count && exactKeys(index.sizes, Object.keys(index.hashes))
      && index.digest === spec.digest && collectionDigest(index.hashes) === index.digest,
    'Legacy manifest index and current disagree');
    if (!points && COLLECTIONS.includes(collection)) {
      legacyDrift[collection] = Object.entries(index.hashes).filter(([id, hash]) => {
        const row = result.baseline.documents[collection + '/' + id];
        return !row || documentHash(storedDocument(id, row.data)) !== hash;
      }).length;
    }
  }
  return { ...result, legacyDrift, principal: binding.principal };
}

/** Runs one named check. The innermost failed name stays on the error for the diagnostics. */
function named(stage, run) {
  try { return run(); } catch (error) {
    if (error instanceof Error) error.stage ??= stage;
    throw error;
  }
}

/**
 * The same rules check the published content first and the content with the edits second. They throw plain errors
 * on purpose, so only here is it known whose content is wrong: a refused edit returns to the editor, while a wrong
 * published source stays an operator's problem. A slow machine or a defect of the code is never the editor's mistake.
 */
function checked(content, run) {
  try { return named(content, run); } catch (error) {
    if (/time budget/u.test(error.message) || !(error instanceof PublisherError || (error.constructor === Error && error.code === undefined))) throw error;
    const code = content === 'published' ? 'source-content' : error.code ?? 'validation';
    const refused = new PublisherError(code, error.message);
    // Collection and field only: neither an ID nor a value leaves the check.
    const at = /\bat ([A-Za-z]+)\/[^/\s]+\/([A-Za-z_][A-Za-z0-9_]*)/u.exec(error.message);
    throw Object.assign(refused, { stage: `${content}-${error.stage}`, ...(at && { at: at[1] + '.' + at[2] }) });
  }
}

// Verification rebuilds catalogs in ID order. A prayer batch appends its new
// documents, so restore the order Firestore itself returns.
const inPathOrder = documents => Object.entries(documents).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

function trustedArtifacts(legacy, release) {
  release = releaseFields(release);
  const records = Object.fromEntries(COLLECTIONS.map(collection => [collection, new Map()]));
  const spend = budget(180_000);
  for (const [path, { data }] of inPathOrder(legacy.documents)) {
    const [collection, id] = path.split('/');
    records[collection].set(id, normalizeCapturedSource(collection, id, data));
    spend();
  }
  const { POLICY_VERSION, checkContent, checkDocument } = documentPolicy;
  const check = (input, profile, options) => {
    spend();
    const result = checkContent(input, { ...options, profile, stage: 'publish', policyVersion: POLICY_VERSION });
    requireCondition(result?.ok && result.policyVersion === POLICY_VERSION, 'The C2 policy rejected public content');
    return result.checkedHtml;
  };
  const { records: projected, alias } = validateCapturedProjection(records, legacy.guards.exclusions,
    release, check, spend, checkDocument, named);
  const bundle = packProjection(projected, release, PROFILES.A, canonicalApi, spend);
  const files = {
    [pointerPath]: bundle.pointer, [prefix + bundle.manifestPath]: bundle.manifest,
    [prefix + 'public-prayers-v1.json']: canonical(alias) + '\n',
    ...Object.fromEntries(Object.entries(bundle.objects).map(([path, text]) => [prefix + path, text])),
  };
  const { artifacts } = verifyV1Files(files, release.parent, LIVE_LIMITS.files);
  return { cdn: { release, files }, artifacts, bytes: Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0) };
}

function legacyOf(read, profile) {
  const { baseline, readTime, barrier } = read;
  const revision = Math.max(1, barrier.revision);
  return withLegacyManifest({
    revision,
    source: { profile: LIVE_PROFILE, readTime: new Timestamp(readTime.seconds, readTime.nanoseconds).toDate().toISOString() },
    documents: Object.fromEntries(Object.entries(baseline.documents).map(([path, row]) => [path, { revision, data: row.data }])),
    guards: {
      version: legacyGuard, accessRevision: baseline.controls[CONTROL_PATHS.access].data.version,
      tagRevision: baseline.controls[CONTROL_PATHS.publicTags].data.revision,
      exclusions: Object.fromEntries(Object.entries(baseline.guards).map(([name, rows]) =>
        [name, rows.map(([id, { data }]) => ({ ...data, id }))])),
    },
  }, profile);
}

export function hostingCdn(observation, siteFiles, read) {
  const paths = Object.keys(siteFiles).sort();
  requireCondition(same(paths, observation.inventory.map(({ path }) => path)), 'Hosting baseline inventory is incomplete');
  const firestoreHead = read.baseline.controls[LIVE_HEAD]?.data ?? null;
  if (!Object.hasOwn(siteFiles, pointerPath)) {
    conflict(firestoreHead === null && !paths.some(path => path.startsWith(prefix) || path === prefix.slice(0, -1)),
      'Hosting is not a proven legacy-only baseline');
    return { release: null, files: {} };
  }
  const pointer = readPointer(siteFiles[pointerPath], canonicalApi.parseCanonical);
  const manifestPath = prefix + releasePath(pointer.releaseSeq, pointer.manifest.sha256);
  const manifest = canonicalApi.parseCanonical(siteFiles[manifestPath]);
  const release = { releaseSeq: manifest.releaseSeq, parent: manifest.parent, publishedAt: manifest.publishedAt,
    catalogTagRevision: manifest.catalogTagRevision,
    ...(manifest.restoresReleaseSeq && { restoresReleaseSeq: manifest.restoresReleaseSeq }) };
  const objects = [...Object.values(manifest.collections).flatMap(({ objects }) => objects), manifest.lookup];
  const files = Object.fromEntries([pointerPath, manifestPath, prefix + 'public-prayers-v1.json',
    ...objects.map(({ sha256 }) => prefix + objectPath(sha256))].map(path => {
    requireCondition(Buffer.isBuffer(siteFiles[path]), 'Missing object from observed Hosting generation');
    const text = siteFiles[path].toString('utf8');
    requireCondition(Buffer.from(text).equals(siteFiles[path]), 'Invalid UTF-8 in the Hosting generation');
    return [path, text];
  }));
  const { verified } = verifyV1Files(files, release.parent, LIVE_LIMITS.files);
  conflict(same(parentOf(verified), firestoreHead), 'Hosting and Firestore published heads disagree');
  return { release, files };
}

export function liveProfile(read, cdn, fields, hostingBaseline) {
  requireCondition(Array.isArray(fields) && fields.length <= LIVE_LIMITS.operations
    && hostingBaseline && isSha(hostingBaseline.sha), 'A bounded task and exact Hosting baseline are required');
  for (const { path, field } of fields) {
    requireCondition(fieldCollections.has(path.split('/')[0]) && OFFICE_CONTENT_FIELDS.includes(field)
      && typeof read.baseline.documents[path]?.data[field] === 'string', 'Only existing scoped Office text fields are eligible for SAFE CONTENT PATCH');
  }
  if (read.batch) requireCondition(cdn.release && !fields.length, 'Batches require a V1 parent and exclusive scope');
  const profile = {
    ...V1, name: LIVE_PROFILE, schemaVersion: 4, storeVersion: 4, guardVersion: legacyGuard,
    bootstrapRelease: true, limits: LIVE_LIMITS,
    seal: Object.freeze({ ...V1.seal, storeVersion: 4, sourceProfile: LIVE_PROFILE, firestore: read, hostingBaseline }),
    fields: Object.freeze(Object.fromEntries(fields.map(({ path, field }) => [path, field]))),
    isStateId: (id) => typeof id === 'string' && /^live-[a-z0-9][a-z0-9-]{0,40}$/u.test(id),
    validateValue(_path, value) {
      requireCondition(typeof value === 'string' && value.isWellFormed() && Buffer.byteLength(value) <= 128 * 1024,
        'Live Office text patch exceeds approved bounds');
    },
    bootstrap(stateId) {
      return { stateId, legacy: legacyOf(read, profile), cdn, lastReservedSeq: cdn.release?.releaseSeq ?? 0 };
    },
    validateSource(legacy, previous) {
      if (previous.release === null) {
        requireCondition(exactKeys(previous.files, []) && !read.baseline.controls[LIVE_HEAD], 'Invalid initial V1 baseline');
        return {};
      }
      const { artifacts } = verifyV1Files(previous.files, previous.release.parent, LIVE_LIMITS.files);
      const expected = checked('published', () => trustedArtifacts(legacy, previous.release));
      const reconciliation = reconciliation510(read);
      if (reconciliation) {
        conflict(digest(artifacts) === reconciliation.published && digest(expected.artifacts) === reconciliation.current,
          'Unexpected production reconciliation delta');
      } else conflict(same(artifacts, expected.artifacts), 'Current Firestore projects differently from the published generation');
      return artifacts;
    },
    compare: undefined,
    ...(read.batch && {
      ...(read.batch.input.release ? {
        planBatch: (edits, compensation) => editorialOperations(read.batch, edits, compensation, read.baseline.documents),
        projectBatch: projectEditorial,
      } : {
        planBatch: (edits, compensation) => prayerOperations(read.batch, edits, compensation),
        projectBatch,
      }),
      verifyCompensation(artifacts, compensation) {
        // The restored projection must be byte-identical. Tag revisions remain monotonic.
        if (compensation) conflict(same(artifacts.objects, compensation.objects), 'Prayer rollback projection differs');
      },
    }),
    release({ compatibilityParent, lastReservedSeq, legacy, compensation }) {
      return { releaseSeq: lastReservedSeq + 1, parent: compatibilityParent,
        publishedAt: new Date(Date.parse(legacy.source.readTime) + (lastReservedSeq + 1) * 1000).toISOString(),
        catalogTagRevision: legacy.guards.tagRevision,
        ...(compensation && !read.batch && { restoresReleaseSeq: compensation.restoresReleaseSeq }),
      };
    },
    build(legacy, release) {
      const generation = checked('edited', () => trustedArtifacts(legacy, release));
      if (!read.batch?.catalog) return generation;
      const rows = name => inPathOrder(legacy.documents).filter(([path]) => path.startsWith(name + '/'))
        .map(([, row]) => row.data);
      const guards = legacy.guards.exclusions;
      const data = buildPublicPrayerCatalog({
        prayers: rows('prayers'), categories: rows('prayerCategories'),
        protectedPrayers: [...guards.priestProtectedPrayers, ...guards.protectedPrayers],
        protectedCategories: [...guards.priestProtectedCategories, ...guards.protectedCategories],
        tagRevision: release.catalogTagRevision,
      }, release.publishedAt);
      // The root alias is independently approved through legacy-refresh.
      generation.legacyAlias = { data, sha: digest(data) };
      generation.bytes += Buffer.byteLength(canonical(data));
      return generation;
    },
    writeCdn: (tx, generation) => writeV1Cdn(tx, generation, LIVE_LIMITS.files),
    readCdn: (tx) => readV1Cdn(tx, LIVE_LIMITS.files),
    readback: (generation) => verifyV1Files(generation.files, generation.release.parent, LIVE_LIMITS.files).artifacts,
    compensation(tx, historical) {
      const { artifacts } = verifyV1Files(historical.files, historical.release.parent, LIVE_LIMITS.files);
      for (const [path, value] of Object.entries(historical.files).filter(([path]) => /\/(objects|releases)\//u.test(path))) {
        conflict(tx.get('immutable/' + path) === value, 'Compensation lost durable historical bytes');
      }
      return { contentVersion: artifacts.contentVersion, objects: artifacts.objects };
    },
  };
  return Object.freeze(profile);
}

export function planLiveRelease(store, task, implementation, previousSha) {
  const snapshot = store.read(tx => readSnapshot(tx, store.stateId, store.profile));
  const expected = store.profile.bootstrap(store.stateId);
  const contents = ({ documents, guards }) => ({
    documents: Object.fromEntries(Object.entries(documents).map(([path, row]) => [path, row.data])), guards,
  });
  conflict(same(snapshot.cdn, expected.cdn) && same(contents(snapshot.legacy), contents(expected.legacy)),
    'Local journal generation differs from the observed Firestore and Hosting baseline');
  conflict(store.profile.seal.firestore.barrier.owner === null, 'Firestore already has a reserved release');
  const result = previousSha ? prepareRollback(store, previousSha, implementation)
    : preparePlan(snapshot, task, implementation, undefined, null, store.profile);
  if (result.plan) legacyChanges(result.plan);
  return result;
}

export function rebuildLiveRelease(store, plan, planSha, implementation) {
  const snapshot = store.read(tx => readSnapshot(tx, store.stateId, store.profile));
  const previous = store.read(tx => tx.get('journal/' + planSha));
  if (previous) return verifyAgainstSnapshot(previous.baseline, plan, planSha, implementation, undefined, undefined,
    previous.compensation, store.profile);
  if (plan.compensates === null) return verifyAgainstSnapshot(snapshot, plan, planSha, implementation, undefined, undefined, null, store.profile);
  const rebuilt = prepareRollback(store, plan.compensates, implementation);
  requireCondition(rebuilt.approvedSha === planSha, 'Compensation differs from the approved historical operation');
  return rebuilt.candidate;
}

function readWindow(db, spend) {
  return db.runTransaction(async (tx) => {
    spend(2);
    const { barrier } = await readReleaseBarrier(tx, db);
    const head = await tx.get(db.doc(LIVE_HEAD));
    return { owner: barrier.owner, head: head.exists ? sourceValue(head.data()) : null };
  }, { readOnly: true });
}

/**
 * After its first write a release that cannot be resumed is returned to the sealed preimage. The plan may come
 * from an earlier Publisher: nothing is computed from it, only its own preimages are put back.
 */
export async function undoLivePublication(db, { plan, approvedSha }, {
  reserveApproval, reserveSha, undoApproval, undoSha, implementation, assertNotActivated, binding = configs.get(db), now = Date.now(),
}) {
  assertBoundClient(db, binding);
  const source = plan.firestore;
  conflict(binding && digest(plan) === approvedSha && same(binding.target, source?.target) && binding.principal === source?.principal
    && source.method === 'firestore-read-only-transaction' && digest(source.baseline) === source.baselineSha, 'Invalid or wrong-target Firestore seal');
  authorizeFirestore(reserveApproval, reserveSha, { ...binding, planSha: approvedSha, implementation: plan.implementation, phase: 'reserve', now: 0 });
  authorizeFirestore(undoApproval, undoSha, { ...binding, planSha: approvedSha, implementation, phase: 'undo', now });
  requireCondition(typeof assertNotActivated === 'function', 'An independent Hosting check is required');
  await assertNotActivated();
  return undoFirstWrite(db, plan, approvedSha, { headPath: LIVE_HEAD, reserveSha, undoSha, spend: accounting() });
}

export function createLivePublication(db, store, plan, approvedSha, {
  implementation, checkPreparedHosting, verifyHosting, assertNotActivated, binding = configs.get(db), clock = Date.now,
}) {
  assertBoundClient(db, binding);
  const source = plan.firestore;
  conflict(binding && same(binding.target, source?.target) && binding.principal === source?.principal
    && source.method === 'firestore-read-only-transaction' && digest(source.baseline) === source.baselineSha
    && same(source, store.profile.seal.firestore), 'Invalid or wrong-target Firestore seal');
  validateApproval(plan, approvedSha, store.stateId, implementation, store.profile);
  requireCondition(typeof checkPreparedHosting === 'function' && typeof verifyHosting === 'function',
    'A sealed Hosting candidate and independent readback are required');
  const context = { ...binding, planSha: approvedSha, implementation };
  const authorize = (envelope, sha, phase, now = clock()) => authorizeFirestore(envelope, sha, { ...context, phase, now });
  // The approval that reserved the window, checked as identity only.
  const identify = (envelope, sha) => authorize(envelope, sha, 'reserve', 0);
  const expired = envelope => clock() >= Date.parse(envelope.expiresAt);
  const expected = legacyChanges(plan);
  const port = (reserveSha, canReserve, spend) => {
    return firestorePublicationTransport(db, plan, approvedSha, expected, { headPath: LIVE_HEAD, spend,
      reserveSha, canReserve, readSource: points => readLiveSource(db, binding, reads => spend(reads, 0), undefined, points, { full: true }),
      keepBase: true,
      checkPreparedHosting, verifyHosting });
  };
  return Object.freeze({
    async reserve(approval, sha) {
      authorize(approval, sha, 'reserve');
      conflict(!store.read(tx => tx.get('journal/' + approvedSha)), 'Release already started locally');
      await verifyAgainstSnapshotForReserve(store, plan, approvedSha, implementation);
      await checkPreparedHosting();
      await port(sha, true, accounting())('reserve', 0);
    },
    async apply({ reserveApproval, reserveSha, applyApproval, applySha, resume = false, persist, beforeCommit }) {
      const phase = resume ? 'resume' : 'apply';
      identify(reserveApproval, reserveSha);
      authorize(applyApproval, applySha, phase);
      // An expired reservation cannot start anything. Once its first write is proven, stopping halfway is
      // worse than finishing: the same release continues under a fresh resume approval.
      if (expired(reserveApproval)) {
        conflict(resume && (await db.doc(proofPath(approvedSha, 'op-0')).get()).exists,
          'The reservation approval expired before the first write. Cancel the reservation and plan again');
      }
      const localJournal = store.read(tx => tx.get('journal/' + approvedSha));
      conflict(resume ? Boolean(localJournal) : !localJournal, 'An existing live release requires an independently approved resume');
      const spend = accounting();
      // Ownership needs two documents. The frozen baseline is compared as a whole once, before the first effect.
      const { owner, head } = await readWindow(db, spend);
      conflict(same(owner, { approvedSha, releaseSeq: plan.release.releaseSeq })
        || (resume && owner === null
          && same(head, { releaseSeq: plan.release.releaseSeq, sha256: plan.artifacts.manifest.sha256 })),
        'Live apply requires a reserved Firestore window for the exact release');
      const effect = port(reserveSha, false, spend);
      return publishWithTransport(store, plan, approvedSha, {
        apply: true, resume, implementation,
        beforeCommit: async (step, epoch) => {
          // The journal of this step must survive the runner before the step has an effect.
          await persist?.();
          authorize(applyApproval, applySha, phase);
          await effect(step, epoch);
          await beforeCommit?.(step, epoch);
        },
      });
    },
    /** Open the window again after an expired reservation that wrote nothing. */
    async cancel({ reserveApproval, reserveSha, cancelApproval, cancelSha }) {
      identify(reserveApproval, reserveSha);
      authorize(cancelApproval, cancelSha, 'cancel');
      conflict(expired(reserveApproval), 'The reservation is still valid. Finish it or wait until it expires');
      requireCondition(typeof assertNotActivated === 'function', 'An independent Hosting check is required');
      await assertNotActivated();
      return cancelReservation(db, plan, approvedSha, { headPath: LIVE_HEAD, reserveSha, cancelSha, spend: accounting() });
    },
  });
}

async function verifyAgainstSnapshotForReserve(store, plan, sha, implementation) {
  if (plan.compensates !== null) {
    conflict(prepareRollback(store, plan.compensates, implementation).approvedSha === sha, 'Compensation plan is stale');
    return;
  }
  const snapshot = store.read(tx => readSnapshot(tx, store.stateId, store.profile));
  verifyAgainstSnapshot(snapshot, plan, sha, implementation, undefined, undefined, null, store.profile);
}
