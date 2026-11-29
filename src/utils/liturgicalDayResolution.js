import { isFromDayReference } from '../constants/days.js';
import { OFFICE_CONTENT_FIELDS } from '../constants/officeFields.js';
import { ADVENT_VESPERS_PSALMS } from './adventVespers.js';
import { adventSundayBenedictus } from './adventBenedictus.js';

const DAY_TEMPLATE_LABELS = Object.freeze({
  apostles: 'Апосталы',
  'blessed-virgin-mary': 'Пра Найсвяцейшую Панну Марыю',
  'church-dedication': 'Пра пасвячэнне касцёла',
  'doctors-of-church': 'Пра доктараў касцёла',
  educators: 'Пра выхавацеляў',
  'current-day': 'З дня',
  'holy-men': 'Пра святых мужчынаў',
  'holy-women': 'Пра святых жанчынаў',
  'martyr-one': 'Пра аднаго мучаніка',
  'martyrs-many': 'Пра некалькіх мучанікаў',
  'office-for-dead': 'За памерлых',
  pastors: 'Пра пастыраў',
  religious: 'Пра законнікаў',
  virgins: 'Пра паннаў',
  'works-of-mercy': 'Пра справы міласэрнасці',
});

export function getDayTemplateLabel(value) {
  const key = String(value || '').trim().toLowerCase();
  return DAY_TEMPLATE_LABELS[key] || value || 'Асноўны';
}

const WEEKDAY_FIELD = Object.freeze({
  1: 'sunday',
  2: 'monday',
  3: 'tuesday',
  4: 'wednesday',
  5: 'thursday',
  6: 'friday',
  7: 'saturday',
});

/** `days` documents retired by a data migration (`_obsolete: true`) are never offered. */
export function isObsoleteDocument(doc) {
  return doc?._obsolete === true;
}

export function withoutObsoleteDocuments(docs) {
  return (docs || []).filter((doc) => !isObsoleteDocument(doc));
}

const IDENTITY_FIELDS = new Set([
  'id', '_date', '_feast', '_feastName', '_rank', '_place', '_templates',
  '_currentVersion', '_periodType', '_periodWeekNumber', '_dayOfWeek', '_fromDayFields',
]);

const CHRISTMAS_DATE_EXCEPTION_EXCLUSIONS = new Set([
  '25.12',
  '26.12',
  '27.12',
  '28.12',
  '01.01',
  '06.01',
]);

const DAYTIME_SUFFIXES = Object.freeze([
  'Hymn', 'Ant1', 'Ant2', 'Ant3', 'Ps1', 'Ps2', 'Ps3', 'R', 'Pr',
]);
const DAYTIME_FIELDS = Object.freeze([1, 2, 3].flatMap((hour) => (
  DAYTIME_SUFFIXES.map((suffix) => `sext${hour}${suffix}`)
)));
const DAYTIME_FIELD_SET = new Set(DAYTIME_FIELDS);

export function isChristmasDateExceptionExclusion(mDate) {
  return CHRISTMAS_DATE_EXCEPTION_EXCLUSIONS.has(mDate.format('DD.MM'));
}

export function isSeasonalDateDocumentId(value) {
  return /^(?:advent|christmas)-\d{2}-\d{2}$/.test(String(value || ''));
}

/**
 * Canonical ID of a regular period day in `days`.
 *
 * Period documents are normally found through their selector fields. The ID
 * is a fallback for legacy imports that stored a selector in another type.
 */
export function getPeriodDayDocumentId(periodType, periodWeekNumber, dayOfWeek) {
  const period = String(periodType || '').trim();
  const week = Number(periodWeekNumber);
  const day = Number(dayOfWeek);
  if (!period || !Number.isInteger(week) || week < 0 || !Number.isInteger(day) || day < 1 || day > 7) {
    return '';
  }
  return `${period}-w${week}-d${day}`;
}

