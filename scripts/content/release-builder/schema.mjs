import { DAY_EDITOR_FIELDS, LITURGICAL_DAY_KIND } from '../../../src/constants/days.js';
import { COMPLEMENTARY_PSALMODY_TEMPLATE, SUNDAY_WEEK_1_TEMPLATE } from '../../../src/constants/officeFields.js';
import { COMMON_SEASON_KEYS } from '../../../src/utils/ordo/commonSeasons.js';
import { fieldRuleKind } from '../../../src/utils/ordo/fieldRules.js';
import { NOTE_CELEBRATION_ALIASES, NOTE_DATE_ANCHORS } from '../../../src/utils/ordo/notes.js';
import { PERIOD_PHASES } from '../../../src/utils/ordo/season.js';
import { YEAR_OVERRIDE_STATUSES } from '../../../src/utils/ordo/yearOverrides.js';
import { PRAYER_TEXT_FORMAT, PRAYER_TEXT_FORMAT_VERSION } from '../../../src/utils/prayerMarkdown.js';
import { PASSION_ROLES, SET_CONTEXTS } from '../../../src/utils/massReadingSets.js';
import { validateCollection } from '../lib/app-content.mjs';
import { isId, isObject, keys, positive, requireValid } from './format.mjs';

const rule = (predicate) => (value, { path }) => {
  requireValid(predicate(value), `Invalid value at ${path}`);
  return value;
};
const oneOf = (...values) => rule((value) => values.includes(value));
const text = (type, profile, options) => (value, context) => {
  requireValid(typeof value === 'string', `Expected text at ${context.path}`);
  context.check({ type, value, path: context.path }, profile, options);
  return value;
};
const plain = text('plain', 'liturgical');
const id = rule(isId);
const bool = rule((value) => typeof value === 'boolean');
const integer = rule(Number.isSafeInteger);
const revision = rule(positive);
const numeric = (min, max, strings = false) => rule((value) =>
  ((typeof value === 'number' && Number.isSafeInteger(value))
    || (strings && typeof value === 'string' && /^(?:0|[1-9][0-9]*)$/u.test(value)))
  && Number(value) >= min && Number(value) <= max);
const date = rule((value) => {
  if (typeof value !== 'string' || !/^(?:0?[1-9]|[12]\d|3[01])\.(?:0?[1-9]|1[0-2])$/u.test(value)) return false;
  const [day, month] = value.split('.').map(Number);
  return day <= [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
});
const isoDate = rule((value) => typeof value === 'string' && /^\d{4}-\d\d-\d\d$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value);
const nullable = (validate) => (value, context) => value === null ? null : validate(value, context);
const child = (context, key) => ({ ...context, path: `${context.path}/${key}` });
const list = (validate) => (value, context) => {
  requireValid(Array.isArray(value), `Expected list at ${context.path}`);
  return value.map((item, index) => validate(item, child(context, index)));
};
const sortedSet = (validate) => (value, context) => [...new Set(list(validate)(value, context))].sort();
const fields = (names, validate) => Object.fromEntries(names.split(' ').map((name) => [name, validate]));
function shape(schema, required = [], omitted = []) {
  return (value, context) => {
    context.inspectShape?.(value, required, [...Object.keys(schema), ...omitted], context.path);
    requireValid(keys(value, required, [...Object.keys(schema), ...omitted]), `Unregistered fields or missing required fields at ${context.path}`);
    return Object.fromEntries(Object.keys(schema).filter((key) => Object.hasOwn(value, key))
      .map((key) => [key, schema[key](value[key], child(context, key))]));
  };
}
const dictionary = (validKey, validate) => (value, context) => {
  requireValid(isObject(value) && Object.keys(value).every(validKey), `Invalid map at ${context.path}`);
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, validate(value[key], child(context, key))]));
};
const eitherText = (validate) => (value, context) => (Array.isArray(value) ? list(validate) : validate)(value, context);
const officeNames = [...DAY_EDITOR_FIELDS.filter((field) => !field.startsWith('_')
  && !['allowedAlleluia', 'officeOfReadingsTeDeum'].includes(field)), 'officeOfReadingsR', 'comment'];
