/**
 * Prepared editorial changes. The admin never writes a published source: it stores the
 * difference here, a release manager submits a batch, and the trusted Publisher applies it.
 */
import { collection, doc, getDocFromServer, getDocsFromServer, limit, orderBy, query, runTransaction, serverTimestamp } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import { firebaseApp } from '@/plugins/firebase';
import { getPriestEditorDb } from '@/plugins/priestFirebase';
import { checkDocumentContent } from '@/utils/contentPolicy/documents.mjs';
import {
  applyDocumentChange, assertBatch, assertCatalogSource, assertChange, CATALOG_KIND, catalogChange, changeKey, documentChange,
  EDITORIAL_CHANGES, EDITORIAL_RELEASES, EditorialError, inverseChange, isDraft, missingCompanions, sameValue,
} from '@/utils/editorial/changes.mjs';

const COLLECTION_OF = Object.fromEntries(Object.entries(CATALOG_KIND).map(([name, kind]) => [kind, name]));
const changeRef = (db, collectionName, id) => doc(db, EDITORIAL_CHANGES, changeKey(collectionName, id));
const rowOf = (snapshot) => (snapshot.exists() ? { ...snapshot.data(), id: snapshot.id } : null);
const blank = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
const sameEditorial = (a, b) => (blank(a) && blank(b)) || sameValue(a, b);
const actor = () => getAuth(firebaseApp).currentUser?.uid || '';
const LOCKED = 'Гэта змена ўжо перададзена на публікацыю. Адклічыце публікацыю, каб праўкі зноў сталі даступныя.';
const MOVED = 'Гэту змену паспелі абнавіць у іншым акне. Абнавіце старонку і паўтарыце праўку.';

const ENVELOPE = ['title', 'author', 'version', 'updatedAt', 'releaseId'];
const contractOf = (row) => Object.fromEntries(Object.entries(row).filter(([key]) => !ENVELOPE.includes(key) && key !== 'id'));

/** All prepared changes: one small collection, one read per change. */
export async function readPendingChanges() {
  const db = await getPriestEditorDb();
  return (await getDocsFromServer(collection(db, EDITORIAL_CHANGES))).docs.map((row) => ({ ...row.data(), id: row.id }));
}

export async function readPendingChange(collectionName, id) {
  const db = await getPriestEditorDb();
  return rowOf(await getDocFromServer(changeRef(db, collectionName, id)));
}

/** Published row and the prepared change of one document. */
export async function readEditorialDocument(collectionName, id) {
  const db = await getPriestEditorDb();
  const [source, pending] = (await Promise.all([doc(db, collectionName, id), changeRef(db, collectionName, id)].map(getDocFromServer))).map(rowOf);
  if (!pending) return { source, pending: null, data: source, conflict: false };
  try {
    return { source, pending, data: applyDocumentChange(source, contractOf(pending)), conflict: false };
  } catch (error) {
    if (!(error instanceof EditorialError)) throw error;
    return { source, pending, data: source, conflict: true };
  }
}

function assertPolicy(collectionName, next, touched) {
  const { diagnostics } = checkDocumentContent(collectionName, next, { stage: 'write' });
  const found = diagnostics.find(({ path }) => touched.some((field) => path === field || path.startsWith(`${field}.`) || path.startsWith(`${field}[`)));
  if (found) throw new EditorialError('content-policy', `Фарматаванне поля «${found.path}» не падтрымліваецца. Выпраўце тэкст і захавайце зноў.`);
}

/**
 * Store the difference between the source an editor opened and the edited document.
 * Several items are one atomic save; `group` keeps linked documents in one publication.
 * @param {{collection: string, documentId: string, source: object|null, next: object|null, title: string, version?: number}[]} items
 */
export async function stageDocuments(items, { group } = {}) {
  const db = await getPriestEditorDb();
  const author = actor();
  return runTransaction(db, async (tx) => {
    const rows = [];
    for (const item of items) {
      const [source, pending] = [rowOf(await tx.get(doc(db, item.collection, item.documentId))), rowOf(await tx.get(changeRef(db, item.collection, item.documentId)))];
      if (pending?.releaseId) throw new EditorialError('locked', LOCKED);
      if ((pending?.version || 0) !== (item.version || 0)) throw new EditorialError('moved', MOVED);
      if (!item.source && item.next && source) throw new EditorialError('already-exists', 'Такі запіс ужо ёсць. Адкрыйце яго замест стварэння новага.');
      const wanted = documentChange(item.collection, item.documentId, item.source, item.next);
      // Rebased on the live source, so an unrelated field published meanwhile survives.
      const next = wanted ? applyDocumentChange(source, wanted) : source;
      const change = documentChange(item.collection, item.documentId, source, next);
      if (change?.action !== 'delete' && change) assertPolicy(item.collection, next, Object.keys(change.set));
      rows.push({ item, pending, change });
    }
    return rows.map(({ item, pending, change }) => {
      const ref = changeRef(db, item.collection, item.documentId);
      if (!change) { if (pending) tx.delete(ref); return null; }
      const version = (pending?.version || 0) + 1;
      tx.set(ref, { ...assertChange(change), ...(group && { group }), title: item.title || item.documentId, author, version,
        updatedAt: serverTimestamp(), releaseId: null });
      return { ...change, version };
    });
  });
}

