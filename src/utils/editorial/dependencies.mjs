/** Who uses an editorial document. The Publisher repeats the final check on the whole public projection. */
import { COMPLEMENTARY_PSALMODY_TEMPLATE, SUNDAY_WEEK_1_TEMPLATE } from '../../constants/officeFields.js';
import { applyDocumentChange } from './changes.mjs';

const list = (value) => (Array.isArray(value) ? value : value ? [value] : []);
const labelOf = (row) => row.title || row._feastName || row.name || row.id;
const ruleUses = (row, id) => {
  const rules = [...Object.values(row._fieldRules || {}),
    ...Object.values(row._seasonalVariants || {}).flatMap((fields) => Object.values(fields || {}).map((field) => field?.rule))];
  return rules.some((rule) => rule?.template === id || (rule?.source === 'sunday-week-1' && id === SUNDAY_WEEK_1_TEMPLATE)
    || (rule?.source === 'complementary' && id === COMPLEMENTARY_PSALMODY_TEMPLATE));
};
const calendarDays = (row) => [row.daysRef, row.celebration?.daysRef, ...list(row.fallbackDaysRefs)].flatMap((ref) => list(ref?.dayIds));
const calendarTemplates = (row) => [...list(row.templates), row.defaultTemplate, row.daysRef?.template,
  ...list(row.celebration?.templates), row.celebration?.defaultTemplate, ...list(row.fallbackDaysRefs).map((ref) => ref?.template)];

export const DEPENDENCY_SOURCES = Object.freeze({
  days: ['readings', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides', 'days', 'liturgicalProperTexts'],
  liturgicalProperTexts: ['readings', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides', 'days'],
  liturgicalTemplates: ['days', 'liturgicalProperTexts', 'liturgicalTemplates', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides'],
  readings: ['readings'],
  invitatoriums: [], completoriums: [],
});

/**
 * @param {Record<string, object[]>} corpus public rows by collection
 * @returns {{collection: string, id: string, label: string, reason: string}[]}
 */
export function dependentsOf(collection, id, corpus) {
  const found = [];
  const add = (name, row, reason) => found.push({ collection: name, id: row.id, label: String(labelOf(row)), reason });
  const rows = (name) => corpus[name] || [];
  if (collection === 'readings') {
    rows('readings').filter((row) => row._massReadingsRef?.doc === id).forEach((row) => add('readings', row, 'выкарыстоўвае набор чытанняў'));
    return found;
  }
  if (collection === 'days' || collection === 'liturgicalProperTexts') {
    const twin = collection === 'days' ? 'liturgicalProperTexts' : 'days';
    if (rows(twin).some((row) => row.id === id)) return found; // The same identity stays available.
    rows('readings').filter((row) => row._dayId === id || list(row._dayIds).includes(id)).forEach((row) => add('readings', row, 'чытанні прывязаны да гэтага дня'));
    for (const name of ['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides']) {
      rows(name).filter((row) => calendarDays(row).includes(id)).forEach((row) => add(name, row, 'каляндар спасылаецца на гэты дзень'));
    }
    if (id === 'office-for-dead') add('days', { id }, 'Афіцый за памерлых патрэбны рэдактару і чытачу');
    return found;
  }
  if (collection === 'liturgicalTemplates') {
    for (const name of DEPENDENCY_SOURCES.liturgicalTemplates) {
      rows(name).filter((row) => row.id !== id && ([...list(row._templates), row._defaultTemplate, ...calendarTemplates(row),
        ...Object.entries(row._commonBase || {}).flat()].includes(id) || ruleUses(row, id))).forEach((row) => add(name, row, 'выкарыстоўвае гэты агульны тэкст'));
    }
  }
  return found;
}

/** Rows as they will be after the pending changes; a changed source keeps its published row. */
export function overlayRows(collection, rows, changes) {
  const result = new Map(rows.map((row) => [row.id, row]));
  for (const change of changes) {
    if (change.type !== 'document' || change.collection !== collection) continue;
    try {
      const next = applyDocumentChange(result.get(change.documentId) || null, change);
      if (next) result.set(change.documentId, next); else result.delete(change.documentId);
    } catch { /* shown as a conflict in the queue */ }
  }
  return [...result.values()];
}