const officeText = nullable(eitherText(text('html', 'liturgical')));
const weekdayAntiphons = fields('monday tuesday wednesday thursday friday saturday', text('html', 'liturgical'));
const office = {
  ...Object.fromEntries(officeNames.map((field) => [field, officeText])),
  allowedAlleluia: bool, officeOfReadingsTeDeum: nullable((value, context) =>
    (typeof value === 'boolean' ? bool : text('html', 'liturgical'))(value, context)),
};
const officeRule = (value, context) => {
  const kind = fieldRuleKind(value);
  requireValid(kind !== 'invalid', `Invalid office rule at ${context.path}`);
  if (kind === 'omit') return shape({ omit: oneOf(true) }, ['omit'])(value, context);
  if (kind === 'same-day-field') {
    return shape({ ref: eitherText(oneOf(...officeNames)) }, ['ref'])(value, context);
  }
  const fields = { source: oneOf(kind), allowCurrentDay: bool };
  if (kind === 'template') fields.template = id;
  return shape(fields, kind === 'template' ? ['source', 'template'] : ['source'])(value, context);
};
const seasonal = shape(Object.fromEntries(Object.entries(office).map(([field, validate]) => [
  field, nullable((value, context) => isObject(value) ? shape({ rule: officeRule }, ['rule'])(value, context) : validate(value, context)),
])));
const period = oneOf(...Object.keys(PERIOD_PHASES));
const dayMeta = {
  ...fields('_dayName _weekDay _feastName _feastType _currentVersion _title _theme _officeSource place rank', plain),
  _feast: nullable(id), _rank: nullable(plain), _place: eitherText(plain), _date: nullable(date), _kind: plain,
  _periodType: nullable(period), _periodWeekNumber: nullable(numeric(0, 34, true)), _dayOfWeek: nullable(numeric(1, 7, true)),
  _psalmWeek: numeric(1, 4, true), _weekNum: numeric(0, 34, true), _readingsFromDay: bool, _schema: oneOf(1, 2),
  _omitFirstVespers: bool, _omitTeDeum: bool, _templates: list(id), _defaultTemplate: id,
  _templatesConfirmed: bool, _templatesInferred: bool, _scaffold: bool, title: plain,
  _fieldRules: dictionary((key) => officeNames.includes(key), officeRule),
  _commonBase: dictionary(isId, id),
};
const dayBookkeeping = ['updatedAt', 'importedAt', 'miniSavedAt', 'savedMini', 'checked', '_source'];
const retiredDayBookkeeping = [...dayBookkeeping, '_obsoleteReason', '_supersededBy'];
const daySelectionMetadata = { _obsolete: bool, _fromDayFields: list(oneOf(...officeNames)) };
const dayKind = (value, context) => value === 'office-for-dead' && context.row.id === 'office-for-dead'
  && context.row._date == null && context.row._feast == null && context.row._periodType == null
  ? value : oneOf(...Object.values(LITURGICAL_DAY_KIND))(value, context);
