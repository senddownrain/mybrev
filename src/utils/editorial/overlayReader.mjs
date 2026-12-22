/**
 * The published corpus as a reader would see it after the prepared (and unsaved) edits.
 * Same interface as a pinned Content Release reader, so the public assembly runs unchanged.
 */
import { periodDaySlot, recordSelectors } from '../contentRelease/selectors.mjs';
import { getPeriodDayDocumentId } from '../ordo/periods.js';

const copy = (value) => (value === null || value === undefined ? null : JSON.parse(JSON.stringify(value)));
const byId = (a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
const sameSelector = (a, b) => a.length === b.length && a.every((value, index) => value === b[index]);
function slotOf(row) {
  try { return periodDaySlot(row); } catch { return ''; }
}

/** Preview only: the queue itself reports a source that moved. */
export function projectedRow(row, change) {
  if (change.action === 'delete') return null;
  const next = { ...row, ...change.set, id: change.documentId };
  for (const field of change.remove) delete next[field];
  return next;
}

/** Rows of the prepared document changes: Map<collection, Map<id, row|null>>. */
export async function pendingRows(base, changes) {
  const rows = new Map();
  for (const change of changes.filter(({ type }) => type === 'document')) {
    const source = change.action === 'create' ? null : await base.get(change.collection, change.documentId);
    if (!rows.has(change.collection)) rows.set(change.collection, new Map());
    rows.get(change.collection).set(change.documentId, projectedRow(source, change));
  }
  return rows;
}

export function withRow(rows, collection, id, row) {
  const next = new Map(rows);
  next.set(collection, new Map(rows.get(collection)).set(id, row && { ...row, id }));
  return next;
}

export function overlayReader(base, rows) {
  const own = (collection) => rows.get(collection) || new Map();
  const live = (collection) => [...own(collection).values()].filter(Boolean);
  const merge = (collection, list, extra) => [...list.filter((row) => !own(collection).has(row.id)), ...extra.map(copy)].sort(byId);
  return Object.freeze({
    releaseSeq: base.releaseSeq, manifestSha: base.manifestSha, contentVersion: base.contentVersion,
    get: async (collection, id) => (own(collection).has(id) ? copy(own(collection).get(id)) : base.get(collection, id)),
    async periodDay(type, week, day) {
      const id = getPeriodDayDocumentId(type, week, day);
      const edited = live('days').find((row) => slotOf(row) === id);
      if (edited) return copy(edited);
      const row = await base.periodDay(type, week, day);
      return row && own('days').has(row.id) ? null : row;
    },
    async query(selectors) {
      const lists = await Promise.all(selectors.map(async (selector) => {
        const [collection] = selector;
        return merge(collection, await base.query([selector]),
          live(collection).filter((row) => recordSelectors(collection, row).some((item) => sameSelector(item, selector))));
      }));
      return [...new Map(lists.flat().map((row) => [row.id, row])).values()];
    },
    all: async (collection) => merge(collection, await base.all(collection), live(collection)),
  });
}