/** Public prayer and category edits. `edits` use the catalog writer's shape. */
export async function stageCatalogEdits(edits, { draft } = {}) {
  const db = await getPriestEditorDb();
  const author = actor();
  await runTransaction(db, async (tx) => {
    const rows = [];
    for (const { kind, id, action, patch, base } of edits) {
      const name = COLLECTION_OF[kind];
      const source = rowOf(await tx.get(doc(db, name, id)));
      const pending = rowOf(await tx.get(changeRef(db, name, id)));
      if (pending?.releaseId) throw new EditorialError('locked', LOCKED);
      if (action === 'create' && (source || pending)) throw new EditorialError('already-exists', 'Такі запіс ужо ёсць. Абнавіце спіс.');
      if (!source && action !== 'create' && pending?.action !== 'create') throw new EditorialError('source-changed', 'Запіс больш не існуе. Абнавіце спіс.');
      const { accessSets: _public, ...fields } = patch || {};
      // The form sends every field. Keep only what this editor changed, and refuse to overwrite a
      // value that somebody else changed since the form was opened.
      const current = { ...source, ...pending?.patch };
      const changed = action === 'update' && base
        ? Object.fromEntries(Object.entries(fields).filter(([key, value]) => !sameEditorial(base[key], value))) : fields;
      if (action === 'update' && base && Object.keys(changed).some((key) => !sameEditorial(current[key], base[key]))) throw new EditorialError('moved', MOVED);
      const merged = { ...pending?.patch, ...changed };
      const extra = draft || pending?.draft ? { draft: draft || pending.draft } : {};
      const next = action === 'delete' ? (source ? catalogChange(name, id, 'delete', source) : null)
        : catalogChange(name, id, source ? 'update' : 'create', source, merged, extra);
      rows.push({ ref: changeRef(db, name, id), pending, next, title: merged.title || merged.name || source?.title || source?.name || id });
    }
    for (const { ref, pending, next, title } of rows) {
      if (!next) { if (pending) tx.delete(ref); continue; }
      tx.set(ref, { ...assertChange(next), title, author, version: (pending?.version || 0) + 1, updatedAt: serverTimestamp(), releaseId: null });
    }
  });
}

/** One tag operation at a time: its effect depends on the whole catalog. */
export async function stageTagChange(tagChange, title) {
  const db = await getPriestEditorDb();
  const id = 'tag-change';
  await runTransaction(db, async (tx) => {
    const ref = changeRef(db, 'prayerTags', id);
    if (rowOf(await tx.get(ref))) throw new EditorialError('locked', 'Адна змена тэга ўжо чакае публікацыі. Спачатку апублікуйце або скасуйце яе.');
    const change = { schemaVersion: 1, type: 'tag', collection: 'prayerTags', documentId: id, action: 'update', tagChange };
    tx.set(ref, { ...assertChange(change), title, author: actor(), version: 1, updatedAt: serverTimestamp(), releaseId: null });
  });
}

/** Drop prepared changes. Linked documents are dropped together. */
export async function discardChanges(changes) {
  const db = await getPriestEditorDb();
  await runTransaction(db, async (tx) => {
    const refs = changes.map((row) => changeRef(db, row.collection, row.documentId));
    const rows = [];
    for (const ref of refs) rows.push(rowOf(await tx.get(ref)));
    if (rows.some((row) => row?.releaseId)) throw new EditorialError('locked', LOCKED);
    if (rows.some((row, index) => row && row.version !== changes[index].version)) throw new EditorialError('moved', MOVED);
    refs.forEach((ref, index) => { if (rows[index]) tx.delete(ref); });
  });
}

/** Hand a batch over to the Publisher: an immutable copy that the approval refers to. */
export async function submitRelease(selected, all) {
  const missing = missingCompanions(selected, all);
  if (missing.length) {
    throw new EditorialError('incomplete-group', `Разам з гэтымі зменамі трэба выбраць: ${missing.map((row) => row.title).join(', ')}.`);
  }
  if (selected.some(isDraft)) throw new EditorialError('draft', 'Чарнавік плана нельга апублікаваць. Адкрыйце яго, вычытайце і падрыхтуйце да публікацыі.');
  assertBatch(selected.map(contractOf));
  const db = await getPriestEditorDb();
  const ref = doc(collection(db, EDITORIAL_RELEASES));
  await runTransaction(db, async (tx) => {
    const rows = [];
    for (const row of selected) rows.push(rowOf(await tx.get(changeRef(db, row.collection, row.documentId))));
    if (rows.some((row) => row?.releaseId)) throw new EditorialError('locked', LOCKED);
    if (rows.some((row, index) => !row || row.version !== selected[index].version)) throw new EditorialError('moved', MOVED);
    tx.set(ref, { schemaVersion: 1, status: 'submitted', count: rows.length, submittedBy: actor(), submittedAt: serverTimestamp(),
      titles: rows.map(({ title, action, collection: name }) => ({ title, action, collection: name })) });
    for (const row of rows) {
      tx.set(doc(db, EDITORIAL_RELEASES, ref.id, 'changes', row.id), contractOf(row));
      tx.update(changeRef(db, row.collection, row.documentId), { releaseId: ref.id });
    }
  });
  return ref.id;
}

