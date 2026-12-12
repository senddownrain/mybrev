/**
 * V2.1 semantic families of the remaining notes. First matching family wins.
 * `kind` says what happens to the note:
 *   derived   – the engine already yields it (rank, colour, suppressed memorial …); verified day by day, not published as a note
 *   books     – reference to a book page; goes to the books references, pages stay unpublished
 *   novena    – a novena-day descriptor; replaced by the novena entry
 *   rule      – a general norm; merged into one common rule
 *   keep      – genuine local/celebration information; published as printed (after the automatic checks)
 * `verify(day)` is evaluated on every engine day a note matches.
 */
const RESTRICTIVE = new Set(['solemnity', 'sunday', 'feast', 'feast-of-the-lord', 'holy-week', 'triduum', 'all-souls', 'liturgical-day']);
const PRIVILEGED_WEEKDAY = (day) => (day.period === 'advent' && day.periodPhase === 'late') || day.periodPhase === 'octave' || ['lent', 'holyweek'].includes(day.period);
/** A day is restrictive by rank itself, by being the eve of a solemnity/Sunday, or by a privileged weekday period. */
const restrictive = (day, next) => RESTRICTIVE.has(day.primary.rankKind) || PRIVILEGED_WEEKDAY(day) || Boolean(next && ['solemnity', 'sunday'].includes(next.primary.rankKind));

export const FAMILIES = [
  { id: 'funeral-mass-by-rank', kind: 'derived', re: /(забарон\w*|дазвол\w*)[^.]*(жалобн|пахавальн|Імш\w* за памерлых|ўсе іншыя Імшы)|Дазволена пахавальная/iu,
    authority: 'GIRM 380–381; кан. 1248 (праверана па тэксце)', verify: restrictive },
  { id: 'eucharistic-prayer-mystery', kind: 'derived', re: /таямніца дня/iu, authority: 'Рымскі Імшал, уласныя ўстаўкі ЭМ I–III (па выданні; не правяралася па афіцыйным тэксце)', verify: (day, next) => restrictive(day, next) || ['easter', 'christmas'].includes(day.period) },
  { id: 'colour', kind: 'derived', re: /^(?:Колер|Каляр)\s+[\p{L}]+\.?$/iu, authority: 'каляндар двіжка і АУРІ 346', verify: () => true },
  { id: 'skipped-memorial', kind: 'derived', re: /^Прапускаецца|^Не адзначаецца|прапускаецца (?:успамін|свята)/iu, authority: 'таблiца першынства (Агульныя нормы літургічнага года 59–61)', verify: (day) => day.suppressed.length > 0 },
  { id: 'saturday-evening-mass', kind: 'derived', re: /^Увечары Імша з нядзелі|Вячэрняя Імша з нядзелі/iu, authority: 'кан. 1248 § 1', verify: (day) => day.dayOfWeek === 7 },
  { id: 'novena-day', kind: 'novena', re: /(?:дзень|пачатак|заканчэнне)[^.]{0,30}навэнн|навэнн[^.]{0,40}(?:Прасіце|малітоўнік)/iu },
  { id: 'book-page', kind: 'books', re: /(?<!\p{L})(?:Аг|РІ|БД|ІН|Дадатак)\s?\d|малітоўнік Прасіце і атрымаеце|Літургія гадзінаў:\s*[IVІ]+ том|Абрадавыя прадпісанні[^.]*\(сс?\./u },
  { id: 'fast-abstinence', kind: 'rule', re: /\bпост\b|устрыман\w+ ад (?:мяса|мясных)|не маюць абавязку устрымання|дыспенсац/iu, authority: 'кан. 1249–1253 ККП; рашэнне ККББ 08.03.2019 (праверана па тэксце кананаў)' },
  { id: 'indulgence', kind: 'keep', re: /адпуст/iu, authority: 'Enchiridion Indulgentiarum (не правярана па афіцыйным тэксце ў гэтым праходзе)' },
  { id: 'blessing', kind: 'keep', re: /благаслаўл|благ\./iu },
  { id: 'devotion', kind: 'keep', re: /набажэнств|Наб\.|працэсі|адарацы|Крыжовы шлях|ружанц/iu },
];

export function familyOf(text) {
  return FAMILIES.find((family) => family.re.test(text)) || { id: 'residual', kind: 'keep' };
}