const readingText = text('html', 'reading');
const readingPlain = text('plain', 'reading');
const passionBlock = (value, context) => {
  if (value?.type === 'paragraph') {
    return shape({ type: oneOf('paragraph'), runs: list(shape({
      role: oneOf(...Object.keys(PASSION_ROLES), 'rubric'), text: readingText,
    }, ['role', 'text'])) }, ['type', 'runs'])(value, context);
  }
  return shape({ type: oneOf('rubric', 'heading', 'acclamation'), text: readingText }, ['type', 'text'])(value, context);
};
const section = (value, context) => shape({
  ...fields('title bible comment', nullable(readingPlain)),
  role: readingPlain,
  ...fields('text chorus altChorus verse acclamation conclusion', nullable(readingText)),
  kind: oneOf('reading', 'psalm', 'acclamation', 'sequence', 'gospel', 'rubric'), cycle: oneOf('A', 'B', 'C'),
  legend: bool, rubrics: list(readingPlain),
  verses: list((value, context) => isObject(value) ? shape({ text: readingText }, ['text'])(value, context) : readingText(value, context)),
  alternatives: list(section),
  passion: shape({ blocks: list(passionBlock) }, ['blocks']),
})(value, context);
const readingSet = shape({
  id, label: readingPlain, context: oneOf(...SET_CONTEXTS), default: bool, referenceOnly: bool,
  note: readingPlain, sourceLabel: readingPlain, sections: list(section),
}, ['id', 'label', 'sections'], ['source']);
const calendarRef = shape({
  source: oneOf('fixed', 'dynamic', 'template', 'period', 'none'), _date: date, _feast: id,
  _rank: plain, _place: eitherText(plain), dayIds: sortedSet(id), template: id,
});
const dateRules = {
  fixed: { month: numeric(1, 12), day: numeric(1, 31) },
  movable: { anchor: plain, offsetDays: numeric(-120, 120) },
  named: { rule: plain },
  'last-weekday-of-month': { month: numeric(1, 12), isoWeekday: numeric(1, 7) },
};
const dateRule = (value, context) => {
  requireValid(Object.hasOwn(dateRules, value?.type), `Unknown date rule at ${context.path}`);
  return shape({ type: oneOf(value.type), ...dateRules[value.type] }, ['type'])(value, context);
};
const calendarFields = {
  ...fields('title rank color category countryRule properKind readingsReference', plain),
  ...fields('feastCode feastKey defaultTemplate', id),
  ...fields('firstVespers temporal enabled', bool),
  order: integer, precedence: integer, dateRule, daysRef: calendarRef,
  colorAlternatives: list(plain), templates: list(id),
  contentStatus: shape({ hours: plain, readings: plain, proper: oneOf('missing') }),
  rules: shape({ concurrentObligatoryMemorials: plain }),
  readingsRef: shape({ _date: date, _feast: id, celebrationId: id }),
};
const noteScope = shape({ level: oneOf('universal', 'belarus', 'diocese'), dioceseId: id, dioceseIds: sortedSet(id) }, ['level']);
const legacyPhases = {
  advent: ['before-dec17'], christmas: ['after-octave'], lent: ['ash-wednesday-week'],
  holyweek: ['holy-thursday'], easter: ['after-octave'],
};
function noteSelector(value, context) {
  const month = numeric(1, 12);
  const dom = numeric(1, 31);
  const weekday = numeric(1, 7);
  const relative = { celebrationId: id, offsetDays: numeric(-120, 120), throughOffsetDays: numeric(-120, 120) };
  const selectors = {
    'fixed-date': [{ month, day: dom }, ['month', 'day']],
    'exact-date': [{ date: isoDate }, ['date']],
    months: [{ months: sortedSet(month) }, ['months']],
    celebration: [{ celebrationId: id, role: oneOf('celebrated', 'any', 'primary') }, ['celebrationId']],
    period: [{ period, dayOfWeek: weekday }, ['period']],
    'day-of-month': [{ day: dom, months: sortedSet(month) }, ['day']],
    'period-phase': [{ period, phase: (phase, context) => {
      const name = period(value.period, context);
      return oneOf(...PERIOD_PHASES[name], ...(legacyPhases[name] ?? []))(phase, context);
    } }, ['period', 'phase']],
    'period-day': [{ period, week: numeric(0, 34), dayOfWeek: weekday }, ['period']],
    relative: [relative, ['celebrationId']],
    'relative-to-celebration': [relative, ['celebrationId']],
    'nth-weekday-of-month': [{ month, weekday, isoWeekday: weekday, nth: oneOf(-1, 1, 2, 3, 4, 5) }, ['nth']],
    all: [{ selectors: list(noteSelector) }, ['selectors']],
    any: [{ selectors: list(noteSelector) }, ['selectors']],
    not: [{ selector: noteSelector }, ['selector']],
  };
  requireValid(Object.hasOwn(selectors, value?.type), `Unknown note selector at ${context.path}`);
  const [schema, required] = selectors[value.type];
  if (value.type === 'nth-weekday-of-month') requireValid(value.weekday != null || value.isoWeekday != null, 'Missing note selector weekday');
  if (['all', 'any'].includes(value.type)) requireValid(value.selectors?.length > 0, 'Empty logical note selector');
  return shape({ type: oneOf(value.type), ...schema }, ['type', ...required])(value, context);
}
export const epochMillis = (value, context) => {
  if (keys(value, ['__firestoreType', 'seconds', 'nanoseconds']) && value.__firestoreType === 'timestamp') {
    const seconds = integer(value.seconds, context);
    const nanos = numeric(0, 999_999_999)(value.nanoseconds, context);
    return integer(seconds * 1000 + Math.floor(nanos / 1e6), context);
  }
  return integer(value, context);
};
const language = (value) => typeof value === 'string' && /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$/u.test(value);
const prayerMarkup = (value, context) => text('markdown', 'prayer', {
  markdownFormat: context.row.textFormat ?? '',
  markdownOptions: { verse: context.row.tags?.includes('Спевы') === true },
})(value, context);
const tagRef = shape({ id, name: plain, visibleInFilters: bool, aliases: list(plain) }, ['id', 'name', 'visibleInFilters', 'aliases']);
export const prayerRelations = { tags: sortedSet(plain), categoryId: nullable(id), categoryIds: sortedSet(id) };
export const categoryRelations = { tags: sortedSet(plain), parentId: nullable(id), prayerIds: sortedSet(id) };
const prayerFields = {
  ...fields('title type prayerType', plain),
  titleVersions: dictionary(language, plain), text: prayerMarkup, textVersions: dictionary(language, prayerMarkup),
  textFormat: oneOf('', 'html', 'legacy-html', PRAYER_TEXT_FORMAT), textFormatVersion: oneOf(PRAYER_TEXT_FORMAT_VERSION),
  language: rule(language), source: text('markdown', 'source', { markdownFormat: '' }),
  sourceManual: bool, sourceId: id, sourceEntryId: id, copyrightNotices: list(plain),
  verified: bool, order: integer, createdAt: epochMillis, updatedAt: epochMillis,
  prayerTagRefs: list(tagRef), ...prayerRelations,
};
const categoryFields = {
  name: plain, order: integer, iconKey: id, ...categoryRelations, prayerTagRefs: list(tagRef),
  comment: nullable(shape({
    content: nullable(text('markdown', 'category-comment', { markdownOptions: { normalizeLegacy: false } })),
    title: plain, sourceId: id,
  })),
};
export const accessFields = ['priestOnly', 'effectivePriestOnly', 'published', 'status'];
const calendarDefinitions = new Set(['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides']);
export const isDisabledCalendarDefinition = (collection, row) => calendarDefinitions.has(collection) && row.enabled === false;
const schemas = {
  days: shape({ id, ...dayMeta, ...daySelectionMetadata, ...office, ...weekdayAntiphons, _kind: dayKind },
    ['id'], retiredDayBookkeeping),
  liturgicalTemplates: shape({
    id, ...office, _kind: plain, title: plain, _schema: oneOf(1, 2), _fieldRules: dayMeta._fieldRules,
    _mainSection: shape(office), _seasonalVariants: dictionary((key) => COMMON_SEASON_KEYS.includes(key), seasonal),
  }, ['id', '_kind', 'title'], dayBookkeeping),
  liturgicalProperTexts: shape({
    id, ...dayMeta, ...daySelectionMetadata, ...office, _schema: oneOf(2), _celebrationId: id, _legacyIds: sortedSet(id),
    _contentStatus: calendarFields.contentStatus,
  }, ['id', '_schema', '_celebrationId', '_date'], retiredDayBookkeeping),
  invitatoriums: shape({ id, ...Object.fromEntries(officeNames.filter((key) => key.startsWith('invitatorium'))
    .map((key) => [key, officeText])) }, ['id'], dayBookkeeping),
  completoriums: shape({ id, _periodType: (value, context) => value === 'any' ? value : period(value, context), _dayOfWeek: numeric(1, 7, true),
    ...Object.fromEntries(officeNames.filter((key) => key.startsWith('comp')).map((key) => [key, officeText])),
  }, ['id', '_periodType'], dayBookkeeping),
  readings: shape({
    id, _obsolete: bool, _date: nullable(date), _feast: nullable(id), _periodType: nullable(period), _periodWeekNumber: nullable(numeric(0, 34)),
    _dayOfWeek: nullable(numeric(1, 7)), _dayId: id, _dayIds: sortedSet(id), _calendarDate: nullable(isoDate),
    _calendarDayOfWeek: numeric(1, 7), _place: eitherText(plain), _rank: plain, _variant: id, title: plain, year: nullable(plain),
    ...fields('reading1 reading2 reading3 reading4 reading5 reading6 reading7 psalm psalm1 psalm2 psalm3 psalm4 psalm5 psalm6 psalm7 epistle alleluia gospel sequence', section),
    massReadings: shape({ schema: oneOf(1), flatSet: nullable(id), sets: list(readingSet) }, ['schema', 'sets']),
    _massReadingsRef: shape({ doc: id, set: id, cycle: oneOf('A', 'B', 'C'), projected: bool }, ['doc']),
  }, ['id'], ['parsedAt', 'updatedAt', '_sourceId', '_sourceUrl', '_previousSourceUrl', 'sectionsFound']),
  liturgicalCalendarMeta: shape({
    id: oneOf('current'), revision, schemaVersion: oneOf(1), notesRevision: numeric(0, Number.MAX_SAFE_INTEGER),
    properTextsRevision: revision, templatesRevision: revision, publishedAt: epochMillis,
  }, ['id', 'revision', 'schemaVersion']),
  liturgicalCelebrations: shape({ id, ...calendarFields, scope: oneOf('universal', 'belarus'), validFrom: isoDate, validUntil: isoDate },
    ['id', 'scope', 'dateRule', 'title', 'rank'], ['importedAt', 'updatedAt', 'createdAt']),
  liturgicalDioceseOverrides: shape({ id, ...calendarFields, dioceseId: id, celebrationId: id,
    action: oneOf('add', 'modify', 'suppress'), fallbackDaysRefs: list(calendarRef),
  }, ['id', 'dioceseId', 'celebrationId', 'action'], ['importedAt', 'updatedAt', 'createdAt', 'source']),
  liturgicalYearOverrides: shape({
    id, year: numeric(1, 9999), scope: oneOf('universal', 'belarus', 'diocese'), dioceseId: id, targetCelebrationId: id,
    action: oneOf('move', 'suppress', 'add', 'replace', 'changeRank', 'changeColor', 'changeRule'),
    source: oneOf('manual', 'auto-transfer'), status: oneOf(...YEAR_OVERRIDE_STATUSES), enabled: bool,
    ...fields('originalDate effectiveDate computedDate from', isoDate),
    to: plain, rank: plain, color: plain, transferRule: plain, transferCase: plain, dateRule,
    celebration: shape({ id, ...calendarFields }),
  }, ['id', 'year', 'scope', 'action'], ['evidence', 'rankEvidence', 'generator', 'importedAt', 'createdAt', 'updatedAt', 'reason', 'sourceNote']),
  liturgicalOrdoNotes: shape({
    id, ...fields('category classification confidence title', plain), displayOnly: bool,
    text: text('markdown', 'category-comment'), tags: sortedSet(plain), yearMarkers: sortedSet(plain),
    selector: noteSelector, scope: noteScope,
    variants: list(shape({ diocese: id, text: text('markdown', 'category-comment') }, ['diocese', 'text'])),
    effect: shape({ type: id, value: bool, celebrationTitle: plain, explainedBy: id }, ['type']),
    books: shape({ hoursVolume: plain, lectionaryVolume: plain }),
  }, ['id', 'selector', 'scope'], ['importedAt']),
  prayers: shape({ id, ...prayerFields }, ['id'], accessFields),
  prayerCategories: shape({ id, ...categoryFields }, ['id', 'name'], accessFields),
};

