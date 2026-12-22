import { periodVolumeNotes } from './books.mjs';
import { groupNoteApplicability } from './group-note-applicability.mjs';
import { generateLiturgicalYear } from '../../../src/utils/ordo/index.js';

export const ORDO_03_REVISION = 9;
const exact = (date) => ({ type: 'exact-date', date });
const fixed = (month, day) => ({ type: 'fixed-date', month, day });
const primary = (celebrationId) => ({ type: 'celebration', celebrationId, role: 'primary' });
const relative = (celebrationId, offsetDays, throughOffsetDays = offsetDays) => ({
  type: 'relative', celebrationId, offsetDays, throughOffsetDays,
});
const period = (name, dayOfWeek) => ({ type: 'period', period: name, ...(dayOfWeek ? { dayOfWeek } : {}) });
const phase = (name, phase) => ({ type: 'period-phase', period: name, phase });
const dates = (month, first, last) => ({
  type: 'any', selectors: Array.from({ length: last - first + 1 }, (_, index) => fixed(month, first + index)),
});
const all = (...selectors) => ({ type: 'all', selectors });
const not = (selector) => ({ type: 'not', selector });
const own = (dioceseId) => ({ level: 'diocese', dioceseId });
const be = { level: 'belarus' };
const aus = { level: 'universal' };
const dioceses = ['minsk-mohilev', 'vitebsk', 'pinsk', 'grodno'];

// Keep the internal source and clause numbers. Only remove the pagination
// attached to named editions, or an explicitly marked page in a book citation.
export function withoutBookPages(text) {
  const books = /(?<![\p{L}\p{N}])(РІДБ|РІ|Аг(?:енда)?|БД|Дадатак 2017)[.,]?\s+(?:с(?:тар)?\.\s*)?\d+(?:\s*[-–—]\s*\d+)?(?:\s*(?:,|або)\s*\d+(?:\s*[-–—]\s*\d+)?)*/giu;
  const pages = /(?:\s*[,;—–]\s*|\s+)(?:с(?:с|тар)?\.\s*)\d+(?:\s*[-–—]\s*\d+)?(?:\s*(?:,|або)\s*(?:с\.\s*)?\d+(?:\s*[-–—]\s*\d+)?)*/giu;
  const names = new Map([
    ['рідб', 'Рымскі Імшал'], ['рі', 'Рымскі Імшал'], ['аг', 'Парафіяльная Агенда'],
    ['агенда', 'Парафіяльная Агенда'], ['бд', 'Бог Добры'], ['дадатак 2017', 'Дадатак 2017'],
  ]);
  const edited = text.replace(books, (_, name) => names.get(name.toLowerCase()))
    .replace(/с(?:с|тар)?\.\s*\d+(?:\s*[-–—]\s*\d+)?\s+Рымскага Імшал[ау]/giu, 'Рымскі Імшал')
    .replace(/пададзенай на Рымскі Імшал/giu, 'пададзенай у Рымскім Імшале')
    .replace(/\(\s*с(?:с|тар)?\.\s*\d+(?:\s*[-–—]\s*\d+)?\s*\)/giu, '')
    .replace(pages, '');
  return edited === text ? text : edited.replace(/[ \t]{2,}/g, ' ').replace(/ +([.,;:)])/g, '$1').trim();
}

/**
 * Reviewed changes against the tracked revision 6. Keep existing ids for
 * edited records and retain their original evidence. Removed ids have an
 * explicit editorial reason for the local before/after comparison.
 */
