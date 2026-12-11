import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';
import { collection as liteCollection, doc as liteDoc, getDoc as getLiteDoc, getDocs as getLiteDocs } from 'firebase/firestore/lite';
import { getPriestEditorDb, getPriestEditorWriteDb } from '@/plugins/priestFirebase';
import { CONTENT_CONTROL, PRAYER_STORAGE } from '@/utils/prayerStoragePlan.mjs';
import { createPrayerContentWriter } from '@/utils/prayerContentWriter.mjs';
import { requestContentRefresh } from '@/utils/publicContentCache';
import { quotaSafeTransaction } from '@/utils/retry';
import { withFirestoreQuota } from '@/utils/firestoreErrors.mjs';
import { catalogSaveNeedsVerification, unconfirmedCatalogSaveMessage } from '@/utils/canonicalCatalogErrors.mjs';

import { normalizePrayerSource, normalizePrayerSourceFields } from '@/utils/prayerSource.mjs';
import { prayerAccessPolicy } from '@/utils/priestPolicy.mjs';
import { assertPrayerSaveConfirmed } from '@/utils/prayerSaveVerification.mjs';
import { advancePrayerCatalogRevision } from './prayerCatalogRevision';
import { PRAYER_TAG_REGISTRY } from '@/utils/prayerTags.mjs';
import { createAccessSetsV2Gateway } from './accessSetsV2Gateway.mjs';

const rows = (snapshot) => snapshot.docs.map((item) => ({ ...item.data(), id: item.id }));
const firestoreFns = { doc, collection, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp };

// S3 injects the approved authenticated transport when its editor is linked.
// Calls pass plain request data. Firestore mutations stay inside the Callable.
export function createCanonicalPrayerSaveApi(invoke) {
  return {
    previewTag: (tagChange) => invoke({ action: 'preview', tagChange }),
    saveTag: (tagChange, preview) => invoke({ action: 'save', tagChange,
      expectedVersion: preview.version, planDigest: preview.planDigest }),
    preview: (edits) => invoke({ action: 'preview', edits }),
    save: (edits, preview) => invoke({ action: 'save', edits,
      expectedVersion: preview.version, planDigest: preview.planDigest }),
    verify: (preview) => invoke({ action: 'verify', expectedVersion: preview.version + Number(Boolean(preview.writes)),
      afterDigest: preview.afterDigest }),
    previewDraft: (draft) => invoke({ action: 'preview', draft }),
    saveDraft: (draft, preview) => invoke({ action: 'save', draft, expectedVersion: preview.version, planDigest: preview.planDigest }),
    verifyDraft: (draft, preview) => invoke({ action: 'verify', draft: { id: draft.id, expectedVersion: draft.expectedVersion },
      expectedVersion: preview.version + 1, afterDigest: preview.afterDigest, planDigest: preview.planDigest }),
  };
}

export async function getCatalogEditorMode(db) {
  db ??= await getPriestEditorWriteDb();
  return withFirestoreQuota(() => createAccessSetsV2Gateway(db).readMode()).catch((error) => {
    if (error?.code === 'permission-denied') return 'legacy'; // Rules still gate the legacy writer.
    throw error;
  });
}

async function readTagRegistry(db, { strict = false } = {}) {
  return withFirestoreQuota(() => getLiteDoc(liteDoc(db, PRAYER_TAG_REGISTRY))).then((doc) => doc.data())
    .catch((error) => {
      if (!strict && error?.code === 'permission-denied') return undefined;
      throw error;
    });
}

export async function usesCanonicalCatalogWriter() {
  const db = await getPriestEditorWriteDb();
  const mode = await getCatalogEditorMode(db);
  if (mode === 'suspended') throw new Error('Рэдагаванне каталога часова спынена.');
  return mode === 'canonical' || Boolean(await readTagRegistry(db));
}

async function tagApi() {
  const { connectCanonicalPrayerSaveApi } = await import('./canonicalPrayerCallable');
  return connectCanonicalPrayerSaveApi(import.meta.env.VITE_CANONICAL_CATALOG_REGION || 'europe-west1', { tagOperation: true });
}

export async function previewPrayerTagChange(change) {
  const api = await tagApi();
  return withFirestoreQuota(() => api.previewTag(change));
}

function confirmTagCommit(version) {
  requestContentRefresh();
  advancePrayerCatalogRevision();
  return version;
}

export async function verifyPrayerTagChange(preview) {
  const api = await tagApi();
  const receipt = await withFirestoreQuota(() => api.verify(preview));
  const version = preview.version + Number(Boolean(preview.writes));
  if (receipt?.version !== version || receipt?.parity !== 'verified') throw new Error('tag-save-unconfirmed');
  return confirmTagCommit(version);
}

