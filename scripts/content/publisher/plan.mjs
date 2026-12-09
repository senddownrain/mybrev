import { applyPlan, planFieldPatch, valueHash } from '../../liturgy/lib/field-patch.mjs';
import { canonical, digest, exactKeys, isSha, requireCondition, same } from './canonical.mjs';
import {
  artifactIndex, checkContent, ENVIRONMENT, FIELDS, fixtureArtifacts, GUARD_VERSION,
  POLICY_VERSION, projection, validateGuards, validateProjection, validateValue,
} from './fixture.mjs';

export const INTEGRATIONS = Object.freeze({ checkContent, buildArtifacts: fixtureArtifacts });
export const LIMITS = Object.freeze({
  documents: 2, operations: 2, snapshotBytes: 8192, planBytes: 8192, artifactBytes: 4096,
  attemptsPerStep: 3, millisecondsPerRun: 5000,
});
export const fixtureId = (id) => typeof id === 'string' && /^fixture-[a-z0-9][a-z0-9-]{0,30}$/u.test(id);

export function validateApproval(plan, approvedSha, stateId, implementation) {
  requireCondition(isSha(approvedSha), 'A separate approved SHA-256 is required');
  requireCondition(plan?.schemaVersion === 1 && plan.environment === ENVIRONMENT && plan.stateId === stateId
    && fixtureId(stateId) && isSha(implementation) && plan.implementation === implementation,
  'Plan schema, environment, state identity or implementation mismatch');
  requireCondition(plan.policyVersion === POLICY_VERSION && plan.guardVersion === GUARD_VERSION,
    'Plan policy or guard version mismatch');
  requireCondition(plan.compensates === null || isSha(plan.compensates), 'Invalid compensation receipt reference');
  requireCondition(Buffer.byteLength(canonical(plan)) <= LIMITS.planBytes, 'Plan byte budget exceeded');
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

function validateSnapshot(snapshot, services) {
  requireCondition(exactKeys(snapshot, ['stateId', 'legacy', 'cdn', 'lastReservedSeq'])
    && fixtureId(snapshot.stateId), 'Invalid fixture snapshot identity');
  requireCondition(Buffer.byteLength(canonical(snapshot)) <= LIMITS.snapshotBytes, 'Snapshot byte budget exceeded');
  const { legacy, cdn, lastReservedSeq } = snapshot;
  requireCondition(exactKeys(legacy, ['revision', 'documents', 'guards', 'manifest'])
    && exactKeys(cdn, ['release', 'bundle'])
    && exactKeys(cdn.release, ['releaseSeq', 'parent', 'restoresReleaseSeq']), 'Invalid fixture snapshot shape');
  validateGuards(legacy.guards);
  validateProjection(legacy.documents, services.checkContent);
  const manifest = { revision: legacy.revision, sha256: digest(projection(legacy.documents)) };
  requireCondition(Number.isSafeInteger(legacy.revision) && legacy.revision > 0 && same(legacy.manifest, manifest),
    'Legacy manifest baseline disagrees with snapshot');
  requireCondition(Number.isSafeInteger(cdn.release.releaseSeq) && cdn.release.releaseSeq > 0
    && Number.isSafeInteger(lastReservedSeq) && lastReservedSeq >= cdn.release.releaseSeq,
  'Invalid CDN sequence baseline');
  return artifactIndex(cdn.bundle, legacy.documents, cdn.release).manifest;
}

function planOperations(changes, documents) {
  requireCondition(Array.isArray(changes) && changes.length > 0 && changes.length <= LIMITS.operations,
    'Operation count exceeds the fixture budget or is empty');
  const paths = new Set();
  const operations = changes.map((edit) => {
    requireCondition(exactKeys(edit, ['kind', 'path', 'field', 'value']) && edit.kind === 'set'
      && Object.hasOwn(FIELDS, edit.path) && FIELDS[edit.path] === edit.field,
    'Unsupported operation or field mask');
    requireCondition(!paths.has(edit.path), 'Overlapping or repeated field mask');
    paths.add(edit.path);
    validateValue(edit.path, edit.value);
    const record = documents[edit.path];
    const before = record.data[edit.field];
    requireCondition(before !== edit.value, 'Operation has no effect');
    return {
      kind: edit.kind, path: edit.path, fieldMask: [edit.field],
      precondition: { revision: record.revision, sha256: digest(record.data) }, before, after: edit.value,
    };
  });
  return operations.sort((left, right) => left.path < right.path ? -1 : 1);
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

export function editsFromPlan(plan, value = 'after') {
  requireCondition(Array.isArray(plan.operations) && plan.operations.length <= LIMITS.operations, 'Invalid operations');
  return plan.operations.map((operation) => {
    requireCondition(exactKeys(operation, ['kind', 'path', 'fieldMask', 'precondition', 'before', 'after'])
      && Array.isArray(operation.fieldMask) && operation.fieldMask.length === 1, 'Invalid operation or field mask');
    return { kind: operation.kind, path: operation.path, field: operation.fieldMask[0], value: operation[value] };
  });
}

export function buildPlan(snapshot, task, implementation, services = INTEGRATIONS, compensation = null) {
  requireCondition(exactKeys(task, ['schemaVersion', 'edits']) && task.schemaVersion === 1
    && isSha(implementation), 'Invalid task schema or implementation identity');
  const manifest = validateSnapshot(snapshot, services);
  const { legacy, cdn, lastReservedSeq, stateId } = snapshot;
  const operations = planOperations(task.edits, legacy.documents);
  const documents = { ...legacy.documents };
  for (const operation of operations) documents[operation.path] = afterOperation(documents[operation.path], operation);
  validateProjection(documents, services.checkContent);
  const release = {
    releaseSeq: lastReservedSeq + 1,
    parent: { releaseSeq: cdn.release.releaseSeq, sha256: manifest.sha256 },
    restoresReleaseSeq: compensation?.restoresReleaseSeq ?? null,
  };
  requireCondition(Number.isSafeInteger(release.releaseSeq) && Number.isSafeInteger(legacy.revision + operations.length)
    && Object.values(documents).every(({ revision }) => Number.isSafeInteger(revision)), 'Fixture revision exhausted');
  const candidate = buildCandidate(documents, release, services);
  const plan = {
    schemaVersion: 1, environment: ENVIRONMENT, stateId, implementation,
    policyVersion: POLICY_VERSION, guardVersion: GUARD_VERSION,
    snapshot: { sha256: digest(snapshot), revision: legacy.revision, complete: true, documentCount: Object.keys(documents).length },
    baseline: {
      legacy: legacy.manifest, head: release.parent, lastReservedSeq,
      guards: digest(legacy.guards), documentRevisions: Object.fromEntries(
        Object.entries(legacy.documents).map(([path, record]) => [path, record.revision])),
    },
    release, operations, artifacts: candidate.artifacts, compensates: compensation?.approvedSha ?? null,
    budget: { limits: LIMITS, documents: Object.keys(documents).length, operations: operations.length,
      artifactBytes: candidate.bytes },
  };
  const approvedSha = digest(plan);
  validateApproval(plan, approvedSha, stateId, implementation);
  return { plan, approvedSha };
}
