import { gzipSync } from 'node:zlib';
import { TextDecoder } from 'node:util';
import { PLANS_ROOT, verifyDeployPreserves } from '../../backup-recovery/hosting-retention.mjs';
import { validatePublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';
import { LEGACY_HOSTING_ALIAS, V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../release-builder/format.mjs';
import { canonical, digest, exactKeys, isSha, PublisherError, requireCondition, same, sha256 } from './canonical.mjs';
import { hostingDescriptors, inParallel, planHostingVersion, prepareHostingVersion, readBackHostingVersion, validHostingPath } from './hosting-version.mjs';

const api = 'https://firebasehosting.googleapis.com/v1beta1/';
const maxCalls = 85_000;
const maxBytes = 2 * 1024 ** 3;
const maxPages = 250;
const maxFiles = 40_000;
const maxFile = 32 * 1024 ** 2;
const maxRun = 20 * 60_000;
const maxResponse = 16 * 1024 ** 2;
const readAttempts = 3;
const resourceId = /^[a-zA-Z0-9_-]{1,128}$/u;
const hostname = /^[a-z0-9-]+\.web\.app$/u;
const apiCodes = new Set(['PERMISSION_DENIED', 'UNAUTHENTICATED', 'NOT_FOUND', 'INVALID_ARGUMENT', 'FAILED_PRECONDITION',
  'ALREADY_EXISTS', 'RESOURCE_EXHAUSTED', 'ABORTED', 'INTERNAL', 'UNAVAILABLE', 'DEADLINE_EXCEEDED']);
export class HostingError extends PublisherError {
  constructor(message, reason, code = 'reconciliation-required') {
    super(code, message);
    this.reason = reason;
  }
}
const fail = (ok, message, reason) => {
  if (!ok) throw new HostingError(message, reason);
};
const pause = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); });
// The server or the network failed, not the release: the answer is unknown, not different.
const transient = (status) => status === 429 || status >= 500;
const activationMessage = 'publisher activation ';
const staticPath = (path) => '/' + path.split('/').map(encodeURIComponent).join('/');
const fileMap = (entries) => Object.fromEntries(entries.map(({ path, hash }) => [staticPath(path), hash]));
const v1HeaderGlob = '/content-release/v1/**';
const v1HeaderRegexPrefix = '^/content-release/v1/';
const immutablePath = /^content-release\/v1\/(?:releases\/[1-9]\d*-[0-9a-f]{64}|objects\/[0-9a-f]{64})\.json$/u;

