// G1 · C3.1 synthetic V1 coverage corpus. Every value is invented for tests;
// nothing is copied from Firestore. Rows marked CANARY must never reach public bytes.
import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { COLLECTIONS, FIXTURE_PROFILE } from '../release-builder/format.mjs';

export const COVERAGE_CANARY = 'g1-coverage-protected-canary';
export const COVERAGE_PROTECTED_IDS = Object.freeze([
  'cat-protected', 'cat-protected-child', 'cat-collision', 'cat-closed-tag',
  'p-canonical-protected', 'p-legacy-priest', 'p-in-protected-child', 'p-closed-tag', 'p-draft', 'p-priest-only',
  'p-unpublished', 'p-in-collision',
]);
const READ_TIME = '2026-12-10T00:00:00.000Z';
const C = COVERAGE_CANARY;
const p = (text) => `<p>${text}</p>`;
const ANT_N = p('Сінтэтычны антыфон Адвэнту, версія N.');
const ANT_N1 = p('Сінтэтычны антыфон Адвэнту, версія N+1.');
const longGospel = p('Сінтэтычнае Евангелле для праверкі табліцы радкоў Codec 1, даўжэй за трыццаць два знакі.');
const sections = (prefix) => [
  { kind: 'reading', cycle: 'A', bible: `${prefix} 1:1`, text: p('Чытанне A'), alternatives: [{ text: p('Кароткая форма A') }] },
  { kind: 'reading', cycle: 'B', bible: `${prefix} 1:2`, text: p('Чытанне B') },
  { kind: 'reading', cycle: 'C', bible: `${prefix} 1:3`, text: p('Чытанне C') },
  { kind: 'psalm', chorus: p('Прыпеў'), verses: [p('Верш 1'), { text: p('Верш 2') }] },
  { kind: 'gospel', bible: `${prefix} 2:1`, text: longGospel },
];

// The 35 IDs both apps read: `<period>-d<1–7>` (Web useCompletorium.js getCompletoriumId,
// Flutter liturgical_office.dart completoriumId). Every text names its own record.
const COMPLINE_PERIODS = ['advent', 'christmas', 'easter', 'lent', 'ordinary'];
const COMPLINE_DAYS = [1, 2, 3, 4, 5, 6, 7];
const COMPLINE_FIELDS = { compHymn: 'Гімн', compAnt1: 'Антыфон 1', compPs1: 'Псальм 1', compAnt2: 'Антыфон 2', compPs2: 'Псальм 2',
  compR: 'Чытанне', compResp: 'Рэспансорый', compAntS: 'Антыфон да песні Сімяона', compPr: 'Малітва', compAntM: 'Антыфон да Марыі' };
const completoriums = () => Object.fromEntries(COMPLINE_PERIODS.flatMap((period) => COMPLINE_DAYS.map((day) =>
  [`completoriums/${period}-d${day}`, { _periodType: period, _dayOfWeek: day, ...Object.fromEntries(Object.entries(COMPLINE_FIELDS)
    .map(([field, label]) => [field, p(`Камплета ${period}-d${day}: ${label}`)])) }])));

