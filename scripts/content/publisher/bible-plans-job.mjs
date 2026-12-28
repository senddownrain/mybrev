// One queued publication of Bible plans. Nothing but the site changes, so there is no Firestore window: the
// caller holds the lock shared by content releases and site deploys. First the catalog object becomes public and
// is read back, then the pointer. After any interruption the live site shows how far the same release got.
import { plainValue } from '../../lib/editorial-seal.mjs';
import { changeKey, EDITORIAL_CHANGES, EDITORIAL_JOBS, EDITORIAL_RELEASES, releaseKind } from '../../../src/utils/editorial/changes.mjs';
import { PLANS_POINTER, plansObject } from '../../backup-recovery/hosting-retention.mjs';
import { buildPlanRelease, publishedPlans } from './bible-plans.mjs';
import { digest, PublisherError, requireCondition, same } from './canonical.mjs';
import { readChanges, readSubmission } from './editorial-batch.mjs';
import { activateLiveHosting, planLiveHosting, prepareLiveHosting } from './hosting-live.mjs';
import { readReleaseBarrier } from './release-barrier.mjs';

/** Closed to every client by Rules, like the jobs. */
const REVIEWS = 'priestContentControl/biblePlansV1/reviews';
const HOUR = 3_600_000;
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');

/**
 * @param {object} io
 * @param {() => Promise<object>} io.openTransport a Hosting transport with a fresh time budget
 * @param {() => Promise<string>} io.exclusive evidence SHA, or an error when the shared lock is not held
 * @returns {(releaseId: string) => Promise<{started: boolean, error?: Error, releaseSeq?: number}>}
 */
export function createPlanJob({ db, openTransport, exclusive, onStep = async () => {}, now = Date.now }) {
  const reviewsOf = async (tx) => Object.fromEntries((await tx.get(db.collection(REVIEWS))).docs.map((row) => [row.id, JSON.parse(row.data().report)]));

  function load(releaseId) {
    return db.runTransaction(async (tx) => {
      const job = (await tx.get(db.doc(`${EDITORIAL_JOBS}/${releaseId}`))).data();
      requireCondition(job, 'Bible plans are published only from the admin');
      if (job.status !== 'publishing') return { changes: (await readSubmission(tx, db, releaseId, plainValue)).changes, reviews: await reviewsOf(tx), sealed: null };
      const ref = db.collection(EDITORIAL_RELEASES).doc(releaseId);
      return { changes: await readChanges(tx, ref, (await tx.get(ref)).data(), plainValue), reviews: await reviewsOf(tx), sealed: plainValue(job.sealed) };
    }, { readOnly: true });
  }

  /** From here on this exact release is finished before anything else in the queue. */
  function begin(releaseId, changes, sealed) {
    return db.runTransaction(async (tx) => {
      const { ref, uid, changes: current } = await readSubmission(tx, db, releaseId, plainValue);
      const { barrier } = await readReleaseBarrier(tx, db);
      conflict(barrier.owner === null, 'A content release is not finished');
      conflict(same(current, changes), 'The publication changed');
      tx.update(ref, { status: 'publishing', kind: 'bible-plans' });
      tx.update(db.doc(`${EDITORIAL_JOBS}/${releaseId}`), { status: 'publishing', sealed: { ...sealed, uid } });
    });
  }

  function finish(releaseId, changes, sealed, release) {
    return db.runTransaction(async (tx) => {
      const jobRef = db.doc(`${EDITORIAL_JOBS}/${releaseId}`);
      const job = (await tx.get(jobRef)).data();
      conflict(job?.status === 'publishing' && same(plainValue(job.sealed).pointer, sealed.pointer), 'The publication was finished elsewhere');
      const pending = await tx.getAll(...changes.map(({ collection, documentId }) => db.collection(EDITORIAL_CHANGES).doc(changeKey(collection, documentId))));
      for (const row of pending) if (row.data()?.releaseId === releaseId) tx.delete(row.ref);
      for (const { documentId, action } of changes) if (action === 'delete') tx.delete(db.doc(`${REVIEWS}/${documentId}`));
      for (const [id, review] of Object.entries(release.reviews)) tx.set(db.doc(`${REVIEWS}/${id}`), { report: JSON.stringify(review) });
      const result = { status: 'published', releaseSeq: sealed.pointer.releaseSeq, publishedAt: new Date(now()) };
      tx.update(db.collection(EDITORIAL_RELEASES).doc(releaseId), { ...result, catalogSha: sealed.pointer.sha256,
        parentCatalogSha: sealed.parentSha, plans: release.plans });
      tx.update(jobRef, result);
    });
  }

  /** One complete site version that differs by one file. The transport reads the whole site back. */
  async function step({ observed, files }, path, bytes) {
    const candidateFiles = { ...files, [path]: bytes };
    const candidate = planLiveHosting({ observed, baselineFiles: files, candidateFiles, mode: 'bible-plans' });
    const transport = await openTransport();
    await exclusive();
    const prepared = await prepareLiveHosting(transport, candidate, candidate.approvedSha);
    const approval = { planSha: candidate.approvedSha, versionId: prepared.versionId, exclusivityEvidenceSha: await exclusive(),
      expiresAt: new Date(now() + HOUR).toISOString() };
    await activateLiveHosting(transport, candidate, prepared, approval, digest(approval), { markAttempt: async () => true, now: now() });
    return { observed: await transport.observe(), files: candidateFiles };
  }

  return async function publish(releaseId) {
    let started = false;
    try {
      await exclusive();
      const { changes, reviews, sealed: previous } = await load(releaseId);
      started = Boolean(previous);
      requireCondition(releaseKind(changes) === 'bible-plans', 'Expected a publication of Bible plans');
      await onStep('prepare');
      const transport = await openTransport();
      const observed = await transport.observe();
      let site = { observed, files: { ...await transport.readTree(observed) } };
      const { pointer } = publishedPlans(site.files);
      const live = previous && same(pointer, previous.pointer);
      let files = site.files;
      if (live) {
        // The pointer is public but the queue does not know it: rebuild the same release from its parent.
        files = { ...files };
        if (previous.parentPointer) files[PLANS_POINTER] = Buffer.from(previous.parentPointer);
        else delete files[PLANS_POINTER];
      }
      const release = await buildPlanRelease({ files, changes, reviews });
      const sealed = { pointer: release.pointer, parentSha: release.parent?.sha256 ?? null, parentPointer: files[PLANS_POINTER]?.toString('utf8') ?? null };
      if (previous) {
        const { uid: _uid, ...before } = previous;
        if (!same(before, sealed)) throw new PublisherError('reconciliation-required', 'The interrupted release cannot be repeated exactly');
      } else {
        await begin(releaseId, changes, sealed);
        started = true;
      }
      if (!live) {
        await onStep('apply');
        const object = plansObject(release.pointer.sha256);
        if (!site.files[object]) site = await step(site, object, release.catalogBytes);
        site = await step(site, PLANS_POINTER, release.pointerBytes);
      }
      await finish(releaseId, changes, sealed, release);
      return { started, releaseSeq: release.pointer.releaseSeq };
    } catch (error) { return { started, error }; }
  };
}
