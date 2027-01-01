/**
 * Model of the Hours editor: one stored document, the parts of an hour in reading order, and
 * for every part where its text comes from. An assembled text is never stored; a shared text is
 * changed only in its own document.
 */
import { isFromDayReference } from '../../constants/days.js';
import { COMPLETORIUM_EDITOR_FIELDS, DAY_EDITOR_SECTIONS, INVITATORIUM_EDITOR_FIELDS, WEEKDAY_ASSEMBLY_FIELDS } from '../../constants/liturgicalEditor.js';
import { FIRST_VESPER_FIELDS, OFFICE_CONTENT_FIELDS, SUNDAY_WEEK_1_TEMPLATE, COMPLEMENTARY_PSALMODY_TEMPLATE, isSparseDayDocument } from '../../constants/officeFields.js';
import { PERIOD_LABEL_MAP, WEEKDAY_LABEL_MAP } from '../../constants/liturgical.js';
import { getDayTemplateLabel, isSeasonalDateDocumentId } from '../liturgicalDayResolution.js';
import { formatLiturgicalPeriodTitle } from '../liturgicalPeriodTitle.js';
import { variantKeyForSeason } from '../ordo/commonSeasons.js';
import { getPeriodDayDocumentId } from '../ordo/periods.js';
import { optionDescriptor, resolveRuntimeDay } from '../ordo/runtime.js';
import { allowsOfficeForDead } from '../ordoDayOptions.js';
import { sameValue } from './changes.mjs';

export const PROPER = 'liturgicalProperTexts';
export const TEMPLATE = 'liturgicalTemplates';
export const DAY = 'days';
export const INVITATORY = 'invitatoriums';
export const COMPLINE = 'completoriums';

export const isBlankText = (value) => value === undefined || value === null
  || (Array.isArray(value) ? value.every(isBlankText)
    : typeof value === 'string' && (isFromDayReference(value) || !value.replace(/<(?!img)[^>]*>|&nbsp;/gu, '').trim()));

export const HOURS = Object.freeze([
  { key: 'vesper1', title: 'Першыя Нешпары', reader: 'vesper' },
  { key: 'invitatory', title: 'Заклік', reader: 'invitatorium' },
  { key: 'officeOfReadings', title: 'Гадзіна чытанняў', reader: 'lectionis' },
  { key: 'laudes', title: 'Ютрань', reader: 'laudes' },
  { key: 'sext1', title: 'Перад поўднем', reader: 'terz' },
  { key: 'sext2', title: 'Апоўдні', reader: 'sext' },
  { key: 'sext3', title: 'Пасля поўдня', reader: 'non' },
  { key: 'vesper', title: 'Нешпары', reader: 'vesper' },
  { key: 'compline', title: 'Камплета', reader: 'completorium' },
]);
const HOUR_TITLES = Object.fromEntries(HOURS.map(({ key, title }) => [key, title]));
const SECTION = Object.fromEntries(DAY_EDITOR_SECTIONS.map((section) => [section.key, section.fields]));
const WEEKDAY_FIELDS = Object.values(WEEKDAY_ASSEMBLY_FIELDS);
const WEEKDAY_OF_FIELD = Object.fromEntries(Object.entries(WEEKDAY_ASSEMBLY_FIELDS).map(([day, field]) => [field, Number(day)]));

export const hourOfField = (field) => (field.startsWith('invitatorium') ? 'invitatory' : /^comp[A-Z]/u.test(field) ? 'compline'
  : WEEKDAY_OF_FIELD[field] ? 'laudes' : ['officeOfReadings', 'laudes', 'sext1', 'sext2', 'sext3', 'vesper1', 'vesper'].find((prefix) => field.startsWith(prefix)) || '');
export const partTitle = (field) => [...Object.values(SECTION).flat(), ...INVITATORIUM_EDITOR_FIELDS, ...COMPLETORIUM_EDITOR_FIELDS]
  .find(({ key }) => key === field)?.title || (field === 'invitatoriumAnt' ? 'Антыфона' : field);

/** Which kind of document this is: it decides the hours, the inheritance and the warnings. */
export function officeKindOf(collection, row) {
  if (collection === PROPER) return 'proper';
  if (collection === TEMPLATE) return 'template';
  if (collection === INVITATORY) return 'invitatory';
  if (collection === COMPLINE) return 'compline';
  if (row?._feast) return 'movable';
  if (row?._date) return 'date';
  return 'period';
}

