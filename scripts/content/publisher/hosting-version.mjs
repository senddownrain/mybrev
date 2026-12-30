import { TextDecoder } from 'node:util';
import { PLANS_POINTER, PLANS_ROOT, plansObject, verifyDeployPreserves } from '../../backup-recovery/hosting-retention.mjs';
import { validatePublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';
import { keys, LEGACY_HOSTING_ALIAS, LIMITS, objectPath, releasePath, V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../release-builder/format.mjs';
import { parentOf, verifyCandidateSync } from '../release-builder/verify.mjs';
import * as canonicalApi from './canonical.mjs';

const { canonical, digest, exactKeys, isSha, requireCondition, same, sha256 } = canonicalApi;
const root = V1_HOSTING_PREFIX;
const pointer = root + 'current.json';
const alias = V1_HOSTING_ALIAS;
const legacyAlias = LEGACY_HOSTING_ALIAS;
const immutablePath = /^content-release\/v1\/(?:objects\/[a-f0-9]{64}|releases\/[1-9]\d*-[a-f0-9]{64})\.json$/u;
const version = /^[a-zA-Z0-9_-]{1,128}$/u;
const MAX_FILES = 40_000;
const MAX_SITE_BYTES = 512 * 1024 * 1024;
const MAX_SITE_FILE = 32 * 1024 * 1024;
const hostingPath = (path) => path === pointer || path === alias || path === legacyAlias || immutablePath.test(path);

export function validHostingPath(path) {
  return typeof path === 'string' && path.length <= 1024 && path.split('/').every(part =>
    part !== '.' && part !== '..' && /^[A-Za-z0-9._~@-]+$/u.test(part));
}

export function hostingDescriptors(files) {
  const paths = Object.keys(files).sort();
  requireCondition(paths.length <= MAX_FILES, 'Hosting file-count budget exceeded');
  let total = 0;
  return paths.map((path) => {
    const bytes = files[path];
    requireCondition(validHostingPath(path) && Buffer.isBuffer(bytes)
      && (!path.startsWith(root) || hostingPath(path))
      && (!path.startsWith(PLANS_ROOT + '/') || path === PLANS_POINTER || path === plansObject(sha256(bytes))), 'Unexpected Hosting path or bytes');
    const limit = path === pointer ? LIMITS.pointer : [alias, legacyAlias].includes(path) ? LIMITS.alias
      : path.startsWith(root + 'releases/') ? LIMITS.manifest : path.startsWith(root) ? LIMITS.object : MAX_SITE_FILE;
    total += bytes.length;
    requireCondition((!hostingPath(path) || bytes.length > 0) && bytes.length <= limit && total <= MAX_SITE_BYTES, 'Hosting byte budget exceeded');
    const sha = sha256(bytes);
    requireCondition(!immutablePath.test(path) || path.endsWith(sha + '.json'), 'Immutable Hosting name differs from SHA');
    return { path, sha256: sha, bytes: bytes.length };
  });
}

function verifyLegacyAlias(files) {
  const bytes = files[legacyAlias];
  requireCondition(Buffer.isBuffer(bytes), 'Approved legacy Hosting alias is missing');
  const catalog = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  requireCondition(keys(catalog, ['kind', 'schemaVersion', 'publishedAt', 'prayers', 'categories'],
    ['categoryComments', 'tagRevision', 'prayerTagRefs']), 'Invalid legacy Hosting alias envelope');
  validatePublicPrayerCatalog(catalog);
}

export function verifyRelease(files, head, partitionProfile) {
  requireCondition(Buffer.isBuffer(files[alias]), 'Approved Hosting alias is missing');
  return verifyCandidateSync({
    pointerBytes: files[pointer], aliasBytes: files[alias], read: (path) => files[root + path],
    canonicalApi, head, partitionProfile,
  });
}

export function verifyArchive(files, entries, partitionProfile, checked = new Map()) {
  const sequences = new Set();
  for (const entry of entries.filter(({ path }) => path.startsWith(root + 'releases/'))) {
    const seq = Number(entry.path.slice((root + 'releases/').length).split('-')[0]);
    requireCondition(!sequences.has(seq), 'Multiple immutable manifests have the same sequence');
    sequences.add(seq);
    const pointerBytes = Buffer.from(canonical({ schemaVersion: 1, releaseSeq: seq, manifest: {
      bytes: entry.bytes, sha256: entry.sha256,
    } }));
    verifyCandidateSync({ pointerBytes, read: (path) => files[root + path], canonicalApi, partitionProfile, checked });
  }
}

// Content namespace only. G5 merges this exact tree into the approved complete
// site version and owns any future privileged action. This adapter only
// computes and verifies bytes, and never opens a Hosting client.
export function planHostingVersion({ target, baselineVersion, baselineFiles, candidateFiles, publisherPlan, publisherSha, partitionProfile,
  baselineInventory }) {
  requireCondition(exactKeys(target, ['siteId', 'channel']) && typeof target.siteId === 'string'
    && /^[a-z][a-z0-9-]{2,62}$/u.test(target.siteId) && typeof target.channel === 'string' && version.test(target.channel),
  'Expected an exact Hosting site and channel');
  requireCondition(typeof baselineVersion === 'string' && version.test(baselineVersion) && isSha(publisherSha)
    && publisherPlan && digest(publisherPlan) === publisherSha,
    'Expected the reviewed version and Publisher SHA');
  const baselineDescriptors = hostingDescriptors(baselineFiles);
  const bootstrap = !Object.hasOwn(baselineFiles, pointer);
  if (bootstrap || baselineInventory) {
    requireCondition(Array.isArray(baselineInventory) && same(baselineInventory, baselineDescriptors.map(({ path }) => path)),
      'A complete observed Hosting inventory is required');
  }
  requireCondition(!bootstrap || !baselineDescriptors.some(({ path }) => path === root.slice(0, -1) || path.startsWith(root)),
    'Legacy-only Hosting baseline contains V1 paths');
  verifyLegacyAlias(baselineFiles);
  const parent = bootstrap ? null : parentOf(verifyRelease(baselineFiles, undefined, partitionProfile));
  verifyArchive(baselineFiles, baselineDescriptors, partitionProfile);
  const candidateDescriptors = hostingDescriptors(candidateFiles);
  const after = verifyRelease(candidateFiles, parent, partitionProfile);
  requireCondition(bootstrap ? after.pointer.releaseSeq === 1 : after.pointer.releaseSeq > parent.releaseSeq,
    'First or successor Hosting sequence is invalid');
  const expectedPaths = [pointer, alias, root + releasePath(after.pointer.releaseSeq, after.pointer.manifest.sha256),
    ...[...after.objects.keys()].map((sha) => root + objectPath(sha))].sort();
  requireCondition(same(candidateDescriptors.map(({ path }) => path), expectedPaths), 'Unapproved candidate artifact paths');
  const reviewed = publisherPlan.artifacts;
  const explicitlyApproved = [reviewed?.manifest, reviewed?.pointer, reviewed?.alias, ...(reviewed?.objects ?? [])];
  requireCondition(reviewed?.partitionProfile === partitionProfile && publisherPlan.release?.releaseSeq === after.pointer.releaseSeq
    && same(publisherPlan.release.parent, parent) && explicitlyApproved.every(Boolean)
    && same(candidateDescriptors, explicitlyApproved.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path))),
  'Candidate bytes differ from the approved Publisher plan');
  const archived = Object.fromEntries(baselineDescriptors.filter(({ path }) => immutablePath.test(path))
    .map(({ path }) => [path, baselineFiles[path]]));
  for (const { path } of candidateDescriptors) {
    requireCondition(!Object.hasOwn(archived, path) || archived[path].equals(candidateFiles[path]), 'Candidate modifies existing immutable bytes');
  }
  const tree = { ...baselineFiles, ...candidateFiles };
  const violations = verifyDeployPreserves({ previous: baselineFiles, candidate: tree, mode: bootstrap ? 'bootstrap' : 'content',
    retained: { objects: new Set(), seqs: [] }, releases: [] });
  requireCondition(violations.length === 0, 'Hosting preservation guard rejected the complete release tree');
  const manifest = {
    schemaVersion: 1, target, baselineVersion, publisherSha, partitionProfile, parent, release: parentOf(after),
    ...(baselineInventory && { baselineInventory }),
    baseline: baselineDescriptors, candidate: candidateDescriptors, versionFiles: hostingDescriptors(tree),
  };
  return { manifest, planSha256: digest(manifest) };
}

