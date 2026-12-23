/**
 * Liturgical books, proposal V2 (pure; not used by the runtime).
 *
 * The volume of a day is two independent facts:
 *   temporal   the volume of the season / Ordinary-Time week of the day;
 *   sanctoral  Lectionary vol. VI, only for the celebration option that is
 *              actually celebrated and takes its proper readings there.
 * A diocesan note can never replace the temporal volume.
 */
export const BOOKS = Object.freeze([
  { id: 'liturgy-of-hours', title: 'Літургія гадзінаў', volumes: ['I', 'II', 'III', 'IV'], edition: null, editionNote: 'Издание в источниках не названо.' },
  { id: 'lectionary', title: 'Лекцыянарый', volumes: ['I', 'II', 'III', 'IV', 'V', 'VI'], edition: null, editionNote: 'Издание в источниках не названо.' },
  { id: 'roman-missal', title: 'Рымскі Імшал', volumes: [], edition: null, editionNote: 'Страницы приведены по изданию составителей календарей; издание не названо.' },
  { id: 'parish-agenda', title: 'Парафіяльная Агенда', volumes: [], edition: null, editionNote: 'Упоминается в пинском календаре.' },
]);

const season = (period) => ({ type: 'period', period });
const weeks = (from, to) => ({
  type: 'any',
  selectors: Array.from({ length: to - from + 1 }, (_, index) => ({ type: 'period-day', period: 'ordinary', week: from + index })),
});

const rule = (book, volume, key, label, selector, confidence, sources, note) => ({
  id: `books-v2:${book}:${volume}:${key}`, book, volume, label, selector,
  scope: { level: 'belarus' }, confidence, status: 'needs-approval', sources, ...(note ? { note } : {}),
});

const MINSK = (paragraphs) => ({ diocese: 'minsk-mohilev', year: '2026-2027', paragraphs });
const VITEBSK = (paragraphs) => ({ diocese: 'vitebsk', year: '2026-2027', paragraphs });
const GRODNO = (pages) => ({ diocese: 'grodno', year: '2027', pages });
const PINSK = (what) => ({ diocese: 'pinsk', year: '2026', pages: [4], what });

export const VOLUME_RULES = Object.freeze([
  rule('lectionary', 'I', 'advent', 'Адвэнт', season('advent'), 'confirmed', [MINSK([8]), GRODNO([134]), PINSK('ежедневные пометки «чыт. І»')]),
  rule('lectionary', 'I', 'christmas', 'Перыяд Нараджэння Пана', season('christmas'), 'confirmed', [GRODNO([141]), PINSK('ежедневные пометки «чыт. І»')]),
  rule('lectionary', 'II', 'lent', 'Вялікі пост', season('lent'), 'confirmed', [MINSK([733]), GRODNO([50]), PINSK('ежедневные пометки «чыт. ІІ»')]),
  rule('lectionary', 'II', 'holyweek', 'Вялікі тыдзень і Трыдуум', season('holyweek'), 'confirmed', [PINSK('ежедневные пометки «чыт. ІІ»')]),
  rule('lectionary', 'II', 'easter', 'Велікодны перыяд', season('easter'), 'confirmed', [PINSK('ежедневные пометки «чыт. ІІ»')]),
  rule('lectionary', 'III', 'ot-01-09', 'Звычайны перыяд, тыдні I–IX', weeks(1, 9), 'confirmed', [MINSK([448, 1633]), GRODNO([42, 78]), PINSK('ежедневные пометки «чыт. ІІІ»')]),
  rule('lectionary', 'IV', 'ot-10-21', 'Звычайны перыяд, тыдні X–XXI', weeks(10, 21), 'confirmed', [GRODNO([84]), PINSK('ежедневные пометки «чыт. IV» с 7.06 по 28.08')],
    'Минский календарь не печатает заголовок тома IV; текущие данные приложения показывают здесь том III.'),
  rule('lectionary', 'V', 'ot-22-34', 'Звычайны перыяд, тыдні XXII–XXXIV', weeks(22, 34), 'confirmed', [GRODNO([108]), PINSK('ежедневные пометки «чыт. V»')]),
  rule('liturgy-of-hours', 'I', 'advent', 'Адвэнт', season('advent'), 'confirmed', [MINSK([9]), VITEBSK([608]), GRODNO([134])]),
  rule('liturgy-of-hours', 'I', 'christmas', 'Перыяд Нараджэння Пана', season('christmas'), 'confirmed', [VITEBSK([891])]),
  rule('liturgy-of-hours', 'II', 'lent', 'Вялікі пост', season('lent'), 'confirmed', [MINSK([734]), VITEBSK([1494]), GRODNO([50])]),
  rule('liturgy-of-hours', 'II', 'holyweek', 'Вялікі тыдзень і Трыдуум', season('holyweek'), 'confirmed', [VITEBSK([1956])]),
  rule('liturgy-of-hours', 'II', 'easter', 'Велікодны перыяд', season('easter'), 'confirmed', [VITEBSK([2122])]),
  rule('liturgy-of-hours', 'III', 'ot-01-17', 'Звычайны перыяд, тыдні I–XVII', weeks(1, 17), 'confirmed', [VITEBSK([1144, 2682]), MINSK([449, 1634]), GRODNO([42, 78])]),
  rule('liturgy-of-hours', 'IV', 'ot-18-34', 'Звычайны перыяд, тыдні XVIII–XXXIV', weeks(18, 34), 'confirmed', [VITEBSK([3559]), MINSK([2322])]),
]);