const romanTitle = (row) => formatLiturgicalPeriodTitle({ periodType: row._periodType, periodWeek: row._periodWeekNumber, dayOfWeek: row._dayOfWeek });
const upper = (text) => text.charAt(0).toUpperCase() + text.slice(1);
const MONTHS = ['студзеня', 'лютага', 'сакавіка', 'красавіка', 'мая', 'чэрвеня', 'ліпеня', 'жніўня', 'верасня', 'кастрычніка', 'лістапада', 'снежня'];
const dateTitle = (date) => { const [day, month] = String(date).split('.').map(Number); return `${day} ${MONTHS[month - 1]}`; };
export function documentTitle(collection, row) {
  if (!row) return '';
  if (isSeasonalDateDocumentId(row.id) && row._date) {
    return `${dateTitle(row._date)}, ${(PERIOD_LABEL_MAP[row._periodType] || '').replace(/^П/u, 'п')}`;
  }
  if (collection === TEMPLATE) {
    if (row.id === SUNDAY_WEEK_1_TEMPLATE || row.id === COMPLEMENTARY_PSALMODY_TEMPLATE) return row.title;
    const label = getDayTemplateLabel(row.id);
    return label === row.id ? row.title || row.id : `Агульныя тэксты: ${label.charAt(0).toLowerCase()}${label.slice(1)}`;
  }
  if (collection === INVITATORY) {
    return `Псальм Закліку: ${String(row.invitatoriumPs1 || '').replace(/<[^>]*>/gu, ' ').match(/Псальм\s+\d+(?:\s*\(\d+\))?/iu)?.[0] || 'варыянт'}`;
  }
  if (collection === COMPLINE) return `Камплета: ${PERIOD_LABEL_MAP[row._periodType] || 'агульная'}, ${(WEEKDAY_LABEL_MAP[row._dayOfWeek] || '').toLowerCase()}`;
  return String(row._feastName || '').replace(/<[^>]*>/gu, ' ').replace(/\s+/gu, ' ').trim() || (row._periodType && row._dayOfWeek ? upper(romanTitle(row)) : '') || row._title || row._dayName || row.id;
}

/** Parts of an hour stored in this document, in the order they are prayed. */
export function hourParts(hour, collection, row) {
  if (collection === INVITATORY) return hour === 'invitatory' ? INVITATORIUM_EDITOR_FIELDS.map(({ key, title }) => ({ field: key, title })) : [];
  if (collection === COMPLINE) return hour === 'compline' ? COMPLETORIUM_EDITOR_FIELDS.map(({ key, title }) => ({ field: key, title })) : [];
  if (hour === 'invitatory') return [{ field: 'invitatoriumAnt', title: 'Антыфона' }];
  const parts = (SECTION[hour] || []).map(({ key, title }) => ({ field: key, title }));
  if (hour === 'laudes') {
    WEEKDAY_FIELDS.filter((field) => !isBlankText(row?.[field])).forEach((field) => parts.push({
      field, title: `Антыфоны на дзень тыдня: ${WEEKDAY_LABEL_MAP[WEEKDAY_OF_FIELD[field]].toLowerCase()}`,
      note: 'Тры антыфоны адразу для Ютрані і Нешпараў.',
    }));
  }
  return parts;
}

export function hoursFor(collection, row, resolved) {
  if (collection === INVITATORY) return HOURS.filter(({ key }) => key === 'invitatory');
  if (collection === COMPLINE) return HOURS.filter(({ key }) => key === 'compline');
  const first = FIRST_VESPER_FIELDS.some((field) => !isBlankText(row?.[field]) || !isBlankText(resolved?.[field]))
    || Number(row?._dayOfWeek) === 1 || ['solemnitas', 'festum'].includes(row?._rank);
  return HOURS.filter(({ key }) => (key !== 'vesper1' || first) && (key !== 'compline' || collection !== TEMPLATE));
}

/* ── Seasonal texts of a Common ─────────────────────────────────────────── */

const seasonOf = (row, season) => row?._seasonalVariants?.[season] || {};
export const readPart = (row, field, season = '') => (season ? seasonOf(row, season)[field] : row?.[field]);

