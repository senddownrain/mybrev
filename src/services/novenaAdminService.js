/**
 * Admin reads and writes of novena definitions. Reading costs the two small
 * novena collections and the queue; prayer texts come from the public catalog.
 * Only drafts are written here: a definition becomes public through the
 * publication queue, see editorialService.
 */
import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';
import { db } from '@/plugins/firebase';
import { useAuthStore } from '@/stores/auth';
import { editorialErrorMessage, readPendingChange, readPendingChanges, stageDocuments } from '@/services/editorialService';
import { getPublicPrayerContent } from '@/services/prayerContentService';
import { NOVENA_COLLECTION, NOVENA_DRAFTS_COLLECTION, pickDefinition, publicationErrors } from '@/utils/novena/document.mjs';
import { publicationDocument, stableJson } from '@/utils/novena/drafts.mjs';

const byId = (snapshot) => new Map(snapshot.docs.map((item) => [item.id, item.data()]));
const draftRef = (id) => doc(db, NOVENA_DRAFTS_COLLECTION, id);
const publishedRef = (id) => doc(db, NOVENA_COLLECTION, id);
const CHANGED = 'Запіс зменены ў іншым месцы. Абнавіце старонку.';

/** Public prayers by id: the Hosting catalog, no Firestore reads in production. */
export async function loadNovenaPrayers() {
  const content = await getPublicPrayerContent();
  return new Map(content.prayers.map((item) => [item.id, item]));
}

export async function loadNovenaData() {
  const [prayers, pending, drafts, published] = await Promise.all([
    loadNovenaPrayers(),
    readPendingChanges(),
    getDocsFromServer(collection(db, NOVENA_DRAFTS_COLLECTION)),
    getDocsFromServer(collection(db, NOVENA_COLLECTION)),
  ]);
  return {
    prayers,
    drafts: byId(drafts),
    published: byId(published),
    pending: new Map(pending.filter((row) => row.collection === NOVENA_COLLECTION).map((row) => [row.documentId, row])),
  };
}

function draftDocument(draft) {
  return {
    ...pickDefinition(draft),
    status: 'draft',
    blockers: draft.blockers || [],
    ...(draft.importHash ? { importHash: draft.importHash } : {}),
    ...(draft.everPublished ? { everPublished: true } : {}),
    updatedAt: serverTimestamp(),
    updatedBy: useAuthStore().user.uid,
  };
}

const comparable = (record) => stableJson({ ...pickDefinition(record), blockers: record.blockers || [] });
const unchanged = (stored, loaded) => (stored ? Boolean(loaded) && comparable(stored) === comparable(loaded) : !loaded);

/** `loaded` is the stored draft the editor started from (null: none yet). */
export async function saveNovenaDraft(draft, loaded) {
  await runTransaction(db, async (transaction) => {
    const stored = await transaction.get(draftRef(draft.novenaId));
    if (!unchanged(stored.data(), loaded)) throw new Error(CHANGED);
    transaction.set(draftRef(draft.novenaId), draftDocument(draft));
  });
}

/**
 * Hand the structure over to the publication queue. The Publisher reads the referenced prayers again, gives the
 * version number and writes the public definition. `published` is the definition the editor saw.
 */
export async function prepareNovena(draft, { stored, published, pending, prayers }) {
  if (draft.blockers?.length) throw new Error('Ёсць неразвязаныя заўвагі генератара.');
  const errors = publicationErrors(pickDefinition(draft), prayers);
  if (errors.length) throw new Error(`Праверка не пройдзена: ${errors.join(', ')}`);
  await saveNovenaDraft(draft, stored);
  await stage(draft.novenaId, published, publicationDocument({ ...draft, everPublished: stored?.everPublished ?? draft.everPublished }, published), draft.title, pending);
}

/** The public definition goes away with the next publication; the draft stays. */
export const withdrawNovena = (id, published, pending) => stage(id, published, null, published.title, pending);

async function stage(id, source, next, title, pending) {
  try {
    await stageDocuments([{ collection: NOVENA_COLLECTION, documentId: id, source, next, title, version: pending?.version }]);
  } catch (error) { throw new Error(editorialErrorMessage(error), { cause: error }); }
}

export async function fetchStoredNovena(id) {
  const [draft, published, pending] = await Promise.all([getDocFromServer(draftRef(id)), getDocFromServer(publishedRef(id)), readPendingChange(NOVENA_COLLECTION, id)]);
  return { draft: draft.data() || null, published: published.data() || null, pending };
}