/** Canonical template ID for a period week in the four-week psalter. */
export function getPeriodDayTemplateDocumentId(periodType, periodWeekNumber, dayOfWeek) {
  const period = String(periodType || '').trim();
  const week = Number(periodWeekNumber);
  const day = Number(dayOfWeek);
  if (!period || !Number.isInteger(week) || week < 1 || !Number.isInteger(day) || day < 1 || day > 7) {
    return '';
  }
  const psalmWeek = ((week - 1) % 4) + 1;
  return `${period}-psalmweek-${psalmWeek}-day-${day}`;
}

/** Canonical period document carrying the same slot in the four-week psalter. */
export function getPeriodPsalterDayDocumentId(periodType, periodWeekNumber, dayOfWeek) {
  const week = Number(periodWeekNumber);
  if (!Number.isInteger(week) || week < 1) return '';
  return getPeriodDayDocumentId(periodType, ((week - 1) % 4) + 1, dayOfWeek);
}

/** A complete Ordinary Time document representing a four-week psalter slot. */
export function getOrdinaryPsalterDayDocumentId(periodWeekNumber, dayOfWeek) {
  const week = Number(periodWeekNumber);
  const day = Number(dayOfWeek);
  if (!Number.isInteger(week) || week < 1 || !Number.isInteger(day) || day < 1 || day > 7) {
    return '';
  }
  const psalterWeek = ((week - 1) % 4) + 1;
  // Ordinary week I has no regular Sunday office in the stored calendar.
  // Week V is the next occurrence of exactly the same psalter week.
  const sourceWeek = psalterWeek === 1 && day === 1 ? 5 : psalterWeek;
  return getPeriodDayDocumentId('ordinary', sourceWeek, day);
}

export function isSeasonalDateException(mDate, periodType = null) {
  const month = mDate.month() + 1;
  const day = mDate.date();
  const isAdventException = month === 12 && day >= 17 && day <= 24;
  const isChristmasException = (month === 12 && day >= 25) || (month === 1 && day <= 12);
  const matchesAdvent = isAdventException && (!periodType || periodType === 'advent');
  const matchesChristmas = isChristmasException
    && (!periodType || periodType === 'christmas')
    && !isChristmasDateExceptionExclusion(mDate);
  return matchesAdvent || matchesChristmas;
}

/**
 * `advent-DD-12` / `christmas-DD-MM` document of a date in 17.12–12.01,
 * including the dates whose celebration is a fixed document (25–28.12, 1.01,
 * 6.01). There it is not the Office, but it is the day of the octave/season a
 * sparse Proper is completed from.
 */
export function getSeasonalDateDocumentId(mDate) {
  const month = mDate.month() + 1;
  const day = mDate.date();
  const inWindow = (month === 12 && day >= 17) || (month === 1 && day <= 12);
  if (!inWindow) return null;
  const prefix = month === 12 && day <= 24 ? 'advent' : 'christmas';
  return `${prefix}-${String(day).padStart(2, '0')}-${String(month).padStart(2, '0')}`;
}

export function getSeasonalDateExceptionId(mDate, periodType = null) {
  if (!isSeasonalDateException(mDate, periodType)) return null;
  const month = mDate.month() + 1;
  const prefix = month === 12 && mDate.date() <= 24 ? 'advent' : 'christmas';
  return `${prefix}-${String(mDate.date()).padStart(2, '0')}-${String(month).padStart(2, '0')}`;
}

function isMissing(value) {
  return value === null || value === undefined || (typeof value === 'string' && value.trim() === '');
}

function singleAntiphonFallbackExclusions(day) {
  const excluded = new Set();
  const isEmptyOrFallback = (value) => isMissing(value) || isFromDayReference(value);
  const prefixes = new Set(Object.keys(day || {}).flatMap((field) => {
    const match = field.match(/^(.*)Ant[123]$/);
    return match ? [match[1]] : [];
  }));

  prefixes.forEach((prefix) => {
    const ant1 = day?.[`${prefix}Ant1`];
    const ant2 = day?.[`${prefix}Ant2`];
    const ant3 = day?.[`${prefix}Ant3`];
    if (!isMissing(ant1)
      && !isFromDayReference(ant1)
      && isEmptyOrFallback(ant2)
      && isEmptyOrFallback(ant3)) {
      excluded.add(`${prefix}Ant2`);
      excluded.add(`${prefix}Ant3`);
    }
  });

  // Daytime prayers may store one antiphon once under Terce (`sext1`) and
  // share it with Sext and None. Keep those later hours empty so the runtime
  // resolver continues to use the common antiphon.
  if (excluded.has('sext1Ant2') && excluded.has('sext1Ant3')) {
    [2, 3].forEach((hour) => {
      const fields = [1, 2, 3].map((index) => `sext${hour}Ant${index}`);
      if (fields.every((field) => isEmptyOrFallback(day?.[field]))) {
        fields.forEach((field) => excluded.add(field));
      }
    });
  }

  return excluded;
}