/** Next document after one part changed. `undefined` removes the own text. */
export function writePart(row, field, value, season = '') {
  const next = { ...row };
  if (season) {
    const variants = { ...row._seasonalVariants };
    const fields = { ...variants[season] };
    if (value === undefined) delete fields[field]; else fields[field] = value;
    if (Object.keys(fields).length) variants[season] = fields; else delete variants[season];
    if (Object.keys(variants).length) next._seasonalVariants = variants; else delete next._seasonalVariants;
    return next;
  }
  if (value === undefined) delete next[field]; else next[field] = value;
  return next;
}

export function writeRule(row, field, rule) {
  const rules = { ...row._fieldRules };
  if (rule) rules[field] = rule; else delete rules[field];
  const next = { ...row };
  if (Object.keys(rules).length || row._fieldRules) next._fieldRules = rules; else delete next._fieldRules;
  return next;
}

/* ── Where a part comes from ────────────────────────────────────────────── */

const LABEL = { own: 'Уласны тэкст', shared: 'Агульны тэкст', template: 'Шаблон', same: 'Паўтор', auto: 'Збіраецца аўтаматычна', empty: 'Няма тэксту' };
const plain = (value) => (Array.isArray(value) ? value.map(plain).join(' ') : String(value ?? '').replace(/<[^>]*>|&nbsp;/gu, ' ').replace(/\s+/gu, ' ').trim());

function holds(row, field, value) {
  if (!row || isBlankText(row[field])) return false;
  return sameValue(row[field], value) || plain(row[field]) === plain(value);
}

/**
 * Source of one part. `resolved` is the day exactly as the public reader assembled it, so a
 * source is named only when its stored text is really the displayed one.
 * @param {object} p
 * @param {{collection: string, row: object}} p.document   the edited document (draft)
 * @param {object|null} p.resolved
 * @param {Record<string, string>} p.provenance            of `assembleOffice`, for a sparse Proper
 * @param {object[]} p.templates                           Commons, the chosen one first
 * @param {object[]} p.temporal                            stored days that may complete this one, nearest first
 * @param {Record<string, {document: string, field: string}>} p.hints   sources recorded by the reader itself
 * @param {Map<string, object>} p.documents                stored rows by `collection/id`
 */