export function prepareHostingVersion(manifest, approvedSha, baselineFiles, candidateFiles, publisherPlan) {
  const recomputed = planHostingVersion({ ...manifest, baselineFiles, candidateFiles, publisherPlan });
  requireCondition(recomputed.planSha256 === approvedSha && digest(manifest) === approvedSha,
    'Hosting approval, baseline or exact candidate bytes differ');
  const sources = { ...baselineFiles, ...candidateFiles };
  return Object.fromEntries(manifest.versionFiles.map(({ path }) => [path, Buffer.from(sources[path])]));
}

// The injected read-only transport must report the actual channel version
// independently of CDN bytes, reject redirects, and enforce maxBytes while
// reading the decompressed response. No retry or version change is implicit.
/** Runs `work` for every item, at most eight at a time. The first failure stops the rest. */
export async function inParallel(items, work, limit = 8) {
  let next = 0;
  let failed = false;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      try { await work(items[next++]); } catch (error) { failed = true; throw error; }
    }
  }));
}

export async function readBackHostingVersion(manifest, approvedSha, { versionId, observeVersion, readBytes }) {
  requireCondition(isSha(approvedSha) && digest(manifest) === approvedSha
    && typeof versionId === 'string' && version.test(versionId) && typeof observeVersion === 'function'
    && typeof readBytes === 'function' && Array.isArray(manifest.versionFiles) && manifest.versionFiles.length <= MAX_FILES,
  'Invalid Hosting readback authority or budget');
  const assertVersion = async () => {
    const observed = await observeVersion(manifest.target);
    requireCondition(exactKeys(observed, ['siteId', 'channel', 'versionId', 'contentPaths'])
      && observed.siteId === manifest.target.siteId && observed.channel === manifest.target.channel
      && observed.versionId === versionId && Array.isArray(observed.contentPaths)
      && same([...observed.contentPaths].sort(), manifest.versionFiles.map(({ path }) => path)),
    'Hosting version or namespace changed during readback');
  };
  const files = Object.create(null);
  let total = 0;
  await assertVersion();
  const seen = new Set();
  for (const { path, bytes, sha256: sha } of manifest.versionFiles) {
    requireCondition(validHostingPath(path) && !seen.has(path)
      && Number.isSafeInteger(bytes) && bytes >= 0 && bytes <= MAX_SITE_FILE
      && isSha(sha), 'Invalid Hosting artifact descriptor');
    total += bytes;
    requireCondition(total <= MAX_SITE_BYTES, 'Hosting readback byte budget exceeded');
    seen.add(path);
    files[path] = null;
  }
  await inParallel(manifest.versionFiles, async ({ path, bytes, sha256: sha }) => {
    const response = await readBytes(manifest.target, path, { maxBytes: bytes });
    requireCondition(response?.status === 200 && response.redirected === false && response.path === path
      && Buffer.isBuffer(response.bytes) && response.bytes.length === bytes && sha256(response.bytes) === sha,
    'Hosting readback did not return the exact approved bytes');
    files[path] = response.bytes;
  });
  requireCondition(same(hostingDescriptors(files), manifest.versionFiles), 'Hosting readback inventory differs');
  verifyLegacyAlias(files);
  const verified = verifyRelease(files, manifest.parent, manifest.partitionProfile);
  requireCondition(same(parentOf(verified), manifest.release),
    'Hosting release does not agree with the sealed version');
  await assertVersion();
  return { status: 'bytes-verified', versionId, planSha256: approvedSha, release: manifest.release, files: manifest.versionFiles.length };
}
