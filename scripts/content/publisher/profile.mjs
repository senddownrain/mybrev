import { digest, exactKeys, requireCondition } from './canonical.mjs';
import {
  artifactIndex, ENVIRONMENT, FIELDS, fixtureSnapshot, GUARD_VERSION,
  POLICY_VERSION, projection, validateGuards, validateProjection, validateValue,
} from './fixture.mjs';

export const LIMITS = Object.freeze({
  documents: 2, operations: 2, snapshotBytes: 8192, planBytes: 8192, artifactBytes: 4096,
  attemptsPerStep: 3, millisecondsPerRun: 5000,
});
export const fixtureId = (id) => typeof id === 'string' && /^fixture-[a-z0-9][a-z0-9-]{0,30}$/u.test(id);

export function fixtureCandidate(documents, release, services) {
  requireCondition(typeof services.buildArtifacts === 'function', 'Required artifact provider is unavailable');
  const bundle = services.buildArtifacts({ documents: structuredClone(documents), release: structuredClone(release) });
  const artifacts = artifactIndex(bundle, documents, release);
  const bytes = artifacts.manifest.bytes + artifacts.objects.reduce((sum, item) => sum + item.bytes, 0);
  requireCondition(bytes <= LIMITS.artifactBytes, 'Artifact byte budget exceeded');
  return { bundle, artifacts, bytes };
}

export const FIXTURE = Object.freeze({
  name: ENVIRONMENT,
  schemaVersion: 1,
  storeVersion: 1,
  policyVersion: POLICY_VERSION,
  guardVersion: GUARD_VERSION,
  limits: LIMITS,
  isStateId: fixtureId,
  bootstrap: fixtureSnapshot,
  fields: FIELDS,
  validateValue,
  advance(legacy) { legacy.revision += 1; },
  legacyDigest: (legacy) => digest(projection(legacy.documents)),
  snapshotFacts: () => ({}),
  validateSource(legacy, cdn, services) {
    requireCondition(exactKeys(legacy, ['revision', 'documents', 'guards', 'manifest'])
      && exactKeys(cdn, ['release', 'bundle'])
      && exactKeys(cdn.release, ['releaseSeq', 'parent', 'restoresReleaseSeq']), 'Invalid fixture snapshot shape');
    validateGuards(legacy.guards);
    validateProjection(legacy.documents, services.checkContent);
    return artifactIndex(cdn.bundle, legacy.documents, cdn.release);
  },
  release({ compatibilityParent, lastReservedSeq, compensation }) {
    return {
      releaseSeq: lastReservedSeq + 1, parent: compatibilityParent,
      restoresReleaseSeq: compensation?.restoresReleaseSeq ?? null,
    };
  },
  build(legacy, release, services) {
    validateProjection(legacy.documents, services.checkContent);
    const candidate = fixtureCandidate(legacy.documents, release, services);
    return { ...candidate, cdn: { release, bundle: candidate.bundle } };
  },
  readback(cdn, legacy) { return artifactIndex(cdn.bundle, legacy.documents, cdn.release); },
});

export function withLegacyManifest(legacy, profile) {
  return { ...legacy, manifest: { revision: legacy.revision, sha256: profile.legacyDigest(legacy) } };
}
