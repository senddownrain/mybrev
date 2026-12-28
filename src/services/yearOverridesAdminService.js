/**
 * Admin writes of year overrides (`liturgicalYearOverrides`): manual
 * decisions and the materialized (auto) transfers, which the admin can
 * confirm or correct. Public runtime only reads them (`ordoCalendarService.js`).
 * A decision is prepared here and reaches readers through the publication queue.
 */
import { editorialErrorMessage, readEditorialDocument, readPendingChanges, stageDocuments } from '@/services/editorialService';
import { yearOverrideDocument, yearOverrideErrors } from '@/utils/ordo/yearOverrideDocument.mjs';
import { CALENDAR_COLLECTIONS, fetchYearOverridesFresh } from '@/services/ordoCalendarService';

export { yearOverrideDocument };

const NAME = CALENDAR_COLLECTIONS.yearOverrides;

/** Prepared decisions by document ID: `row` is the future record, null when it goes away. */
export async function readPendingOverrides() {
  const rows = (await readPendingChanges()).filter((change) => change.collection === NAME);
  return new Map(await Promise.all(rows.map(async (change) => {
    const { data } = await readEditorialDocument(NAME, change.documentId);
    return [change.documentId, { row: data && { ...data, id: change.documentId }, locked: Boolean(change.releaseId) }];
  })));
}

async function stage(id, edit, title) {
  try {
    const { source, pending, data } = await readEditorialDocument(NAME, id);
    await stageDocuments([{ collection: NAME, documentId: id, source, next: edit(data), title, version: pending?.version }]);
  } catch (error) { throw new Error(editorialErrorMessage(error), { cause: error }); }
  return fetchYearOverridesFresh();
}

const newId = () => Array.from(crypto.getRandomValues(new Uint8Array(20)), (byte) => (byte % 36).toString(36)).join('');

export async function saveYearOverride(draft) {
  const data = yearOverrideDocument(draft);
  const errors = yearOverrideErrors(data);
  if (errors.length) throw new Error(errors.join('; '));
  // The whole record is replaced, so removed optional fields disappear.
  return stage(draft.id || newId(), () => data, titleOf(data));
}

const titleOf = ({ id, year, reason, targetCelebrationId }) => `${year}: ${reason || targetCelebrationId || id}`;

/** A decision shipped with the site has no stored record yet: the first change creates it. */
export const setYearOverrideEnabled = (item, enabled) => stage(item.id,
  (row) => ({ ...(row ?? yearOverrideDocument(item)), enabled: Boolean(enabled) }), titleOf(item));

export const deleteYearOverride = (item) => stage(item.id, () => null, titleOf(item));
