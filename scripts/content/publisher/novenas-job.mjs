// One queued publication of novena structures. They are not a part of Content Release V1: the public definitions
// are exported with the next content bundle of the apps, so there is nothing on Hosting to prepare. The check, the
// definitions and the end of the job are one transaction, therefore an interrupted run simply starts again.
import { checkDocumentContent } from '../../../src/utils/contentPolicy/documents.mjs';
import { applyDocumentChange, EditorialError, releaseKind } from '../../../src/utils/editorial/changes.mjs';
import { NOVENA_COLLECTION, NOVENA_DRAFTS_COLLECTION, pickDefinition, publicationErrors } from '../../../src/utils/novena/document.mjs';
import { publicationDocument } from '../../../src/utils/novena/drafts.mjs';
import { publicPrayerRows } from '../../../src/utils/publicPrayerCatalog.mjs';
import { plainValue } from '../../lib/editorial-seal.mjs';
import { PublisherError, requireCondition } from './canonical.mjs';
import { closeSubmission, readOwned, readSubmission } from './editorial-batch.mjs';
import { readReleaseBarrier } from './release-barrier.mjs';

const CLOSED = ['protectedPrayers', 'priestProtectedPrayers'];
const rows = (snapshots) => snapshots.filter(({ exists }) => exists).map((row) => ({ ...plainValue(row.data()), id: row.id }));

function nextDefinition(change, current, draft) {
  try {
    const next = applyDocumentChange(current, change);
    // The number only grows, also after a return to an earlier text or a new publication of a withdrawn novena.
    return next && publicationDocument({ ...next, contentVersion: draft?.contentVersion ?? current?.contentVersion ?? next.contentVersion, everPublished: draft?.everPublished === true }, current);
  } catch (error) {
    if (!(error instanceof EditorialError)) throw error;
    throw new PublisherError(['source-changed', 'already-exists'].includes(error.code) ? 'conflict' : 'validation', error.message);
  }
}

/** Public rows of the prayers these novenas are assembled from, read in the same transaction. */
async function publicPrayers(tx, db, definitions) {
  const ids = [...new Set(definitions.flatMap(({ novenaId, template, days }) => [novenaId,
    ...[...template, ...days.flatMap(({ blocks }) => blocks)].map(({ prayerId }) => prayerId).filter(Boolean)]))];
  if (!ids.length) return new Map();
  const found = await tx.getAll(...['prayers', ...CLOSED].flatMap((name) => ids.map((id) => db.collection(name).doc(id))));
  const categories = [];
  for (const name of ['prayerCategories', 'priestProtectedCategories', 'protectedCategories']) categories.push((await tx.get(db.collection(name))).docs);
  const { prayers } = publicPrayerRows({ prayers: rows(found.slice(0, ids.length)), protectedPrayers: rows(found.slice(ids.length)),
    categories: rows(categories[0]), protectedCategories: rows([...categories[1], ...categories[2]]) });
  return new Map(prayers.map((prayer) => [prayer.id, prayer]));
}

/** @returns {(releaseId: string) => Promise<{started: boolean, error?: Error}>} */
export function createNovenaJob({ db, onStep = async () => {}, now = Date.now }) {
  return async function publish(releaseId) {
    try {
      await onStep('apply');
      await db.runTransaction(async (tx) => {
        const { changes, job } = await readSubmission(tx, db, releaseId, plainValue);
        requireCondition(job && releaseKind(changes) === 'novenas', 'Expected a publication of novenas');
        const { barrier } = await readReleaseBarrier(tx, db);
        requireCondition(barrier.owner === null, 'A content release is not finished', 'unavailable');
        const refs = [NOVENA_COLLECTION, NOVENA_DRAFTS_COLLECTION].flatMap((name) => changes.map(({ documentId }) => db.collection(name).doc(documentId)));
        const stored = (await tx.getAll(...refs)).map((row) => (row.exists ? plainValue(row.data()) : null));
        const planned = changes.map((change, index) => {
          const draft = stored[changes.length + index];
          return { id: change.documentId, draft, next: nextDefinition(change, stored[index], draft) };
        });
        const prayers = await publicPrayers(tx, db, planned.filter(({ next }) => next).map(({ next }) => next));
        for (const { id, next } of planned.filter((row) => row.next)) {
          const [problem] = next.novenaId === id ? publicationErrors(next, prayers) : ['novena-id'];
          requireCondition(!problem, `Novena ${id}: ${problem}`, 'validation');
          requireCondition(checkDocumentContent(NOVENA_COLLECTION, next, { stage: 'publish' }).ok, `Novena ${id}: content policy`, 'validation');
        }
        const owned = await readOwned(tx, db, changes, releaseId);
        for (const { id, draft, next } of planned) {
          const target = db.collection(NOVENA_COLLECTION).doc(id);
          if (next) tx.set(target, pickDefinition(next));
          else tx.delete(target);
          if (draft && next) tx.update(db.collection(NOVENA_DRAFTS_COLLECTION).doc(id), { contentVersion: next.contentVersion, everPublished: true });
        }
        closeSubmission(tx, db, releaseId, owned, { publishedAt: new Date(now()) }, { kind: 'novenas' });
      });
      return { started: true };
    } catch (error) { return { started: false, error }; }
  };
}