/**
 * The three daytime hours may omit fields that are shared with Terce
 * (`sext1`). Resolve each field independently so an hour can still keep its
 * own hymn, reading, or prayer while inheriting only the missing values.
 */
export function getDaytimeHourField(day, hour, suffix) {
  const value = day?.[`sext${hour}${suffix}`];
  if (!isMissing(value) && !isFromDayReference(value)) return value;
  const fallback = day?.[`sext1${suffix}`];
  return isMissing(fallback) || isFromDayReference(fallback) ? '' : fallback;
}

export function hasMissingDaytimeFields(day) {
  return DAYTIME_FIELDS.some((field) => isMissing(day?.[field]) || isFromDayReference(day?.[field]));
}

/** Fill missing daytime-hour texts from the matching four-week psalter day. */
export function resolvePeriodDayAgainstPsalter(day, psalterDay) {
  if (!day || !psalterDay) return day;
  const resolved = { ...day };
  DAYTIME_FIELDS.forEach((field) => {
    if (!isMissing(day[field]) && !isFromDayReference(day[field])) return;
    const fallback = psalterDay[field];
    resolved[field] = isMissing(fallback) || isFromDayReference(fallback) ? '' : fallback;
  });
  return resolved;
}

/** A single antiphon surrounds the complete group of three psalms. */
export function hasSingleAntiphonPsalmody({ ant1, ant2, ant3, ps1, ps2, ps3 }) {
  return !isMissing(ant1)
    && isMissing(ant2)
    && isMissing(ant3)
    && !isMissing(ps1)
    && !isMissing(ps2)
    && !isMissing(ps3);
}

/**
 * Resolve explicit from-day references and optional gaps.
 * `fillMissingDaytime` is for movable feasts (rank festum): complete their three
 * daytime hours without replacing deliberately sparse Lauds/Readings/Vespers.
 */
export function resolveDayAgainstPeriod(day, periodDay, { fillMissing = false, fillMissingDaytime = false } = {}) {
  if (!day && !periodDay) return null;

  const resolved = { ...(periodDay || {}), ...(day || {}) };
  const fromDayFields = new Set(
    Array.isArray(day?._fromDayFields) ? day._fromDayFields : [],
  );
  Object.entries(day || {}).forEach(([field, value]) => {
    if (isFromDayReference(value)) fromDayFields.add(field);
  });
  const antiphonFallbackExclusions = fillMissing || fillMissingDaytime
    ? singleAntiphonFallbackExclusions(day)
    : new Set();
  const keys = new Set([
    ...Object.keys(periodDay || {}),
    ...Object.keys(day || {}),
    ...fromDayFields,
  ]);
  keys.forEach((field) => {
    const value = day?.[field];
    if (antiphonFallbackExclusions.has(field)) {
      resolved[field] = '';
      fromDayFields.delete(field);
    } else if (fromDayFields.has(field)) {
      const fallback = IDENTITY_FIELDS.has(field) ? '' : periodDay?.[field];
      resolved[field] = isFromDayReference(fallback) ? '' : (fallback ?? '');
    } else if (!IDENTITY_FIELDS.has(field)
      && (fillMissing || (fillMissingDaytime && DAYTIME_FIELD_SET.has(field)))
      && isMissing(value)) {
      // The daytime renderer shares a proper Terce field with Sext/None when
      // their field is empty. Do not overwrite that proper text with the
      // weekday before getDaytimeHourField() has a chance to inherit it.
      const shared = fillMissingDaytime && !fillMissing && field.match(/^sext[23](.+)$/);
      const fromTerce = shared ? day?.[`sext1${shared[1]}`] : null;
      const useProperTerce = shared && !isMissing(fromTerce) && !isFromDayReference(fromTerce);
      const suffix = field.match(/^sext[123](.+)$/)?.[1];
      if (fillMissingDaytime && !fillMissing && suffix === 'R') {
        // Feast readings are proper (GILH 232), never silently borrowed from a
        // weekday. If absent from the source, they need a content correction.
        resolved[field] = '';
      } else if (fillMissingDaytime && !fillMissing && suffix === 'Pr') {
        // The feast's daytime collect is the proper collect of Lauds.
        const ownCollect = day?.laudesPr;
        resolved[field] = useProperTerce ? ''
          : (!isMissing(ownCollect) && !isFromDayReference(ownCollect) ? ownCollect : '');
      } else {
        const fallback = useProperTerce ? '' : periodDay?.[field];
        resolved[field] = isFromDayReference(fallback) ? '' : (fallback ?? '');
      }
    }
  });

  // The assembled day is the runtime boundary: no unresolved marker may
  // reach a component, even when there is no matching period day or the
  // period document itself contains a stale reference.
  Object.keys(resolved).forEach((field) => {
    if (isFromDayReference(resolved[field])) resolved[field] = '';
  });
  if (fromDayFields.size) resolved._fromDayFields = [...fromDayFields];
  else delete resolved._fromDayFields;
  return resolved;
}