export function projectRecord(collection, row, check, inspectShape) {
  requireValid(Object.hasOwn(schemas, collection) && isObject(row) && isId(row.id), 'Unregistered collection or invalid record');
  const path = `${collection}/${row.id}`;
  const projected = schemas[collection](row, { path, row, check, inspectShape });
  if (collection === 'liturgicalCelebrations' && projected.validFrom && projected.validUntil) {
    requireValid(projected.validFrom <= projected.validUntil, `Reversed calendar validity window at ${path}`);
  }
  const validation = validateCollection(collection, [projected]);
  // The legacy exporter expects flat content even when the runtime resolves a
  // pointer to a structured set. The dependency check below proves the target.
  const refOnly = collection === 'readings' && projected._massReadingsRef && !projected.massReadings
    && validation.length === 1 && validation[0].reason === 'no reading';
  requireValid(validation.length === 0 || refOnly, `Invalid domain record at ${path}`);
  return projected;
}

export function validateDependencies(collections) {
  const has = (name, id) => collections[name]?.has(id);
  const need = (name, id) => requireValid(has(name, id), `Missing public dependency in ${name}`);
  const templates = (ids) => ids.filter(Boolean).forEach((id) => need('liturgicalTemplates', id));
  const hasDay = (id) => has('days', id) || has('liturgicalProperTexts', id);
  const diocesan = new Map();
  for (const row of collections.liturgicalDioceseOverrides?.values() ?? []) {
    if (row.action !== 'add' || row.enabled === false) continue;
    const scopes = diocesan.get(row.celebrationId) ?? new Set();
    scopes.add(row.dioceseId);
    diocesan.set(row.celebrationId, scopes);
  }
  const feastCodes = new Map();
  for (const row of collections.liturgicalCelebrations?.values() ?? []) {
    if (!row.feastCode) continue;
    for (const code of new Set([row.feastCode, row.feastCode.replace(/^feast-/u, '')])) {
      feastCodes.set(code, (feastCodes.get(code) ?? 0) + 1);
    }
  }
  const dayRef = (ref) => {
    ref?.dayIds?.forEach((id) => requireValid(hasDay(id), 'Missing public day dependency'));
    templates([ref?.template]);
  };
  const noteRef = (selector, scope) => {
    if (selector.celebrationId) {
      const { celebrationId, type } = selector;
      const id = Object.hasOwn(NOTE_CELEBRATION_ALIASES, celebrationId) ? NOTE_CELEBRATION_ALIASES[celebrationId] : celebrationId;
      const relative = type === 'relative' || type === 'relative-to-celebration';
      const noteDioceses = [scope.dioceseId, ...(scope.dioceseIds ?? [])].filter(Boolean);
      const diocesanTarget = noteDioceses.length && noteDioceses.every(diocese => diocesan.get(id)?.has(diocese));
      requireValid(has('liturgicalCelebrations', id) || (relative && Object.hasOwn(NOTE_DATE_ANCHORS, id))
        || feastCodes.get(id) === 1 || diocesanTarget, 'Missing public dependency in liturgicalCelebrations');
    }
    selector.selectors?.forEach((child) => noteRef(child, scope));
    if (selector.selector) noteRef(selector.selector, scope);
  };
  for (const [collection, rows] of Object.entries(collections)) for (const row of rows.values()) {
    templates([...(row._templates ?? row.templates ?? []), row._defaultTemplate ?? row.defaultTemplate]);
    Object.entries(row._commonBase ?? {}).flat().forEach((id) => need('liturgicalTemplates', id));
    const checkRule = (rule) => {
      if (rule?.source === 'office-for-dead') need('days', 'office-for-dead');
      if (rule?.source === 'sunday-week-1') need('liturgicalTemplates', SUNDAY_WEEK_1_TEMPLATE);
      if (rule?.source === 'complementary') need('liturgicalTemplates', COMPLEMENTARY_PSALMODY_TEMPLATE);
      templates([rule?.template]);
    };
    Object.values(row._fieldRules ?? {}).forEach(checkRule);
    Object.values(row._seasonalVariants ?? {}).forEach((fields) => Object.values(fields).forEach((field) => checkRule(field?.rule)));
    if (row._celebrationId) {
      const id = row._celebrationId;
      const alias = Object.hasOwn(NOTE_CELEBRATION_ALIASES, id) ? NOTE_CELEBRATION_ALIASES[id] : undefined;
      const cited = alias && collections.liturgicalCelebrations?.get(alias)?.daysRef?.dayIds?.includes(row.id);
      requireValid(has('liturgicalCelebrations', id) || diocesan.has(id) || cited, 'Missing public dependency in liturgicalCelebrations');
    }
    if (row.celebrationId && row.action !== 'add') need('liturgicalCelebrations', row.celebrationId);
    if (row.targetCelebrationId) need('liturgicalCelebrations', row.targetCelebrationId);
    if (row.readingsRef?.celebrationId) need('liturgicalCelebrations', row.readingsRef.celebrationId);
    if (row.celebration) {
      templates([...(row.celebration.templates ?? []), row.celebration.defaultTemplate]);
      dayRef(row.celebration.daysRef);
    }
    [row.daysRef, ...(row.fallbackDaysRefs ?? [])].forEach(dayRef);
    if (collection === 'liturgicalOrdoNotes') noteRef(row.selector, row.scope);
    if (collection === 'readings') {
      [row._dayId, ...(row._dayIds ?? [])].filter(Boolean).forEach((id) => requireValid(hasDay(id), 'Missing public day dependency'));
      if (row._massReadingsRef) {
        const { doc, set, cycle } = row._massReadingsRef;
        const target = collections.readings.get(doc);
        const matching = target?.massReadings?.sets?.filter((item) => set === undefined || item.id === set);
        requireValid(doc !== row.id && matching?.some((item) => cycle === undefined
          || item.sections.some((section) => section.cycle === undefined || section.cycle === cycle)), 'Missing public mass reading set dependency');
      }
    }
    if (collection === 'prayers') {
      [row.categoryId, ...(row.categoryIds ?? [])].filter(Boolean).forEach((id) => need('prayerCategories', id));
    }
    if (collection === 'prayerCategories') {
      if (row.parentId) need('prayerCategories', row.parentId);
      row.prayerIds?.forEach((id) => need('prayers', id));
    }
  }
}
