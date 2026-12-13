/**
 * B2 Firestore query → V1 lookup selector mapping (A1 contract, C3 lookup.mjs).
 * Each function returns the list of selectors whose ID union replaces the
 * corresponding Web query set. Values are kept exactly as the Web queries them.
 */
import { getPeriodDayDocumentId, PERIOD_PHASES } from '../ordo/periods.js';
import { check, ERR } from './format.mjs';

const feastForms = (code) => {
  const normalized = String(code || '').replace(/^feast-/u, '');
  return [...new Set([normalized, `feast-${normalized}`])];
};

/** `fixedDateVariantsOf`: DD.MM and D.M forms of one calendar date. */
export function fixedDateKeys(date) {
  const day = date.getDate();
  const month = date.getMonth() + 1;
  const pad = (value) => String(value).padStart(2, '0');
  return [...new Set([`${pad(day)}.${pad(month)}`, `${day}.${month}`])];
}

export const daysByDate = (dateKey) => [['days', 'date', dateKey]];
/** `dynamicFeastVariants`: both `x` and `feast-x` forms. */
export const daysByFeast = (code) => feastForms(code).map((value) => ['days', 'feast', value]);
/** findPeriodDay runs a string pair and a numeric pair query. */
export const daysByPeriod = (periodType, week, dayOfWeek) => [
  ['days', 'period', periodType, `${week}`, `${dayOfWeek}`],
  ['days', 'period', periodType, Number(week), Number(dayOfWeek)],
];
export const properTextsByDate = (dateKey) => [['liturgicalProperTexts', 'date', dateKey]];

/** readingsService `firestoreQuery(spec)`; `_dayId` and `_dayIds` share the `dayId` selector. */
export function readingsBySpec(spec) {
  switch (spec.field) {
    case '_date': return [['readings', 'date', spec.value]];
    case '_feast': return [['readings', 'feast', spec.value]];
    case '_dayId':
    case '_dayIds': return [['readings', 'dayId', spec.value]];
    case 'period': return [['readings', 'period', spec.value._periodType,
      spec.value._periodWeekNumber ?? null, Number(spec.value._dayOfWeek)]];
    default: return [];
  }
}

/** Calendar dates of the Web offline window: yesterday, today and +7. */
export function windowDates(now = new Date(), behind = 1, ahead = 7) {
  const base = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  return Array.from({ length: behind + ahead + 1 }, (_, index) => {
    const date = new Date(base);
    date.setDate(base.getDate() - behind + index);
    return date;
  });
}

/** Date selectors guaranteed for every window date even without an Ordo context. */
export function windowDateSelectors(dates) {
  return dates.flatMap((date) => fixedDateKeys(date).flatMap((key) => [
    ...daysByDate(key), ...properTextsByDate(key), ['readings', 'date', key],
  ]));
}

/** Retired `days` / `liturgicalProperTexts` record. The builder never publishes retired readings. */
export const isRetired = (collection, row) => collection !== 'readings' && row._obsolete === true;

/**
 * Selectors a public record must be listed under (C3 lookup.mjs `selectorsFor`,
 * #370 9c7174b7). Values are kept exactly as stored. A retired day or Proper has
 * none: it stays readable by ID, but no date, feast or period finds it.
 */
export function recordSelectors(collection, row) {
  const selectors = [];
  if (!['days', 'liturgicalProperTexts', 'readings'].includes(collection) || isRetired(collection, row)) return selectors;
  if (row._date != null) selectors.push([collection, 'date', row._date]);
  if (collection === 'liturgicalProperTexts') return selectors;
  if (row._feast != null) selectors.push([collection, 'feast', row._feast]);
  if (collection === 'readings') {
    for (const id of new Set([row._dayId, ...(row._dayIds ?? [])])) {
      if (id !== undefined) selectors.push([collection, 'dayId', id]);
    }
  }
  const week = row._periodWeekNumber;
  const day = row._dayOfWeek;
  if (row._periodType != null && day != null
    && (collection === 'days' ? week != null && typeof week === typeof day : week !== undefined && typeof day === 'number')) {
    selectors.push([collection, 'period', row._periodType, week, day]);
  }
  return selectors;
}

/** The only current V1 record that legitimately has no lookup selector (C3 strict lookup). */
export const SELECTORLESS_IDS = Object.freeze({ days: Object.freeze(['office-for-dead']) });

export function canonicalPeriodDayId(id) {
  const match = /^([a-z]+)-w(?:0|[1-9]\d?)-d[1-7]$/u.exec(id);
  return match && Object.hasOwn(PERIOD_PHASES, match[1]) ? id : '';
}

const ordinal = (value, min, max, strings) => (typeof value === 'number' && Number.isSafeInteger(value)
  || strings && typeof value === 'string' && /^(?:0|[1-9]\d*)$/u.test(value))
  && Number(value) >= min && Number(value) <= max;

export function validPeriodSelector(collection, [type, week, day]) {
  const days = collection === 'days';
  return typeof type === 'string' && Object.hasOwn(PERIOD_PHASES, type)
    && (days ? typeof week === typeof day : week === null || typeof week === 'number')
    && (week === null && !days || ordinal(week, 0, 34, days)) && ordinal(day, 1, 7, days);
}

export function periodDaySlot(row) {
  const canonicalId = canonicalPeriodDayId(row.id);
  check(!canonicalId || row._obsolete !== true, ERR.periodRetired, 'Retired canonical period day', { id: row.id });
  if (row._obsolete === true) return '';
  const coordinates = [row._periodType, row._periodWeekNumber, row._dayOfWeek];
  const complete = coordinates.every((value) => value != null);
  check(!complete || (!row._feast && validPeriodSelector('days', coordinates)), ERR.lookup,
    'Invalid day period selector', { id: row.id });
  check(complete || row._periodType == null || row._date != null || canonicalId, ERR.lookup,
    'Incomplete day period selector', { id: row.id });
  const slot = complete ? getPeriodDayDocumentId(...coordinates) : '';
  check(!canonicalId || !slot || canonicalId === slot, ERR.periodMismatch,
    'Canonical day ID differs from its period selector', { id: row.id, slot });
  return canonicalId || slot;
}
