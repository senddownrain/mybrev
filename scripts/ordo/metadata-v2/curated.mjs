/**
 * Hand-written Belarusian editions of the main recurring rules. Drafts for
 * liturgical approval: every entry must be supported by an extracted source
 * text (`match`), otherwise the build reports it and publishes nothing.
 * `dioceses` limits an entry; `level: 'universal'` is used only for norms of
 * universal law or of the Enchiridion Indulgentiarum.
 */
const first = (isoWeekday) => ({ type: 'nth-weekday-of-month', isoWeekday, nth: 1 });
const months = (list) => ({ type: 'months', months: list });
const rel = (celebrationId, offsetDays, throughOffsetDays) => ({ type: 'relative', celebrationId, offsetDays, ...(throughOffsetDays === undefined ? {} : { throughOffsetDays }) });
const celebration = (celebrationId) => ({ type: 'celebration', celebrationId });
const period = (name, dayOfWeek) => ({ type: 'period', period: name, ...(dayOfWeek ? { dayOfWeek } : {}) });
const days = (month, from, to) => ({ type: 'any', selectors: Array.from({ length: to - from + 1 }, (_, i) => ({ type: 'fixed-date', month, day: from + i })) });

const e = (key, match, selector, category, character, text, rationale, extra = {}) => ({
  id: `om2-cur-${key}`, match, selector, category, character, text, rationale, ...extra,
});