export async function readReleases(count = 20) {
  const db = await getPriestEditorDb();
  return (await getDocsFromServer(query(collection(db, EDITORIAL_RELEASES), orderBy('submittedAt', 'desc'), limit(count)))).docs
    .map((row) => ({ ...row.data(), id: row.id }));
}

const releaseChanges = async (db, id) => (await getDocsFromServer(collection(db, EDITORIAL_RELEASES, id, 'changes'))).docs.map((row) => row.data());

/** Possible only until the Publisher starts: afterwards the release finishes or is resumed. */
export async function withdrawRelease(id) {
  const db = await getPriestEditorDb();
  const changes = await releaseChanges(db, id);
  await runTransaction(db, async (tx) => {
    const ref = doc(db, EDITORIAL_RELEASES, id);
    const release = rowOf(await tx.get(ref));
    const refs = changes.map((row) => changeRef(db, row.collection, row.documentId));
    const rows = [];
    for (const item of refs) rows.push(rowOf(await tx.get(item)));
    if (release?.status !== 'submitted') throw new EditorialError('started', 'Публікацыя ўжо пачалася. Дачакайцеся выніку.');
    tx.update(ref, { status: 'cancelled', cancelledBy: actor(), cancelledAt: serverTimestamp() });
    refs.forEach((item, index) => { if (rows[index]?.releaseId === id) tx.update(item, { releaseId: null }); });
  });
}

/** Prepare the opposite of a published batch. It is reviewed and published as a new release. */
export async function stageRevert(id) {
  const db = await getPriestEditorDb();
  const changes = (await releaseChanges(db, id)).map(inverseChange);
  await runTransaction(db, async (tx) => {
    const rows = [];
    for (const change of changes) {
      const source = rowOf(await tx.get(doc(db, change.collection, change.documentId)));
      if (rowOf(await tx.get(changeRef(db, change.collection, change.documentId)))) {
        throw new EditorialError('locked', 'Для аднаго з гэтых запісаў ужо ёсць падрыхтаваная змена. Спачатку апублікуйце або скасуйце яе.');
      }
      let next;
      if (change.type === 'document') {
        next = documentChange(change.collection, change.documentId, source, applyDocumentChange(source, change));
      } else {
        if (change.action === 'update') assertCatalogSource(source, change);
        next = catalogChange(change.collection, change.documentId, change.action, source, change.patch);
      }
      if (next) rows.push(next);
    }
    const group = rows.length > 1 ? `revert-${id}` : null;
    for (const row of rows) {
      const named = { ...row.before, ...row.set, ...row.patch };
      tx.set(changeRef(db, row.collection, row.documentId), { ...assertChange(row), ...(group && { group }),
        title: named.title || named._feastName || named.name || row.documentId, author: actor(), version: 1, updatedAt: serverTimestamp(), releaseId: null });
    }
  });
}

/**
 * «Апублікаваць» without GitHub. The server decides; where its function is not deployed yet,
 * the release manager's code stays the only way.
 */
async function editorialCall(method, params) {
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const call = httpsCallable(getFunctions(firebaseApp, 'europe-west1'), 'editorialContent', { timeout: 30_000 });
  const { data } = await call({ schemaVersion: 1, method, params });
  if (data?.ok) return data.value;
  throw new EditorialError(data?.error?.code || 'invalid', data?.error?.code === 'forbidden'
    ? 'У вас няма права публікаваць. Папрасіце адміністратара.' : 'Публікацыю не прынялі. Абнавіце старонку і праверце змены.');
}

/**
 * `null` means the server could not answer (App Check, sign-in or connection). That is not a
 * missing right, so the page must offer to check again.
 */
export async function canPublishContent() {
  const db = await getPriestEditorDb();
  if (rowOf(await getDocFromServer(doc(db, 'admins', actor())))?.editorial?.publishContent !== true) return false;
  return editorialCall('capabilities', {}).then(({ publishContent }) => publishContent === true,
    (error) => (['forbidden', 'functions/not-found'].includes(error?.code) ? false : null));
}

/** Safe to repeat: the server keeps one job per release. */
export const publishRelease = (releaseId) => editorialCall('publish', { releaseId });

/** A release manager: the same people who may already change the catalog in production. */
export async function canSubmitRelease() {
  const db = await getPriestEditorDb();
  const row = rowOf(await getDocFromServer(doc(db, 'admins', actor())));
  return row?.role === 'superadmin' || row?.accessSetsV2 === true;
}

export const editorialErrorMessage = (error, fallback = 'Не атрымалася захаваць. Праверце злучэнне і паўтарыце.') => {
  if (error instanceof EditorialError || error?.catalogMessage) return error.catalogMessage || error.message;
  if (error?.code === 'permission-denied') return 'Не хапае правоў адміністратара. Праверце ўліковы запіс.';
  return fallback;
};