export function applyOrdo03(input) {
  const notes = new Map(input.map((note) => [note.id, note]));
  const changes = new Map();
  const get = (number) => {
    const id = `ordo-note-${String(number).padStart(4, '0')}`;
    const note = notes.get(id);
    if (!note) throw new Error(`Missing revision 6 Ordo note: ${id}`);
    return note;
  };
  const replace = (number, fields, reason) => {
    const note = get(number);
    changes.set(note.id, reason);
    notes.set(note.id, { ...note, ...fields });
  };
  const remove = (numbers, reason) => {
    for (const number of numbers) {
      const { id } = get(number);
      changes.set(id, reason);
      notes.delete(id);
    }
  };
  const add = (id, scope, selector, category, text, evidence, extra = {}) => {
    const key = `ordo-03-${id}`;
    notes.set(key, {
      id: key, scope, selector, category, text, displayOnly: category !== 'books',
      classification: selector.type === 'exact-date' ? 'YEAR_INSTANCE_ONLY' : 'DISPLAY_NOTE', confidence: 'editorial-review',
      provenance: { kind: 'ordo-03', evidence }, ...extra,
    });
  };

  remove([710], 'excluded-pinsk-september-youth');
  replace(1274, { selector: relative('ash', 0, 4), text: 'Квартальныя дні малітваў аб духу пакуты.' }, 'pinsk-quarterly');
  remove([82], 'pinsk-quarterly-and-ash-fast');
  replace(1273, {
    selector: relative('ascension', -3, -1),
    text: 'Дні малітваў аб ураджаі (Крыжовыя дні): панядзелак–серада перад Унебаўшэсцем Пана.',
  }, 'pinsk-rogation');
  remove([1083], 'pinsk-rogation-duplicate');
  replace(1128, {
    scope: { level: 'diocese', dioceseIds: ['pinsk', 'vitebsk'] },
    selector: { type: 'any', selectors: [period('lent', 1), primary('palmsunday')] },
    text: 'Велікапоснае набажэнства «Песні жальбы».',
  }, 'lamentations-lent-and-palm-sunday');
  remove([383], 'lamentations-duplicate');

  replace(572, { selector: exact('2025-12-26'), classification: 'YEAR_INSTANCE_ONLY' }, 'dispensation-date-minsk');
  // The Vitebsk calendars attest this rule for the Christmas octaves around
  // 2025/26 and 2026/27. An ongoing decree is not available in the evidence.
  replace(1173, {
    selector: all(phase('christmas', 'octave'), period('christmas', 6), {
      type: 'any', selectors: ['2025-12-26', '2026-12-25', '2027-01-01'].map(exact),
    }),
    classification: 'DISPLAY_NOTE',
    yearMarkers: [],
    text: 'У пятніцу актавы Нараджэння Пана дзейнічае дыспенсацыя ад устрымання ад мясных страў (рашэнне ККББ ад 08.03.2019, кан. 87 § 1 СІС). Хто карыстаецца дыспенсацыяй, павінен памаліцца ў інтэнцыях Святога Айца.',
  }, 'dispensation-vitebsk-octave-friday');
  remove([623], 'dispensation-duplicate');
  // Keep the separately printed exception on the observed source date.
  const april = get(762);
  const aprilDates = [...new Set((april.observed || []).flatMap((source) => source.dates || []))];
  if (aprilDates.length === 1) {
    replace(762, { text: april.text.replace(/ Няма абавязку ўстрымання ад мясных страў\.$/u, '') }, 'dispensation-split');
    add('grodno-april-dispensation', own('grodno'), exact(aprilDates[0]), 'liturgical-rule',
      'Няма абавязку ўстрымання ад мясных страў.', april.observed);
  }

  const adventWeekday = all(period('advent'), not(period('advent', 1)), not(primary('immaculate-conception')));
  replace(1486, {
    selector: all(adventWeekday, phase('advent', 'before-dec17')),
    text: 'У буднія дні Адвэнту да 17 снежня рэкамендуецца раратняя Імша, калі на гэты дзень не прыпадае ўрачыстасць.',
  }, 'grodno-rorate-before-dec17');
  replace(669, {
    selector: all(adventWeekday, phase('advent', 'dec17-24')),
    text: 'У буднія дні 17–24 снежня раратняя Імша захоўвае свой характар. Ужываюцца фармуляр і чытанні дня.',
  }, 'grodno-rorate-dec17-24');

  const fast = 'Дзень посту і ўстрымання ад мясных страў. Устрыманне абавязвае з 14 гадоў, пост — паўналетніх да пачатку шасцідзясятага года жыцця (кан. 1251–1252 ККП).';
  const fastDays = { type: 'any', selectors: [primary('ash'), relative('eastersunday', -2)] };
  add('ash-and-good-friday-fast', aus, fastDays,
    'liturgical-rule', fast, 'ККП, кан. 1251–1252. Ordo V2.1, ash-wednesday-fast і good-friday-fast.');
  remove([63, 66, 1280, 1305], 'common-fast-and-divine-mercy-novena');
  replace(1233, { selector: fastDays, text: get(1233).text.replace(/^.*?(?=Пры такім посным абмежаванні)/u, '') },
    'local-fast-detail');
  replace(1232, {
    selector: period('lent', 6),
    text: 'У пятніцы Вялікага посту захоўваецца ўстрыманне ад мясных страў з 14 гадоў, калі на гэты дзень не прыпадае ўрачыстасць і няма сапраўднай дыспенсацыі (кан. 1251–1252 ККП).',
  }, 'friday-abstinence-conditions');
  add('divine-mercy-novena', be, relative('eastersunday', -2, 6), 'devotion',
    'Навэнна да Божай Міласэрнасці.', 'Ordo V2.1, divine-mercy-novena.');
  remove([1278, 1279, 1336, 1448], 'divine-mercy-novena-duplicate');
  add('pentecost-novena', be, relative('pentecost', -9, -1), 'devotion',
    'Навэнна перад урачыстасцю Спаслання Духа Святога.', 'Ordo V2.1, pentecost-novena. Пінск 2026, 15–23 мая.');
  remove([1011, 1012, 1082, 1451], 'pentecost-novena-duplicate');
  const pentecostFirst = get(749);
  replace(749, { text: pentecostFirst.text.replace(/ І дзень навэнны да Духа Святога\.$/u, '') }, 'pentecost-local-detail');
  add('christmas-novena', own('vitebsk'), dates(12, 16, 24), 'devotion',
    'Навэнна да Дзіцяткі Езуса.', 'Віцебск, Ordo V2.1, 16–24 снежня.');
  remove([304, 667, 671, 672, 676, 679, 681, 682, 928], 'christmas-novena-duplicate-or-misdated');

  // Keep the obligation and local details in the existing month cards.
  replace(708, {
    text: 'Маёвыя, чэрвеньскія і кастрычніцкія набажэнствы трэба штодзённа адпраўляць ва ўсіх касцёлах і капліцах Пінскай дыяцэзіі. У кастрычніку варта заахвочваць і да ружанцовай малітвы ў сем’ях (Парафіяльная Агенда).',
  }, 'pinsk-local-devotions');
  replace(709, {
    text: 'Маёвыя, чэрвеньскія і ружанцовыя набажэнствы трэба штодзённа адпраўляць ва ўсіх касцёлах і публічных капліцах Гродзенскай дыяцэзіі падчас адарацыі Найсвяцейшага Сакрамэнту.',
  }, 'grodno-local-devotions');
  const months = (month) => ({ type: 'months', months: [month] });
  const otherDioceses = { level: 'diocese', dioceseIds: ['minsk-mohilev', 'vitebsk'] };
  for (const [month, text] of [[5, 'Маёвыя набажэнствы.'], [6, 'Чэрвеньскія набажэнствы да Найсвяцейшага Сэрца Езуса.'],
    [10, 'Ружанцовыя набажэнствы.']]) {
    add(`devotions-month-${month}`, otherDioceses, months(month), 'devotion', text, 'Ordo V2.1, майскія, чэрвеньскія і кастрычніцкія набажэнствы.');
  }
  remove([141, 147, 238, 335, 445, 453, 462, 486, 519, 576, 577, 601, 974, 975, 993, 1002, 1003,
    1009, 1014, 1015, 1065, 1129, 1132, 1133, 1141], 'monthly-devotions-duplicate');
  replace(520, { text: 'Міжнародны дзень абароны дзяцей.' }, 'day-heading-and-monthly-devotions');
  replace(551, { text: 'Набажэнства і літанія да святых апосталаў Пятра і Паўла (Парафіяльная Агенда).' },
    'monthly-devotions-local-detail');
  add('unity-week', be, dates(1, 18, 25), 'devotion', 'Тыдзень малітваў за адзінства хрысціянаў.',
    'Ordo V2.1, unity-week. Пінск 2026, 18–25 студзеня.');
  remove([131, 885], 'unity-week-duplicate');
  replace(893, { selector: fixed(1, 25) }, 'unity-week-calendar-date');

  replace(608, {
    selector: { type: 'day-of-month', day: 13 },
    text: '13-ы дзень месяца — фацімскі дзень (Парафіяльная Агенда).',
  }, 'pinsk-fatima-monthly');
  remove([609, 610, 611, 612, 613, 614, 615, 616, 617, 618], 'pinsk-fatima-duplicate');
  replace(607, { text: 'Пачатак навэнны да св. Яна Паўла II.' }, 'pinsk-fatima-local-detail');
  replace(205, { text: 'Благаслаўленне крэйды, кадзіла і вады.' }, 'epiphany-blessing-heading');
  const blaise = { type: 'celebration', celebrationId: 'sv-blazej' };
  replace(451, {
    selector: blaise,
    text: 'Можна благаславіць свечкі ў гонар св. Блажэя і прамовіць адмысловую малітву.',
  }, 'saint-blaise-actual-celebration');
  replace(956, { selector: blaise, text: 'Парадак благаслаўлення свечак і вернікаў — у Парафіяльнай Агендзе.' },
    'pinsk-saint-blaise-detail');
  remove([953, 955], 'saint-blaise-duplicate');
  replace(1275, {
    text: 'Благаслаўленне вянкоў і зёлак на заканчэнне традыцыйных набажэнстваў пасля ўрачыстасці Найсвяцейшага Цела і Крыві Хрыста.',
  }, 'corpus-christi-devotion');
  remove([1276], 'corpus-christi-blessing-duplicate');
  replace(712, {
    selector: relative('corpuschristi', 7),
    text: 'На заканчэнне набажэнстваў можна таксама ўдзяліць благаслаўленне дзецям.',
  }, 'grodno-corpus-christi-detail');

  // Keep the liturgical instruction but drop the service heading, or the
  // reference to an announcement on a different day.
  replace(1345, { text: get(1345).text.replace(/ Аб’явы на Вялікую суботу\.$/u, '') }, 'service-phrase');
  const youth = get(126);
  const youthDate = youth.observed?.[0]?.dates?.[0];
  if (youthDate) replace(126, { selector: exact(youthDate), classification: 'YEAR_INSTANCE_ONLY' }, 'year-only-world-youth-day');
  replace(56, { text: 'Набажэнствы на ўшанаванне Мукі Пана: Нешпары, «Песні жальбы», Крыжовы шлях (у тым ліку з удзелам дзяцей і моладзі) і набажэнства «Сем слоў Хрыста на крыжы». Разважанні для Крыжовага шляху ёсць таксама ў Дадатку да Парафіяльнай Агенды.' }, 'book-pages');
  replace(1466, { text: 'У дні малітваў аб ураджаі: умольная працэсія ў Крыжовыя дні і ў дзень св. Марка, працэсія ў дні св. Урбана або св. Ізыдора, святая Імша ў дні малітваў аб ураджаі (Парафіяльная Агенда).' }, 'book-pages');

  const periodIds = new Map(input.filter((note) => note.basis === 'period-volumes')
    .map((note) => [note.provenance.rule, note.id]));
  for (const id of periodIds.values()) {
    notes.delete(id);
    changes.set(id, 'temporal-book-volume');
  }
  if (periodIds.has('ordinary-weeks-8-17')) {
    periodIds.set('ordinary-weeks-8-9', periodIds.get('ordinary-weeks-8-17'));
  }
  for (const note of periodVolumeNotes()) {
    const id = periodIds.get(note.provenance.rule) || `ordo-03-books-${note.provenance.rule}`;
    notes.set(id, { ...note, id });
  }
  remove([1120, 1121], 'superseded-temporal-book-heading');
  for (const [celebrationId, page] of Object.entries({ christthehighpriest: 93, trinity: 94, corpuschristi: 95, heartofjesus: 97 })) {
    add(`supplement-${celebrationId}`, own('pinsk'), primary(celebrationId), 'books', 'Дадатак 2017',
      { file: 'Пінск 2026', page }, { title: 'Дадатак 2017', books: {} });
  }
  for (const note of notes.values()) {
    const text = withoutBookPages(note.text);
    const variants = note.variants?.map((variant) => ({ ...variant, text: withoutBookPages(variant.text) }));
    if (text !== note.text || variants?.some((variant, index) => variant.text !== note.variants[index].text)) {
      notes.set(note.id, { ...note, text, ...(variants ? { variants } : {}) });
      if (!changes.has(note.id)) changes.set(note.id, 'book-pages');
    }
  }

  // The public payload omits `observed`. Materialize the dates allowed by
  // the old display-year guard before projection so the same note cannot
  // become a permanent instruction in either client.
  const limited = new Map();
  for (const note of notes.values()) {
    if (note.selector.type === 'exact-date'
      || (note.classification !== 'YEAR_INSTANCE_ONLY' && !note.yearMarkers?.length)) continue;
    const observed = (note.observed || []).flatMap((source) => source.dates || []);
    const years = new Set(observed.map((date) => Number(date.slice(0, 4))));
    if (years.size) limited.set(note.id, { note, years, observed, dates: new Set() });
  }
  const years = new Set([...limited.values()].flatMap((entry) => [...entry.years]));
  for (const year of years) {
    const yearNotes = [...limited.values()].filter((entry) => entry.years.has(year)).map(({ note }) => note);
    for (const diocese of dioceses) {
      for (const day of generateLiturgicalYear(year, { diocese, notes: yearNotes })) {
        for (const note of day.ordoNotes) limited.get(note.id)?.dates.add(day.date);
      }
    }
  }
  for (const { note, dates: matches, observed } of limited.values()) {
    const dates = [...new Set(matches.size ? matches : observed)].sort().map(exact);
    const guard = dates.length === 1 ? dates[0] : { type: 'any', selectors: dates };
    notes.set(note.id, { ...note, selector: all(note.selector, guard) });
  }

  // Consolidate identical display text only where the rest of the payload
  // agrees. Keep period cards and dated cards in their existing sections.
  const equivalent = new Map();
  for (const note of notes.values()) {
    if (note.books || note.variants || note.yearMarkers?.length || note.classification === 'YEAR_INSTANCE_ONLY') continue;
    const key = JSON.stringify([note.category, note.text, note.tags, note.effect, note.classification,
      note.displayOnly, ['period', 'period-phase', 'months'].includes(note.selector.type) ? note.selector : null]);
    if (!equivalent.has(key)) equivalent.set(key, []);
    equivalent.get(key).push(note);
  }
  for (const candidates of equivalent.values()) {
    for (const { note, members } of groupNoteApplicability(candidates)) {
      if (members.length < 2) continue;
      notes.set(note.id, { ...note, observed: members.flatMap((member) => member.observed || []) });
      for (const member of members.slice(1)) {
        notes.delete(member.id);
        changes.set(member.id, `merged:${note.id}`);
      }
    }
  }
  return { notes: [...notes.values()], changes };
}