// Coverage map: feature → record paths (checked by the test).
export const COVERAGE = Object.freeze({
  'temporal/numeric-period': ['days/advent-w2-d4', 'readings/r-advent-w2-d4'],
  'temporal/string-period': ['days/advent-w2-d5-legacy'],
  'temporal/week0-ash-days': ['days/lent-w0-d4', 'readings/r-lent-w0-d4'],
  'temporal/holyweek': ['days/holyweek-w1-d1', 'readings/r-palm-sunday'],
  'compline/period-and-weekday': COMPLINE_PERIODS.flatMap((period) => COMPLINE_DAYS.map((day) => `completoriums/${period}-d${day}`)),
  'compline/holyweek-uses-lent': COMPLINE_DAYS.map((day) => `completoriums/lent-d${day}`),
  'vespers/first-and-second': ['days/ordinary-w33-d1', 'days/08-12-immaculate', 'liturgicalCelebrations/immaculate-conception'],
  'sanctoral/fixed-date': ['days/08-12-immaculate', 'readings/r-08-12'],
  'sanctoral/date-spelling-D.M': ['days/8-12-legacy'],
  'sanctoral/diocesan-place': ['days/03-12-xavier-pinsk', 'liturgicalProperTexts/proper-03-12-pinsk'],
  'seasonal-date/period-and-date': ['days/17-12-advent'],
  'dynamic/_feast-prefixed': ['days/feast-holyfamily', 'readings/r-holyfamily'],
  'dynamic/_feast-bare': ['days/christking', 'readings/r-christking'],
  'proper/sparse': ['liturgicalProperTexts/proper-08-12', 'liturgicalProperTexts/proper-19-03'],
  'commons/templates-and-rules': ['liturgicalTemplates/common-virgins', 'liturgicalTemplates/common-pastors',
    'liturgicalTemplates/sunday-week-1', 'liturgicalTemplates/complementary-psalmody'],
  'office-for-dead': ['days/office-for-dead'],
  'readings/cycles-ABC': ['readings/r-ordinary-w33-d1', 'readings/r-holyfamily'],
  'readings/weekday-years-I-II': ['readings/r-ordinary-w33-d3-y1', 'readings/r-ordinary-w33-d3-y2'],
  'readings/alternatives-and-sets': ['readings/r-08-12', 'readings/r-08-12-vigil'],
  'readings/_dayId-and-_dayIds': ['readings/r-08-12', 'readings/r-03-12'],
  'readings/passion': ['readings/r-palm-sunday'],
  'calendar/four-dioceses': ['liturgicalDioceseOverrides/minsk-mohilev-xavier', 'liturgicalDioceseOverrides/pinsk-xavier',
    'liturgicalDioceseOverrides/grodno-dedication', 'liturgicalDioceseOverrides/vitebsk-suppress-xavier'],
  'calendar/transfers': ['liturgicalYearOverrides/y2027-joseph-move', 'liturgicalCelebrations/joseph'],
  'calendar/year-exceptions': ['liturgicalYearOverrides/y2026-pinsk-rank', 'liturgicalYearOverrides/y2027-grodno-suppress'],
  'calendar/movable-and-named': ['liturgicalCelebrations/christ-king', 'liturgicalCelebrations/holy-family'],
  'ordo-notes/scopes-and-selectors': ['liturgicalOrdoNotes/note-universal', 'liturgicalOrdoNotes/note-pinsk',
    'liturgicalOrdoNotes/note-variants', 'liturgicalOrdoNotes/note-not'],
  'prayers/categories-inheritance': ['prayerCategories/cat-root', 'prayerCategories/cat-child', 'prayers/p-child'],
  'prayers/tag-refs-and-comments': ['prayers/p-public', 'prayerCategories/cat-root'],
  'prayers/verse-markdown': ['prayers/p-songs'],
  'deletion/N+1': ['readings/r-delete-me'],
  'edit/N+1': ['days/advent-w2-d4'],
});

