import { performance } from 'node:perf_hooks';
import { applyPlan, planFieldPatch, valueHash } from '../../liturgy/lib/field-patch.mjs';
import { canonical, digest, exactKeys, isSha, requireCondition, same } from './canonical.mjs';
import { checkContent, fixtureArtifacts } from './fixture.mjs';
import { FIXTURE, withLegacyManifest } from './profile.mjs';

export const INTEGRATIONS = Object.freeze({ checkContent, buildArtifacts: fixtureArtifacts });
export { fixtureCandidate as buildCandidate, fixtureId, LIMITS } from './profile.mjs';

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

function validateSnapshot(snapshot, services, profile) {
  requireCondition(exactKeys(snapshot, ['stateId', 'legacy', 'cdn', 'lastReservedSeq'])
    && profile.isStateId(snapshot.stateId), 'Invalid fixture snapshot identity');
  requireCondition(Buffer.byteLength(canonical(snapshot)) <= profile.limits.snapshotBytes, 'Snapshot byte budget exceeded');
  const { legacy, cdn, lastReservedSeq } = snapshot;
  const artifacts = profile.validateSource(legacy, cdn, services);
  requireCondition(Number.isSafeInteger(legacy.revision) && legacy.revision > 0
    && same(legacy.manifest, withLegacyManifest(legacy, profile).manifest), 'Legacy manifest baseline disagrees with snapshot');
  const first = profile.bootstrapRelease === true && cdn.release === null && lastReservedSeq === 0;
  requireCondition(Object.keys(legacy.documents).length <= profile.limits.documents
    && (first || (Number.isSafeInteger(cdn.release?.releaseSeq) && cdn.release.releaseSeq > 0
    && Number.isSafeInteger(lastReservedSeq) && lastReservedSeq >= cdn.release.releaseSeq)),
  'Invalid CDN sequence baseline');
  return artifacts;
}

function planOperations(changes, documents, profile, first) {
  requireCondition(Array.isArray(changes) && (changes.length > 0 || first) && changes.length <= profile.limits.operations,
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

export function applyOperation(legacy, op, profile) {
  let evidence;
  if (profile.projectBatch) evidence = profile.projectBatch(legacy, op);
  else {
    evidence = afterOperation(legacy.documents[op.path], op);
    legacy.documents[op.path] = evidence;
  }
  profile.advance(legacy);
  return evidence;
}

export function editsFromPlan(plan, value = 'after', profile = FIXTURE) {
  requireCondition(Array.isArray(plan.operations) && plan.operations.length <= profile.limits.operations, 'Invalid operations');
  if (profile.projectBatch) return plan.operations[0].edits;
  return plan.operations.map((operation) => {
    requireCondition(exactKeys(operation, ['kind', 'path', 'fieldMask', 'precondition', 'before', 'after'])
      && Array.isArray(operation.fieldMask) && operation.fieldMask.length === 1, 'Invalid operation or field mask');
    return { kind: operation.kind, path: operation.path, field: operation.fieldMask[0], value: operation[value] };
  });
}

export function preparePlan(snapshot, task, implementation, services = INTEGRATIONS, compensation = null, profile = FIXTURE) {
  const started = performance.now();
  requireCondition(exactKeys(task, ['schemaVersion', 'edits']) && task.schemaVersion === 1
    && isSha(implementation), 'Invalid task schema or implementation identity');
  const baseArtifacts = validateSnapshot(snapshot, services, profile);
  const { legacy, cdn, lastReservedSeq, stateId } = snapshot;
  const first = profile.bootstrapRelease === true && cdn.release === null;
  requireCondition(!first || (Array.isArray(task.edits) && !task.edits.length && !compensation), 'Initial V1 publication must preserve the legacy source');
  const operations = profile.planBatch ? profile.planBatch(task.edits, compensation)
    : planOperations(task.edits, legacy.documents, profile, first);
  if (!operations.length && !first) {
    requireCondition(!compensation, 'Compensation has no eligible legacy change');
    return { noChange: true };
  }
  const expected = structuredClone(legacy);
  for (const operation of operations) {
    applyOperation(expected, operation, profile);
  }
  const compatibilityParent = first ? null : { releaseSeq: cdn.release.releaseSeq, sha256: baseArtifacts.manifest.sha256 };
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
  const diff = profile.compare?.(cdn, candidate.cdn);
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
    ...(candidate.legacyAlias && { legacySha: candidate.legacyAlias.sha }),
    release, operations, artifacts: candidate.artifacts, ...(diff && { diff }), compensates: compensation?.approvedSha ?? null,
    budget: { limits: profile.limits, documents: Object.keys(expected.documents).length, operations: operations.length,
      ...(profile.planBatch && { prayerEdits: task.edits.length, catalogWrites: operations[0].catalog?.operations.length ?? 0 }),
      artifactBytes: candidate.bytes },
  };
  const approvedSha = digest(plan);
  requireCondition(performance.now() - started <= profile.limits.millisecondsPerRun, 'Plan time budget exhausted', 'budget');
  validateApproval(plan, approvedSha, stateId, implementation, profile);
  return { plan, approvedSha, candidate };
}

export function buildPlan(...args) {
  const { candidate: _candidate, ...sealed } = preparePlan(...args);
  return sealed;
}
