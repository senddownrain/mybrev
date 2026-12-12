// G1 · C3.1 Wave 2 (decisions 5–7). Reader semantics of the four contested
// source shapes, taken from the engines as they are (no normalization):
//   Web  — src/services/liturgicalDayService.js (queryAll → withoutObsoleteDocuments,
//          get-by-ID unfiltered), src/services/readingsService.js (no _obsolete filter),
//          src/utils/ordo/definitions.js normalizeCalendarDefinitions (drops enabled === false
//          celebrations and diocese overrides), yearOverrides.js selectYearOverrides (disabled year
//          overrides stay in the definitions and are dropped at selection).
//   Flutter @619f5a03 (JS port, Dart NOT executed here) — lib/services/days_index.dart,
//          lib/utils/readings_index.dart + lib/ordo/readings_runtime.dart,
//          LiturgicalContentService proper-text index, lib/ordo/definitions.dart keep(), year_plan.dart
//          selectYearOverrides (same split as Web).
// diagnoseSource() classifies every contested row: `consistent` (both engines agree;
// #370 publishes or skips it as decided), or `fail-closed` (engines disagree: block the release).
import { firestoreEval } from './lookup-parity.mjs';

const OBSOLETE_FILTERED = { web: new Set(['days', 'liturgicalProperTexts']), flutter: new Set(['days', 'liturgicalProperTexts', 'readings']) };
export const CALENDAR_DEFINITIONS = Object.freeze(['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides']);

const rowsOf = (records, collection) => Object.values(records[collection] ?? {}).sort((a, b) => (a.id < b.id ? -1 : Number(a.id > b.id)));

// Web: Firestore query, then the reader's own _obsolete filter for that collection.
export function webQuery(records, spec) {
  const ids = firestoreEval(records, spec);
  if (!OBSOLETE_FILTERED.web.has(spec.collection)) return ids;
  return ids.filter((id) => records[spec.collection][id]._obsolete !== true);
}

const str = (value) => (value === null || value === undefined ? null : String(value));
const toInt = (value) => (Number.isInteger(value) ? value
  : typeof value === 'string' && /^-?\d+$/u.test(value) ? Number(value) : null);

// Flutter: local indexes over the installed generation, keyed as the Dart code keys them.
export function flutterQuery(records, spec) {
  const [collection, type, ...values] = spec.lookup;
  const rows = rowsOf(records, collection).filter((row) => !(OBSOLETE_FILTERED.flutter.has(collection) && row._obsolete === true));
  if (collection === 'days') {
    if (type === 'date') return rows.filter((row) => str(row._date) === values[0]).map((row) => row.id);
    if (type === 'feast') return rows.filter((row) => (str(row._feast) ?? '').trim() === values[0]).map((row) => row.id);
    // days_index: feast docs are not period-indexed; key = toString of each part; first id wins.
    const key = `${values[0]}|${toInt(values[1])}|${toInt(values[2])}`;
    const hit = rows.find((row) => !(str(row._feast) ?? '').trim() && row._periodType != null
      && row._periodWeekNumber != null && row._dayOfWeek != null
      && `${str(row._periodType)}|${str(row._periodWeekNumber)}|${str(row._dayOfWeek)}` === key);
    return hit ? [hit.id] : [];
  }
  if (collection === 'liturgicalProperTexts') return rows.filter((row) => str(row._date) === values[0]).map((row) => row.id);
  // readings_index: week key exists only when the field exists; null → 0; queries use week ?? 0.
  if (type === 'date') return rows.filter((row) => str(row._date) === values[0]).map((row) => row.id);
  if (type === 'feast') return rows.filter((row) => str(row._feast) === values[0]).map((row) => row.id);
  if (type === 'dayId') return rows.filter((row) => str(row._dayId) === values[0] || (row._dayIds ?? []).map(str).includes(values[0])).map((row) => row.id);
  const [periodType, week, day] = values;
  return rows.filter((row) => Object.hasOwn(row, '_periodWeekNumber') && str(row._periodType) === periodType
    && (toInt(row._periodWeekNumber) ?? 0) === (week ?? 0) && toInt(row._dayOfWeek) === day).map((row) => row.id);
}

// Flutter keep() for definitions and selectYearOverrides for one diocese (both @619f5a03).
export const flutterDefinitions = (rows) => rows.filter((row) => row.enabled !== false).map((row) => row.id).sort();
export const flutterYearOverrides = (rows, year, diocese) => rows.filter((row) => row.year === year && row.enabled !== false
  && (row.scope !== 'diocese' || row.dioceseId === diocese)).map((row) => row.id).sort();

const finding = (path, rule, status, message) => ({ path, rule, status, message });

// Every contested shape in a raw source map `path → {data}` or `path → data`.
export function diagnoseSource(documents) {
  const findings = [];
  for (const [path, entry] of Object.entries(documents).sort(([a], [b]) => (a < b ? -1 : Number(a > b)))) {
    const row = entry?.data ?? entry;
    const [collection] = path.split('/');
    if (row._obsolete === true) {
      if (OBSOLETE_FILTERED.web.has(collection) && OBSOLETE_FILTERED.flutter.has(collection)) {
        findings.push(finding(path, 'obsolete-selector-excluded', 'consistent',
          'Both readers keep the record by ID and drop it from date/feast/period selection. Published by ID without lookup selectors.'));
      } else {
        findings.push(finding(path, 'obsolete-engine-divergence', 'fail-closed',
          `Web ${OBSOLETE_FILTERED.web.has(collection) ? 'filters' : 'does not filter'} and Flutter `
          + `${OBSOLETE_FILTERED.flutter.has(collection) ? 'filters' : 'does not filter'} _obsolete in ${collection}.`));
      }
    }
    if (CALENDAR_DEFINITIONS.includes(collection) && row.enabled === false) {
      findings.push(finding(path, 'disabled-definition', 'consistent',
        collection === 'liturgicalYearOverrides' ? 'Both readers drop it when overrides are selected. Skipped in the projection.'
          : 'Both readers drop it when definitions are normalized. Skipped in the projection.'));
    }
    if (collection === 'readings' && row._periodType != null && !Object.hasOwn(row, '_periodWeekNumber')) {
      findings.push(finding(path, 'readings-period-without-week', 'consistent',
        'Neither reader can reach it by period (Firestore: missing ≠ null; Flutter: no index key). Other selectors stay, the field stays absent.'));
    }
    if (collection === 'days' && row._periodType != null && row._periodWeekNumber != null && row._dayOfWeek != null) {
      if (typeof row._periodWeekNumber !== typeof row._dayOfWeek) {
        findings.push(finding(path, 'days-mixed-period-types', 'fail-closed',
          'Web string and numeric queries both miss it; Flutter toString() index finds it.'));
      }
      if ((str(row._feast) ?? '').trim()) {
        findings.push(finding(path, 'days-feast-with-period', 'fail-closed',
          'Web period queries return it; Flutter days_index never period-indexes a feast document.'));
      }
    }
  }
  return { failClosed: findings.filter((item) => item.status === 'fail-closed').length, findings };
}
