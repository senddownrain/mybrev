import { TextDecoder } from 'node:util';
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
const MAX_FILES = 4096;
const hostingPath = (path) => path === pointer || path === alias || path === legacyAlias || immutablePath.test(path);

function descriptors(files) {
  const paths = Object.keys(files).sort();
  requireCondition(paths.length <= MAX_FILES, 'Hosting file-count budget exceeded');
  let total = 0;
  return paths.map((path) => {
    const bytes = files[path];
    requireCondition(hostingPath(path) && Buffer.isBuffer(bytes), 'Unexpected Hosting path or bytes');
    const limit = path === pointer ? LIMITS.pointer : [alias, legacyAlias].includes(path) ? LIMITS.alias
      : path.startsWith(root + 'releases/') ? LIMITS.manifest : LIMITS.object;
    total += bytes.length;
    requireCondition(bytes.length > 0 && bytes.length <= limit && total <= LIMITS.total, 'Hosting byte budget exceeded');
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

function verifyRelease(files, head, partitionProfile) {
  requireCondition(Buffer.isBuffer(files[alias]), 'Approved Hosting alias is missing');
  return verifyCandidateSync({
    pointerBytes: files[pointer], aliasBytes: files[alias], read: (path) => files[root + path],
    canonicalApi, head, partitionProfile,
  });
}

function verifyArchive(files, entries, partitionProfile) {
  const sequences = new Set();
  for (const entry of entries.filter(({ path }) => path.startsWith(root + 'releases/'))) {
    const seq = Number(entry.path.slice((root + 'releases/').length).split('-')[0]);
    requireCondition(!sequences.has(seq), 'Multiple immutable manifests have the same sequence');
    sequences.add(seq);
    const pointerBytes = Buffer.from(canonical({ schemaVersion: 1, releaseSeq: seq, manifest: {
      bytes: entry.bytes, sha256: entry.sha256,
    } }));
    verifyCandidateSync({ pointerBytes, read: (path) => files[root + path], canonicalApi, partitionProfile });
  }
}

// Content namespace only. G5 merges this exact tree into the approved complete
// site version and owns any future privileged action. This adapter only
// computes and verifies bytes, and never opens a Hosting client.
export function planHostingVersion({ target, baselineVersion, baselineFiles, candidateFiles, publisherPlan, publisherSha, partitionProfile }) {
  requireCondition(exactKeys(target, ['siteId', 'channel']) && typeof target.siteId === 'string'
    && /^[a-z][a-z0-9-]{2,62}$/u.test(target.siteId) && typeof target.channel === 'string' && version.test(target.channel),
  'Expected an exact Hosting site and channel');
  requireCondition(typeof baselineVersion === 'string' && version.test(baselineVersion) && isSha(publisherSha)
    && publisherPlan && digest(publisherPlan) === publisherSha,
    'Expected the reviewed version and Publisher SHA');
  const baselineDescriptors = descriptors(baselineFiles);
  verifyLegacyAlias(baselineFiles);
  const before = verifyRelease(baselineFiles, undefined, partitionProfile);
  verifyArchive(baselineFiles, baselineDescriptors, partitionProfile);
  const candidateDescriptors = descriptors(candidateFiles);
  const after = verifyRelease(candidateFiles, parentOf(before), partitionProfile);
  const expectedPaths = [pointer, alias, root + releasePath(after.pointer.releaseSeq, after.pointer.manifest.sha256),
    ...[...after.objects.keys()].map((sha) => root + objectPath(sha))].sort();
  requireCondition(same(candidateDescriptors.map(({ path }) => path), expectedPaths), 'Unapproved candidate artifact paths');
  const reviewed = publisherPlan.artifacts;
  const explicitlyApproved = [reviewed?.manifest, reviewed?.pointer, reviewed?.alias, ...(reviewed?.objects ?? [])];
  requireCondition(reviewed?.partitionProfile === partitionProfile && publisherPlan.release?.releaseSeq === after.pointer.releaseSeq
    && same(publisherPlan.release.parent, parentOf(before)) && explicitlyApproved.every(Boolean)
    && same(candidateDescriptors, explicitlyApproved.sort((a, b) => a.path < b.path ? -1 : Number(a.path > b.path))),
  'Candidate bytes differ from the approved Publisher plan');
  const archived = Object.fromEntries(baselineDescriptors.filter(({ path }) => immutablePath.test(path))
    .map(({ path }) => [path, baselineFiles[path]]));
  for (const { path } of candidateDescriptors) {
    requireCondition(!Object.hasOwn(archived, path) || archived[path].equals(candidateFiles[path]), 'Candidate modifies existing immutable bytes');
  }
  const tree = { ...archived, ...candidateFiles, [legacyAlias]: baselineFiles[legacyAlias] };
  const manifest = {
    schemaVersion: 1, target, baselineVersion, publisherSha, partitionProfile, parent: parentOf(before), release: parentOf(after),
    baseline: baselineDescriptors, candidate: candidateDescriptors, versionFiles: descriptors(tree),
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
  for (const entry of manifest.versionFiles) {
    const { path, bytes, sha256: sha } = entry;
    requireCondition(typeof path === 'string' && hostingPath(path)
      && !Object.hasOwn(files, path) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= LIMITS.alias
      && isSha(sha), 'Invalid Hosting artifact descriptor');
    total += bytes;
    requireCondition(total <= LIMITS.total, 'Hosting readback byte budget exceeded');
    const response = await readBytes(manifest.target, path, { maxBytes: bytes });
    requireCondition(response?.status === 200 && response.redirected === false && response.path === path
      && Buffer.isBuffer(response.bytes) && response.bytes.length === bytes && sha256(response.bytes) === sha,
    'Hosting readback did not return the exact approved bytes');
    files[path] = response.bytes;
  }
  requireCondition(same(descriptors(files), manifest.versionFiles), 'Hosting readback inventory differs');
  verifyLegacyAlias(files);
  const verified = verifyRelease(files, manifest.parent, manifest.partitionProfile);
  requireCondition(same(parentOf(verified), manifest.release),
    'Hosting release does not agree with the sealed version');
  await assertVersion();
  return { status: 'bytes-verified', versionId, planSha256: approvedSha, release: manifest.release, files: manifest.versionFiles.length };
}
