// Takes queued publications one at a time. A refusal before the first write returns the edits to the
// editor; anything later keeps the same job, and the next run continues the same release.
import { PublisherError } from './canonical.mjs';
import { EDITORIAL_CHANGES, EDITORIAL_JOBS, EDITORIAL_RELEASES } from '../../../src/utils/editorial/changes.mjs';

// Attempts of one publication over all runs. A temporary failure ends sooner; more of the same only spends reads.
const ATTEMPTS = 12;
const REFUSED = { conflict: 'staleSource', validation: 'invalid', budget: 'budgetExceeded' };

async function giveBack(db, id, code, at) {
  return db.runTransaction(async (tx) => {
    const jobRef = db.doc(`${EDITORIAL_JOBS}/${id}`);
    const releaseRef = db.collection(EDITORIAL_RELEASES).doc(id);
    const [job, release, locked] = [await tx.get(jobRef), await tx.get(releaseRef),
      await tx.get(db.collection(EDITORIAL_CHANGES).where('releaseId', '==', id))];
    const withdrawn = release.data()?.status === 'cancelled';
    if (job.data()?.status !== 'queued' || !(withdrawn || release.data()?.status === 'submitted')) return null;
    const status = withdrawn ? 'cancelled' : 'failed';
    tx.update(jobRef, { status, ...(!withdrawn && { problem: code }) });
    if (!withdrawn) tx.update(releaseRef, { status: 'failed', problem: code, ...(at && { problemAt: at }), cancelledAt: new Date() });
    locked.docs.forEach((row) => tx.update(row.ref, { releaseId: null }));
    return { releaseId: id, status, ...(!withdrawn && { problem: code }) };
  });
}

/** Where a publication is now, for the admin page. The publication never depends on this note. */
export const noteStep = (db, releaseId, step) => db.collection(EDITORIAL_RELEASES).doc(releaseId).update({ step, stepAt: new Date() }).catch(() => {});

/** One more failed attempt. The count only limits repeats, so a lost note does no harm. */
async function countAttempt(db, id) {
  const ref = db.doc(`${EDITORIAL_JOBS}/${id}`);
  const attempts = Number((await ref.get().catch(() => null))?.data()?.attempts ?? 0) + 1;
  await ref.update({ attempts }).catch(() => {});
  return attempts;
}

/**
 * The Publisher stopped before the queue was empty: the next opened page of a publisher may start it at once.
 * After too many attempts the usual pause between starts stays.
 */
export async function allowRestart(db) {
  const open = (await db.collection(EDITORIAL_JOBS).where('status', 'in', ['publishing', 'queued']).get()).docs;
  await Promise.all(open.filter((job) => Number(job.data().attempts ?? 0) < ATTEMPTS).map((job) => job.ref.update({ wokenAt: null })));
}

/**
 * @param {(releaseId: string, kind: string) => Promise<{started: boolean, error?: Error, releaseSeq?: number, noChange?: boolean}>} publish
 *   runs or continues this release; `started` is true once its window was reserved
 */
export async function runNextJob(db, publish) {
  const jobs = db.collection(EDITORIAL_JOBS);
  // A release that has begun always goes first: nobody else can write until it ends.
  const open = (await jobs.where('status', 'in', ['publishing', 'queued']).get()).docs;
  const [next] = open.sort((a, b) => (b.data().status === 'publishing') - (a.data().status === 'publishing')
    || a.data().queuedAt.toMillis() - b.data().queuedAt.toMillis());
  if (!next) return null;
  const { started, error, releaseSeq, noChange } = await publish(next.id, next.data().kind ?? 'content');
  // The edits change nothing for readers, so there is no release. Without this the job would be planned forever.
  if (noChange) return await giveBack(db, next.id, 'noChange') ?? { releaseId: next.id, status: 'retry', problem: 'unconfirmed' };
  if (!error) return { releaseId: next.id, status: 'published', releaseSeq };
  if (!started && error instanceof PublisherError && REFUSED[error.code]) {
    const returned = await giveBack(db, next.id, REFUSED[error.code], error.at);
    if (returned) return returned;
  }
  const spent = await countAttempt(db, next.id) >= ATTEMPTS;
  // Nothing was written yet, so the edits may return. After the first write only the same release may continue.
  const stopped = spent && !started && await giveBack(db, next.id, 'stopped');
  if (stopped) return stopped;
  await noteStep(db, next.id, spent ? 'stopped' : 'retry');
  return { releaseId: next.id, status: 'retry', problem: error.code ?? 'unconfirmed' };
}