function rows(seq) {
  const edited = seq === 2;
  const deleted = seq === 2;
  const office = (extra) => ({ laudesHymn: p('Гімн Ютрані'), ...extra });
  const all = {
    // days — temporal
    'days/advent-w2-d4': { _kind: 'period', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 4, _psalmWeek: 2,
      ...office({ laudesAnt1: edited ? ANT_N1 : ANT_N, vesperHymn: p('Гімн Нешпараў Адвэнту') }) },
    'days/advent-w2-d5-legacy': { _kind: 'period', _periodType: 'advent', _periodWeekNumber: '2', _dayOfWeek: '5',
      ...office({ laudesAnt1: p('Старая форма тыдня радком') }) },
    'days/lent-w0-d4': { _kind: 'period', _periodType: 'lent', _periodWeekNumber: 0, _dayOfWeek: 4, ...office() },
    'days/holyweek-w1-d1': { _kind: 'period', _periodType: 'holyweek', _periodWeekNumber: 1, _dayOfWeek: 1,
      ...office({ vesper1Hymn: p('І Нешпары Пальмовай нядзелі') }) },
    'days/ordinary-w33-d1': { _kind: 'period', _periodType: 'ordinary', _periodWeekNumber: 33, _dayOfWeek: 1,
      vesper1Hymn: p('Гімн І Нешпараў'), vesper1Ant1: p('І Нешпары, антыфон'), vesperHymn: p('Гімн ІІ Нешпараў'),
      vesperAnt1: p('ІІ Нешпары, антыфон'), _fieldRules: { officeOfReadingsHymn: { source: 'sunday-week-1' } } },
    'days/17-12-advent': { _kind: 'fixed', _date: '17.12', _periodType: 'advent', ...office({ vesperAntMag: p('O Sapientia') }) },
    // days — sanctoral / dynamic
    'days/08-12-immaculate': { _kind: 'fixed', _date: '08.12', _feastName: 'Беззаганнае Зачацце', _rank: 'solemnitas',
      _templates: ['common-virgins'], _defaultTemplate: 'common-virgins', vesper1Hymn: p('І Нешпары ўрачыстасці'),
      vesperHymn: p('ІІ Нешпары ўрачыстасці'), _fieldRules: { laudesPr: { source: 'complementary' } } },
    'days/8-12-legacy': { _kind: 'fixed', _date: '8.12', laudesAnt1: p('Старое напісанне даты') },
    'days/03-12-xavier-pinsk': { _kind: 'fixed', _date: '03.12', _place: 'pinsk', _templates: ['common-pastors'],
      _defaultTemplate: 'common-pastors', laudesAnt1: p('Святы Францішак Ксаверы') },
    'days/feast-holyfamily': { _kind: 'dynamic', _feast: 'feast-holyfamily', ...office({ vesper1Hymn: p('Святая Сям’я') }) },
    'days/christking': { _kind: 'dynamic', _feast: 'christking', ...office() },
    'days/office-for-dead': { laudesAnt1: p('Афіцый за памерлых') },
    // proper texts (sparse)
    'liturgicalProperTexts/proper-08-12': { _schema: 2, _date: '08.12', _celebrationId: 'immaculate-conception',
      _templates: ['common-virgins'], _defaultTemplate: 'common-virgins', vesper1Ant1: p('Уласны антыфон І Нешпараў') },
    'liturgicalProperTexts/proper-03-12-pinsk': { _schema: 2, _date: '03.12', _celebrationId: 'francis-xavier',
      _place: 'pinsk', laudesAnt1: p('Уласны антыфон Пінска') },
    'liturgicalProperTexts/proper-19-03': { _schema: 2, _date: '19.03', _celebrationId: 'joseph', vesperAntMag: p('Юзаф') },
    // templates / commons
    'liturgicalTemplates/common-virgins': { _kind: 'common', title: 'Агульныя тэксты пра Панну Марыю', _schema: 2,
      laudesHymn: p('Гімн Панны Марыі'), _mainSection: { laudesPr: p('Малітва') },
      _seasonalVariants: { advent: { laudesAnt1: { rule: { source: 'current-day' } } }, easter: { vesperAnt1: p('Алілуя') } } },
    'liturgicalTemplates/common-pastors': { _kind: 'common', title: 'Агульныя тэксты пра пастыраў', laudesHymn: p('Пастыры') },
    'liturgicalTemplates/sunday-week-1': { _kind: 'psalter', title: 'Нядзеля І тыдня', officeOfReadingsHymn: p('Гімн') },
    'liturgicalTemplates/complementary-psalmody': { _kind: 'psalter', title: 'Дадатковая псалмодыя', laudesPr: p('Псалмы') },
    'invitatoriums/invitatorium-ps95': { invitatoriumAnt: p('Прыйдзіце'), invitatoriumPs1: p('Пс 95') },
    'invitatoriums/invitatorium-ps100': { invitatoriumPs1: p('Пс 100'), invitatoriumPs2: p('Пс 67') },
    ...completoriums(),
    // readings
    'readings/r-advent-w2-d4': { _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 4, title: 'Чацвер ІІ тыдня Адвэнту',
      massReadings: { schema: 1, flatSet: 'day', sets: [{ id: 'day', label: 'Дзень', sections: sections('Іс') }] } },
    'readings/r-lent-w0-d4': { _periodType: 'lent', _periodWeekNumber: null, _dayOfWeek: 4, title: 'Чацвер пасля Папялца',
      massReadings: { schema: 1, sets: [{ id: 'day', label: 'Дзень', sections: sections('Дрг') }] } },
    'readings/r-palm-sunday': { _periodType: 'holyweek', _periodWeekNumber: 1, _dayOfWeek: 1, title: 'Пальмовая нядзеля',
      massReadings: { schema: 1, sets: [
        { id: 'procession', label: 'Працэсія', context: 'procession', sections: sections('Мц') },
        { id: 'mass', label: 'Імша', context: 'mass', sections: [{ kind: 'gospel', cycle: 'A', bible: 'Мц 26', passion: { blocks: [
          { type: 'rubric', text: p('Рубрыка') },
          { type: 'paragraph', runs: [{ role: 'narrator', text: p('Апавядальнік') }, { role: 'christ', text: p('Хрыстус') },
            { role: 'crowd', text: p('Натоўп') }] },
        ] } }] },
      ] } },
    'readings/r-ordinary-w33-d1': { _periodType: 'ordinary', _periodWeekNumber: 33, _dayOfWeek: 1,
      massReadings: { schema: 1, sets: [{ id: 'day', label: 'Нядзеля', sections: sections('Дан') }] } },
    'readings/r-ordinary-w33-d3-y1': { _periodType: 'ordinary', _periodWeekNumber: 33, _dayOfWeek: 3, year: 'I',
      reading1: { kind: 'reading', bible: '2 Мак 6', text: p('Год I') }, gospel: { kind: 'gospel', bible: 'Лк 19', text: p('Евангелле') } },
    'readings/r-ordinary-w33-d3-y2': { _periodType: 'ordinary', _periodWeekNumber: 33, _dayOfWeek: 3, year: 'II',
      reading1: { kind: 'reading', bible: 'Ап 4', text: p('Год II') }, gospel: { kind: 'gospel', bible: 'Лк 19', text: p('Евангелле') } },
    'readings/r-08-12': { _date: '08.12', _dayId: '08-12-immaculate', _dayIds: ['08-12-immaculate', '8-12-legacy'],
      title: 'Беззаганнае Зачацце', massReadings: { schema: 1, flatSet: 'day', sets: [
        { id: 'vigil', label: 'Вігілія', context: 'vigil', sections: sections('Быц') },
        { id: 'day', label: 'Дзень', context: 'day', default: true, sections: sections('Лк') }] } },
    'readings/r-08-12-vigil': { _date: '08.12', _variant: 'vigil', _massReadingsRef: { doc: 'r-08-12', set: 'vigil', cycle: 'A' } },
    'readings/r-03-12': { _date: '03.12', _dayId: '03-12-xavier-pinsk', _place: 'pinsk', title: 'Св. Францішак Ксаверы',
      gospel: { kind: 'gospel', bible: 'Мк 16', text: p('Ідзіце па ўсім свеце') } },
    'readings/r-holyfamily': { _feast: 'feast-holyfamily', title: 'Святая Сям’я',
      massReadings: { schema: 1, sets: [{ id: 'day', label: 'Дзень', sections: sections('Сір') }] } },
    'readings/r-christking': { _feast: 'christking', title: 'Хрыстус Кароль',
      gospel: { kind: 'gospel', cycle: 'B', bible: 'Ян 18', text: p('Маё Валадарства') } },
    ...(!deleted && { 'readings/r-delete-me': { _date: '05.12', title: 'Выдаляецца ў N+1',
      gospel: { kind: 'gospel', bible: 'Мц 9', text: p('Сінтэтычнае чытанне для выдалення') } } }),
    // calendar
    'liturgicalCalendarMeta/current': { revision: 3, schemaVersion: 1, notesRevision: 2, properTextsRevision: 1,
      templatesRevision: 1 },
    'liturgicalCelebrations/immaculate-conception': { scope: 'universal', title: 'Беззаганнае Зачацце', rank: 'solemnitas',
      firstVespers: true, dateRule: { type: 'fixed', day: 8, month: 12 }, templates: ['common-virgins'],
      defaultTemplate: 'common-virgins', daysRef: { source: 'fixed', _date: '08.12', dayIds: ['8-12-legacy', '08-12-immaculate'] } },
    'liturgicalCelebrations/francis-xavier': { scope: 'universal', title: 'Св. Францішак Ксаверы', rank: 'memoria',
      dateRule: { type: 'fixed', day: 3, month: 12 }, daysRef: { source: 'fixed', _date: '03.12', dayIds: ['03-12-xavier-pinsk'] } },
    'liturgicalCelebrations/joseph': { scope: 'universal', title: 'Св. Юзаф', rank: 'solemnitas', firstVespers: true,
      dateRule: { type: 'fixed', day: 19, month: 3 }, daysRef: { source: 'fixed', _date: '19.03' } },
    'liturgicalCelebrations/holy-family': { scope: 'universal', title: 'Святая Сям’я', rank: 'festum', temporal: true,
      dateRule: { type: 'named', rule: 'holyFamily' }, feastCode: 'holyfamily',
      daysRef: { source: 'dynamic', _feast: 'feast-holyfamily', dayIds: ['feast-holyfamily'] } },
    'liturgicalCelebrations/christ-king': { scope: 'universal', title: 'Хрыстус Кароль', rank: 'solemnitas', firstVespers: true,
      dateRule: { type: 'movable', anchor: 'firstAdventSunday', offsetDays: -7 }, daysRef: { source: 'dynamic', _feast: 'christking' } },
    'liturgicalCelebrations/belarus-patron': { scope: 'belarus', title: 'Сінтэтычны патрон', rank: 'festum',
      dateRule: { type: 'last-weekday-of-month', month: 9, isoWeekday: 7 }, daysRef: { source: 'none' } },
    'liturgicalDioceseOverrides/minsk-mohilev-xavier': { dioceseId: 'minsk-mohilev', celebrationId: 'francis-xavier',
      action: 'modify', rank: 'memoria' },
    'liturgicalDioceseOverrides/pinsk-xavier': { dioceseId: 'pinsk', celebrationId: 'francis-xavier', action: 'modify',
      rank: 'solemnitas', firstVespers: true },
    'liturgicalDioceseOverrides/grodno-dedication': { dioceseId: 'grodno', celebrationId: 'grodno-dedication', action: 'add',
      title: 'Пасвячэнне катэдры', rank: 'solemnitas', dateRule: { type: 'fixed', day: 4, month: 12 },
      fallbackDaysRefs: [{ source: 'template', template: 'common-pastors' }] },
    'liturgicalDioceseOverrides/vitebsk-suppress-xavier': { dioceseId: 'vitebsk', celebrationId: 'francis-xavier', action: 'suppress' },
    'liturgicalYearOverrides/y2027-joseph-move': { year: 2027, scope: 'universal', targetCelebrationId: 'joseph', action: 'move',
      source: 'auto-transfer', status: 'confirmed', originalDate: '2027-03-19', computedDate: '2027-03-20',
      effectiveDate: '2027-03-20', transferRule: 'sunday-of-lent' },
    'liturgicalYearOverrides/y2026-pinsk-rank': { year: 2026, scope: 'diocese', dioceseId: 'pinsk', targetCelebrationId: 'francis-xavier',
      action: 'changeRank', rank: 'festum', source: 'manual', status: 'confirmed', enabled: true },
    'liturgicalYearOverrides/y2027-grodno-suppress': { year: 2027, scope: 'diocese', dioceseId: 'grodno',
      targetCelebrationId: 'francis-xavier', action: 'suppress', source: 'manual', status: 'confirmed' },
    'liturgicalOrdoNotes/note-universal': { title: 'Урачыстасць', text: 'Сінтэтычная *нататка*.', scope: { level: 'universal' },
      selector: { type: 'celebration', celebrationId: 'immaculate-conception', role: 'celebrated' } },
    'liturgicalOrdoNotes/note-pinsk': { text: 'Пінская нататка.', scope: { level: 'diocese', dioceseId: 'pinsk' },
      selector: { type: 'period-phase', period: 'advent', phase: 'dec17-24' } },
    'liturgicalOrdoNotes/note-variants': { text: 'Агульная нататка.', scope: { level: 'belarus' },
      selector: { type: 'any', selectors: [{ type: 'fixed-date', month: 12, day: 4 }, { type: 'months', months: [12, 11] }] },
      variants: [{ diocese: 'grodno', text: 'Гродна.' }, { diocese: 'vitebsk', text: 'Віцебск.' }] },
    'liturgicalOrdoNotes/note-not': { text: 'Не ў нядзелю.', scope: { level: 'diocese', dioceseIds: ['vitebsk', 'minsk-mohilev'] },
      selector: { type: 'not', selector: { type: 'period-day', period: 'ordinary', week: 33, dayOfWeek: 1 } } },
    // prayers / categories
    'prayerCategories/cat-root': { name: 'Публічная катэгорыя', order: 1, prayerIds: ['p-public'],
      comment: { title: 'Каментар', content: 'Публічны *каментар* катэгорыі.' } },
    'prayerCategories/cat-child': { name: 'Падкатэгорыя', parentId: 'cat-root', order: 2 },
    'prayerCategories/cat-protected': { name: C, tags: ['closed-tag'] },
    'prayerCategories/cat-protected-child': { name: C, parentId: 'cat-protected' },
    'prayerCategories/cat-collision': { name: C },
    'prayerCategories/cat-closed-tag': { name: C, tags: ['closed-tag'], priestOnly: true },
    'prayers/p-public': { title: 'Публічная малітва', titleVersions: { be: 'Малітва', la: 'Oratio' },
      text: '**Сінтэтычная** малітва', textVersions: { be: 'Сінтэтычная *малітва*' }, textFormat: 'mybrev-markdown',
      textFormatVersion: 1, categoryId: 'cat-root', tags: ['Дзень'],
      prayerTagRefs: [{ id: 'day-tag', name: 'Дзень', visibleInFilters: true, aliases: ['Штодзень'] }],
      createdAt: { __firestoreType: 'timestamp', seconds: 1_800_000_000, nanoseconds: 999_999_999 } },
    'prayers/p-child': { title: 'Малітва падкатэгорыі', text: 'Тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1,
      categoryIds: ['cat-child'], order: 2 },
    'prayers/p-songs': { title: 'Спеў', text: 'Радок першы\nРадок другі', textFormat: 'mybrev-markdown', textFormatVersion: 1,
      categoryId: 'cat-root', tags: ['Спевы'] },
    'prayers/p-canonical-protected': { title: C, text: C },
    'prayers/p-legacy-priest': { title: C, text: C },
    'prayers/p-in-protected-child': { title: C, text: C, categoryId: 'cat-protected-child' },
    'prayers/p-closed-tag': { title: C, text: C, tags: ['closed-tag'] },
    'prayers/p-draft': { title: C, text: C, status: 'draft' },
    'prayers/p-priest-only': { title: C, text: C, priestOnly: true },
    'prayers/p-unpublished': { title: C, text: C, published: false },
    'prayers/p-in-collision': { title: C, text: C, categoryId: 'cat-collision' },
  };
  return all;
}

