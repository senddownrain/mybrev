import { applyPlan, planFieldPatch, valueHash } from '../../liturgy/lib/field-patch.mjs';
import { canonical, digest, exactKeys, isSha, requireCondition, same } from './canonical.mjs';
import { artifactIndex, checkContent, fixtureArtifacts } from './fixture.mjs';
import { FIXTURE, LIMITS, withLegacyManifest } from './profile.mjs';

export const INTEGRATIONS = Object.freeze({ checkContent, buildArtifacts: fixtureArtifacts });
export { fixtureId, LIMITS } from './profile.mjs';

export function validateApproval(plan, approvedSha, stateId, implementation, profile = FIXTURE) {
  requireCondition(isSha(approvedSha), 'A separate approved SHA-256 is required');
  requireCondition(plan?.schemaVersion === profile.schemaVersion && plan.environment === profile.name && plan.stateId === stateId
    && profile.isStateId(stateId) && isSha(implementation) && plan.implementation === implementation,
  'Plan schema, environment, state identity or implementation mismatch');
  requireCondition(plan.policyVersion === profile.policyVersion && plan.guardVersion === profile.guardVersion,
    'Plan policy or guard version mismatch');
  requireCondition(plan.compensates === null || isSha(plan.compensates), 'Invalid compensation receipt reference');
  requireCondition(Buffer.byteLength(canonical(plan)) <= profile.limits.planBytes, 'Plan byte budget exceeded');
  requireCondition(digest(plan) === approvedSha, 'Plan does not match the approved SHA');
}

export function buildCandidate(documents, release, services) {
  requireCondition(typeof services.buildArtifacts === 'function', 'Required artifact provider is unavailable');
  const bundle = services.buildArtifacts({ documents: structuredClone(documents), release: structuredClone(release) });
  const artifacts = artifactIndex(bundle, documents, release);
  const bytes = artifacts.manifest.bytes + artifacts.objects.reduce((sum, item) => sum + item.bytes, 0);
  requireCondition(bytes <= LIMITS.artifactBytes, 'Artifact byte budget exceeded');
  return { bundle, artifacts, bytes };
}

function validateSnapshot(snapshot, services, profile) {
  requireCondition(exactKeys(snapshot, ['stateId', 'legacy', 'cdn', 'lastReservedSeq'])
    && profile.isStateId(snapshot.stateId), 'Invalid fixture snapshot identity');
  requireCondition(Buffer.byteLength(canonical(snapshot)) <= profile.limits.snapshotBytes, 'Snapshot byte budget exceeded');
  const { legacy, cdn, lastReservedSeq } = snapshot;
  const artifacts = profile.validateSource(legacy, cdn, services);
  requireCondition(Number.isSafeInteger(legacy.revision) && legacy.revision > 0
    && same(legacy.manifest, withLegacyManifest(legacy, profile).manifest), 'Legacy manifest baseline disagrees with snapshot');
  requireCondition(Object.keys(legacy.documents).length <= profile.limits.documents
    && Number.isSafeInteger(cdn.release.releaseSeq) && cdn.release.releaseSeq > 0
    && Number.isSafeInteger(lastReservedSeq) && lastReservedSeq >= cdn.release.releaseSeq,
  'Invalid CDN sequence baseline');
  return artifacts;
}

function planOperations(changes, documents, profile) {
  requireCondition(Array.isArray(changes) && changes.length > 0 && changes.length <= profile.limits.operations,
    'Operation count exceeds the fixture budget or is empty');
  const paths = new Set();
  const operations = changes.map((edit) => {
    requireCondition(exactKeys(edit, ['kind', 'path', 'field', 'value']) && edit.kind === 'set'
      && Object.hasOwn(profile.fields, edit.path) && profile.fields[edit.path] === edit.field,
    'Unsupported operation or field mask');
    requireCondition(!paths.has(edit.path), 'Overlapping or repeated field mask');
    paths.add(edit.path);
    profile.validateValue(edit.path, edit.value);
    const record = documents[edit.path];
    requireCondition(record && Object.hasOwn(record.data, edit.field), 'Missing field preimage');
    const before = record.data[edit.field];
    if (before === edit.value) {
      requireCondition(profile !== FIXTURE, 'Operation has no effect');
      return null;
    }
    return {
      kind: edit.kind, path: edit.path, fieldMask: [edit.field],
      precondition: { revision: record.revision, sha256: digest(record.data) }, before, after: edit.value,
    };
  });
  return operations.filter(Boolean).sort((left, right) => left.path < right.path ? -1 : 1);
}

