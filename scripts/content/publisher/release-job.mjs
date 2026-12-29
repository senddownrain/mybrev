// One admin publication as a job over the live-cli phases. The state survives a stopped worker, so the
// same release continues; a reservation that expired without effects is cancelled and planned anew.
import { digest, PublisherError, same } from './canonical.mjs';
import { cancelRelease, runRelease, undoRelease } from './release-runner.mjs';

const HOUR = 3_600_000;
const GRACE = 10 * 60_000;

/** Admin IDs are not valid file names. All private files of a release start with this. */
export const releaseFilePrefix = (releaseId) => 'ed-' + digest({ releaseId }).slice(0, 16);

/**
 * @param {object} io
 * @param {(name: string) => object|null} io.load
 * @param {(name: string, value: object) => void} io.save durable before it returns
 * @param {(name: string, phase: string, request: object) => Promise<object>} io.callPhase
 * @param {() => Promise<object>} io.observeHosting current live version
 * @param {() => Promise<string>} io.idleDeploys evidence SHA, or an error while a site deploy is running
 * @param {string} [io.undo] the operator's exact release to return to its preimage before it is planned again
 * @returns {(releaseId: string) => Promise<{started: boolean, error?: Error, releaseSeq?: number, noChange?: boolean}>}
 */
export function createReleaseJob({ target, principal, site, limits, implementation, load, save, callPhase, observeHosting, idleDeploys, undo, now = Date.now }) {
  const approve = (phase, planSha) => ({ phase, target, principal, planSha, implementation, limits,
    expiresAt: new Date(now() + HOUR).toISOString() });

  return async function publish(releaseId) {
    const base = releaseFilePrefix(releaseId);
    const file = base + '.job.json';
    let job = load(file) ?? { attempt: 0 };
    const keep = (patch) => { job = { ...job, ...patch }; save(file, job); };
    let started = Boolean(job.state?.reserveApproval);
    try {
      const evidence = await idleDeploys();
      const io = () => {
        const name = `${base}-${job.attempt}`;
        const common = { stateId: 'live-' + name, releaseName: name, target, principal, hosting: job.hosting, editorialRelease: releaseId };
        return {
          now, approve, load: () => structuredClone(job.state ?? null), save: (state) => keep({ state }),
          activation: ({ hostingSha, versionId }) => ({ planSha: hostingSha, versionId, exclusivityEvidenceSha: evidence,
            expiresAt: new Date(now() + HOUR).toISOString() }),
          call(phase, request) {
            if (phase === 'reserve') started = true;
            const body = { ...common, ...request, phase };
            if (phase === 'plan') {
              body.readApproval = approve('plan', digest({ target, principal, hosting: job.hosting, stateId: common.stateId, task: null,
                editorialRelease: releaseId, previousSha: null, fields: [], expectedContentVersion: null }));
              body.readSha = digest(body.readApproval);
            }
            return callPhase(name, phase, body);
          },
        };
      };
      const { state } = job;
      if (undo === releaseId && state?.reserveApproval && !state.receipt && !state.cancelled) {
        await undoRelease(io());
        started = false;
      } else if (state?.reserveApproval && !state.receipt && now() >= Date.parse(state.reserveApproval.expiresAt)) {
        // The server refuses to cancel after the first write; then the same release continues.
        const refusal = await cancelRelease(io()).then(() => null, ({ code }) => code);
        // Anything else means the answer is unknown: ask again next time.
        if (refusal && !['conflict', 'reconciliation-required'].includes(refusal)) throw new PublisherError(refusal, 'The reservation could not be checked');
        // Nothing was reserved: an expired approval cannot reserve any more.
        if (refusal === 'conflict' && !state.reserved && now() >= Date.parse(state.reserveApproval.expiresAt) + GRACE) keep({ state: { ...state, cancelled: true } });
        if (job.state.cancelled) started = false;
      }
      if (!job.state?.receipt && !started) {
        const baseline = await observeHosting();
        // Without a saved plan the private files of an interrupted attempt may not match a new one,
        // and a site or a Publisher released since then needs a new plan too.
        if (!job.state?.publisherSha || job.state.cancelled || job.implementation !== implementation || !same(job.hosting.baseline, baseline)) {
          keep({ attempt: job.attempt + 1, state: null, implementation, hosting: { target: site, baseline } });
        }
      }
      const receipt = await runRelease(io());
      return receipt.release ? { started, releaseSeq: receipt.release.releaseSeq } : { started, noChange: true };
    } catch (error) { return { started, error }; }
  };
}