/** Date documents inherit every missing non-identity field from the period day. */
export function resolveDateDayAgainstPeriod(day, periodDay) {
  return resolveDayAgainstPeriod(day, periodDay, { fillMissing: true });
}

/**
 * The second Sunday after Christmas is a proper Sunday office.  Its few
 * `from-day` fields come from the matching dated Christmas document, while
 * all other proper Sunday fields must win over that weekday document.
 */
export function resolveChristmasDateAgainstPeriod(dateDay, periodDay) {
  if (periodDay?.id === 'christmas-w2-d1') {
    return resolveDayAgainstPeriod(periodDay, dateDay, { fillMissing: true });
  }
  return resolveDateDayAgainstPeriod(dateDay, periodDay);
}

const SUNDAY_IV_DATED_READING_FIELDS = Object.freeze(['officeOfReadingsVers', 'officeOfReadingsR1', 'officeOfReadingsR2']);

// III Sunday of Advent on 17 December: hymns, verse, readings, gospel antiphons and
// intercessions are those of 17 December («Тэксты на розныя перыяды», ІІІ нядзеля).
// The antiphons are dated for every Sunday; I Vespers (vesper1*) stays the Sunday's.
const SUNDAY_III_ON_17_FIELDS = Object.freeze([
  'officeOfReadingsHymn', 'officeOfReadingsVers', 'officeOfReadingsR1', 'officeOfReadingsR2',
  'laudesHymn', 'laudesInter', 'vesperHymn', 'vesperInter', 'sext1Hymn', 'sext2Hymn', 'sext3Hymn',
]);

/** Late Advent combines three sources, rather than treating a saved date page
 * as an entire Office. Sundays retain their proper Office; weekday evening
 * psalmody belongs to the current psalter, even when a source-year page has
 * materialized another evening (notably Christmas I Vespers).
 */
