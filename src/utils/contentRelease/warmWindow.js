/**
 * Offline window beyond the fixed dates: run the real Hours and Readings lookups
 * of every window date and diocese against the staged generation, so the
 * period, feast, transfer, day-ID and fallback shards they touch are installed
 * before activation. One implementation of the queries, no parallel list.
 */
import moment from '@/utils/moment-be';
import { fetchDaysForDate } from '@/services/liturgicalDayService';
import { getReadingsForDate } from '@/services/readingsService';
import { createReadSession } from '@/utils/contentCache';
import { ORDO_DIOCESES } from '@/utils/ordoDiocese';
import {
  dynamicFeastCodesOf, extraFixedDatesOf, legacyContextOf, planReadings, resolveRuntimeDay,
} from '@/utils/ordo/runtime';
import { withReleaseCalendar } from './liturgical.js';
import { releaseReader } from './reader.mjs';

export async function warmLiturgicalWindow(generation, dates) {
  const release = releaseReader(generation);
  const days = await withReleaseCalendar(release, () => dates.flatMap((date) => ORDO_DIOCESES.map(({ value: diocese }) => {
    const mDate = moment(date).startOf('day');
    const resolved = resolveRuntimeDay(mDate.format('YYYY-MM-DD'), { diocese });
    return {
      mDate, resolved, context: legacyContextOf(resolved), feasts: dynamicFeastCodesOf(resolved),
      extraFixedDates: extraFixedDatesOf(resolved, mDate.format('DD.MM')), plan: planReadings(resolved),
    };
  })));
  for (const { mDate, context, feasts, extraFixedDates, plan } of days) {
    const session = Object.assign(createReadSession(), { release });
    const { fixedDateDays } = await fetchDaysForDate(mDate, context, feasts, session, { extraFixedDates });
    // Readings opened from an Office card also query that document's own day ID.
    const ids = new Set(['', ...fixedDateDays.map((day) => day.id),
      ...plan.options.flatMap((option) => [option.daysRef?.id, ...(option.daysRef?.dayIds || [])]).filter(Boolean)]);
    for (const dayId of ids) {
      await getReadingsForDate(mDate, { ...context, cycle: plan.cycle, sundayCycle: plan.sundayCycle }, plan,
        { dayId, includeAlternatives: true, readSession: session });
    }
  }
}
