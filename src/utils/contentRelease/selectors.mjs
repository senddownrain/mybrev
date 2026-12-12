/**
 * B2 Firestore query → V1 lookup selector mapping (A1 contract, C3 lookup.mjs).
 * Each function returns the list of selectors whose ID union replaces the
 * corresponding Web query set. Values are kept exactly as the Web queries them.
 */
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
