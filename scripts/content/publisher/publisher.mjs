import { performance } from 'node:perf_hooks';
import { canonical, digest, parseCanonical, PublisherError, requireCondition, same } from './canonical.mjs';
import { FIXTURE, withLegacyManifest } from './profile.mjs';
import { readSnapshot } from './local-store.mjs';
import {
  afterOperation, editsFromPlan, INTEGRATIONS, preparePlan, validateApproval,
} from './plan.mjs';

const journalKey = (sha) => 'journal/' + sha;
const proofKey = (sha, step) => 'proof/' + sha + '/' + step;
const taskFrom = (plan, value, profile) => ({ schemaVersion: 1, edits: editsFromPlan(plan, value, profile) });
const inDoubt = (condition, message) => requireCondition(condition, message, 'reconciliation-required');
const conflict = (condition, message) => requireCondition(condition, message, 'conflict');

export function assertFence(control, approvedSha, epoch) {
  requireCondition(control.active === approvedSha && control.epoch === epoch, 'Writer epoch expired', 'conflict');
}

function compensationFor(tx, snapshot, previousSha, profile) {
  const source = tx.get(journalKey(previousSha));
  conflict(source?.phase === 'completed' && source.receipt?.approvedSha === previousSha
    && digest(source.plan) === previousSha
    && snapshot.cdn.release.releaseSeq === source.plan.release.releaseSeq
    && digest(snapshot.legacy) === source.receipt.legacySha256
    && digest(snapshot.cdn) === source.receipt.cdnSha256
    && tx.get('control').active === null, 'Current state is incompatible with the confirmed receipt');
  return { source, approval: {
    approvedSha: previousSha, restoresReleaseSeq: source.plan.release.parent.releaseSeq,
    ...profile.compensation?.(tx, source.baseline.cdn),
  } };
}

export function buildRollback(store, previousSha, implementation, services = INTEGRATIONS) {
  const { candidate: _candidate, ...sealed } = prepareRollback(store, previousSha, implementation, services);
  return sealed;
}

export function prepareRollback(store, previousSha, implementation, services = INTEGRATIONS) {
  requireCondition(typeof previousSha === 'string' && /^[a-f0-9]{64}$/u.test(previousSha), 'A receipt SHA is required');
  return store.read((tx) => {
    const { profile } = store;
    const snapshot = readSnapshot(tx, store.stateId, profile);
    const { source, approval } = compensationFor(tx, snapshot, previousSha, profile);
    return preparePlan(snapshot, taskFrom(source.plan, 'before', profile), implementation, services, approval, profile);
  });
}

// Reconcile both sides before each mutation. Exact expected state includes all
// documents, guards and revisions. Matching values without a proof cannot advance.
function reconcile(tx, entry, candidate, epoch, profile) {
  const { approvedSha, plan, baseline } = entry;
  const currentLegacy = tx.get('legacy');
  const currentCdn = profile.readCdn ? profile.readCdn(tx) : tx.get('cdn');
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
    profile.advance(expected);
    confirmed += 1;
  }
  const finished = withLegacyManifest(expected, profile);
  const manifest = proof('manifest', finished.manifest);
  const legacy = manifest ? finished : expected;
  const { cdn } = candidate;
  const activated = proof('head', cdn);
  inDoubt(confirmed >= entry.confirmed && (!entry.manifest || manifest) && (!entry.activated || activated)
    && (!manifest || confirmed === plan.operations.length) && (!activated || manifest), 'Commit evidence regressed');
  inDoubt(same(legacy, currentLegacy) && same(activated ? cdn : baseline.cdn, currentCdn),
    'Local state has changed without matching commit evidence');
  return { confirmed, legacy, manifest, activated, cdn, currentCdn };
}

function reserve(store, plan, approvedSha, implementation, services, resume, checkTime) {
  return store.update((tx) => {
    const { profile } = store;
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
    const baseline = previous?.baseline ?? readSnapshot(tx, store.stateId, profile);
    const rollback = !previous && plan.compensates !== null ? compensationFor(tx, baseline, plan.compensates, profile) : null;
    const compensation = previous?.compensation ?? rollback?.approval ?? null;
    if (completed) {
      conflict(same(previous.plan, plan) && previous.receipt?.approvedSha === approvedSha, 'Stored receipt identity disagrees');
      return { entry: previous };
    }
    const candidate = verifyAgainstSnapshot(baseline, plan, approvedSha, implementation, services,
      rollback ? taskFrom(rollback.source.plan, 'before', profile) : undefined, compensation, profile);
    checkTime();

    const epoch = control.epoch + 1;
    conflict(Number.isSafeInteger(epoch), 'Fixture epoch exhausted');
    const entry = {
      ...(previous ?? { approvedSha, plan, baseline, compensation, phase: 'reserved',
        confirmed: 0, manifest: false, activated: false, attempts: {}, receipt: null }),
      epoch, issue: null,
    };
    tx.set('control', { lastReservedSeq: plan.release.releaseSeq, active: approvedSha, epoch });
    tx.set(journalKey(approvedSha), entry);
    return { entry, candidate };
  });
}

export function verifyAgainstSnapshot(snapshot, plan, approvedSha, implementation, services = INTEGRATIONS,
  task, compensation = null, profile = FIXTURE) {
  conflict(digest(snapshot) === plan.snapshot?.sha256, 'Snapshot baseline has changed');
  const rebuilt = preparePlan(snapshot, task ?? taskFrom(plan, 'after', profile), implementation, services, compensation, profile);
  requireCondition(rebuilt.approvedSha === approvedSha, 'Plan is outside the authorized fixture contract');
  return rebuilt.candidate;
}

