/**
 * What a reader gets instead of an own text of the Hours that a prepared change takes away. The answer comes from the
 * public assembly over the edits of the same publication; nothing computed here is ever stored.
 */
import { FIRST_VESPER_FIELDS, OFFICE_CONTENT_FIELDS, TE_DEUM_FIELD } from '../../constants/officeFields.js';
import { sameValue } from './changes.mjs';
import { DAY, isBlankText, nextPlace, partSource, placeOn, PROPER } from './officeEditor.mjs';
import { buildOfficeView } from './officeView.mjs';
import { overlayReader, pendingRows } from './overlayReader.mjs';

const TEXTS = OFFICE_CONTENT_FIELDS.filter((field) => field !== TE_DEUM_FIELD);

/** Parts that lose their own text, or take it from another place by a changed rule. */
export function inheritedFields(change) {
  if (change.type !== 'document' || change.action !== 'update' || ![DAY, PROPER].includes(change.collection)) return [];
  const { set, before, remove } = change;
  const ruled = Object.hasOwn(set, '_fieldRules') || remove.includes('_fieldRules')
    ? TEXTS.filter((field) => !sameValue(before._fieldRules?.[field] ?? null, set._fieldRules?.[field] ?? null)) : [];
  return TEXTS.filter((field) => remove.includes(field) || (Object.hasOwn(set, field) ? isBlankText(set[field]) : ruled.includes(field)));
}

/** Everything readers get together with this change: its group, its sent package or the current choice. */
export function publishedTogether(change, changes, selected = []) {
  const together = (row) => row.id === change.id || (change.releaseId ? row.releaseId === change.releaseId
    : !row.releaseId && ((change.group && row.group === change.group) || (selected.includes(change.id) && selected.includes(row.id))));
  return changes.filter(together);
}

export function describeSource(source, origin = '') {
  if (source.omitted) return 'Гэтая частка наўмысна не чытаецца.';
  if (source.kind === 'empty') return 'Агульны тэкст не знойдзены: гэтая частка будзе пустой.';
  const name = source.name ? `: ${source.name}` : '';
  if (origin === 'current-day') return `Будзе выкарыстаны тэкст з бягучага дня${name}.`;
  if (source.kind === 'same') return `Паўторыцца тэкст іншай часткі${name}.`;
  if (source.kind === 'own') return 'Застанецца ўласны тэкст.';
  return source.kind === 'auto' ? 'Тэкст збярэцца аўтаматычна.' : `Будзе выкарыстаны агульны тэкст${name}.`;
}

/**
 * @param {object} p
 * @param {object} p.change
 * @param {object[]} p.together  prepared changes published with it (`publishedTogether`)
 * @param {object} p.base        the published corpus
 * @param {Function} p.fetchContent  `fetchContentByDate` of the reader's store
 * @param {string} [p.date]      ISO date; by default the nearest date on which the document is read
 * @param {string} p.diocese
 * @returns {Promise<{status: 'ready'|'no-date'|'not-read', date?: string, diocese?: string, variant?: string, fields?: Record<string, {value: *, note: string}>}>}
 */
export async function previewInherited({ change, together, base, fetchContent, date = '', diocese }) {
  const rows = await pendingRows(base, together);
  const row = rows.get(change.collection)?.get(change.documentId);
  const id = change.documentId;
  if (!row) return { status: 'no-date' };
  const target = date ? placeOn(date, diocese, change.collection, row) : nextPlace(change.collection, row, { diocese });
  if (!target) return { status: date ? 'not-read' : 'no-date' };
  const fields = inheritedFields(change);
  const first = fields.filter((field) => FIRST_VESPER_FIELDS.includes(field));
  const build = (firstVespers) => buildOfficeView({ fetchContent, reader: overlayReader(base, rows), target, firstVespers,
    document: { collection: change.collection, id, row } });
  let view;
  try { view = await build(first.length > 0); } catch (error) {
    if (error.code === 'day-missing') return { status: 'not-read' };
    throw error;
  }
  if (view.shadowId) return { status: 'not-read' };
  const { resolved, context, variants, dayId } = view;
  return {
    status: 'ready', date: target.date, diocese: target.diocese,
    variant: variants.length > 1 ? variants.find((item) => item.id === dayId)?.label || '' : '',
    fields: Object.fromEntries(fields.map((field) => {
      const source = partSource(field, { ...context, document: { collection: change.collection, row }, resolved });
      return [field, { value: source.value, note: describeSource(source, context.provenance[field]) }];
    })),
  };
}