/** Solemnities of the Lord in Ordinary Time: Lectionary IV with pages (Grodno only). */
export const MOVABLE_LECTIONARY = Object.freeze([
  ['christthehighpriest', 321], ['trinity', 327], ['corpuschristi', 335], ['heartofjesus', 343],
].map(([celebrationId, page]) => ({
  id: `books-v2:lectionary:IV:${celebrationId}`, book: 'lectionary', volume: 'IV', page, celebrationId,
  selector: { type: 'celebration', celebrationId, role: 'primary' }, scope: { level: 'belarus' },
  confidence: 'single-source', status: 'needs-approval',
  sources: [GRODNO([79, 80, 81, 83])],
  note: 'Том и страница названы только в гродненском календаре; издание Лекционария нужно подтвердить.',
})));

const matches = (selector, day) => {
  if (selector.type === 'period') return selector.period === day.period;
  if (selector.type === 'period-day') return selector.period === day.period && selector.week === day.week;
  if (selector.type === 'any') return selector.selectors.some((item) => matches(item, day));
  return false;
};

/** `{ lectionary, hours }` temporal volumes of a resolved day. */
export function temporalVolumes(day) {
  const pick = (book) => VOLUME_RULES.find((item) => item.book === book && matches(item.selector, day))?.volume || null;
  return { lectionaryVolume: pick('lectionary'), hoursVolume: pick('liturgy-of-hours') };
}

/**
 * Volumes of ONE chosen option of the day. `sanctoral` maps a celebration id
 * to how Lectionary VI is used: `proper` (its readings replace those of the
 * day) or `optional` (they may be chosen instead of those of the day).
 */
export function volumesForOption(day, optionId = day.primary.id, sanctoral = new Map()) {
  const base = temporalVolumes(day);
  const movable = MOVABLE_LECTIONARY.find((item) => day.primary.id === optionId
    && [day.primary.id, day.primary.feastCode, String(day.primary.feastCode || '').replace(/^feast-/, '')].includes(item.celebrationId));
  if (movable) return { ...base, lectionaryVolume: movable.volume, lectionaryPage: movable.page };
  if (sanctoral.get(optionId) === 'proper') return { ...base, lectionaryVolume: 'VI', lectionaryTemporalVolume: base.lectionaryVolume };
  if (sanctoral.get(optionId) === 'optional') return { ...base, lectionaryAlternativeVolume: 'VI' };
  return base;
}

export const roman = (value) => String(value || '').toUpperCase().replace(/І/g, 'I').replace(/Х/g, 'X');

const VOL = '[IVXІХ]+';
const DAY_VOLUME = new RegExp(`(?:чыт\\.\\s*\\(?\\s*т?\\.?\\s*|лекцыянар\\p{L}*\\s*[-–—:]?\\s*т\\.\\s*|\\(\\s*т\\.\\s*)(${VOL})(?![\\p{L}])`, 'giu');

/** Lectionary volumes a printed line names (Pinsk «чыт. ІІІ», Minsk «(т. VI)», Grodno «т. IV»). */
export function lectionaryVolumesIn(text) {
  const found = [];
  for (const match of String(text).matchAll(DAY_VOLUME)) {
    found.push(roman(match[1]));
    const tail = String(text).slice(match.index + match[0].length).match(new RegExp(`^\\s*(?:або|альбо)\\s+(${VOL})(?![\\p{L}])`, 'iu'));
    if (tail) found.push(roman(tail[1]));
  }
  return found;
}

const MISSAL = [
  /\(?\bРІ\s+(\d{2,4}(?:\s*[–-]\s*\d{2,4})?)/gu,
  /[Іі]мшал[ау]?,?\s+(?:сс?\.|стар\.)\s*(\d{2,4}(?:\s*[–-]\s*\d{2,4})?(?:,\s*\d{3,4}(?:\s*[–-]\s*\d{2,4})?)*)/gu,
  /стар\.?\s*(\d{2,4}(?:\s*[–-]\s*\d{2,4})?)\s+Рымскага\s+[Іі]мшал/gu,
];

/** Missal page references of a line, as printed. */
export function missalPagesIn(text) {
  const found = [];
  MISSAL.forEach((pattern) => {
    for (const match of String(text).matchAll(pattern)) found.push(match[1].replace(/\s*[–-]\s*/g, '–'));
  });
  return found;
}