export const CURATED = [
  e('first-thursday', /(?:першы|І|1) чацвер месяца/iu, first(4), 'devotion', 'custom', 'Першы чацвер месяца: дзень малітвы аб новых святарскіх і манаскіх пакліканнях.', 'Одна редакция вместо голой пометки и диоцезиальных вариантов.', { subcategory: 'first-thursday' }),
  e('first-friday', /(?:першая|І|1) пятніца месяца/iu, first(5), 'devotion', 'custom', 'Першая пятніца месяца: набажэнства да Найсвяцейшага Сэрца Езуса.', 'То же.', { subcategory: 'first-friday' }),
  e('first-saturday', /(?:першая|І|1) субота месяца/iu, first(6), 'devotion', 'custom', 'Першая субота месяца: набажэнства да Беззаганнага Сэрца Найсвяцейшай Панны Марыі.', 'Посвящение Непорочному Сердцу названо в витебском календаре.', { subcategory: 'first-saturday' }),
  e('may-devotions', /маёвы[хя] набажэнств|маёвыя, чэрвеньскія/iu, months([5]), 'devotion', 'custom', 'Маёвыя набажэнствы.', 'Обычай всего месяца.', { subcategory: 'monthly-devotion' }),
  e('june-devotions', /чэрвеньск\p{Ll}+ набажэнств/iu, months([6]), 'devotion', 'custom', 'Чэрвеньскія набажэнствы да Найсвяцейшага Сэрца Езуса.', 'Обычай всего месяца.', { subcategory: 'monthly-devotion' }),
  e('october-devotions', /ружанцов\p{Ll}+ набажэнств|кастрычніцкія набажэнств/iu, months([10]), 'devotion', 'custom', 'Ружанцовыя набажэнствы.', 'Обычай всего месяца.', { subcategory: 'monthly-devotion' }),
  e('pinsk-daily-devotions', /абавязкова трэба цэлебраваць штодзённа/iu, months([5, 6, 10]), 'liturgical-rule', 'obligation', 'Маёвыя, чэрвеньскія і кастрычніцкія набажэнствы трэба штодзённа адпраўляць ва ўсіх касцёлах і капліцах Пінскай дыяцэзіі.', 'Утверждённый диоцезиальный обычай; на другие диоцезии не распространяется.', { dioceses: ['pinsk'], subcategory: 'monthly-devotion' }),
  e('fatima-day', /фацімскі дзень|Фацімскае набажэнства/iu, { type: 'day-of-month', day: 13 }, 'devotion', 'custom', '13-ы дзень месяца — фацімскі дзень.', 'Пинский календарь печатает его 13-го числа каждого месяца.', { dioceses: ['pinsk'] }),
  e('ash-wednesday-fast', /Дзень сціслага посту|У Папяльцовую сераду для вернікаў прадпісана/iu, celebration('ash'), 'liturgical-rule', 'obligation', 'Дзень строгага посту і ўстрымання ад мясных страў. Пост абавязвае ад 18 гадоў да пачатку 60-га года жыцця, устрыманне — ад 14 гадоў (кан. 1251–1252 ККП).', 'Норма общего права Церкви.', { level: 'universal', subcategory: 'fast-abstinence' }),
  e('good-friday-fast', /Вялікая Пятніца Мукі Пана[^.]+днём пакуты|У Вялікую пятніцу абавязковы/iu, rel('eastersunday', -2), 'liturgical-rule', 'obligation', 'Дзень строгага посту і ўстрымання ад мясных страў (кан. 1251–1252 ККП).', 'Норма общего права Церкви.', { level: 'universal', subcategory: 'fast-abstinence' }),
  e('lent-friday-abstinence', /Устрыманне ад спажывання мяса/iu, period('lent', 6), 'liturgical-rule', 'obligation', 'Пятніца Вялікага посту: устрыманне ад мясных страў, калі на гэты дзень не прыпадае ўрачыстасць (кан. 1251 ККП).', 'Норма общего права Церкви; исключение для торжеств названо в тексте.', { level: 'universal', subcategory: 'fast-abstinence' }),
  e('unity-week', /за адзінства хрысціянаў/iu, days(1, 18, 25), 'special-prayer-day', 'custom', '18–25 студзеня — тыдзень малітваў за адзінства хрысціянаў.', 'Постоянные даты.', { subcategory: 'prayer-day' }),
  e('november-indulgence', /З 1 па 8 лістапада/iu, days(11, 1, 8), 'indulgence', 'permission', 'З 1 да 8 лістапада за пабожнае наведванне могілак і малітву за памерлых можна атрымаць поўны адпуст; яго можна ахвяраваць толькі за памерлых.', 'Enchiridion Indulgentiarum; текст по минскому календарю.', { level: 'universal', subcategory: 'indulgence' }),
  e('all-souls-indulgence', /пабожнае наведванне касцёла або капліцы і за прачытанне/iu, celebration('all-faithful-departed'), 'indulgence', 'permission', 'За пабожнае наведванне касцёла або капліцы з малітвамі «Ойча наш» і «Веру ў Бога» можна атрымаць поўны адпуст, які ахвяроўваецца толькі за памерлых.', 'Enchiridion Indulgentiarum.', { level: 'universal', subcategory: 'indulgence' }),
  e('pentecost-novena', /навэнн\p{Ll}+ (?:перад Урачыстасцю Спаслання|да Духа Святога)/iu, rel('pentecost', -9, -1), 'devotion', 'custom', 'Навэнна перад урачыстасцю Спаслання Духа Святога.', 'Девять дней перед Пятидесятницей, вычисляется каждый год.', { subcategory: 'novena' }),
  e('divine-mercy-novena', /навэнн\p{Ll}+ да Божай Міласэрнасці/iu, rel('eastersunday', -2, 6), 'devotion', 'custom', 'Навэнна да Божай Міласэрнасці.', 'От Великой пятницы до субботы Пасхальной октавы.', { subcategory: 'novena' }),
  e('candlemas', /благаслаўленне свечак \(грамніц\)|Благаслаўленне свечак і працэсія/iu, celebration('presentation-lord'), 'blessing', 'custom', 'Благаслаўленне свечак (грамніц) і працэсія.', 'Привязано к празднику, а не к дате.'),
  e('saint-blaise', /у гонар св\. Блажэя|ВА ЎСПАМІН СВ\. БЛАЖЭЯ/iu, celebration('sv-blazej'), 'blessing', 'permission', 'Можна благаславіць свечкі ў гонар св. Блажэя з адмысловай малітвай.', 'Привязано к памяти святого, а не ко дню недели.'),
  e('saint-agatha', /у гонар св\. Агаты/iu, celebration('sv-agata'), 'blessing', 'permission', 'Можна благаславіць хлеб і ваду ў гонар св. Агаты.', 'Привязано к памяти святого.'),
  e('epiphany-blessing', /крэйд/iu, celebration('epiphany-lord'), 'blessing', 'custom', 'Благаслаўленне крэйды, кадзіла і вады.', 'Привязано к торжеству.'),
  e('assumption-herbs', /благаслаўленне (?:кветак, зёлак|зёлак і кветак)/iu, celebration('assumption-blessed-virgin-mary'), 'blessing', 'custom', 'Благаслаўленне зёлак, кветак і ўраджаю.', 'Привязано к торжеству.'),
  e('corpus-christi-wreaths', /ВЯНКОЎ І ЗЁЛАК|Заканчэнне актавы Божага Цела/iu, rel('corpuschristi', 7), 'blessing', 'custom', 'Благаслаўленне вянкоў і зёлак на заканчэнне актавы Божага Цела.', 'Вычисляется от торжества Тела и Крови Христа.'),
  e('rorate', /«Раратнюю» Імшу/iu, { type: 'all', selectors: [period('advent'), { type: 'not', selector: period('advent', 1) }] }, 'mass', 'permission', 'У дні Адвэнту, апроч нядзель і ўрачыстасцей, можна цэлебраваць раратнюю Імшу пра Найсвяцейшую Панну Марыю.', 'Гродненская редакция; вопрос о 17–24 декабря вынесен в unresolved.', { dioceses: ['grodno'] }),
  e('way-of-the-cross', /Крыжовага шляху/iu, period('lent', 6), 'devotion', 'custom', 'Набажэнства Крыжовага шляху.', 'Пятницы Великого поста.'),
  e('lamentations', /Песні жальбы/iu, period('lent', 1), 'devotion', 'custom', 'Набажэнства «Песні жальбы».', 'Воскресенья Великого поста.'),
  e('quarterly-family', /квартальныя дні малітваў аб хрысціянскім жыцці/iu, { type: 'period-day', period: 'advent', week: 3 }, 'special-prayer-day', 'custom', 'Квартальныя дні малітваў аб хрысціянскім жыцці сем’яў.', 'Постоянное правило из вводной части пинского календаря.', { dioceses: ['pinsk'], subcategory: 'quarterly-days' }),
  e('quarterly-penance', /квартальныя дні малітваў аб духу пакуты/iu, rel('ash', 0, 4), 'special-prayer-day', 'custom', 'Квартальныя дні малітваў аб духу пакуты.', 'От Пепельной среды до I воскресенья поста.', { dioceses: ['pinsk'], subcategory: 'quarterly-days' }),
  e('quarterly-vocations', /квартальныя дні малітваў аб пакліканнях/iu, { type: 'period-day', period: 'easter', week: 4 }, 'special-prayer-day', 'custom', 'Квартальныя дні малітваў аб пакліканнях да служэння ў Касцёле.', 'IV неделя пасхального периода.', { dioceses: ['pinsk'], subcategory: 'quarterly-days' }),
  e('quarterly-youth', /квартальныя дні малітваў за дзяцей/iu, days(9, 15, 21), 'special-prayer-day', 'custom', 'Квартальныя дні малітваў за дзяцей, моладзь і выхаваўцаў.', '«Трэці тыдзень верасня» принят как 15–21 сентября — требует подтверждения.', { dioceses: ['pinsk'], subcategory: 'quarterly-days' }),
];
