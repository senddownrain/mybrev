import { performance } from 'node:perf_hooks';
import { digest, PublisherError, requireCondition, same } from './canonical.mjs';
import { artifactIndex, ENVIRONMENT, projection } from './fixture.mjs';
import { readSnapshot } from './local-store.mjs';
import {
  afterOperation, buildCandidate, buildPlan, editsFromPlan, INTEGRATIONS, LIMITS, validateApproval,
} from './plan.mjs';

const journalKey = (sha) => 'journal/' + sha;
const proofKey = (sha, step) => 'proof/' + sha + '/' + step;
const taskFrom = (plan, value) => ({ schemaVersion: 1, edits: editsFromPlan(plan, value) });
const inDoubt = (condition, message) => requireCondition(condition, message, 'reconciliation-required');
const conflict = (condition, message) => requireCondition(condition, message, 'conflict');

export function assertFence(control, approvedSha, epoch) {
  requireCondition(control.active === approvedSha && control.epoch === epoch, 'Writer epoch expired', 'conflict');
}

function completedLegacy(legacy) {
  return { ...legacy, manifest: { revision: legacy.revision, sha256: digest(projection(legacy.documents)) } };
}

function compensationFor(tx, snapshot, previousSha) {
  const source = tx.get(journalKey(previousSha));
  conflict(source?.phase === 'completed' && source.receipt?.approvedSha === previousSha
    && snapshot.cdn.release.releaseSeq === source.plan.release.releaseSeq
    && digest(snapshot.legacy) === source.receipt.legacySha256
    && digest(snapshot.cdn) === source.receipt.cdnSha256
    && tx.get('control').active === null, 'Current state is incompatible with the confirmed receipt');
  return { source, approval: { approvedSha: previousSha, restoresReleaseSeq: source.plan.release.parent.releaseSeq } };
}

export function buildRollback(store, previousSha, implementation, services = INTEGRATIONS) {
  requireCondition(typeof previousSha === 'string' && /^[a-f0-9]{64}$/u.test(previousSha), 'A receipt SHA is required');
  return store.read((tx) => {
    const snapshot = readSnapshot(tx, store.stateId);
    const { source, approval } = compensationFor(tx, snapshot, previousSha);
    return buildPlan(snapshot, taskFrom(source.plan, 'before'), implementation, services, approval);
  });
}

// Reconcile both sides before each mutation. Exact expected state includes all
// documents, guards and revisions. Matching values without a proof cannot advance.
function reconcile(tx, entry, candidate, epoch) {
  const { approvedSha, plan, baseline } = entry;
  const currentLegacy = tx.get('legacy');
  const currentCdn = tx.get('cdn');
  const proof = (step, expected) => {
    const evidence = tx.get(proofKey(approvedSha, step));
    if (evidence === null) return false;
    inDoubt(evidence.epoch > 0 && evidence.epoch <= epoch && evidence.sha256 === digest(expected),
      'Stored commit evidence disagrees with the approved operation');
    return true;
  };
  const expected = structuredClone(baseline.legacy);
  let confirmed = 0;
  for (const [index, operation] of plan.operations.entries()) {
    const record = afterOperation(expected.documents[operation.path], operation);
    if (!proof('op-' + index, record)) continue;
    inDoubt(confirmed === index, 'Commit evidence has a gap');
    expected.documents[operation.path] = record;
    expected.revision += 1;
    confirmed += 1;
  }
  const finished = completedLegacy(expected);
  const manifest = proof('manifest', finished.manifest);
  const legacy = manifest ? finished : expected;
  const cdn = { release: plan.release, bundle: candidate.bundle };
  const activated = proof('head', cdn);
  inDoubt(confirmed >= entry.confirmed && (!entry.manifest || manifest) && (!entry.activated || activated)
    && (!manifest || confirmed === plan.operations.length) && (!activated || manifest), 'Commit evidence regressed');
  inDoubt(same(legacy, currentLegacy) && same(activated ? cdn : baseline.cdn, currentCdn),
    'Local state has changed without matching commit evidence');
  return { confirmed, legacy, manifest, activated, cdn, currentCdn };
}