export function resolveAdventDateAgainstPeriod(dateDay, periodDay, dayOfWeek, { sundayCycle, periodWeek } = {}) {
  const sunday = Number(dayOfWeek) === 1;
  const fourthSunday = sunday && (periodDay?.id === 'advent-w4-d1' || Number(periodWeek ?? periodDay?._periodWeekNumber) === 4);
  const christmasEveLauds = fourthSunday && dateDay?.id === 'advent-24-12';
  const thirdSundayOn17 = sunday && !fourthSunday && dateDay?.id === 'advent-17-12';
  const resolved = resolveDateDayAgainstPeriod(dateDay, periodDay);
  if (!resolved) return null;
  const sources = { ...periodDay?._fieldSources };
  OFFICE_CONTENT_FIELDS.forEach((field) => {
    if (fourthSunday && field === 'laudesAntBen'
      && !['advent-21-12', 'advent-23-12', 'advent-24-12'].includes(dateDay?.id)) {
      const selected = adventSundayBenedictus(periodDay, sundayCycle);
      resolved[field] = selected.value;
      sources[field] = { ...selected.source, ...(!selected.value ? { status: 'missing-source-text' } : {}) };
      return;
    }
    // 24 December has its own complete Lauds. Its psalms remain the current
    // Sunday IV psalter; the dated document stores those psalms as gaps.
    // «Калі гэтая нядзеля прыпадае на 24 снежня, усё чытаецца» as 24 December:
    // the daytime Hours too, wherever the dated page has its own text.
    if (christmasEveLauds && /^sext/.test(field) && !/^sext\dPs[123]$/.test(field)
      && !isMissing(dateDay?.[field]) && !isFromDayReference(dateDay[field])) {
      resolved[field] = dateDay[field];
      sources[field] = dateDay?._fieldSources?.[field] || { document: dateDay.id, field };
      return;
    }
    const mandatoryDateBenedictus = fourthSunday && field === 'laudesAntBen'
      && ['advent-21-12', 'advent-23-12', 'advent-24-12'].includes(dateDay?.id);
    if (mandatoryDateBenedictus || (christmasEveLauds && field.startsWith('laudes') && !/^laudesPs[123]$/.test(field))) {
      resolved[field] = isMissing(dateDay?.[field]) || isFromDayReference(dateDay[field]) ? '' : dateDay[field];
      sources[field] = { ...(dateDay?._fieldSources?.[field] || { document: dateDay?.id, field }),
        ...(!resolved[field] ? { status: 'missing-source-text' } : {}),
      };
      return;
    }
    // Sunday IV of Advent on 17–24 December: «Верш, чытанні і рэспансорыі
    // бяруцца з бягучага дня» (Тэксты на розныя перыяды, IV нядзеля Адвэнту).
    // Hymn, antiphons and psalms stay the Sunday's; the verse and both readings
    // (each with its responsory) belong to the calendar date.
    if (fourthSunday && SUNDAY_IV_DATED_READING_FIELDS.includes(field)
      && !isMissing(dateDay?.[field]) && !isFromDayReference(dateDay[field])) {
      resolved[field] = dateDay[field];
      sources[field] = dateDay?._fieldSources?.[field] || { document: dateDay.id, field };
      return;
    }
    if (thirdSundayOn17 && SUNDAY_III_ON_17_FIELDS.includes(field)
      && !isMissing(dateDay?.[field]) && !isFromDayReference(dateDay[field])) {
      resolved[field] = dateDay[field];
      sources[field] = dateDay?._fieldSources?.[field] || { document: dateDay.id, field };
      return;
    }
    const dateProper = ['laudesAntBen', 'vesperAntMag'].includes(field);
    const periodOnly = (sunday && !dateProper) || ADVENT_VESPERS_PSALMS.includes(field);
    if (periodOnly) {
      resolved[field] = periodDay?.[field] ?? '';
      sources[field] = periodDay?._fieldSources?.[field] || { document: periodDay?.id || null, field };
    } else if (!isMissing(dateDay?.[field]) && !isFromDayReference(dateDay[field])) {
      sources[field] = dateDay?._fieldSources?.[field] || { document: dateDay.id, field };
    } else {
      sources[field] = periodDay?._fieldSources?.[field] || { document: periodDay?.id || null, field };
    }
  });
  resolved._fieldSources = sources;
  // Do not let the route resolver reapply a date's old from-day instructions
  // after this deliberate source selection.
  delete resolved._fromDayFields;
  return sunday ? resolved : applySeasonalWeekdayAntiphons(resolved, dayOfWeek, dateDay);
}

function splitAntiphons(html) {
  if (!html) return [];
  const paragraphs = String(html).match(/<p(?:\s[^>]*)?>[\s\S]*?<\/p>/gi) || [];
  return paragraphs.slice(0, 3);
}