export function partSource(field, { document, resolved, provenance = {}, templates = [], temporal = [], hints = {}, documents = new Map(), season = '' }) {
  const { collection, row } = document;
  const own = readPart(row, field, season);
  const found = (kind, extra = {}) => ({ kind, label: LABEL[kind], ...extra });
  if (season && !isBlankText(row?.[field]) && own === undefined) {
    return found('shared', { value: row[field], name: 'асноўны тэкст гэтага раздзела', base: true });
  }
  if (!isBlankText(own) && typeof own !== 'object' || (Array.isArray(own) && !isBlankText(own))) {
    const shown = resolved && Object.hasOwn(resolved, field) ? resolved[field] : own;
    return found('own', { value: own, hidden: Boolean(resolved) && !isBlankText(shown) && plain(shown) !== plain(own) });
  }
  if (own === null || row?._fieldRules?.[field]?.omit) return found('empty', { value: '', omitted: true });
  if (collection === TEMPLATE || collection === INVITATORY || collection === COMPLINE || !resolved) return found('empty', { value: '' });

  const value = resolved[field];
  const daytime = /^sext[23](.+)$/u.exec(field);
  if (isBlankText(value)) {
    const shared = daytime && resolved[`sext1${daytime[1]}`];
    if (!isBlankText(shared)) return found('same', { value: shared, field: `sext1${daytime[1]}`, name: 'як перад поўднем' });
    if (field === 'vesperPr' && !isBlankText(resolved.laudesPr)) return found('same', { value: resolved.laudesPr, field: 'laudesPr', name: 'як у Ютрані' });
    return found('empty', { value: '' });
  }
  const same = (target) => target !== field && holds(resolved, target, value)
    && found('same', { value, field: target, name: `${partTitle(target)}, ${HOUR_TITLES[hourOfField(target)]}` });
  const origin = provenance[field] || '';
  if (origin.startsWith('ref:')) { const found_ = same(origin.slice(4)); if (found_) return found_; }

  const inTemplate = (template) => {
    if (!template) return null;
    const variant = ['advent', 'christmas', 'lent', 'easter'].find((key) => holds(template._seasonalVariants?.[key], field, value));
    if (holds(template, field, value) || holds(template._mainSection, field, value) || variant) {
      const base = holds(template, field, value);
      return found('template', { value, collection: TEMPLATE, id: template.id, field, season: !base && variant ? variant : '',
        name: templateName(template), readOnly: !base && !variant });
    }
    return null;
  };
  const inWeekdaySet = (day) => (/^(?:laudes|vesper)Ant[123]$/u.test(field)
    ? WEEKDAY_FIELDS.find((name) => !isBlankText(day?.[name]) && plain(day[name]).includes(plain(value))) : '');
  const inHint = () => {
    const hint = hints[field];
    if (!hint?.document) return null;
    if (hint.document === row.id) return holds(row, hint.field, value) && same(hint.field);
    const from = [PROPER, DAY, TEMPLATE].find((name) => holds(documents.get(`${name}/${hint.document}`), hint.field, value));
    if (!from) return null;
    const stored = documents.get(`${from}/${hint.document}`);
    return found(from === TEMPLATE ? 'template' : 'shared', { value, collection: from, id: stored.id, field: hint.field, name: from === TEMPLATE ? templateName(stored) : documentTitle(from, stored) });
  };
  const inDay = (day) => {
    if (!day) return null;
    if (holds(day, field, value)) return found('shared', { value, collection: DAY, id: day.id, field, name: documentTitle(DAY, day) });
    // First Vespers of a Sunday are stored as the Vespers of the Saturday before it.
    const evening = field.replace(/^vesper1/u, 'vesper');
    if (evening !== field && holds(day, evening, value)) return found('shared', { value, collection: DAY, id: day.id, field: evening, name: documentTitle(DAY, day) });
    const weekday = inWeekdaySet(day);
    if (weekday) return found('shared', { value, collection: DAY, id: day.id, field: weekday, name: documentTitle(DAY, day) });
    return null;
  };
  const named = origin.startsWith('common:') ? origin.slice(7).split(':')[0] : origin === 'complementary' ? COMPLEMENTARY_PSALMODY_TEMPLATE : origin;
  const exact = templates.find(({ id }) => id === named);
  const fromDays = () => temporal.reduce((result, day) => result || inDay(day), null);
  const fromTemplates = () => templates.reduce((result, template) => result || inTemplate(template), null);
  const order = origin === 'current-day' || collection === DAY ? [fromDays, fromTemplates] : [fromTemplates, fromDays];
  const ownSet = inWeekdaySet(row);
  if (ownSet) return found('same', { value, field: ownSet, name: 'антыфоны на дзень тыдня' });
  return inHint() || inTemplate(exact) || order[0]() || order[1]()
    || [field.replace(/^vesper1/u, 'vesper'), 'laudesPr', 'officeOfReadingsPr', 'laudesHymn', 'vesperHymn'].reduce((result, target) => result || same(target), null)
    || found('auto', { value });
}

/** Whom a change of a shared document reaches. */
export function influenceText(collection, row) {
  if (!row) return '';
  if (collection === DAY && row._periodType && !row._date) {
    return `Зменіцца кожны раз, калі прыпадае ${romanTitle(row).replace(/^(\p{Lu})(?=\p{Ll})/u, (letter) => letter.toLowerCase())}, а таксама ў святы і дні, якія бяруць тэксты адсюль.`;
  }
  if (collection === DAY) return 'Зменіцца ў гэты дзень штогод.';
  if (collection === TEMPLATE) return 'Зменіцца ва ўсіх святах, якія бяруць тэкст адсюль.';
  if (collection === INVITATORY) return 'Псальм агульны: зменіцца ва ўсе дні, калі чытач яго выбірае.';
  if (collection === COMPLINE) return `Зменіцца ва ўсе дні гэтага перыяду, калі чытаецца камплета на ${(WEEKDAY_LABEL_MAP[row._dayOfWeek] || 'гэты дзень').toLowerCase()}.`;
  return 'Зменіцца ў гэтае свята штогод.';
}

/* ── Calendar: where a document is read ─────────────────────────────────── */