function nextStep(entry, state) {
  if (state.confirmed < entry.plan.operations.length) return 'op-' + state.confirmed;
  if (!state.manifest) return 'manifest';
  return state.activated ? 'receipt' : 'head';
}

function commitStep(tx, entry, state, step, profile) {
  if (step === 'head') {
    if (profile.writeCdn) profile.writeCdn(tx, state.cdn);
    else tx.set('cdn', state.cdn);
    return state.cdn;
  }
  if (step === 'manifest') {
    const legacy = withLegacyManifest(state.legacy, profile);
    tx.set('legacy', legacy);
    return legacy.manifest;
  }
  const operation = entry.plan.operations[state.confirmed];
  const record = afterOperation(state.legacy.documents[operation.path], operation);
  state.legacy.documents[operation.path] = record;
  profile.advance(state.legacy);
  tx.set('legacy', state.legacy);
  return record;
}

function complete(tx, entry, state, profile) {
  const artifacts = profile.readback(state.currentCdn, state.legacy);
  inDoubt(same(entry.plan.artifacts, artifacts), 'Readback does not match approved artifact hashes');
  const receipt = {
    schemaVersion: profile.schemaVersion, environment: profile.name, stateId: entry.plan.stateId, approvedSha: entry.approvedSha,
    implementation: entry.plan.implementation, snapshot: entry.plan.snapshot, artifacts,
    release: entry.plan.release, legacy: state.legacy.manifest, legacySha256: digest(state.legacy),
    cdnSha256: digest(state.currentCdn), confirmedOperations: state.confirmed, verifiedAt: new Date().toISOString(),
  };
  tx.set(journalKey(entry.approvedSha), { ...entry, phase: 'completed', pendingStep: null, receipt });
  tx.set('control', { ...tx.get('control'), active: null });
  return parseCanonical(Buffer.from(canonical(receipt)));
}

function* publication(store, plan, approvedSha, {
  apply = false, resume = false, implementation, services = INTEGRATIONS,
} = {}) {
  requireCondition(apply === true, 'An explicit --apply is required');
  const { profile } = store;
  const { limits } = profile;
  validateApproval(plan, approvedSha, store.stateId, implementation, profile);
  const started = performance.now();
  const checkTime = () => requireCondition(performance.now() - started <= limits.millisecondsPerRun,
    'Run time budget exhausted', 'budget');
  const { entry, candidate } = reserve(store, plan, approvedSha, implementation, services, resume, checkTime);
  if (entry.receipt) return entry.receipt;
  const update = (run) => store.update((tx) => {
    assertFence(tx.get('control'), approvedSha, entry.epoch);
    return run(tx, tx.get(journalKey(approvedSha)));
  });
  try {
    for (let count = 0; count <= limits.operations + 2; count += 1) {
      const step = update((tx, journal) => {
        checkTime();
        const state = reconcile(tx, journal, candidate, entry.epoch, profile);
        const step = nextStep(journal, state);
        const attempts = (journal.attempts[step] ?? 0) + 1;
        requireCondition(attempts <= limits.attemptsPerStep, 'Commit retry budget exhausted', 'budget');
        tx.set(journalKey(approvedSha), {
          ...journal, phase: step === 'receipt' ? 'readback' : 'applying', pendingStep: step,
          confirmed: state.confirmed, manifest: state.manifest, activated: state.activated,
          attempts: { ...journal.attempts, [step]: attempts },
        });
        return step;
      });
      yield { hook: 'beforeCommit', step, epoch: entry.epoch };
      const receipt = update((tx, journal) => {
        checkTime();
        const state = reconcile(tx, journal, candidate, entry.epoch, profile);
        inDoubt(nextStep(journal, state) === step, 'Commit step changed');
        if (step === 'receipt') {
          const result = complete(tx, journal, state, profile);
          checkTime();
          return result;
        }
        const result = commitStep(tx, journal, state, step, profile);
        checkTime();
        tx.set(proofKey(approvedSha, step), { epoch: entry.epoch, sha256: digest(result) });
        return null;
      });
      yield { hook: 'afterCommit', step, epoch: entry.epoch };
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

export function publish(store, plan, approvedSha, options = {}) {
  const phases = publication(store, plan, approvedSha, options);
  let action = phases.next();
  while (!action.done) {
    const { hook, step, epoch } = action.value;
    try {
      const result = options[hook]?.(step, epoch);
      requireCondition(typeof result?.then !== 'function', 'Use the asynchronous publication transport');
    } catch (error) {
      action = phases.throw(error);
      continue;
    }
    action = phases.next();
  }
  return action.value;
}

export async function publishWithTransport(store, plan, approvedSha, options = {}) {
  const phases = publication(store, plan, approvedSha, options);
  let action = phases.next();
  while (!action.done) {
    const { hook, step, epoch } = action.value;
    try {
      await options[hook]?.(step, epoch);
    } catch (error) {
      action = phases.throw(error);
      continue;
    }
    action = phases.next();
  }
  return action.value;
}

export function publisherStatus(store, approvedSha) {
  return store.read(({ get }) => {
    const entry = get(journalKey(approvedSha));
    return entry ? {
      phase: entry.phase, issue: entry.issue, epoch: entry.epoch, releaseSeq: entry.plan.release.releaseSeq,
      confirmedOperations: entry.confirmed, operations: entry.plan.operations.length,
      legacyConfirmed: entry.manifest, headConfirmed: entry.activated, pendingStep: entry.pendingStep ?? null,
      ...(store.profile !== FIXTURE && { implementation: entry.plan.implementation }),
    } : { phase: 'planned' };
  });
}