function reserve(store, plan, approvedSha, implementation, services, resume) {
  return store.update((tx) => {
    const control = tx.get('control');
    const previous = tx.get(journalKey(approvedSha));
    const completed = previous?.phase === 'completed';
    requireCondition(!resume || previous, 'No unfinished journal to resume');
    if (!completed) conflict(control.active === null || control.active === approvedSha,
      'Another plan owns the fixture reservation');
    if (previous && !completed) {
      conflict(control.active === approvedSha && control.lastReservedSeq === plan.release.releaseSeq,
        'Fixture reservation no longer belongs to this plan');
      conflict(previous.phase !== 'reconciliation-required', 'Journal requires manual reconciliation');
    }
    const baseline = previous?.baseline ?? readSnapshot(tx, store.stateId);
    const rollback = !previous && plan.compensates !== null ? compensationFor(tx, baseline, plan.compensates) : null;
    const compensation = previous?.compensation ?? rollback?.approval ?? null;
    verifyAgainstSnapshot(baseline, plan, approvedSha, implementation, services,
      rollback ? taskFrom(rollback.source.plan, 'before') : taskFrom(plan), compensation);
    if (completed) return previous;

    const epoch = control.epoch + 1;
    conflict(Number.isSafeInteger(epoch), 'Fixture epoch exhausted');
    const entry = {
      ...(previous ?? { approvedSha, plan, baseline, compensation, phase: 'reserved',
        confirmed: 0, manifest: false, activated: false, attempts: {}, receipt: null }),
      epoch, issue: null,
    };
    tx.set('control', { lastReservedSeq: plan.release.releaseSeq, active: approvedSha, epoch });
    tx.set(journalKey(approvedSha), entry);
    return entry;
  });
}

export function verifyAgainstSnapshot(snapshot, plan, approvedSha, implementation, services = INTEGRATIONS,
  task = taskFrom(plan), compensation = null) {
  conflict(digest(snapshot) === plan.snapshot?.sha256, 'Snapshot baseline has changed');
  const rebuilt = buildPlan(snapshot, task, implementation, services, compensation);
  requireCondition(rebuilt.approvedSha === approvedSha, 'Plan is outside the authorized fixture contract');
}

function nextStep(entry, state) {
  if (state.confirmed < entry.plan.operations.length) return 'op-' + state.confirmed;
  if (!state.manifest) return 'manifest';
  return state.activated ? 'receipt' : 'head';
}

function commitStep(tx, entry, state, step) {
  if (step === 'head') {
    tx.set('cdn', state.cdn);
    return state.cdn;
  }
  if (step === 'manifest') {
    const legacy = completedLegacy(state.legacy);
    tx.set('legacy', legacy);
    return legacy.manifest;
  }
  const operation = entry.plan.operations[state.confirmed];
  const record = afterOperation(state.legacy.documents[operation.path], operation);
  state.legacy.documents[operation.path] = record;
  state.legacy.revision += 1;
  tx.set('legacy', state.legacy);
  return record;
}

function complete(tx, entry, state) {
  const artifacts = artifactIndex(state.currentCdn.bundle, state.legacy.documents, state.currentCdn.release);
  inDoubt(same(entry.plan.artifacts, artifacts), 'Readback does not match approved artifact hashes');
  const receipt = {
    schemaVersion: 1, environment: ENVIRONMENT, stateId: entry.plan.stateId, approvedSha: entry.approvedSha,
    implementation: entry.plan.implementation, snapshot: entry.plan.snapshot, artifacts,
    release: entry.plan.release, legacy: state.legacy.manifest, legacySha256: digest(state.legacy),
    cdnSha256: digest(state.currentCdn), confirmedOperations: state.confirmed, verifiedAt: new Date().toISOString(),
  };
  tx.set(journalKey(entry.approvedSha), { ...entry, phase: 'completed', pendingStep: null, receipt });
  tx.set('control', { ...tx.get('control'), active: null });
  return receipt;
}