export async function savePrayerTagChange(change, preview) {
  const api = await tagApi();
  const version = preview.version + Number(Boolean(preview.writes));
  let saveError;
  try {
    const receipt = await withFirestoreQuota(() => api.saveTag(change, preview));
    // The Callable returns this receipt only after the transaction commits.
    if (receipt?.committedVersion === version && receipt?.planDigest === preview.planDigest
      && receipt?.afterDigest === preview.afterDigest) return confirmTagCommit(version);
  } catch (error) {
    if (!catalogSaveNeedsVerification(error)) throw error;
    saveError = error;
  }

  try {
    return await verifyPrayerTagChange(preview);
  } catch (cause) {
    throw Object.assign(new Error('tag-save-unconfirmed', { cause }), {
      catalogMessage: unconfirmedCatalogSaveMessage(saveError ?? cause),
    });
  }
}

export async function commitCanonicalCatalog({ edits, draft }) {
  const { connectCanonicalPrayerSaveApi } = await import('./canonicalPrayerCallable');
  const api = connectCanonicalPrayerSaveApi(import.meta.env.VITE_CANONICAL_CATALOG_REGION || 'europe-west1');
  const preview = await withFirestoreQuota(() => draft ? api.previewDraft(draft) : api.preview(edits));
  if (!globalThis.confirm('Пацвердзіць змены каталога? Запісаў: ' + (preview.writes + preview.extraWrites))) {
    throw new Error('Захаванне скасавана.');
  }
  const version = preview.version + Number(Boolean(draft || preview.writes));
  let receipt;
  let saveError;
  try {
    receipt = await withFirestoreQuota(() => draft ? api.saveDraft(draft, preview) : api.save(edits, preview));
  } catch (error) {
    if (!catalogSaveNeedsVerification(error)) throw error;
    saveError = error;
  }
  if (receipt?.committedVersion !== version || receipt?.planDigest !== preview.planDigest
    || receipt?.afterDigest !== preview.afterDigest || (draft && receipt.id !== preview.id)) {
    try {
      receipt = await withFirestoreQuota(() => draft ? api.verifyDraft(draft, preview) : api.verify(preview));
      if (receipt?.version !== version || receipt.parity !== 'verified' || (draft && receipt.id !== preview.id)) {
        throw new Error('catalog-verification-mismatch');
      }
    } catch (cause) {
      const message = unconfirmedCatalogSaveMessage(saveError ?? cause);
      throw Object.assign(new Error(message, { cause }), { catalogMessage: message });
    }
  }
  requestContentRefresh();
  return receipt;
}

async function readEditorContent(db, privatePaths) {
  const read = (name) => withFirestoreQuota(() => getLiteDocs(liteCollection(db, name))).then(rows);
  const [publicPrayers, privatePrayers, publicCategories, privateCategories] = await Promise.all([
    read('prayers'), read(privatePaths.prayers), read('prayerCategories'), read(privatePaths.prayerCategories),
  ]);
  const legacy = privatePaths === PRAYER_STORAGE;
  const merge = (publicRows, protectedRows) => [...new Map(
    [...publicRows, ...protectedRows.map((row) => legacy ? { ...row, effectivePriestOnly: true } : row)]
      .map((row) => [row.id, row]),
  ).values()];
  return { prayers: merge(publicPrayers, privatePrayers), categories: merge(publicCategories, privateCategories) };
}

const canonicalPaths = { prayers: 'protectedPrayers', prayerCategories: 'protectedCategories' };

export async function readCanonicalEditorContent() {
  return readEditorContent(await getPriestEditorWriteDb(), canonicalPaths);
}

// Only editor views consume this server snapshot. No reader overlay, device
// grant, persistent cache, or nonempty-folder filtering participates.
export async function readAdminPrayerContent({ coherent = false, minVersion = 0 } = {}) {
  const db = await getPriestEditorWriteDb();
  const readVersion = () => withFirestoreQuota(() => getLiteDoc(liteDoc(db, CONTENT_CONTROL)))
    .then((snapshot) => snapshot.data()?.version ?? 0);
  const before = coherent ? await readVersion() : 0;
  if (before < minVersion) throw new Error('content-snapshot-drift');
  const mode = await withFirestoreQuota(() => createAccessSetsV2Gateway(db).readMode());
  const privatePaths = mode === 'legacy' ? PRAYER_STORAGE : canonicalPaths;
  const [content, tags] = await Promise.all([
    readEditorContent(db, privatePaths),
    readTagRegistry(db, { strict: true }),
  ]);
  if (coherent && before !== await readVersion()) {
    throw new Error('content-snapshot-drift');
  }
  return { ...content, mode, tagRegistry: tags };
}

