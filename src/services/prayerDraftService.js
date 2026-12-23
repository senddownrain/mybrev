import { collection, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp } from 'firebase/firestore';
import { getPriestEditorDb } from '@/plugins/priestFirebase';
import { commitCanonicalCatalog, getCatalogEditorMode, getPrayerContentWriter, readAdminPrayerContent, saveCatalogEdits, usesCanonicalCatalogWriter } from '@/services/prayerStorageService';
import { requestContentRefresh } from '@/utils/publicContentCache';
import { createDraftActions } from '@/utils/prayerDraftActions.mjs';
import { buildPrayerFromDraft, findDuplicateCandidates, publishBlockers, targetPrayerIdFor } from '@/utils/prayerDraftModel.mjs';
import { normalizePrayerSourceFields } from '@/utils/prayerSource.mjs';
import { getAuth } from 'firebase/auth';
import { firebaseApp } from '@/plugins/firebase';

const fs = { collection, doc, getDocFromServer, getDocsFromServer, runTransaction, serverTimestamp };

/** A public draft becomes a prepared change; it is marked published by the Publisher, not here. */
async function stageDraft(actions, id, { patch, expectedVersion, replaceId, acknowledgeDuplicates }) {
  const current = await actions.getDraft(id);
  if (current.status !== 'draft') return null;
  const data = normalizePrayerSourceFields({ ...current, ...patch }, { existing: current, editor: true });
  if (data.priestOnly) return null;
  const [blocker] = publishBlockers(data);
  if (blocker) throw new Error(blocker);
  const { prayers } = await readAdminPrayerContent();
  const target = replaceId ?? targetPrayerIdFor({ ...current, id });
  const existing = prayers.find((row) => row.id === target);
  if (replaceId && !existing) throw new Error('Малітва для замены больш не існуе. Абнавіце спіс.');
  if (existing?.accessSets?.length || existing?.effectiveAccessSets?.length) return null;
  if (!replaceId && !acknowledgeDuplicates
    && findDuplicateCandidates(data.title, prayers).some((match) => match.kind === 'exact' && match.id !== target)) {
    throw new Error('Малітва з такой назвай ужо ёсць. Пацвердзіце, што гэта іншая малітва.');
  }
  await actions.saveDraft(id, patch || {}, { expectedVersion });
  const { version } = await actions.getDraft(id);
  const { sourceDraftId: _draft, priestOnly: _priestOnly, ...payload } = buildPrayerFromDraft({ ...data, id }, { existing, editorSource: true });
  await saveCatalogEdits([{ kind: 'prayers', id: target, action: existing ? 'update' : 'create', patch: payload }], { draft: { id, version: Number(version) } });
  return { id: target, staged: true };
}

/** Actions bound to the editor Firestore (memory cache only) and the signed-in admin. */
export async function getDraftActions() {
  const db = await getPriestEditorDb();
  const writer = await getPrayerContentWriter();
  const actions = createDraftActions({ db, fs, writer, actorUid: getAuth(firebaseApp).currentUser.uid });
  return {
    ...actions,
    async publishDraft(id, { patch, accessSets, ...options } = {}) {
      if (await getCatalogEditorMode() === 'canonical' && !accessSets?.length) {
        const staged = await stageDraft(actions, id, { ...options, patch });
        if (staged) return staged;
      }
      if (await usesCanonicalCatalogWriter()) {
        return commitCanonicalCatalog({ draft: { id, ...options, ...(patch && { patch }),
          ...(accessSets !== undefined && { accessSets }) } });
      }
      if (accessSets !== undefined) throw new Error('Кананічны каталог недаступны. Абнавіце форму.');
      if (patch) {
        await actions.saveDraft(id, patch, { expectedVersion: options.expectedVersion });
        options.expectedVersion = (await actions.getDraft(id)).version;
      }
      const result = await actions.publishDraft(id, options);
      requestContentRefresh();
      return result;
    },
  };
}
