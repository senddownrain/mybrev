/**
 * Liturgical books, V2.1: model and reference resolver (pure; the runtime does
 * not import it). Approved rules: editorial-review-2026-12-08.md §A and
 * owner-decisions-2026-12-09.md §1.
 *
 *  - temporal volumes depend only on the period / Ordinary Time week;
 *  - an alternative never replaces the temporal volume;
 *  - volume VI appears only for the OPTION THAT IS CELEBRATED and only as the
 *    source prints it (`proper` / `optional`); a commemoration gives none;
 *  - the evening Mass of the vigil and First Vespers use the volume of the day
 *    they belong to, not of the civil date;
 *  - Good Friday and the Easter Vigil have no ordinary Mass formulary link;
 *  - the 2017 supplement is an edition-specific reference to the same
 *    readings, not a volume.
 */
import { VOLUME_RULES } from '../books.mjs';

export { VOLUME_RULES };

/** Titles come from the calendars; the title pages have not been seen (owner question 1). */
export const EDITIONS = Object.freeze([
  { id: 'lectionary-volumes', book: 'lectionary', title: 'Лекцыянарый (тамы I–VI)', status: 'title-page-needed',
    note: 'Тома названы в календарях римскими цифрами; титульные листы не видны.' },
  { id: 'lectionary-supplement-2017', book: 'lectionary', title: 'Дадатак 2017 (да Лекцыянарыя)', status: 'title-page-needed',
    note: 'Пинск 2026: «чыт. на бел. мове Дадатак 2017». Не номер тома.' },
  { id: 'liturgy-of-hours', book: 'liturgy-of-hours', title: 'Літургія гадзінаў (тамы I–IV)', status: 'title-page-needed', note: null },
  { id: 'roman-missal', book: 'roman-missal', title: 'Рымскі Імшал', status: 'title-page-needed',
    note: 'Страницы «РІ» разные в Минске/Витебске и Пинске; издание не названо.' },
  { id: 'parish-agenda', book: 'parish-agenda', title: 'Парафіяльная Агенда', status: 'title-page-needed', note: 'Ссылки «Аг …» только в Пинске.' },
]);

/** Provenance: the review's references plus the extractor's paragraph numbers (Minsk, Vitebsk). */
export const PROVENANCE_NOTE = 'Ссылки на Пинск — страницы дней с пометкой тома (напр. с. 23, 86, 89, 93–95), а не с. 4: там только расшифровка сокращения.';

export const MOVABLE_FEASTS = Object.freeze({
  christthehighpriest: { title: 'Хрыста, Найвышэйшага і Вечнага Святара', rank: 'feast' },
  trinity: { title: 'Найсвяцейшая Тройца', rank: 'solemnity' },
  corpuschristi: { title: 'Найсвяцейшае Цела і Кроў Хрыста', rank: 'solemnity' },
  heartofjesus: { title: 'Найсвяцейшае Сэрца Езуса', rank: 'solemnity' },
});

/** Grodno 2027 pages 79–83 (new volumes) next to Pinsk 2026 pages 93–97 (supplement). */
export const READING_REFERENCES = Object.freeze([
  ['christthehighpriest', 321, 5, 79, 93], ['trinity', 327, 13, 80, 94], ['corpuschristi', 335, 19, 81, 95], ['heartofjesus', 343, 27, 83, 97],
].map(([celebrationId, volumePage, supplementPage, grodnoPage, pinskPage]) => ({
  celebrationId,
  title: MOVABLE_FEASTS[celebrationId].title,
  readingsOf: 'proper',
  references: [
    { edition: 'lectionary-volumes', volume: 'IV', page: volumePage, scope: { level: 'diocese', dioceseId: 'grodno' },
      source: { diocese: 'grodno', year: '2027', page: grodnoPage }, status: 'single-source' },
    { edition: 'lectionary-supplement-2017', page: supplementPage, language: 'be', scope: { level: 'diocese', dioceseId: 'pinsk' },
      source: { diocese: 'pinsk', year: '2026', page: pinskPage }, status: 'single-source' },
  ],
  publishPages: false,
  hold: 'Универсальная ссылка на т. IV не утверждена; страницы не публиковать без названия издания.',
})));

