/** Where readers look for the Mass readings of a day: the same calendar plan as the public readings page. */
import { planReadings, resolveRuntimeDay } from '../ordo/runtime.js';

/**
 * The binding of new readings opened from a calendar date, as a seed for the reading form.
 * `dayId` chooses the celebration. A reading bound to a day ID alone is never found by a reader,
 * so the calendar date, feast or period always comes from the plan.
 */
export function readingBinding(date, diocese, dayId = '') {
  const plan = planReadings(resolveRuntimeDay(date, { diocese }), { dayId });
  const option = plan.options.find((item) => item.optionId === plan.selectedOptionId);
  const preferred = option?.allowedChoices[0]?.default;
  // Readings created from the day of a saint are that saint's own; the weekday has its own day page.
  const entry = option?.lookup.find((item) => item.purpose === (dayId ? 'proper' : preferred)) || option?.lookup[0];
  const where = entry?.where;
  if (!where) return null;
  const own = entry.purpose === 'proper';
  const common = { title: own ? option.title : '', variant: where._variant || '', dayId: own ? dayId || option.daysRef?.dayIds?.[0] || '' : option.kind === 'temporal' ? dayId : '' };
  if (where._feast) return { ...common, type: 'feast', feast: where._feast };
  if (where._date) return { ...common, type: 'date', date: where._date };
  if (!where._periodType) return null;
  // The days after Ash Wednesday are looked up as week 0 or no week, and are stored with no week.
  const weeks = [where._periodWeekNumber].flat();
  const week = weeks.includes(null) ? null : weeks[0];
  return { ...common, type: 'period', periodType: where._periodType, periodWeekNumber: week, dayOfWeek: Number(where._dayOfWeek),
    year: (Number(where._dayOfWeek) === 1 ? plan.sundayCycle : where._periodType === 'ordinary' ? plan.cycle : '') || '' };
}