export async function readStoredPrayerForEditor(id) {
  const db = await getPriestEditorWriteDb();
  if (await getCatalogEditorMode(db) !== 'legacy') {
    const protectedRow = await withFirestoreQuota(() => createAccessSetsV2Gateway(db).readContent('prayers', id));
    if (protectedRow) return protectedRow;
    const publicRow = await withFirestoreQuota(() => getLiteDoc(liteDoc(db, 'prayers', id)));
    return publicRow.exists() ? { ...publicRow.data(), id } : null;
  }
  const snapshot = await withFirestoreQuota(() => getLiteDoc(liteDoc(db, PRAYER_STORAGE.prayers, id)));
  if (snapshot.exists()) return { ...snapshot.data(), id, effectivePriestOnly: true };
  const publicRow = await withFirestoreQuota(() => getLiteDoc(liteDoc(db, 'prayers', id)));
  return publicRow.exists() ? { ...publicRow.data(), id } : null;
}
export async function getPrayerContentWriter() {
  const db = await getPriestEditorDb();
  return createPrayerContentWriter({ db, fs: firestoreFns, withQuota: withFirestoreQuota, transact: (dbRef, update) => quotaSafeTransaction(runTransaction, dbRef, update) });
}
export async function mutatePrayerContent(edit, hooks) {
  const result = await (await getPrayerContentWriter()).mutate(edit, hooks);
  requestContentRefresh();
  return result;
}
export async function saveStoredPrayer(id, data, create = false) {
  const db = await getPriestEditorDb();
  const key = id || doc(collection(db, 'prayers')).id;
  if (await usesCanonicalCatalogWriter()) {
    const { priestOnly, accessSets, ...patch } = normalizePrayerSourceFields(data, { editor: true });
    if (typeof patch.source === 'string') patch.sourceManual = normalizePrayerSource(patch.source) !== patch.source;
    const legacy = await getCatalogEditorMode() === 'legacy';
    if (accessSets !== undefined || (legacy && priestOnly !== undefined) || (create && priestOnly)) {
      patch.accessSets = accessSets ?? (priestOnly ? ['priest'] : []);
    }
    await commitCanonicalCatalog({ edits: [{ kind: 'prayers', id: key, action: create ? 'create' : 'update', patch }] });
    let prayer;
    try {
      prayer = await readStoredPrayerForEditor(key);
      if (!prayer) throw new Error('catalog-reload-missing-prayer');
    } catch (cause) {
      const message = 'Захаванне пацверджана, але не ўдалося перачытаць малітву. Абнавіце старонку.';
      throw Object.assign(new Error(message, { cause }), { catalogMessage: message });
    }
    return { id: key, prayer };
  }
  if (data.accessSets !== undefined) throw new Error('Кананічны каталог недаступны. Абнавіце форму.');
  let targetCollection = 'prayers';
  let expected;
  await mutatePrayerContent((content) => {
    const old = content.prayers.find((item) => item.id === key);
    if (!create && !old) throw new Error('Малітва не знойдзена.');
    const { id: _id, ...payload } = normalizePrayerSourceFields({ ...old, ...data }, { existing: old, editor: true });
    // Keep manual wording for sources outside the confirmed edition list.
    const sourceManual = typeof payload.source === 'string' && normalizePrayerSource(payload.source) !== payload.source;
    expected = { ...old, ...payload, id: key, sourceManual,
      priestOnly: payload.priestOnly === undefined ? old?.priestOnly === true : payload.priestOnly === true,
      ...(create ? { createdAt: serverTimestamp() } : {}), updatedAt: serverTimestamp() };
    content.prayers = content.prayers.filter((item) => item.id !== key);
    content.prayers.push(expected);
    targetCollection = prayerAccessPolicy(content.prayers, content.categories).prayerRestricted(expected)
      ? PRAYER_STORAGE.prayers : 'prayers';
  });
  // One targeted server read: never present a local/optimistic value as a
  // confirmed save. The same target is used for public and priest-only prayers.
  let snapshot;
  try {
    snapshot = await withFirestoreQuota(() => getDocFromServer(doc(db, targetCollection, key)));
  } catch (error) {
    throw new Error('Захаванне адпраўлена, але праверыць вынік на серверы не атрымалася. Абнавіце малітву перад паўторнай спробай.', { cause: error });
  }
  const prayer = snapshot.exists() ? { ...snapshot.data(), id: key } : null;
  assertPrayerSaveConfirmed(prayer, expected);
  return { id: key, prayer };
}
export async function removeStoredPrayer(id) {
  if (await usesCanonicalCatalogWriter()) {
    await commitCanonicalCatalog({ edits: [{ kind: 'prayers', id, action: 'delete' }] });
    return;
  }
  await mutatePrayerContent((content) => {
    content.prayers = content.prayers.filter((item) => item.id !== id);
    content.categories = content.categories.map((c) => (c.prayerIds || []).includes(id)
      ? { ...c, prayerIds: c.prayerIds.filter((value) => value !== id), updatedAt: serverTimestamp() } : c);
  });
}
