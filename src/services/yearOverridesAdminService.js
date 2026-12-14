/**
 * Admin writes of year overrides (`liturgicalYearOverrides`): manual
 * decisions and the materialized (auto) transfers, which the admin can
 * confirm or correct. Public runtime only reads them (`ordoCalendarService.js`).
 */
import {
  collection, deleteDoc, doc, serverTimestamp, setDoc, updateDoc,
} from 'firebase/firestore';
import { db } from '@/plugins/firebase';
import { yearOverrideDocument, yearOverrideErrors } from '@/utils/ordo/yearOverrideDocument.mjs';
import { CALENDAR_COLLECTIONS, fetchYearOverridesFresh } from '@/services/ordoCalendarService';

export { yearOverrideDocument };

export async function saveYearOverride(draft) {
  const data = yearOverrideDocument(draft);
  const errors = yearOverrideErrors(data);
  if (errors.length) throw new Error(errors.join('; '));
  const overrides = collection(db, CALENDAR_COLLECTIONS.yearOverrides);
  if (draft.id) {
    // `setDoc` replaces the document, so removed optional fields disappear.
    await setDoc(doc(overrides, draft.id), { ...data, createdAt: draft.createdAt || serverTimestamp(), updatedAt: serverTimestamp() });
  } else {
    await setDoc(doc(overrides), { ...data, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
  }
  return fetchYearOverridesFresh();
}

export async function setYearOverrideEnabled(id, enabled) {
  await updateDoc(doc(db, CALENDAR_COLLECTIONS.yearOverrides, id), { enabled: Boolean(enabled), updatedAt: serverTimestamp() });
  return fetchYearOverridesFresh();
}

export async function deleteYearOverride(id) {
  await deleteDoc(doc(db, CALENDAR_COLLECTIONS.yearOverrides, id));
  return fetchYearOverridesFresh();
}
