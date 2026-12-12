import { getPeriodDayDocumentId } from '../../../src/utils/liturgicalDayResolution.js';
import { PERIOD_PHASES } from '../../../src/utils/ordo/season.js';
import { requireValid } from './format.mjs';

// Keep the values exactly as stored. The Web adapter runs two period queries
// for days and one numeric/null-week query for readings.
export function selectorsFor(collection, row) {
  const selectors = [];
  if (!['days', 'liturgicalProperTexts', 'readings'].includes(collection)) return selectors;
  if (row._obsolete === true && collection !== 'readings') return selectors;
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

// Both clients try the canonical ID before falling back to period queries.
// Validate the whole projected inventory before any lookup can choose a row.
export function validatePeriodDayIdentities(days) {
  const slots = new Set();
  for (const [id, row] of days) {
    const canonical = /^([a-z]+)-w(?:0|[1-9]\d?)-d[1-7]$/u.exec(id);
    const isCanonical = canonical && Object.hasOwn(PERIOD_PHASES, canonical[1]);
    requireValid(!(isCanonical && row._obsolete === true), 'Retired canonical period day can still resolve directly');
    const period = selectorsFor('days', row).find(selector => selector[1] === 'period');
    const periodSlot = period && !row._feast ? getPeriodDayDocumentId(...period.slice(2)) : '';
    requireValid(!isCanonical || !periodSlot || id === periodSlot, 'Canonical period day conflicts with its selector');
    const slot = isCanonical ? id : periodSlot;
    if (!slot) continue;
    requireValid(!slots.has(slot), 'Conflicting period days share one logical selector');
    slots.add(slot);
  }
}

export function makeLookup(records, canonical, { strict = true } = {}) {
  const bySelector = new Map();
  for (const collection of ['days', 'liturgicalProperTexts', 'readings']) {
    for (const [id, row] of records[collection] ?? []) {
      const selectors = selectorsFor(collection, row);
      if (strict) {
        requireValid(collection !== 'readings' || row._obsolete !== true, 'Obsolete readings have divergent client semantics');
        if (row._obsolete === true) continue;
        const period = selectors.some((selector) => selector[1] === 'period');
        const completeDayPeriod = collection === 'days' && row._periodType != null
          && row._periodWeekNumber != null && row._dayOfWeek != null;
        requireValid(!completeDayPeriod || period, 'Mixed day period types have divergent client semantics');
        requireValid(!completeDayPeriod || !row._feast, 'Day has divergent feast and period selectors');
        requireValid(selectors.length > 0 || (collection === 'days' && id === 'office-for-dead'), 'Record has no supported lookup selector');
        const missingReadingWeek = collection === 'readings' && !Object.hasOwn(row, '_periodWeekNumber');
        if (row._periodType != null && !missingReadingWeek && (collection === 'readings' || row._date == null)) {
          requireValid(period, 'Incomplete or invalid period selector');
        }
      }
      for (const selector of selectors) {
        const key = canonical(selector);
        if (!bySelector.has(key)) bySelector.set(key, { selector, ids: new Set() });
        bySelector.get(key).ids.add(id);
      }
    }
  }
  const entries = [...bySelector.keys()].sort().map((key) => {
    const { selector, ids } = bySelector.get(key);
    return [selector, [...ids].sort()];
  });
  return { codecVersion: 1, kind: 'lookup', entries };
}
