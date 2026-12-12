export const SCHEDULE_TYPES = Object.freeze(['manual', 'fixedFeast', 'fixedStart', 'liturgical']);

/** Ids of Ordo celebrations; `good-friday` is a year anchor. */
export const LITURGICAL_EVENTS = Object.freeze([
  'good-friday', 'pentecost', 'trinity', 'corpus-christi', 'sacred-heart', 'immaculate-heart', 'christ-king', 'holy-family',
]);

const pad = (value) => String(value).padStart(2, '0');

/** `YYYY-MM-DD` of an existing civil date, else null (29.02 outside leap years). */
export function civilDate(year, month, day) {
  const date = new Date(Date.UTC(year, month - 1, day));
  const exists = date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
  return exists ? `${year}-${pad(month)}-${pad(day)}` : null;
}

export const isCivilDate = (value) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(typeof value === 'string' ? value : '');
  return Boolean(match) && civilDate(Number(match[1]), Number(match[2]), Number(match[3])) === value;
};