const HOLY_DAYS_WITHOUT_ORDINARY_FORMULARY = new Set(['good-friday', 'easter-vigil']);

const temporalOf = (book, day) => {
  const match = (selector) => {
    if (selector.type === 'period') return selector.period === day.period;
    if (selector.type === 'period-day') return selector.period === day.period && selector.week === day.week;
    if (selector.type === 'any') return selector.selectors.some(match);
    return false;
  };
  return VOLUME_RULES.find((rule) => rule.book === book && match(rule.selector))?.volume || null;
};

export const isGoodFriday = (day) => day.period === 'holyweek' && day.dayOfWeek === 6;
export const isEasterVigilDay = (day) => day.period === 'holyweek' && day.dayOfWeek === 7;
const ranksFirstVespers = (day) => day.dayOfWeek === 1 || day.primary?.rankKind === 'solemnity';

/**
 * @param {object} input
 * @param {object} input.day       resolved day (`resolveLiturgicalDate`)
 * @param {object} [input.nextDay] the following civil day (needed for evening contexts)
 * @param {string} input.diocese
 * @param {string} [input.optionId] celebrated option; default: primary
 * @param {'day'|'evening-before'} [input.context] 'evening-before': Mass of the vigil
 * @param {object} data { sanctoral: Map<celebrationId, {use, byDiocese?}> , references }
 */
export function resolveBooks({ day, nextDay = null, diocese, optionId = day.primary.id, context = 'day' }, data) {
  const flags = [];
  const massDay = context === 'evening-before' && nextDay ? nextDay : day;
  const lectionary = { volume: temporalOf('lectionary', massDay), temporalVolume: temporalOf('lectionary', massDay), alternatives: [], references: [] };
  const option = [day.primary, ...day.alternatives].find((item) => item.id === optionId) || null;
  const isCommemoration = !option && day.commemorations.some((item) => item.id === optionId);
  const selectedId = (context === 'evening-before' && nextDay) ? (optionId === day.primary.id ? nextDay.primary.id : optionId) : optionId;
  const ids = (item) => [item?.id, item?.feastCode, String(item?.feastCode || '').replace(/^feast-/, '')].filter(Boolean);
  const chosen = [massDay.primary, ...massDay.alternatives].find((item) => item.id === selectedId) || option;
  if (!isCommemoration && chosen) {
    const sanct = ids(chosen).map((id) => data.sanctoral.get(id)).find(Boolean);
    const use = sanct ? (sanct.byDiocese?.[diocese] || sanct.use) : null;
    if (use === 'proper') { lectionary.volume = 'VI'; lectionary.sanctoralVolume = 'VI'; } else if (use === 'optional') lectionary.alternatives.push({ volume: 'VI', use: 'optional' });
    const refs = ids(chosen).map((id) => data.references.find((item) => item.celebrationId === id)).find(Boolean);
    if (refs) {
      const own = refs.references.filter((r) => r.scope.level !== 'diocese' || r.scope.dioceseId === diocese);
      const volumeRef = own.find((r) => r.volume);
      if (volumeRef) { lectionary.volume = volumeRef.volume; lectionary.sanctoralVolume = volumeRef.volume; } else flags.push('movable-feast-volume-unconfirmed-for-diocese');
      lectionary.references = refs.references.map((r) => ({ ...r, publishable: false }));
    }
  }
  const hours = { volume: temporalOf('liturgy-of-hours', day) };
  if (nextDay && ranksFirstVespers(nextDay)) {
    const vespers = temporalOf('liturgy-of-hours', nextDay);
    hours.firstVespers = { volume: vespers, of: nextDay.primary.id };
    if (vespers !== hours.volume) flags.push('first-vespers-changes-volume');
  }
  const noFormulary = (isGoodFriday(day) && context === 'day') || (isEasterVigilDay(day) && context === 'day') || (context === 'evening-before' && nextDay && isEasterVigilDay(day));
  return {
    date: day.date, diocese, context, optionId: selectedId,
    lectionary, hours,
    missalFormulary: noFormulary ? { link: false, reason: 'Великая пятница и Пасхальная вигилия не используют формуляр обычной Мессы' } : { link: true },
    flags,
  };
}

export { HOLY_DAYS_WITHOUT_ORDINARY_FORMULARY };