const normalFeast = (code) => String(code || '').replace(/^feast-/u, '').toLowerCase();
const isoOf = (date) => `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
const DIOCESES = ['minsk-mohilev', 'grodno', 'pinsk', 'vitebsk'];

/** Reader address of the document on a date, or null when it is not read then. */
export function placeOn(iso, diocese, collection, row) {
  const day = resolveRuntimeDay(iso, { diocese });
  const kind = officeKindOf(collection, row);
  const at = (option, dayId = '', query = {}, template = '') => ({ date: iso, diocese, dayId, query, template, optionId: option?.id || '' });
  const options = day.officeOptions;
  if (kind === 'period') {
    const id = getPeriodDayDocumentId(row._periodType, row._periodWeekNumber, row._dayOfWeek) || row.id;
    if (row.id === 'office-for-dead') return allowsOfficeForDead(day) ? at(null, row.id) : null;
    const legal = options.find((option) => option.daysRef?.id === id && !option.daysRef.fixedDateOnly);
    if (legal) return at(legal, id);
    return getPeriodDayDocumentId(day.period, day.week, day.dayOfWeek) === id ? at(null, id, { view: 'period' }) : null;
  }
  if (kind === 'proper' || kind === 'date') {
    const option = [...options, ...day.suppressed, ...day.commemorations].find((item) => item.daysRef?.dayIds?.includes(row.id)
      || (row._celebrationId && item.id === row._celebrationId) || item.daysRef?.seasonalDateId === row.id);
    if (!option) return row._date === `${iso.slice(8)}.${iso.slice(5, 7)}` && kind === 'date' ? at(null, row.id) : null;
    if (option.daysRef?.seasonalDateId === row.id && `${iso.slice(8)}.${iso.slice(5, 7)}` !== row._date) return null;
    return options.includes(option) ? at(option, row.id) : at(option, row.id, { reference: option.id });
  }
  if (kind === 'movable') {
    const option = options.find((item) => normalFeast(item.feastCode) === normalFeast(row._feast));
    return option ? at(option, row.id) : null;
  }
  if (kind === 'template') {
    const option = options.find((item) => item.templates?.includes(row.id));
    if (!option) return row.id === SUNDAY_WEEK_1_TEMPLATE || row.id === COMPLEMENTARY_PSALMODY_TEMPLATE
      ? (options[0].officeKind === 'solemnity' ? at(options[0]) : null) : null;
    return at(option, '', {}, row.id);
  }
  if (kind === 'compline') {
    const { complineDay } = optionDescriptor(day, options[0]);
    const period = day.period === 'holyweek' ? 'lent' : day.period;
    return row._periodType === period && Number(row._dayOfWeek) === complineDay ? at(options[0]) : null;
  }
  return at(options[0]);
}

/** Nearest date on which the document is read: a legal Office first, then a reference view. */
export function nextPlace(collection, row, { from = new Date(), diocese = DIOCESES[0], days = 800 } = {}) {
  const local = [].concat(row?._place || []).filter((place) => DIOCESES.includes(place));
  const wanted = local.length && !local.includes(diocese) ? local[0] : diocese;
  let reference = null;
  const date = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  for (let index = 0; index < days; index += 1) {
    const place = placeOn(isoOf(date), wanted, collection, row);
    if (place && !Object.keys(place.query).length) return place;
    reference ||= place;
    date.setDate(date.getDate() + 1);
  }
  return reference;
}

/** Stored days that may complete the document on a date, nearest first. */
export function temporalSources(place) {
  const day = resolveRuntimeDay(place.date, { diocese: place.diocese });
  const ref = day.candidates.find((item) => item.temporal && !item.feastCode)?.daysRef;
  return [ref?.seasonalDateId, getPeriodDayDocumentId(day.period, day.week, day.dayOfWeek), ref?.psalterDayId]
    .filter((id, index, list) => id && list.indexOf(id) === index);
}

export function seasonOn(place) {
  const day = resolveRuntimeDay(place.date, { diocese: place.diocese });
  return variantKeyForSeason({ period: day.period, periodPhase: day.periodPhase }) || '';
}

/* ── Creation ───────────────────────────────────────────────────────────── */

const pad = (value) => String(value).padStart(2, '0');

/** Everything that can be edited or created for a date: the day of the period and its celebrations. */
export function calendarEntries(iso, diocese) {
  const day = resolveRuntimeDay(iso, { diocese });
  const id = getPeriodDayDocumentId(day.period, day.week, day.dayOfWeek);
  const temporal = day.candidates.find((item) => item.temporal && !item.feastCode)?.daysRef;
  const seasonal = temporal?.seasonalDateId;
  const replaced = day.officeOptions.every((item) => item.temporal && item.feastCode);
  const entries = [];
  if (seasonal) {
    const seed = { _date: `${iso.slice(8)}.${iso.slice(5, 7)}`, _periodType: seasonal.split('-')[0] };
    entries.push({ collection: DAY, id: seasonal, kind: 'date', title: documentTitle(DAY, { ...seed, id: seasonal }), seed });
  }
  // Christmastide is written by date; only its second Sunday is a day of a week.
  const weekly = day.period !== 'christmas' || (Number(day.week) === 2 && Number(day.dayOfWeek) === 1);
  if (id && !replaced && weekly) entries.push({ collection: DAY, id, kind: 'period', title: upper(formatLiturgicalPeriodTitle({ periodType: day.period, periodWeek: day.week, dayOfWeek: day.dayOfWeek })),
    seed: { _periodType: day.period, _periodWeekNumber: day.week, _dayOfWeek: day.dayOfWeek } });
  const seen = new Set();
  for (const item of [...day.officeOptions, ...day.commemorations, ...day.suppressed]) {
    if (item.kind === 'temporal' && !item.feastCode || seen.has(item.id)) continue;
    seen.add(item.id);
    if (item.daysRef?.source === 'template') {
      entries.push({ collection: TEMPLATE, id: item.daysRef.template, kind: 'template', title: item.title, rank: item.rank, seed: null });
      continue;
    }
    if (item.feastCode) {
      const feast = `feast-${normalFeast(item.feastCode)}`;
      entries.push({ collection: DAY, id: item.daysRef?.dayIds?.[0] || feast, feast, kind: 'movable', title: item.title, rank: item.rank,
        seed: { _feast: item.daysRef?._feast || feast, _feastName: item.title, ...(item.rank && { _rank: item.rank }) } });
      continue;
    }
    const date = item.daysRef?._date || `${iso.slice(8)}.${iso.slice(5, 7)}`;
    const [d, m] = date.split('.').map(Number);
    const local = [].concat(item.daysRef?._place || []).find((place) => DIOCESES.includes(place)) || '';
    const templates = item.templates || [];
    entries.push({ collection: PROPER, id: item.daysRef?.dayIds?.[0] || [pad(d), pad(m), item.id, local].filter(Boolean).join('-'),
      kind: 'proper', title: item.title, rank: item.rank,
      seed: { _schema: 2, _celebrationId: item.id, _date: date, _feastName: item.title, ...(item.rank && { _rank: item.rank }),
        ...(local && { _place: local }), ...(templates.length && { _templates: templates, _defaultTemplate: item.defaultTemplate || templates[0] }) } });
  }
  return entries;
}

export function periodSeed(id) {
  const date = /^(advent|christmas)-(\d{2})-(\d{2})$/u.exec(id);
  if (date && isSeasonalDateDocumentId(id)) return { _date: `${date[2]}.${date[3]}`, _periodType: date[1] };
  const match = /^([a-z]+)-w(\d+)-d([1-7])$/u.exec(id);
  return match && PERIOD_LABEL_MAP[match[1]] ? { _periodType: match[1], _periodWeekNumber: Number(match[2]), _dayOfWeek: Number(match[3]) } : null;
}

/** Texts that a copy takes to another day: no identity and no calendar data. */
export const copyableFields = (row) => Object.fromEntries(OFFICE_CONTENT_FIELDS.filter((field) => !isBlankText(row?.[field])).map((field) => [field, row[field]]));
export const hasOwnTexts = (row) => [...OFFICE_CONTENT_FIELDS, 'feastComment', ...INVITATORIUM_EDITOR_FIELDS.map(({ key }) => key),
  ...COMPLETORIUM_EDITOR_FIELDS.map(({ key }) => key), ...WEEKDAY_FIELDS].some((field) => !isBlankText(row?.[field]));
/** Short name for a source line: the kind of the text is already said there. */
const templateName = (template) => { const label = getDayTemplateLabel(template.id); return label === template.id ? template.title || template.id : label; };
export const inheritsTexts = (collection, row) => ['proper', 'date', 'movable'].includes(officeKindOf(collection, row));
export const isSparse = isSparseDayDocument;
