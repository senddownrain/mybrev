/**
 * Top-level public field allowlist per V1 collection, mirroring the C3 public
 * projection (`scripts/content/release-builder/schema.mjs` at #370 9c7174b7).
 * `_obsolete` and `_fromDayFields` are selection data the resolver needs;
 * `_obsoleteReason` and `_supersededBy` stay bookkeeping and are never public.
 * The reader rejects any other field (access, editorial or bookkeeping) in
 * public bytes. Deep shape/policy validation stays with the trusted builder;
 * change this list only together with the contract/builder (decision 7).
 */
import { DAY_EDITOR_FIELDS } from '../../constants/days.js';

const words = (text) => text.split(' ');
const officeNames = [...DAY_EDITOR_FIELDS.filter((field) => !field.startsWith('_')
  && !['allowedAlleluia', 'officeOfReadingsTeDeum'].includes(field)), 'officeOfReadingsR', 'comment'];
const office = [...officeNames, 'allowedAlleluia', 'officeOfReadingsTeDeum'];
const dayMeta = words('_dayName _weekDay _feastName _feastType _currentVersion _title _theme _officeSource place rank '
  + '_feast _rank _place _date _kind _periodType _periodWeekNumber _dayOfWeek _psalmWeek _weekNum _readingsFromDay _schema '
  + '_omitFirstVespers _omitTeDeum _templates _defaultTemplate _templatesConfirmed _templatesInferred _scaffold title '
  + '_fieldRules _commonBase');
const daySelection = words('_obsolete _fromDayFields');
const calendarFields = words('title rank color category countryRule properKind readingsReference feastCode feastKey '
  + 'defaultTemplate firstVespers temporal enabled order precedence dateRule daysRef colorAlternatives templates '
  + 'contentStatus rules readingsRef');
const prayerFields = words('title type prayerType titleVersions text textVersions textFormat textFormatVersion language '
  + 'source sourceManual sourceId sourceEntryId copyrightNotices verified order createdAt updatedAt prayerTagRefs '
  + 'tags categoryId categoryIds');

export const PUBLIC_FIELDS = Object.freeze(Object.fromEntries(Object.entries({
  days: ['id', ...dayMeta, ...daySelection, ...office, ...words('monday tuesday wednesday thursday friday saturday')],
  liturgicalTemplates: ['id', ...office, '_kind', 'title', '_schema', '_fieldRules', '_mainSection', '_seasonalVariants'],
  liturgicalProperTexts: ['id', ...dayMeta, ...daySelection, ...office, '_schema', '_celebrationId', '_legacyIds', '_contentStatus'],
  invitatoriums: ['id', ...officeNames.filter((key) => key.startsWith('invitatorium'))],
  completoriums: ['id', '_periodType', '_dayOfWeek', ...officeNames.filter((key) => key.startsWith('comp'))],
  readings: ['id', ...words('_obsolete _date _feast _periodType _periodWeekNumber _dayOfWeek _dayId _dayIds _calendarDate '
    + '_calendarDayOfWeek _place _rank _variant title year reading1 reading2 reading3 reading4 reading5 reading6 reading7 '
    + 'psalm psalm1 psalm2 psalm3 psalm4 psalm5 psalm6 psalm7 epistle alleluia gospel sequence massReadings _massReadingsRef')],
  liturgicalCalendarMeta: words('id revision schemaVersion notesRevision properTextsRevision templatesRevision publishedAt'),
  liturgicalCelebrations: ['id', ...calendarFields, 'scope', 'validFrom', 'validUntil'],
  liturgicalDioceseOverrides: ['id', ...calendarFields, 'dioceseId', 'celebrationId', 'action', 'fallbackDaysRefs'],
  liturgicalYearOverrides: words('id year scope dioceseId targetCelebrationId action source status enabled originalDate '
    + 'effectiveDate computedDate from to rank color transferRule transferCase dateRule celebration'),
  liturgicalOrdoNotes: words('id category classification confidence title displayOnly text tags yearMarkers selector '
    + 'scope variants effect books'),
  prayers: ['id', ...prayerFields],
  prayerCategories: words('id name order iconKey tags parentId prayerIds prayerTagRefs comment'),
}).map(([name, list]) => [name, Object.freeze(new Set(list))])));