export function afterOperation(record, operation) {
  const { path, precondition, before, after } = operation;
  const [collection, document] = path.split('/');
  const [field] = operation.fieldMask;
  requireCondition(record.revision === precondition.revision && digest(record.data) === precondition.sha256
    && record.data[field] === before, 'Document revision or preimage changed', 'conflict');
  const documents = new Map([[path, record.data]]);
  const patch = planFieldPatch({ changes: [{
    collection, document, field, before, after, beforeSha256: valueHash(before), afterSha256: valueHash(after),
  }] }, documents);
  applyPlan(patch, documents);
  return { revision: record.revision + 1, data: documents.get(path) };
}

export function editsFromPlan(plan, value = 'after', profile = FIXTURE) {
  requireCondition(Array.isArray(plan.operations) && plan.operations.length <= profile.limits.operations, 'Invalid operations');
  return plan.operations.map((operation) => {
    requireCondition(exactKeys(operation, ['kind', 'path', 'fieldMask', 'precondition', 'before', 'after'])
      && Array.isArray(operation.fieldMask) && operation.fieldMask.length === 1, 'Invalid operation or field mask');
    return { kind: operation.kind, path: operation.path, field: operation.fieldMask[0], value: operation[value] };
  });
}

export function preparePlan(snapshot, task, implementation, services = INTEGRATIONS, compensation = null, profile = FIXTURE) {
  requireCondition(exactKeys(task, ['schemaVersion', 'edits']) && task.schemaVersion === 1
    && isSha(implementation), 'Invalid task schema or implementation identity');
  const baseArtifacts = validateSnapshot(snapshot, services, profile);
  const { legacy, cdn, lastReservedSeq, stateId } = snapshot;
  const operations = planOperations(task.edits, legacy.documents, profile);
  if (!operations.length) {
    requireCondition(!compensation, 'Compensation has no eligible legacy change');
    return { noChange: true };
  }
  const expected = structuredClone(legacy);
  for (const operation of operations) {
    expected.documents[operation.path] = afterOperation(expected.documents[operation.path], operation);
    profile.advance(expected);
  }
  const compatibilityParent = { releaseSeq: cdn.release.releaseSeq, sha256: baseArtifacts.manifest.sha256 };
  const release = profile.release({ compatibilityParent, lastReservedSeq, compensation, legacy: expected });
  requireCondition(Number.isSafeInteger(release.releaseSeq) && Number.isSafeInteger(expected.revision)
    && Object.values(expected.documents).every(({ revision }) => Number.isSafeInteger(revision)), 'Fixture revision exhausted');
  const candidate = profile.build(expected, release, services);
  requireCondition(candidate.bytes <= profile.limits.artifactBytes, 'Artifact byte budget exceeded');
  if (baseArtifacts.contentVersion && baseArtifacts.contentVersion === candidate.artifacts.contentVersion) {
    requireCondition(!compensation, 'Compensation has no eligible public content change');
    return { noChange: true };
  }
  profile.verifyCompensation?.(candidate.artifacts, compensation);
  const plan = {
    schemaVersion: profile.schemaVersion, environment: profile.name, stateId, implementation,
    policyVersion: profile.policyVersion, guardVersion: profile.guardVersion, ...profile.seal,
    snapshot: { sha256: digest(snapshot), revision: legacy.revision, complete: true,
      documentCount: Object.keys(expected.documents).length, ...profile.snapshotFacts(legacy) },
    baseline: {
      legacy: legacy.manifest, head: release.parent, lastReservedSeq,
      guards: digest(legacy.guards), documentRevisions: Object.fromEntries(
        Object.entries(legacy.documents).map(([path, record]) => [path, record.revision])),
    },
    release, operations, artifacts: candidate.artifacts, compensates: compensation?.approvedSha ?? null,
    budget: { limits: profile.limits, documents: Object.keys(expected.documents).length, operations: operations.length,
      artifactBytes: candidate.bytes },
  };
  const approvedSha = digest(plan);
  validateApproval(plan, approvedSha, stateId, implementation, profile);
  return { plan, approvedSha, candidate };
}

export function buildPlan(...args) {
  const { candidate: _candidate, ...sealed } = preparePlan(...args);
  return sealed;
}