/**
 * Dec 17–24 documents keep the three Lauds/Vespers antiphons under weekday
 * field names. Expand the current weekday into the regular rendering fields.
 */
export function applySeasonalWeekdayAntiphons(day, dayOfWeek, ownDay = null) {
  if (!day) return day;
  const value = day[WEEKDAY_FIELD[Number(dayOfWeek)]];
  const antiphons = splitAntiphons(value);
  if (antiphons.length < 3) return day;
  const resolved = { ...day };
  ['laudes', 'vesper'].forEach((office) => {
    // A date document that carries its own antiphons for this Hour (24 December:
    // «Ты, Бэтлеем…») keeps them; the weekday set is only the 17–23 Dec default.
    const own = ownDay?.[`${office}Ant1`];
    if (!isMissing(own) && !isFromDayReference(own)) return;
    antiphons.forEach((antiphon, index) => {
      resolved[`${office}Ant${index + 1}`] = antiphon;
      if (resolved._fieldSources) {
        resolved._fieldSources = { ...resolved._fieldSources,
          [`${office}Ant${index + 1}`]: { document: day.id, field: WEEKDAY_FIELD[Number(dayOfWeek)], part: index + 1 },
        };
      }
    });
  });
  return resolved;
}

export function getFixedCelebrationKey(day) {
  return [
    day?._date,
    String(day?._feastName || day?._title || '').trim().toLowerCase(),
    String(day?._rank || day?._feastType || '').trim().toLowerCase(),
  ].join('|');
}

function normalizedTemplateReferences(day) {
  return [...new Set((Array.isArray(day?._templates) ? day._templates : [])
    .map((template) => String(template || '').trim())
    .filter(Boolean))].sort();
}

/** Stable identity of the common-text template represented by a fixed day. */
export function getFixedDayTemplateKey(day) {
  const currentVersion = String(day?._currentVersion || '').trim();
  if (currentVersion) return `template:${currentVersion}`;

  const references = normalizedTemplateReferences(day);
  if (references.length === 1) return `template:${references[0]}`;
  if (references.length) return `templates:${references.join('|')}`;

  // Without explicit template metadata, separate documents may contain
  // genuinely different own texts. Do not merge them only because their IDs
  // happen to have similar suffixes.
  return `document:${String(day?.id || '')}`;
}

function mergedPlaces(days) {
  return [...new Set(days.flatMap((day) => (
    Array.isArray(day?._place) ? day._place : [day?._place]
  )).map((place) => String(place || '').trim()).filter(Boolean))].sort();
}

function withMergedPlaces(day, days) {
  const result = { ...day };
  const places = mergedPlaces(days);
  if (places.length === 1) [result._place] = places;
  else if (places.length > 1) result._place = places;
  else delete result._place;
  return result;
}

/**
 * Group fixed celebrations by rank, then expose one selector per actual
 * common-text template. Diocese-specific copies remain addressable through
 * `dayIds`, but do not create duplicate template buttons.
 */
export function groupFixedCelebrationDays(days = []) {
  const celebrations = new Map();
  days.forEach((day) => {
    const key = getFixedCelebrationKey(day);
    const group = celebrations.get(key) || [];
    group.push(day);
    celebrations.set(key, group);
  });

  return [...celebrations.values()].map((variants) => {
    const templates = new Map();
    variants.forEach((variant) => {
      const key = getFixedDayTemplateKey(variant);
      const group = templates.get(key) || [];
      group.push(variant);
      templates.set(key, group);
    });

    return {
      day: withMergedPlaces(variants[0], variants),
      templates: [...templates.values()].map((templateVariants) => {
        const day = withMergedPlaces(templateVariants[0], templateVariants);
        return {
          id: day.id,
          dayIds: [...new Set(templateVariants.map((item) => item.id).filter(Boolean))],
          label: getTemplateLabel(day),
          day,
        };
      }),
    };
  });
}

export function getTemplateLabel(day) {
  const template = day?._currentVersion
    || (Array.isArray(day?._templates) && day._templates.length === 1 ? day._templates[0] : '')
    || String(day?.id || '').split('--').pop()
    || 'default';
  return getDayTemplateLabel(template);
}