function withV1Headers(config, paths) {
  const headers = (config.headers ?? []).filter(({ glob, regex }) =>
    !glob?.startsWith('/content-release/v1/') && !regex?.startsWith(v1HeaderRegexPrefix));
  headers.push({ glob: v1HeaderGlob, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
  const jsonHeaders = { 'Content-Type': 'application/json; charset=utf-8', 'X-Content-Type-Options': 'nosniff' };
  headers.push({
    regex: v1HeaderRegexPrefix + '(current|public-prayers-v1)[.]json$',
    headers: { ...jsonHeaders, 'Cache-Control': 'no-cache, max-age=0, must-revalidate' },
  });
  // Only paths present in this version can be immutable. Include retained paths
  // so a code-only deploy or an archived manifest keeps the same cache contract.
  const immutable = paths.filter(path => immutablePath.test(path)).map(path =>
    path.slice(V1_HOSTING_PREFIX.length, -'.json'.length));
  for (let offset = 0; offset < immutable.length; offset += 12) {
    headers.push({
      regex: v1HeaderRegexPrefix + '(' + immutable.slice(offset, offset + 12).join('|') + ')[.]json$',
      headers: { ...jsonHeaders, 'Cache-Control': 'public, max-age=31536000, immutable' },
    });
  }
  return { ...config, headers };
}

/** The plan pointer is always asked again; an object is named by its bytes. */
function withPlanHeaders(config) {
  const own = '^/' + PLANS_ROOT + '/';
  const rule = (path, cache) => ({ regex: own + path, headers: { 'Content-Type': 'application/json; charset=utf-8',
    'X-Content-Type-Options': 'nosniff', 'Cache-Control': cache } });
  return { ...config, headers: [...(config.headers ?? []).filter(({ glob, regex }) => !glob?.startsWith('/' + PLANS_ROOT) && !regex?.startsWith(own)),
    rule('current[.]json$', 'no-cache, max-age=0, must-revalidate'),
    rule('objects/[a-f0-9]{64}[.]json$', 'public, max-age=31536000, immutable')] };
}

export function createHostingTransport({ target, bearer, request = globalThis.fetch, now = Date.now, trace }) {
  requireCondition(exactKeys(target, ['siteId', 'channel']) && /^[a-z][a-z0-9-]{2,62}$/u.test(target.siteId)
    && resourceId.test(target.channel) && typeof bearer === 'function', 'An exact Hosting target and credential provider are required');
  const site = 'sites/' + target.siteId;
  const channel = site + '/channels/' + target.channel;
  const started = now();
  let calls = 0;
  let transferred = 0;
  const spend = (bytes = 0) => {
    transferred += bytes;
    requireCondition(calls <= maxCalls && transferred <= maxBytes && now() - started < maxRun, 'Hosting transport budget exceeded', 'budget');
  };
  // A read changes nothing, so a broken connection is asked again. A mutation is never repeated.
  async function send(operation, url, options = {}) {
    const attempts = (options.method ?? 'GET') === 'GET' ? readAttempts : 1;
    for (let attempt = 1; ; attempt++) {
      try { return await sendOnce(operation, url, options); } catch (error) {
        if (attempt >= attempts || (error instanceof PublisherError && error.code !== 'unconfirmed')) throw error;
        await pause(500 * attempt);
      }
    }
  }
  async function sendOnce(operation, url, { method = 'GET', body, authenticated = true, max = maxResponse, contentType = 'application/json' } = {}) {
    trace?.request(operation);
    calls++;
    spend(body?.length);
    const signal = globalThis.AbortSignal.timeout(Math.max(1, Math.min(30_000, maxRun - (now() - started))));
    const headers = { 'Cache-Control': 'no-cache' };
    if (body) headers['Content-Type'] = contentType;
    if (authenticated) {
      const token = await bearer();
      requireCondition(typeof token === 'string' && /^[A-Za-z0-9._~+/-]+=*$/u.test(token), 'Hosting credential unavailable');
      headers.Authorization = 'Bearer ' + token;
    }
    // At most one call per action. An inconclusive mutation is reconciled by observation.
    const response = await request(url, { method, body, headers, signal, redirect: 'manual', cache: 'no-store' });
    trace?.request(operation, response.status);
    const ok = response.status >= 200 && response.status < 300 && !response.redirected;
    if (!ok) {
      fail((authenticated || transient(response.status)) && response.status >= 400, 'Unexpected Hosting response');
      max = Math.min(max, 8192);
    }
    let size = 0;
    const chunks = [];
    if (response.body) {
      for await (const chunk of response.body) {
        size += chunk.length;
        spend(chunk.length);
        fail(size <= max, 'Hosting response byte limit exceeded');
        chunks.push(Buffer.from(chunk));
      }
    }
    const bytes = Buffer.concat(chunks, size);
    if (!ok) {
      let reason;
      try { reason = JSON.parse(bytes)?.error?.status; } catch { /* Non-JSON errors use the HTTP status. */ }
      throw new HostingError('Unexpected Hosting response', apiCodes.has(reason) ? reason : undefined,
        transient(response.status) ? 'unconfirmed' : undefined);
    }
    return bytes;
  }
  async function json(operation, path, method = 'GET', data) {
    const bytes = await send(operation, api + path, { method, body: data === undefined ? undefined : Buffer.from(JSON.stringify(data)) });
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  }
  function versionPath(id) {
    requireCondition(typeof id === 'string' && resourceId.test(id), 'Invalid Hosting version ID');
    return site + '/versions/' + id;
  }
  async function inventory(id, preparedFileCount) {
    const name = versionPath(id);
    const version = await json('versions.get', name);
    fail(version.name === name && version.status === 'FINALIZED' && version.config && Object.getPrototypeOf(version.config) === Object.prototype,
      'Expected an exact finalized Hosting version and its configuration', 'INVALID_VERSION');
    // Statistics can still be absent immediately after CreateRelease.
    // Only the exact prepared version has a sealed count to fall back on.
    const declaredCount = version.fileCount;
    fail(declaredCount === undefined || (typeof declaredCount === 'number'
      || (typeof declaredCount === 'string' && /^\d+$/u.test(declaredCount))), 'Invalid Hosting version file count', 'INVALID_FILE_COUNT');
    const expectedCount = declaredCount === undefined ? preparedFileCount : Number(declaredCount);
    fail(Number.isSafeInteger(expectedCount) && expectedCount > 0 && expectedCount <= maxFiles,
      'Hosting version file count is unavailable', declaredCount === undefined ? 'MISSING_FILE_COUNT' : 'INVALID_FILE_COUNT');
    fail(preparedFileCount === undefined || expectedCount === preparedFileCount,
      'Hosting version file count differs from the approved inventory', 'FILE_COUNT_MISMATCH');
    const seen = new Map();
    const tokens = new Set();
    let token = '';
    for (let page = 0; page < maxPages; page++) {
      const query = new URLSearchParams({ status: 'ACTIVE', pageSize: '1000', ...(token && { pageToken: token }) });
      const result = await json('versions.files.list', name + '/files?' + query);
      fail(Array.isArray(result.files) && result.files.length <= 1000, 'Invalid Hosting inventory page');
      for (const item of result.files) {
        const path = typeof item.path === 'string' && item.path.startsWith('/') ? item.path.slice(1) : '';
        fail(validHostingPath(path) && !seen.has(path) && item.status === 'ACTIVE' && isSha(item.hash),
          'Invalid, duplicate or incomplete Hosting inventory entry');
        seen.set(path, item.hash);
        fail(seen.size <= expectedCount, 'Hosting inventory exceeds the finalized file count');
      }
      token = result.nextPageToken ?? '';
      fail(typeof token === 'string' && token.length <= 4096 && !tokens.has(token), 'Invalid or repeated Hosting pagination token');
      if (!token) {
        fail(seen.size === expectedCount, 'Hosting inventory is incomplete');
        return { config: version.config, inventory: [...seen].sort(([a], [b]) => a < b ? -1 : Number(a > b))
          .map(([path, hash]) => ({ path, hash })) };
      }
      tokens.add(token);
    }
    throw new PublisherError('budget', 'Hosting pagination budget exceeded');
  }
  async function observeHead() {
    const value = await json('channels.get', channel);
    const release = value.release;
    const prefix = site + '/versions/';
    fail(value.name === channel && typeof release?.name === 'string'
      && [site + '/releases/', channel + '/releases/'].some(parent =>
        release.name.startsWith(parent) && resourceId.test(release.name.slice(parent.length)))
      && release.version?.name?.startsWith(prefix), 'Hosting channel release identity is unavailable');
    const versionId = release.version.name.slice(prefix.length);
    versionPath(versionId);
    const url = new URL(value.url);
    fail(url.protocol === 'https:' && hostname.test(url.hostname) && url.origin === url.href.replace(/\/$/u, '')
      && (target.channel !== 'live' || url.hostname === target.siteId + '.web.app'), 'Unexpected Hosting CDN origin');
    return { ...target, versionId, releaseName: release.name, origin: url.origin };
  }
  async function assertHead(expected) {
    fail(same(await observeHead(), expected), 'Hosting channel changed concurrently');
  }
  async function observe(expected) {
    const head = await observeHead();
    if (expected) fail(head.versionId === expected.versionId && head.releaseName === expected.releaseName,
      'Hosting activation was superseded', 'RELEASE_CHANGED');
    const version = await inventory(head.versionId, expected?.fileCount);
    await assertHead(head);
    return { head, ...version };
  }
  async function read(head, path, max = maxFile) {
    requireCondition(validHostingPath(path), 'Invalid Hosting readback path');
    return send('cdn.read', head.origin + staticPath(path), { authenticated: false, max });
  }
  async function readTree(observed) {
    await assertHead(observed.head);
    const files = Object.create(null);
    for (const { path } of observed.inventory) files[path] = null;
    await inParallel(observed.inventory, async ({ path }) => { files[path] = await read(observed.head, path); });
    hostingDescriptors(files);
    await assertHead(observed.head);
    return files;
  }
  async function uploadVersion(config, files) {
    const descriptors = hostingDescriptors(files);
    const gzip = new Map();
    const entries = descriptors.map(({ path }) => {
      const bytes = gzipSync(files[path], { level: 9 });
      const hash = sha256(bytes);
      gzip.set(hash, bytes);
      return { path, hash };
    });
    const created = await json('versions.create', site + '/versions', 'POST', { config });
    const id = created.name?.slice((site + '/versions/').length);
    const name = versionPath(id);
    fail(created.name === name && created.status === 'CREATED', 'Hosting create returned an incompatible version');
    for (let start = 0; start < entries.length; start += 1000) {
      const files = fileMap(entries.slice(start, start + 1000));
      const result = await json('versions.populateFiles', name + ':populateFiles', 'POST', { files });
      const required = result.uploadRequiredHashes ?? [];
      fail(Array.isArray(required) && new Set(required).size === required.length
        && required.every(hash => Object.values(files).includes(hash)), 'Hosting asked for unapproved upload hashes');
      if (!required.length) continue;
      const expected = 'https://upload-firebasehosting.googleapis.com/upload/' + name + '/files';
      fail(result.uploadUrl === expected, 'Unexpected Hosting upload endpoint');
      for (const hash of required) await send('files.upload', expected + '/' + hash, { method: 'POST', body: gzip.get(hash),
        contentType: 'application/octet-stream' });
    }
    const finalized = await json('versions.finalize', name + '?update_mask=status', 'PATCH', { status: 'FINALIZED' });
    fail(finalized.name === name && finalized.status === 'FINALIZED', 'Hosting version was not finalized');
    const version = await inventory(id, entries.length);
    fail(same(version.inventory, entries) && same(version.config, config), 'Finalized Hosting inventory or config differs');
    return id;
  }
  async function activate(expected, versionId, activationSha, observeOnly, fileCount, wasAttempted = () => false) {
    trace?.stage('activate');
    const name = versionPath(versionId);
    const message = activationMessage + activationSha;
    const readback = async (releaseName, sha) => {
      trace?.stage('readback');
      return { ...await observe({ versionId, releaseName, fileCount }), activationSha: sha };
    };
    // A previous response may have been lost. The release marker binds replay to this exact operation:
    // the same prepared version, activated under this approval or an earlier one recorded here.
    const current = await json('channels.get', channel);
    const marker = current.release?.message?.startsWith(activationMessage) ? current.release.message.slice(activationMessage.length) : '';
    if (current.release?.version?.name === name && isSha(marker) && (marker === activationSha || wasAttempted(marker))) {
      return readback(current.release.name, marker);
    }
    fail(!observeOnly, 'The previous Hosting activation attempt has no matching published release');
    await assertHead(expected);
    const release = await json('releases.create', channel + '/releases?' + new URLSearchParams({ versionName: name }), 'POST', { message });
    fail(release.version?.name === name && release.message === message, 'Hosting acknowledgement is inconclusive');
    return readback(release.name, activationSha);
  }
  return { target: { ...target }, observe, readTree, assertHead, inventory, uploadVersion, activate, read };
}

export function planLiveHosting({ observed, baselineFiles, candidateFiles, mode, publisherPlan, publisherSha, approvedLegacySha }) {
  const { head, inventory } = observed;
  const baseline = hostingDescriptors(baselineFiles);
  const paths = inventory.map(({ path }) => path);
  requireCondition(same(paths, baseline.map(({ path }) => path)), 'Hosting inventory does not cover the exact baseline bytes');
  const target = { siteId: head.siteId, channel: head.channel };
  requireCondition(['code-only', 'app-rollback', 'legacy-refresh', 'bootstrap', 'content', 'bible-plans'].includes(mode), 'An explicit Hosting release mode is required');
  let files = candidateFiles;
  let publication = null;
  if (mode === 'bootstrap' || mode === 'content') {
    const sealed = planHostingVersion({ target, baselineVersion: head.versionId, baselineFiles, candidateFiles,
      publisherPlan, publisherSha, partitionProfile: 'A', baselineInventory: paths });
    requireCondition((mode === 'bootstrap') === (sealed.manifest.parent === null), 'Hosting publication mode disagrees with observed baseline');
    files = prepareHostingVersion(sealed.manifest, sealed.planSha256, baselineFiles, candidateFiles, publisherPlan);
    publication = sealed;
  }
  const violations = verifyDeployPreserves({ previous: baselineFiles, candidate: files, mode, approvedLegacySha,
    retained: { objects: new Set(), seqs: [] }, releases: [] });
  requireCondition(violations.length === 0, 'Hosting preservation guard rejected the complete site tree');
  validatePublicPrayerCatalog(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(files[LEGACY_HOSTING_ALIAS])));
  const descriptors = hostingDescriptors(files);
  const config = publication ? withV1Headers(observed.config, descriptors.map(({ path }) => path)) : mode === 'bible-plans' ? withPlanHeaders(observed.config) : observed.config;
  const plan = { schemaVersion: 1, mode, baseline: head, baselineSha: digest({ baseline, inventory, config: observed.config }),
    configSha: digest(config), files: descriptors, publication: publication?.planSha256 ?? null, approvedLegacySha: approvedLegacySha ?? null };
  return { plan, approvedSha: digest(plan), files, config, publication };
}

function sameCatalog(current, next) {
  if (!Buffer.isBuffer(current) || !Buffer.isBuffer(next) || current.equals(next)) return false;
  try {
    const undated = (bytes) => {
      const catalog = JSON.parse(bytes.toString('utf8'));
      validatePublicPrayerCatalog(catalog);
      const { publishedAt, ...rest } = catalog;
      return typeof publishedAt === 'string' ? canonical(rest) : null;
    };
    const before = undated(current);
    return before !== null && before === undated(next);
  } catch {
    return false;
  }
}

// The Publisher owns only the V1 subtree. The composed site is sealed for its readback, while the
// outer plan keeps the actual pre-release inventory. Older clients read the root prayer alias, so a
// catalog publication moves it together with V1 under the same approval.
export function planContentSite({ observed, baselineFiles, site = baselineFiles, release, candidateFiles, legacyAlias, followCatalog = false }) {
  const files = { ...site };
  if (legacyAlias) {
    requireCondition(release.plan.legacySha === legacyAlias.sha && digest(legacyAlias.data) === legacyAlias.sha, 'Unsealed legacy prayer alias');
    // The same bytes as the V1 alias: the DEV deploy compares both files.
    files[LEGACY_HOSTING_ALIAS] = Buffer.from(canonical(legacyAlias.data) + '\n');
  } else if (followCatalog && sameCatalog(site[LEGACY_HOSTING_ALIAS], candidateFiles[V1_HOSTING_ALIAS])) {
    // An admin publication without catalog edits still dates the V1 alias. The root alias follows
    // with the same bytes only while the prayers, categories and tags in it stay exactly the same.
    files[LEGACY_HOSTING_ALIAS] = Buffer.from(candidateFiles[V1_HOSTING_ALIAS]);
  }
  const result = planLiveHosting({ observed: { ...observed, inventory: hostingDescriptors(files) }, baselineFiles: files, candidateFiles,
    mode: 'content', publisherPlan: release.plan, publisherSha: release.approvedSha });
  result.plan.baselineSha = digest({ baseline: hostingDescriptors(baselineFiles), inventory: observed.inventory, config: observed.config });
  result.approvedSha = digest(result.plan);
  return result;
}

export async function prepareLiveHosting(transport, candidate, approvedSha) {
  requireCondition(isSha(approvedSha) && digest(candidate.plan) === approvedSha
    && same(transport.target, { siteId: candidate.plan.baseline.siteId, channel: candidate.plan.baseline.channel })
    && digest(candidate.config) === candidate.plan.configSha
    && same(hostingDescriptors(candidate.files), candidate.plan.files), 'Hosting preparation approval does not match exact bytes');
  await transport.assertHead(candidate.plan.baseline);
  return { planSha: approvedSha, versionId: await transport.uploadVersion(candidate.config, candidate.files) };
}

export async function verifyPreparedLiveHosting(transport, candidate, prepared) {
  fail(prepared.planSha === candidate.approvedSha && digest(candidate.plan) === candidate.approvedSha
    && same(transport.target, { siteId: candidate.plan.baseline.siteId, channel: candidate.plan.baseline.channel })
    && same(hostingDescriptors(candidate.files), candidate.plan.files) && digest(candidate.config) === candidate.plan.configSha,
  'Prepared Hosting plan differs');
  const version = await transport.inventory(prepared.versionId, candidate.plan.files.length);
  fail(same(version.config, candidate.config) && same(version.inventory, candidate.plan.files.map(({ path }) =>
    ({ path, hash: sha256(gzipSync(candidate.files[path], { level: 9 })) }))), 'Prepared Hosting version does not match approved bytes');
  return version;
}

export async function activateLiveHosting(transport, candidate, prepared, approval, activationSha, {
  markAttempt, wasAttempted, observeOnly = false, now = Date.now(),
} = {}) {
  const { plan, approvedSha } = candidate;
  requireCondition(isSha(activationSha) && digest(approval) === activationSha
    && exactKeys(approval, ['planSha', 'versionId', 'exclusivityEvidenceSha', 'expiresAt'])
    && isSha(approval.exclusivityEvidenceSha) && now < Date.parse(approval.expiresAt)
    && approval.planSha === prepared.planSha && approval.planSha === approvedSha && approvedSha === digest(plan)
    && same(transport.target, { siteId: plan.baseline.siteId, channel: plan.baseline.channel })
    && approval.versionId === prepared.versionId && same(hostingDescriptors(candidate.files), plan.files)
    && digest(candidate.config) === plan.configSha && typeof markAttempt === 'function',
  'An exact separate Hosting activation approval and I1 evidence are required');
  if (plan.publication) {
    fail(candidate.publication?.planSha256 === plan.publication && digest(candidate.publication.manifest) === plan.publication,
      'Missing sealed Publisher Hosting readback');
  }
  const preparedVersion = await verifyPreparedLiveHosting(transport, candidate, prepared);
  const firstAttempt = !observeOnly && await markAttempt(activationSha) === true;
  const fileCount = preparedVersion.inventory.length;
  const observed = await transport.activate(plan.baseline, prepared.versionId, activationSha, !firstAttempt, fileCount, wasAttempted);
  fail(observed.head.versionId === prepared.versionId && same(observed.inventory, preparedVersion.inventory)
    && same(observed.config, candidate.config), 'Activated version inventory differs');
  if (plan.publication) {
    const sealed = candidate.publication;
    fail(sealed?.planSha256 === plan.publication, 'Missing sealed Publisher Hosting readback');
    await readBackHostingVersion(sealed.manifest, sealed.planSha256, {
      versionId: prepared.versionId,
      observeVersion: async () => {
        const current = await transport.observe({ versionId: prepared.versionId, releaseName: observed.head.releaseName, fileCount });
        fail(same(current.head, observed.head), 'Hosting release changed during readback');
        return { ...transport.target, versionId: current.head.versionId, contentPaths: current.inventory.map(({ path }) => path) };
      },
      readBytes: async (_target, path, { maxBytes }) => ({
        status: 200, path, redirected: false, bytes: await transport.read(observed.head, path, maxBytes),
      }),
    });
  } else {
    const files = await transport.readTree(observed);
    fail(same(hostingDescriptors(files), plan.files), 'Hosting readback byte descriptors differ');
  }
  return { status: 'bytes-verified', planSha: approvedSha, activationSha: observed.activationSha, head: observed.head };
}

export function carryHostingContent(previous, siteBuild, { mode, legacyCatalog, approvedLegacySha }) {
  requireCondition(['code-only', 'app-rollback', 'legacy-refresh'].includes(mode), 'An explicit web release mode is required');
  const plans = path => path === 'bible-plans' || path.startsWith('bible-plans/');
  requireCondition(Object.keys(siteBuild).every(path => path !== LEGACY_HOSTING_ALIAS && !plans(path)
    && path !== V1_HOSTING_PREFIX.slice(0, -1) && !path.startsWith(V1_HOSTING_PREFIX)), 'Site build attempts to replace managed content');
  const preserved = Object.fromEntries(Object.entries(previous).filter(([path]) =>
    path === LEGACY_HOSTING_ALIAS || path.startsWith(V1_HOSTING_PREFIX) || plans(path)));
  // Firebase adds its SDK configuration at finalization. Seal the observed
  // bytes up front so the full inventory stays identical through activation.
  for (const path of ['__/firebase/init.js', '__/firebase/init.json']) {
    const current = previous[path];
    if (Object.hasOwn(siteBuild, path)) {
      requireCondition(Buffer.isBuffer(current) && current.equals(siteBuild[path]),
        'Site build attempts to replace Firebase Hosting configuration');
    }
    if (current !== undefined) preserved[path] = current;
  }
  if (mode === 'legacy-refresh') {
    requireCondition(Buffer.isBuffer(legacyCatalog) && isSha(approvedLegacySha)
      && approvedLegacySha === sha256(legacyCatalog), 'A separately approved legacy catalog is required');
    preserved[LEGACY_HOSTING_ALIAS] = legacyCatalog;
  }
  return { ...(mode === 'legacy-refresh' ? previous : siteBuild), ...preserved };
}