export function publish(store, plan, approvedSha, {
  apply = false, resume = false, implementation, services = INTEGRATIONS, afterCommit, beforeCommit,
} = {}) {
  requireCondition(apply === true, 'An explicit --apply is required');
  validateApproval(plan, approvedSha, store.stateId, implementation);
  const started = performance.now();
  const entry = reserve(store, plan, approvedSha, implementation, services, resume);
  if (entry.receipt) return entry.receipt;
  const update = (run) => store.update((tx) => {
    assertFence(tx.get('control'), approvedSha, entry.epoch);
    return run(tx, tx.get(journalKey(approvedSha)));
  });
  try {
    const documents = { ...entry.baseline.legacy.documents };
    for (const op of plan.operations) documents[op.path] = afterOperation(documents[op.path], op);
    const candidate = buildCandidate(documents, plan.release, services);
    requireCondition(same(candidate.artifacts, plan.artifacts), 'Candidate artifact hashes changed');
    for (let count = 0; count <= LIMITS.operations + 2; count += 1) {
      const step = update((tx, journal) => {
        requireCondition(performance.now() - started <= LIMITS.millisecondsPerRun, 'Run time budget exhausted', 'budget');
        const state = reconcile(tx, journal, candidate, entry.epoch);
        const step = nextStep(journal, state);
        const attempts = (journal.attempts[step] ?? 0) + 1;
        requireCondition(attempts <= LIMITS.attemptsPerStep, 'Commit retry budget exhausted', 'budget');
        tx.set(journalKey(approvedSha), {
          ...journal, phase: step === 'receipt' ? 'readback' : 'applying', pendingStep: step,
          confirmed: state.confirmed, manifest: state.manifest, activated: state.activated,
          attempts: { ...journal.attempts, [step]: attempts },
        });
        return step;
      });
      beforeCommit?.(step);
      const receipt = update((tx, journal) => {
        requireCondition(performance.now() - started <= LIMITS.millisecondsPerRun, 'Run time budget exhausted', 'budget');
        const state = reconcile(tx, journal, candidate, entry.epoch);
        inDoubt(nextStep(journal, state) === step, 'Commit step changed');
        if (step === 'receipt') return complete(tx, journal, state);
        const result = commitStep(tx, journal, state, step);
        tx.set(proofKey(approvedSha, step), { epoch: entry.epoch, sha256: digest(result) });
        return null;
      });
      afterCommit?.(step);
      if (receipt) return receipt;
    }
  } catch (error) {
    const issue = error instanceof PublisherError ? error.code : 'unconfirmed';
    store.update((tx) => {
      const control = tx.get('control');
      if (control.active !== approvedSha || control.epoch !== entry.epoch) return;
      const journal = tx.get(journalKey(approvedSha));
      const phase = issue === 'reconciliation-required' ? issue : journal.phase;
      tx.set(journalKey(approvedSha), { ...journal, phase, issue });
    });
    if (error instanceof PublisherError) throw error;
    throw new PublisherError(issue, 'Commit result is unconfirmed. Reopen state to verify evidence.');
  }
  throw new PublisherError('budget', 'Commit step budget exhausted');
}

export function publisherStatus(store, approvedSha) {
  return store.read(({ get }) => {
    const entry = get(journalKey(approvedSha));
    return entry ? {
      phase: entry.phase, issue: entry.issue, epoch: entry.epoch, releaseSeq: entry.plan.release.releaseSeq,
      confirmedOperations: entry.confirmed, operations: entry.plan.operations.length,
      legacyConfirmed: entry.manifest, headConfirmed: entry.activated, pendingStep: entry.pendingStep ?? null,
    } : { phase: 'planned' };
  });
}
