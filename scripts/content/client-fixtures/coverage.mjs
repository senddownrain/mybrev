// Coverage chain through the pinned C3 builder and trusted C2 policy:
// N, N+1 (one edit + one delete),
// N+2 compensation (rollbackCandidate). Profile A is the candidate; profile B
// is built only for the comparison in PROFILE_COMPARISON.json.
import * as canonicalApi from '../publisher/canonical.mjs';
import { createReleaseBuilder } from '../release-builder/builder.mjs';
import { objectPath, V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../release-builder/format.mjs';
import { compareReleases, parentOf, rollbackCandidate, verifyCandidateSync, verifyProjection } from '../release-builder/verify.mjs';
import { documentPolicy } from '../publisher/v1-profile.mjs';
import { COVERAGE, COVERAGE_CANARY, COVERAGE_PROTECTED_IDS, coverageInput } from './coverage-corpus.mjs';

const { canonical } = canonicalApi;
export const CDN = V1_HOSTING_PREFIX;
export const COVERAGE_PROFILES = Object.freeze(['A', 'B']);

export function coverageBuilder(partitionProfile) {
  return createReleaseBuilder({ canonicalApi, partitionProfile, policy: documentPolicy });
}

export function verifyBundle(bundle, partitionProfile, head) {
  const files = new Map(Object.entries(bundle.objects));
  const pointer = JSON.parse(bundle.pointer);
  files.set(`releases/${pointer.releaseSeq}-${pointer.manifest.sha256}.json`, bundle.manifest);
  return verifyCandidateSync({
    pointerBytes: Buffer.from(bundle.pointer), aliasBytes: Buffer.from(bundle.alias), head,
    read: (path) => Buffer.from(files.get(path) ?? ''), canonicalApi, partitionProfile,
  });
}

// N → N+1 → N+2. Returns bundles and verified states per profile.
export function runCoverageChain(partitionProfile) {
  const builder = coverageBuilder(partitionProfile);
  const first = builder.buildArtifacts(coverageInput(1));
  const v1 = verifyBundle(first, partitionProfile, null);
  verifyProjection(v1, builder.buildArtifacts(coverageInput(1)));
  const second = builder.buildArtifacts(coverageInput(2, parentOf(v1)));
  const v2 = verifyBundle(second, partitionProfile, parentOf(v1));
  const third = rollbackCandidate({ builder, historical: v1, head: v2, input: coverageInput(3, parentOf(v2), 1) });
  const v3 = verifyBundle(third, partitionProfile, parentOf(v2));
  return [[first, v1], [second, v2], [third, v3]];
}

// Raw bytes only: compressed lengths depend on the zlib build, so they cannot be checked bytes.
function stats(states) {
  const [[, v1], [, v2], [, v3]] = states;
  const objects = [...v1.objects.entries()];
  const shards = Object.fromEntries(Object.entries(v1.manifest.collections).map(([name, spec]) => [name, spec.objects.length]));
  return {
    objects: objects.length, shardsPerCollection: shards,
    raw: { manifest: v1.manifestBytes.length, objects: objects.reduce((sum, [, bytes]) => sum + bytes, 0),
      alias: v1.aliasBytes.length },
    coldGets: objects.length + 2,
    delta1to2: compareReleases(v1, v2), delta2to3: compareReleases(v2, v3, new Map([...v1.objects, ...v2.objects])),
  };
}

export function buildCoverage() {
  const out = [];
  const base = 'coverage-v1/';
  const comparison = {};
  for (const profile of COVERAGE_PROFILES) {
    const states = runCoverageChain(profile);
    const dir = `${base}profile-${profile.toLowerCase()}/`;
    for (const [bundle, verified] of states) {
      const seq = verified.manifest.releaseSeq;
      const pointer = verified.pointer;
      const publicFiles = [
        [`${dir}hosting/${CDN}releases/${seq}-${pointer.manifest.sha256}.json`, bundle.manifest],
        ...Object.entries(bundle.objects).map(([path, text]) => [`${dir}hosting/${CDN}${path}`, text]),
        [`${dir}states/${seq}/${CDN}current.json`, bundle.pointer],
        [`${dir}states/${seq}/${V1_HOSTING_ALIAS}`, bundle.alias],
      ];
      for (const [path, text] of publicFiles) {
        for (const marker of [COVERAGE_CANARY, ...COVERAGE_PROTECTED_IDS, 'closed-tag']) {
          if (text.includes(marker)) throw new Error(`Protected canary reached public bytes: ${path}`);
        }
        out.push([path, text]);
      }
      const records = Object.fromEntries(Object.entries(verified.records).map(([name, rows]) =>
        [name, Object.fromEntries([...rows.keys()].sort().map((id) => [id, rows.get(id)]))]));
      const lookup = JSON.parse(bundle.objects[objectPath(verified.manifest.lookup.sha256)]);
      out.push([`${dir}expected/${seq}.json`, canonical({
        status: 'SYNTHETIC', partitionProfile: profile, releaseSeq: seq, parent: verified.manifest.parent,
        restoresReleaseSeq: verified.manifest.restoresReleaseSeq ?? null, contentVersion: verified.manifest.contentVersion,
        pointer: { sha256: canonicalApi.sha256(verified.pointerBytes), bytes: verified.pointerBytes.length },
        manifest: pointer.manifest, alias: { path: V1_HOSTING_ALIAS, sha256: canonicalApi.sha256(verified.aliasBytes), bytes: verified.aliasBytes.length },
        lookup: verified.manifest.lookup, lookupEntries: lookup.entries,
        collections: Object.fromEntries(Object.entries(verified.manifest.collections).map(([name, spec]) =>
          [name, { count: spec.count, digest: spec.digest, objects: spec.objects }])),
      }) + '\n']);
      out.push([`${dir}expected/${seq}.records.json`, canonical(records) + '\n']);
    }
    comparison[profile] = stats(states);
  }
  // Synthetic source envelopes (contain protected canaries on purpose). Input only, never public bytes.
  for (const [seq, input] of [[1, coverageInput(1)], [2, coverageInput(2)], [3, coverageInput(3)]]) {
    out.push([`${base}source-synthetic-input/${seq}.json`, canonical(input) + '\n']);
  }
  out.push([`${base}COVERAGE.json`, canonical(COVERAGE) + '\n']);
  out.push([`${base}PROFILE_COMPARISON.json`, canonical({ status: 'SYNTHETIC', note:
    'Coverage corpus only; see HANDOFF for the verified-corpus measurements.',
  profiles: comparison }) + '\n']);
  return out;
}
