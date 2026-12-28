// One release from plan to receipt over the live-cli phases. Everything a repeated run needs is saved
// before the call that uses it, so a lost answer never produces a second approval or a second release.
import { digest, requireCondition } from './canonical.mjs';

const conflict = (ok, message) => requireCondition(ok, message, 'conflict');

/**
 * @param {object} io
 * @param {() => object|null} io.load saved state of this release
 * @param {(state: object) => void} io.save durable before it returns
 * @param {(phase: string, request: object) => Promise<object>} io.call one live-cli phase
 * @param {(phase: string, planSha: string) => object} io.approve approval envelope for a phase
 * @param {(state: object) => object} io.activation Hosting activation approval
 */
export async function runRelease({ load, save, call, approve, activation, now = Date.now }) {
  const state = load() ?? {};
  const keep = (patch) => { Object.assign(state, patch); save(structuredClone(state)); };
  conflict(!state.cancelled, 'This release was cancelled. Start again with a new release name');
  if (state.receipt) return state.receipt;
  if (!state.publisherSha) {
    const planned = await call('plan', {});
    if (planned.phase === 'no-change') return planned;
    keep({ publisherSha: planned.publisherSha, hostingSha: planned.hostingSha });
  }
  const plan = { publisherSha: state.publisherSha, hostingSha: state.hostingSha };
  if (!state.versionId) keep({ versionId: (await call('prepare', plan)).versionId });
  if (!state.reserveApproval) keep({ reserveApproval: approve('reserve', state.publisherSha) });
  const reservation = { ...plan, reserveApproval: state.reserveApproval, reserveSha: digest(state.reserveApproval) };
  if (!state.reserved) {
    conflict(now() < Date.parse(state.reserveApproval.expiresAt), 'The reservation approval expired. Cancel the reservation');
    await call('reserve', reservation);
    keep({ reserved: true });
  }
  // The local journal decides: without it nothing was started and `apply` is the only valid phase.
  const { phase: journal } = await call('status', plan);
  conflict(journal !== 'reconciliation-required', 'The journal requires manual reconciliation');
  const phase = journal === 'planned' ? 'apply' : 'resume';
  const applyApproval = approve(phase, state.publisherSha);
  const activationApproval = activation(state);
  const receipt = await call(phase, { ...reservation, applyApproval, applySha: digest(applyApproval),
    activationApproval, activationSha: digest(activationApproval) });
  keep({ receipt });
  return receipt;
}

/** Only for an expired reservation without effects; the server checks both. */
export async function cancelRelease({ load, save, call, approve }) {
  const state = load();
  conflict(state?.reserveApproval && !state.receipt, 'There is no reservation to cancel');
  if (state.cancelled) return { status: 'cancelled', approvedSha: state.publisherSha };
  const cancelApproval = approve('cancel', state.publisherSha);
  const result = await call('cancel', { publisherSha: state.publisherSha, hostingSha: state.hostingSha,
    reserveApproval: state.reserveApproval, reserveSha: digest(state.reserveApproval), cancelApproval, cancelSha: digest(cancelApproval) });
  save({ ...state, cancelled: true });
  return result;
}

/** Only on the operator's request: the first write is proven, but the release cannot be finished. */
export async function undoRelease({ load, save, call, approve }) {
  const state = load();
  conflict(state?.reserveApproval && !state.receipt, 'There is no started release to undo');
  if (state.cancelled) return;
  const undoApproval = approve('undo', state.publisherSha);
  await call('undo', { publisherSha: state.publisherSha, hostingSha: state.hostingSha, reserveApproval: state.reserveApproval,
    reserveSha: digest(state.reserveApproval), undoApproval, undoSha: digest(undoApproval) });
  save({ ...state, cancelled: true });
}
