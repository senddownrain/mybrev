import { gzipSync } from 'node:zlib';
import { encodeShard } from './codec.mjs';
import {
  boundJson, budget, byteLength, checkCanonical, CONTRACT_VERSION, describe, FIXTURE_PROFILE, isSha, isTimestamp,
  keys, LIMITS, objectPath, partitionOf, positive, PROFILES, releasePath, REQUIRES, requireValid,
} from './format.mjs';
import { makeLookup } from './lookup.mjs';
import { projectSnapshot } from './projection.mjs';

export function releaseFields(release) {
  requireValid(keys(release, ['releaseSeq', 'parent', 'publishedAt'], ['restoresReleaseSeq', 'catalogTagRevision'])
    && positive(release.releaseSeq) && isTimestamp(release.publishedAt), 'Invalid release sequence or publishedAt');
  const { releaseSeq, parent, publishedAt, restoresReleaseSeq, catalogTagRevision } = release;
  requireValid(parent === null || (keys(parent, ['releaseSeq', 'sha256']) && positive(parent.releaseSeq)
    && parent.releaseSeq < releaseSeq && isSha(parent.sha256)), 'Invalid release parent');
  requireValid(restoresReleaseSeq === undefined || (parent !== null && positive(restoresReleaseSeq)
    && restoresReleaseSeq < parent.releaseSeq), 'Invalid restoresReleaseSeq');
  requireValid(catalogTagRevision === undefined || positive(catalogTagRevision), 'Invalid catalogTagRevision');
  return { releaseSeq, parent, publishedAt, ...(restoresReleaseSeq !== undefined && { restoresReleaseSeq }),
    ...(catalogTagRevision !== undefined && { catalogTagRevision }) };
}

export const collectionDigest = (rows, digest) => digest([...rows.keys()].sort().map((id) => [id, digest(rows.get(id))]));
export const contentVersion = (collections, catalogTagRevision, digest) => digest({
  collections: Object.fromEntries(Object.entries(collections).map(([name, value]) => [name, value.digest])),
  catalogTagRevision: catalogTagRevision ?? null,
});

export function shardGroups(collection, records, profile, sha256) {
  const groups = new Map();
  for (const [id, row] of records) {
    const partition = partitionOf(id, profile[collection], sha256);
    if (!groups.has(partition)) groups.set(partition, []);
    groups.get(partition).push([id, row]);
  }
  return [...groups.keys()].sort().map((partition) => [partition, groups.get(partition)]);
}

// Internal format stage: only the projection below can turn this into a
// candidate. The benchmark uses shardGroups/encodeShard without writing files.
function pack(records, release, profile, api, spend) {
  const { canonical, sha256, digest } = api;
  const objects = {};
  const warnings = [];
  const addObject = (value) => {
    boundJson(value, LIMITS.object);
    const content = canonical(value);
    const ref = { sha256: sha256(content), bytes: byteLength(content) };
    requireValid(ref.bytes <= LIMITS.object, 'Encoded object byte limit exceeded');
    spend(ref.bytes);
    objects[objectPath(ref.sha256)] = content;
    const gzipBytes = gzipSync(content, { level: 6 }).length;
    if (gzipBytes > LIMITS.gzipWarning) warnings.push({ ...ref, gzipBytes });
    return ref;
  };
  const collections = Object.fromEntries(Object.entries(records).map(([collection, rows]) => {
    const refs = shardGroups(collection, rows, profile, sha256).map(([partition, group]) => {
      const ref = addObject(encodeShard(collection, partition, group));
      return { partition, ...ref, count: group.length };
    });
    spend();
    return [collection, { count: rows.size, digest: collectionDigest(rows, digest), objects: refs }];
  }));
  const manifest = canonical({
    schemaVersion: 1, ...release, requires: REQUIRES, collections,
    lookup: addObject(makeLookup(records, canonical)),
    contentVersion: contentVersion(collections, release.catalogTagRevision, digest),
  });
  const manifestSha = sha256(manifest);
  const manifestBytes = byteLength(manifest);
  const pointer = canonical({
    schemaVersion: 1, releaseSeq: release.releaseSeq, manifest: { sha256: manifestSha, bytes: manifestBytes },
  });
  requireValid(manifestBytes <= LIMITS.manifest && byteLength(pointer) <= LIMITS.pointer, 'Manifest/pointer byte limit exceeded');
  spend(manifestBytes + byteLength(pointer));
  return { manifest, pointer, manifestPath: releasePath(release.releaseSeq, manifestSha), objects, warnings };
}

export function createReleaseBuilder({ canonicalApi, policy, partitionProfile } = {}) {
  checkCanonical(canonicalApi);
  requireValid(typeof policy?.checkContent === 'function' && typeof policy.POLICY_VERSION === 'string'
    && policy.POLICY_VERSION !== '', 'Required C2 Node policy is unavailable');
  requireValid(Object.hasOwn(PROFILES, partitionProfile), 'Choose partition profile A or B');
  const { POLICY_VERSION, checkContent } = policy;
  const { canonical, sha256, parseCanonical } = canonicalApi;
  function buildArtifacts({ documents, release, snapshot }) {
    const normalized = releaseFields(release);
    const spend = budget();
    const check = (input, profile, options) => {
      spend();
      const result = checkContent(input, { ...options, profile, stage: 'publish', policyVersion: POLICY_VERSION });
      spend();
      requireValid(result?.ok === true && result.policyVersion === POLICY_VERSION,
        `C2 policy rejected content at ${input.path}`);
    };
    const { records, alias } = projectSnapshot({ documents, snapshot, release: normalized }, check, spend, policy.checkDocument);
    const { manifest, pointer, manifestPath, objects, warnings } = pack(records, normalized, PROFILES[partitionProfile], canonicalApi, spend);
    const aliasPath = 'public-prayers-v1.json';
    const aliasText = canonical(alias) + '\n';
    requireValid(byteLength(aliasText) <= LIMITS.alias, 'Public prayer alias byte limit exceeded');
    spend(byteLength(aliasText));
    return {
      contractVersion: CONTRACT_VERSION, sourceProfile: FIXTURE_PROFILE, partitionProfile, policyVersion: POLICY_VERSION,
      manifest, pointer, objects, alias: aliasText, warnings,
      descriptors: {
        manifest: describe(manifestPath, manifest, sha256), pointer: describe('current.json', pointer, sha256),
        objects: Object.keys(objects).sort().map((path) => describe(path, objects[path], sha256)),
        alias: describe(aliasPath, aliasText, sha256),
      },
    };
  }
  function buildCanonicalInput(bytes) {
    requireValid(Buffer.isBuffer(bytes) && bytes.length <= LIMITS.total, 'Invalid or oversized canonical fixture envelope');
    // C1 rejects ambiguous forms (including duplicate keys) with a round trip.
    const input = parseCanonical(bytes);
    requireValid(keys(input, ['documents', 'release', 'snapshot']), 'Invalid canonical fixture envelope');
    return buildArtifacts(input);
  }
  return Object.freeze({ buildArtifacts, buildCanonicalInput });
}
