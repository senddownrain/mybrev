// G1 · C3.1 lookup parity. Maps the Firestore query shapes of the Web readers
// (B2 matrix: src/services/liturgicalDayService.js fetchDaysForDate/findPeriodDay/
// fetchProperTexts, src/services/readingsService.js firestoreQuery) to C3 lookup
// selectors, and evaluates both on a decoded corpus. Firestore semantics: strict
// type equality, `== null` matches only an explicit null, missing fields never match.
import { dynamicFeastCodesOf, extraFixedDatesOf, legacyContextOf, planReadings, resolveRuntimeDay } from '../../../src/utils/ordo/runtime.js';
import { readingQueriesOfPlan } from '../../../src/utils/ordo/readingsPlan.js';

export const DIOCESES = Object.freeze(['minsk-mohilev', 'pinsk', 'grodno', 'vitebsk']);
const feastVariants = (code) => {
  const bare = String(code || '').replace(/^feast-/u, '');
  return [...new Set([bare, `feast-${bare}`])];
};
const dateVariants = (iso) => {
  const [, month, day] = iso.split('-');
  return [...new Set([`${day}.${month}`, `${Number(day)}.${Number(month)}`])];
};

// Query specs of one date, as the Web readers build them. `where` is a list of
// [field, op, value]; `lookup` is the selector the CDN adapter must use instead.
export function webQueriesFor(iso, diocese) {
  const day = resolveRuntimeDay(iso, { diocese });
  const specs = [];
  const add = (collection, where, lookup) => specs.push({ collection, where, lookup });
  const context = legacyContextOf(day);
  const feasts = dynamicFeastCodesOf(day);
  const exclusive = feasts.map((code) => String(code).replace(/^feast-/u, ''))
    .find((code) => code === 'holyfamily' || code === 'buptismofthelord');
  if (context.periodType && context.periodWeek !== undefined && context.dayOfWeek) {
    const { periodType: type, periodWeek: week, dayOfWeek: dow } = context;
    add('days', [['_periodType', '==', type], ['_dayOfWeek', '==', `${dow}`], ['_periodWeekNumber', '==', `${week}`]],
      ['days', 'period', type, `${week}`, `${dow}`]);
    add('days', [['_periodType', '==', type], ['_dayOfWeek', '==', Number(dow)], ['_periodWeekNumber', '==', Number(week)]],
      ['days', 'period', type, Number(week), Number(dow)]);
  }
  const civil = dateVariants(iso);
  const extra = extraFixedDatesOf(day, civil[0]);
  if (!exclusive) for (const value of civil) add('days', [['_date', '==', value]], ['days', 'date', value]);
  for (const value of extra) add('days', [['_date', '==', value]], ['days', 'date', value]);
  if (!exclusive) {
    for (const value of new Set([...civil, ...extra])) {
      add('liturgicalProperTexts', [['_date', '==', value]], ['liturgicalProperTexts', 'date', value]);
    }
  }
  for (const code of feasts) for (const value of feastVariants(code)) add('days', [['_feast', '==', value]], ['days', 'feast', value]);
  const plan = planReadings(day);
  for (const spec of readingQueriesOfPlan(plan, { dayId: plan.options[0]?.daysRef?.dayIds?.[0] ?? '' })) {
    switch (spec.field) {
      case '_feast': add('readings', [['_feast', '==', spec.value]], ['readings', 'feast', spec.value]); break;
      case '_date': add('readings', [['_date', '==', spec.value]], ['readings', 'date', spec.value]); break;
      case '_dayId': add('readings', [['_dayId', '==', spec.value]], ['readings', 'dayId', spec.value]); break;
      case '_dayIds': add('readings', [['_dayIds', 'array-contains', spec.value]], ['readings', 'dayId', spec.value]); break;
      case 'period': {
        const { _periodType: type, _periodWeekNumber: week, _dayOfWeek: dow } = spec.value;
        add('readings', [['_periodType', '==', type], ['_periodWeekNumber', '==', week], ['_dayOfWeek', '==', Number(dow)]],
          ['readings', 'period', type, week, Number(dow)]);
        break;
      }
      default: throw new Error(`Unmapped Web readings query ${spec.field}`);
    }
  }
  return specs;
}

export function firestoreEval(records, { collection, where }) {
  const rows = Object.values(records[collection] ?? {});
  return rows.filter((row) => where.every(([field, op, value]) => {
    if (!Object.hasOwn(row, field)) return false;
    if (op === 'array-contains') return Array.isArray(row[field]) && row[field].includes(value);
    return row[field] === value;
  })).map((row) => row.id).sort();
}

export function lookupEval(lookup, selector) {
  const key = JSON.stringify(selector);
  return lookup.entries.find(([candidate]) => JSON.stringify(candidate) === key)?.[1] ?? [];
}

// Pairs of Web queries that the adapter merges by ID (dayId: `_dayId` ∪ `_dayIds`).
export function groupBySelector(specs) {
  const groups = new Map();
  for (const spec of specs) {
    const key = JSON.stringify(spec.lookup);
    if (!groups.has(key)) groups.set(key, new Map());
    groups.get(key).set(JSON.stringify(spec.where), spec);
  }
  return groups;
}

export function mergedWebResult(records, groups, selector) {
  const specs = [...(groups.get(JSON.stringify(selector))?.values() ?? [])];
  return [...new Set(specs.flatMap((spec) => firestoreEval(records, spec)))].sort();
}

export function isoRange(from, to) {
  const out = [];
  for (let t = Date.parse(from + 'T00:00:00Z'); t <= Date.parse(to + 'T00:00:00Z'); t += 86_400_000) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}
