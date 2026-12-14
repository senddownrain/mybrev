export const PERIOD_PHASES = Object.freeze({
  advent: ['advent-weekdays', 'dec17-24'],
  christmas: ['octave', 'before-epiphany', 'after-epiphany'],
  lent: ['ash-days', 'lent-weeks'],
  holyweek: ['palm-sunday', 'holy-week', 'triduum'],
  easter: ['octave', 'before-ascension', 'after-ascension', 'pentecost'],
  ordinary: ['before-lent', 'after-pentecost'],
});

export function getPeriodDayDocumentId(periodType, periodWeekNumber, dayOfWeek) {
  const period = String(periodType || '').trim();
  const week = Number(periodWeekNumber);
  const day = Number(dayOfWeek);
  if (!period || !Number.isInteger(week) || week < 0 || !Number.isInteger(day) || day < 1 || day > 7) {
    return '';
  }
  return `${period}-w${week}-d${day}`;
}