export function coverageInput(releaseSeq = 1, parent = null, restoresReleaseSeq) {
  const source = rows(releaseSeq);
  const inventory = Object.fromEntries(COLLECTIONS.map((name) => [name, 0]));
  const documents = Object.fromEntries(Object.entries(source).map(([path, data]) => {
    const [collection, id] = path.split('/');
    inventory[collection]++;
    const revision = releaseSeq === 2 && path === 'days/advent-w2-d4' ? 2 : 1;
    return [path, { revision, data: { id, ...data } }];
  }));
  const exclusions = Object.fromEntries(PRAYER_EXPORT_GUARDS.map((name) => [name, []]));
  exclusions.protectedCategories.push({ id: 'cat-protected', tags: ['closed-tag'] }, { id: 'cat-collision' });
  exclusions.priestProtectedCategories.push({ id: 'cat-closed-tag', tags: ['closed-tag'] });
  exclusions.protectedPrayers.push({ id: 'p-canonical-protected' });
  exclusions.priestProtectedPrayers.push({ id: 'p-legacy-priest' });
  const revision = releaseSeq === 2 ? 2 : 1;
  return {
    documents,
    snapshot: {
      profile: FIXTURE_PROFILE, schemaVersion: 1, provenance: 'c3-synthetic', readTime: READ_TIME, revision,
      inventory, guards: { version: 'v1-fixture-guards', accessRevision: 1, tagRevision: 1, exclusions },
    },
    release: {
      releaseSeq, parent, publishedAt: new Date(Date.parse(READ_TIME) + releaseSeq * 1000).toISOString(),
      catalogTagRevision: 1, ...(restoresReleaseSeq !== undefined && { restoresReleaseSeq }),
    },
  };
}
