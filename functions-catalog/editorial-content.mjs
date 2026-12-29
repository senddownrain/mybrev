// «Апублікаваць» in the admin. The browser only names a prepared batch; the server checks the right to
// publish, seals the exact changes, queues them and starts the trusted Publisher. No GitHub, no approvals here.
import { exactKeys } from '../scripts/content/publisher/canonical.mjs';
import { changesSha, mayPublish, plainValue } from '../scripts/lib/editorial-seal.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertBatch, changeKey, EDITORIAL_JOBS, EDITORIAL_LIMITS, EDITORIAL_RELEASES, EditorialError, releaseKind } from '../src/utils/editorial/changes.mjs';

const METHODS = ['capabilities', 'publish'];
const problem = (code) => Object.assign(new Error(code), { editorialCode: code });
// A started Publisher ends within two hours. After that an unfinished publication may start it again.
const WAKE_AGAIN = 2.25 * 3_600_000;
const check = (ok, code = 'invalid') => { if (!ok) throw problem(code); };

export const validEditorialRequest = (data) => exactKeys(data, ['method', 'params', 'schemaVersion'])
  && data.schemaVersion === 1 && METHODS.includes(data.method);

/**
 * `authorize` is the shared Auth, App Check and revoked-session check; it throws for everybody else.
 * `startPublisher` only starts the job that reads the queue; it passes nothing to it.
 */
export function createEditorialContent({ db, authorize, startPublisher = null, adminRole = resolveAdminRole, clock = () => new Date() }) {
  /** A failure leaves the publication queued: the next opened page of a publisher starts the job again. */
  async function wake() {
    if (!startPublisher) return;
    try {
      const open = (await db.collection(EDITORIAL_JOBS).where('status', 'in', ['queued', 'publishing']).limit(20).get()).docs;
      const waiting = open.filter((job) => !(clock() - (job.data().wokenAt?.toMillis() ?? 0) < WAKE_AGAIN));
      if (!waiting.length) return;
      // Written before the start, so that it never meets a transaction of the Publisher.
      const mark = (wokenAt) => Promise.all(waiting.map((job) => job.ref.update({ wokenAt })));
      await mark(clock());
      try { await startPublisher(); } catch { await mark(null); }
    } catch { /* The publication is still queued. */ }
  }

  async function permissions(tx, uid) {
    const record = (await tx.get(db.collection('admins').doc(uid))).data();
    check(adminRole(uid, record), 'forbidden');
    return record;
  }

  function publish(uid, { releaseId }) {
    check(typeof releaseId === 'string' && /^[A-Za-z0-9_-]{8,64}$/u.test(releaseId));
    return db.runTransaction(async (tx) => {
      check(mayPublish(await permissions(tx, uid)), 'forbidden');
      const ref = db.collection(EDITORIAL_RELEASES).doc(releaseId);
      const jobRef = db.doc(`${EDITORIAL_JOBS}/${releaseId}`);
      const [release, job] = await tx.getAll(ref, jobRef);
      // A repeated click or a lost answer returns the same job.
      if (job.exists) return { releaseId, status: job.data().status };
      check(release.exists && release.data().status === 'submitted', 'wrongState');
      const rows = await tx.get(ref.collection('changes').orderBy('__name__').limit(EDITORIAL_LIMITS.changes + 1));
      const changes = rows.docs.map((row) => plainValue(row.data()));
      check(changes.length === Number(release.data().count)
        && rows.docs.every((row, index) => row.id === changeKey(changes[index].collection, changes[index].documentId)));
      try { assertBatch(changes); } catch (error) {
        if (error instanceof EditorialError) throw problem('invalid');
        throw error;
      }
      const at = clock();
      tx.create(jobRef, { schemaVersion: 1, status: 'queued', uid, submittedBy: release.data().submittedBy, changesSha: changesSha(changes), queuedAt: at,
        kind: releaseKind(changes) });
      tx.update(ref, { queuedAt: at });
      return { releaseId, status: 'queued' };
    });
  }

  return async function handle(request, diagnostic) {
    await authorize(request, diagnostic);
    const uid = request.auth.uid;
    try {
      const { method, params } = request.data;
      if (method === 'capabilities') {
        check(exactKeys(params, []));
        const publishContent = mayPublish(await db.runTransaction((tx) => permissions(tx, uid), { readOnly: true }));
        if (publishContent) await wake();
        return { ok: true, value: { publishContent } };
      }
      check(exactKeys(params, ['releaseId']));
      const value = await publish(uid, params);
      await wake();
      return { ok: true, value };
    } catch (error) {
      if (!error.editorialCode) throw error;
      return { ok: false, error: { code: error.editorialCode } };
    }
  };
}
