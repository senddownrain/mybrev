#!/usr/bin/env node
/** Markdown views of `reports/ordo-metadata-v2/*.json` (never edit them by hand). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLiturgicalDate } from '../../../src/utils/ordo/index.js';

const OUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', 'reports', 'ordo-metadata-v2');
const read = (name) => JSON.parse(fs.readFileSync(path.join(OUT, name), 'utf8'));
const HEAD = '<!-- Сгенерировано scripts/ordo/metadata-v2/render.mjs — не редактировать вручную. -->\n\n';
const write = (name, lines) => fs.writeFileSync(path.join(OUT, name), `${HEAD}${lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()}\n`);
const cell = (value) => String(value ?? '—').replace(/\|/g, '/').replace(/\s+/g, ' ');
const table = (head, rows) => (rows.length ? [`| ${head.join(' | ')} |`, `|${head.map(() => '---').join('|')}|`, ...rows.map((r) => `| ${r.map(cell).join(' | ')} |`)] : ['_нет_']);

const DIOCESES = { 'minsk-mohilev': 'Минско-Могилёвская', vitebsk: 'Витебская', grodno: 'Гродненская', pinsk: 'Пинская' };
const PERIODS = { advent: 'Адвент', christmas: 'Рождественский период', lent: 'Великий пост', holyweek: 'Страстная неделя', easter: 'Пасхальный период', ordinary: 'Обычное время' };
const STATUS = {
  'needs-approval': 'Редакции главных правил — на утверждение',
  'ready-for-approval': 'Готовы к утверждению',
  'needs-review': 'Требуют проверки',
  'year-instance': 'Только конкретная дата года',
  conflict: 'Расходятся с утверждённым Ordo (не предлагаются)',
  'not-carried-over': 'Пинск 2026: не переносятся (не предлагаются)',
  merged: 'Объединены с редакцией (не предлагаются)',
};
const CHARACTER = { obligation: 'обязанность', prohibition: 'запрет', permission: 'разрешение', recommendation: 'рекомендация', custom: 'обычай', information: 'сведение', mixed: 'смешанное' };
const DOW = ['', 'воскресенье', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота'];
const ISO = ['', 'понедельник', 'вторник', 'среда', 'четверг', 'пятница', 'суббота', 'воскресенье'];

function describe(s) {
  switch (s.type) {
    case 'fixed-date': return `ежегодно ${String(s.day).padStart(2, '0')}.${String(s.month).padStart(2, '0')}`;
    case 'exact-date': return `только ${s.date}`;
    case 'celebration': return `в день празднования \`${s.celebrationId}\``;
    case 'relative': return `\`${s.celebrationId}\` ${s.offsetDays >= 0 ? '+' : ''}${s.offsetDays}${s.throughOffsetDays === undefined ? '' : ` … ${s.throughOffsetDays}`} дн.`;
    case 'period': return `${PERIODS[s.period]}${s.dayOfWeek ? `, ${DOW[s.dayOfWeek]}` : ''}`;
    case 'period-phase': return `${PERIODS[s.period]}, часть «${s.phase}»`;
    case 'period-day': return `${PERIODS[s.period]}, неделя ${s.week ?? 'любая'}${s.dayOfWeek ? `, ${DOW[s.dayOfWeek]}` : ''}`;
    case 'nth-weekday-of-month': return `${s.nth === -1 ? 'последний' : `${s.nth}-й`} ${ISO[s.isoWeekday ?? s.weekday]} месяца`;
    case 'day-of-month': return `${s.day}-е число месяца`;
    case 'months': return `месяц ${s.months.join(', ')}`;
    case 'all': return s.selectors.map(describe).join(' И ');
    case 'not': return `НЕ (${describe(s.selector)})`;
    case 'any': {
      const dates = s.selectors.every((x) => x.type === 'fixed-date' && x.month === s.selectors[0].month);
      if (dates) return `ежегодно ${s.selectors[0].day}–${s.selectors.at(-1).day}.${String(s.selectors[0].month).padStart(2, '0')}`;
      return s.selectors.slice(0, 6).map(describe).join(' ИЛИ ') + (s.selectors.length > 6 ? ` … (всего ${s.selectors.length})` : '');
    }
    default: return s.type;
  }
}
const sourceText = (s) => `${DIOCESES[s.diocese]} ${s.year}${s.page ? `, с. ${s.page}` : ''}${s.paragraph !== undefined ? `, абз. ${s.paragraph}` : ''}${s.dates?.length ? ` (${s.dates.slice(0, 3).join(', ')}${s.dates.length > 3 ? ', …' : ''})` : ''}`;

function card(n) {
  const lines = [`- [ ] **${cell(n.proposedText)}**`,
    `  - ${n.category}${n.subcategory ? ` / ${n.subcategory}` : ''} · ${CHARACTER[n.character]} · ${describe(n.selector)}`,
    `  - Источники: ${n.sources.slice(0, 3).map(sourceText).join('; ')}${n.sources.length > 3 ? ` и ещё ${n.sources.length - 3}` : ''}`,
    `  - Достоверность: ${n.confidence}. ${n.rationale}`];
  if (n.originalText && n.originalText !== n.proposedText) lines.push(`  - Оригинал: «${cell(n.originalText)}»`);
  lines.push(`  - \`${n.id}\``);
  return lines.join('\n');
}

function noteDocument(title, notes, intro = []) {
  const lines = [`# ${title}`, '', ...intro, '', `Всего записей: ${notes.length}.`, ''];
  Object.entries(STATUS).forEach(([status, label]) => {
    const list = notes.filter((n) => n.status === status).sort((a, b) => a.category.localeCompare(b.category) || describe(a.selector).localeCompare(describe(b.selector)));
    if (!list.length) return;
    lines.push(`## ${label} (${list.length})`, '');
    if (['merged', 'not-carried-over'].includes(status)) {
      lines.push('Полные записи — в JSON.', '');
      return;
    }
    list.forEach((n) => lines.push(card(n)));
    lines.push('');
  });
  return lines;
}

const common = read('common-notes.json');
const diocesan = read('diocesan-notes.json');
const all = [...common.notes, ...diocesan.notes];
const byId = new Map(all.map((n) => [n.id, n]));

write('common-notes.md', noteDocument('Общие замечания (вся Церковь и вся Беларусь)', common.notes, [
  'Общая запись хранится один раз. «Вся Беларусь» — только когда есть основание во всех четырёх календарях; совпадение в двух-трёх календарях остаётся списком диоцезий.',
]));

const own = (d) => diocesan.notes.filter((n) => (n.scope.dioceseIds || [n.scope.dioceseId])[0] === d);
Object.entries(DIOCESES).forEach(([id, name]) => write(`diocesan-notes-${id}.md`, noteDocument(`${name}: особые замечания`, own(id), [
  'Записи для нескольких диоцезий лежат в файле первой из них (порядок: Минск, Витебск, Пинск, Гродно); область указана в JSON.',
])));
write('diocesan-notes.md', ['# Диоцезиальные замечания', '', ...table(['Файл', ...Object.values(STATUS)],
  Object.entries(DIOCESES).map(([id, name]) => [`[${name}](diocesan-notes-${id}.md)`, ...Object.keys(STATUS).map((s) => own(id).filter((n) => n.status === s).length)]))]);

const seasonal = read('seasonal-notes.json');
const SEASON = {
  'advent-before-dec17': 'Адвент до 17 декабря', 'advent-dec17-24': 'Адвент 17–24 декабря', 'christmas-octave': 'Рождественская октава', 'christmas-after-octave': 'Рождественский период после октавы', lent: 'Великий пост', 'holy-week-and-triduum': 'Страстная неделя и Триденствие', 'easter-octave': 'Пасхальная октава', 'easter-after-octave': 'Пасхальный период после октавы', ordinary: 'Обычное время',
};
write('seasonal-notes.md', ['# Замечания по литургическим периодам', '', 'Это представление тех же стабильных ID из общих и диоцезиальных файлов, не новые записи.', '',
  ...Object.entries(seasonal.seasons).flatMap(([season, ids]) => [`## ${SEASON[season]} (${ids.length})`, '', ...table(['Диоцезии', 'Когда', 'Текст', 'Статус', 'ID'], ids.map((id) => {
    const n = byId.get(id);
    return [n.scope.level === 'diocese' ? (n.scope.dioceseIds || [n.scope.dioceseId]).join(', ') : n.scope.level, describe(n.selector), n.proposedText.slice(0, 220), n.status, `\`${id}\``];
  })), ''])]);

// Review batches: every «needs-review» note in exactly one batch (by the most
// serious reason) and one season (by the day it is printed on), Advent first.
const BATCHES = [
  ['day', 'А. Проверить день показа', 'Привязка к дню вызывает сомнение: сверить с оригиналом и выбрать правильное «когда».', /Привязка к неделе|не покрывает|ни разу не срабатывает|селектор даёт|должна привязываться/u],
  ['text', 'Б. Проверить текст', 'Сокращения, возможные обрывки, несколько предписаний в одной записи.', /Текст требует редактора|несколько видов/u],
  ['duplicate', 'В. Возможные дубли', 'Решить: объединить с редакцией главного правила или оставить отдельно.', /дублирует/u],
  ['once', 'Г. Нет подтверждения повторяемости', 'Замечаний к дню и тексту нет, но запись встретилась один раз или только в Пинске 2026. Можно утверждать группами после выборочной проверки.', /./u],
];
const REVIEW_SEASONS = [['advent', 'Адвент'], ['christmas', 'Рождественский период'], ['lent', 'Великий пост'], ['holyweek', 'Страстная неделя'], ['easter', 'Пасхальный период'], ['ordinary', 'Обычное время'], ['other', 'Без дня в источнике (общие разделы)']];
const seasonOfNote = (n) => {
  const source = n.sources.find((s) => s.dates?.length);
  if (source) return resolveLiturgicalDate(source.dates[0], { country: 'BY', diocese: source.diocese }).period;
  return n.selector.type.startsWith('period') ? n.selector.period : 'other';
};
const review = all.filter((n) => n.status === 'needs-review')
  .map((n) => ({ n, batch: BATCHES.find(([, , , test]) => test.test(n.rationale))[0], season: seasonOfNote(n) }));
write('review-batches.md', ['# Пакеты проверки', '', `Записи со статусом «Требуют проверки»: ${review.length}. Каждая — ровно в одном пакете (по самой серьёзной причине). Начинать с Адвента и Рождества.`, '',
  ...table(['Пакет', ...REVIEW_SEASONS.map(([, name]) => name), 'Всего'], BATCHES.map(([id, title]) => {
    const list = review.filter((r) => r.batch === id);
    return [title, ...REVIEW_SEASONS.map(([season]) => list.filter((r) => r.season === season).length), list.length];
  })), '',
  ...BATCHES.flatMap(([id, title, hint]) => [`## ${title}`, '', hint, '', ...REVIEW_SEASONS.flatMap(([season, name]) => {
    const list = review.filter((r) => r.batch === id && r.season === season).sort((a, b) => describe(a.n.selector).localeCompare(describe(b.n.selector)));
    if (!list.length) return [];
    return [`### ${name} (${list.length})`, '', ...table(['Диоцезии', 'Когда', 'Текст', 'Причина', 'ID'], list.map(({ n }) => [
      (n.scope.dioceseIds || [n.scope.dioceseId || n.scope.level]).join(', '), describe(n.selector), n.proposedText.slice(0, 220), n.rationale, `\`${n.id}\``])), ''];
  })])]);

const books = read('liturgical-books.json');
write('liturgical-books.md', ['# Літургічныя кнігі', '',
  '## Книги', '', ...table(['ID', 'Название (как в источниках)', 'Тома', 'Издание'], books.books.map((b) => [b.id, b.title, b.volumes.join(', ') || 'по страницам', b.editionNote])),
  '', '## Тома по периодам (на всю Беларусь)', '', ...table(['Книга', 'Том', 'Когда', 'Достоверность', 'Источники', 'Примечание'], books.volumeRules.map((r) => [r.book, r.volume, r.label, r.confidence,
    r.sources.map((s) => `${DIOCESES[s.diocese]}${s.paragraphs ? ` абз. ${s.paragraphs.join(', ')}` : ''}${s.pages ? ` с. ${s.pages.join(', ')}` : ''}`).join('; '), r.note || ''])),
  '', `Проверка модели по ежедневным пометкам: ${Object.entries(books.printedVolumeAgreement).map(([d, v]) => `${DIOCESES[d]} — ${v.agree} из ${v.days} дней`).join('; ')}.`,
  '', '## Торжества Господни в обычное время', '', ...table(['Празднование', 'Том', 'Страница', 'Статус', 'Примечание'], books.movableLectionary.map((m) => [m.celebrationId, m.volume, m.page, m.status, m.note])),
  '', '## Лекционарий, том VI (святые)', '', '`proper` — чтения празднования заменяют чтения дня; `optional` — можно взять вместо чтений дня. Том показывается только для выбранного варианта.', '',
  ...table(['Празднование', 'Ранг', 'Использование', 'Диоцезии-источники', 'Статус'], books.sanctoralLectionary.map((s) => [s.title, s.rank, s.use, s.dioceses.join(', '), s.status])),
  '', '## Рымскі Імшал: страницы, совпавшие минимум в двух календарях', '', 'Не публиковать без подтверждения издания.', '',
  ...table(['Празднование / день', 'Страницы', 'Источники'], books.missalPages.map((m) => [m.celebrationId, m.pages.join('; '), m.dioceses.join(', ')])),
  '', `Всего ссылок на страницы Імшала в источниках: ${books.missalReferences.length}; на Агенду: ${books.agendaReferences.length}. Полный перечень с расположением — в JSON.`]);

const conflicts = read('conflicts.json');
const of = (kind) => conflicts.conflicts.filter((c) => c.kind === kind);
write('conflicts.md', ['# Расхождения с утверждённым Ordo', '', 'Утверждённый календарь не изменялся. Расхождения только зафиксированы.', '',
  '## Литургический цвет', '', ...table(['Диоцезия', 'Дата', 'В календаре', 'В Ordo', 'Празднование в Ordo'], of('day-colour').map((c) => [DIOCESES[c.diocese], c.date, c.printed, c.engine, c.engineCelebration])),
  '', '## Празднование', '', ...table(['Диоцезия', 'Дата', 'В календаре', 'В Ordo'], of('day-celebration').map((c) => [DIOCESES[c.diocese], c.date, c.printed, c.engine])),
  '', '## Замечания, неприменимые в напечатанный день', '', ...table(['Текст', 'Селектор', 'Дни'], of('note-not-applicable-on-source-day').map((c) => [c.text.slice(0, 200), describe(c.selector), c.misses.map((m) => `${m.diocese} ${m.date} (${m.engine})`).join('; ')])),
  '', '## Том Лекционария против модели', '', ...table(['Диоцезия', 'Дата', 'Напечатано', 'Модель'], of('lectionary-volume').map((c) => [DIOCESES[c.diocese], c.date, c.printed.join(', '), c.model])),
  '', '## Исправления при разборе источников', '', ...table(['Диоцезия', 'Что', 'Где', 'Было', 'Стало'], conflicts.corrections.map((c) => [DIOCESES[c.diocese], c.kind, c.paragraph ?? c.section, c.printed ?? c.was, c.used ?? c.now]))]);

const inventory = read('source-inventory.json');
const unresolved = read('unresolved.json');
const excluded = read('excluded-items.json');
write('extraction-report.md', ['# Повторный разбор источников', '',
  ...table(['Диоцезия', 'Период', 'Файл', 'Дней', 'С', 'По', 'Разделов', 'Объявлений', 'Исключено при разборе'], inventory.sources.map((s) => [DIOCESES[s.diocese], s.period, s.file, s.days, s.from, s.to, s.sections, s.announcements, s.excluded])),
  '', 'SHA-256 каждого файла — в `source-inventory.json`.', '',
  '## Исключено (категория и расположение, без текста)', '', ...table(['Диоцезия · категория', 'Количество'], Object.entries(excluded.summary)),
  '', '## Нормы из вводных частей без привязки ко дню', '', 'Не показываются как замечания дня; полный текст — в `unresolved.json` → `referenceNorms`.', '',
  ...table(['Диоцезия', 'Раздел', 'Абзацев'], unresolved.referenceNorms.map((r) => [DIOCESES[r.diocese], r.section, r.paragraphs.length])),
  '', '## Задержано семантическими фильтрами', '', ...table(['Причина', 'Количество'], Object.entries(unresolved.summary.heldBack))]);

const audit = read('current-audit.json');
const VERDICT = { correct: 'Совпадают с новым разбором (текст, селектор, область)', 'fix-text': 'Исправить текст', 'fix-selector': 'Привязаны не так (селектор)', 'wrongly-common': 'Ошибочно общие', 'wrongly-diocesan': 'Ошибочно диоцезиальные', 'remove-past-year': 'Удалить: прошедший год', 'remove-or-fix-conflict': 'Удалить/исправить: расхождение с Ordo или год Пинска', 'remove-not-liturgical': 'Удалить: нелитургическое', 'not-found-in-new-editions': 'Нет в новых изданиях: проверить' };
const mechanisms = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), 'mechanisms.md'), 'utf8');
write('current-metadata-audit.md', ['# Аудит опубликованных метаданных', '',
  `Сравнивалась ревизия замечаний ${audit.published.revision} из репозитория (${audit.published.notes} записей). В production \`liturgicalCalendarMeta/current.notesRevision\` = ${audit.published.productionMetaNotesRevision}; сами документы production не выгружались. Bundle Flutter (\`origin/main\`) совпадает с репозиторием: 1347 из 1347.`,
  '', 'Вердикты получены автоматическим сопоставлением текстов (сходство слов ≥ 0,6): это очередь на проверку, а не доказательство ошибки.', '',
  '## Замечания', '', ...table(['Вердикт', 'Количество'], Object.entries(audit.summary).map(([k, v]) => [VERDICT[k] || k, v])),
  '', `Записей с областью «Беларусь», подтверждённых менее чем четырьмя диоцезиями: ${audit.commonWithFewerThanFourDioceses}.`,
  `Отсутствуют в приложении (готовые и проверяемые новые): ${audit.missing.length}.`,
  `Замечания про набоженства конкретного месяца, видимые в другом месяце: ${audit.monthLeaks.length}.`,
  '', '## Литургические тома, 2027', '', ...table(['Диоцезия', 'Дней с другим томом Лекционария', 'Из них (показано→должно)', 'Дней с другим томом ЛГ'], Object.entries(audit.books.byDiocese).map(([d, s]) => [DIOCESES[d], s.lectionaryDiffers, Object.entries(s.lectionaryByWeek).map(([k, v]) => `${k}: ${v}`).join(', '), s.hoursDiffers])),
  '', `Проверка неизменности календаря: ${audit.calendarInvariance.resolutionsChecked} разрешений дней 2027 с новыми замечаниями и без них, расхождений: ${audit.calendarInvariance.changed}.`,
  '', 'Перечень по каждой записи — в `current-audit.json` → `notes`.', '', mechanisms]);

const count = (summary) => Object.entries(summary);
write('review-summary.md', ['# Сводка для утверждения', '',
  `Записей замечаний: ${all.length} (общих ${common.notes.length}, диоцезиальных ${diocesan.notes.length}).`, '',
  '## По статусам', '', ...table(['Статус', 'Общие', 'Диоцезиальные'], Object.entries(STATUS).map(([k, v]) => [v, common.summary.byStatus[k] || 0, diocesan.summary.byStatus[k] || 0])),
  ...['bySource', 'byCategory', 'byScope', 'byCharacter', 'byConfidence'].flatMap((key) => {
    const total = {};
    [common.summary[key], diocesan.summary[key]].forEach((s) => count(s).forEach(([k, v]) => { total[k] = (total[k] || 0) + v; }));
    return ['', `## ${{ bySource: 'По источникам', byCategory: 'По категориям', byScope: 'По областям применения', byCharacter: 'По характеру предписания', byConfidence: 'По достоверности' }[key]}`, '', ...table(['Значение', 'Количество'], Object.entries(total))];
  }),
  '', '## Причины исключения', '', ...table(['Диоцезия · категория', 'Количество'], Object.entries(excluded.summary)),
  '', '## Вопросы, требующие решения', '', ...unresolved.openQuestions.map((q, i) => `${i + 1}. ${q}`),
  '', '## С чего начать проверку', '', '1. `liturgical-books.md` — тома по периодам (самая заметная ошибка текущих данных).', '2. Раздел «Редакции главных правил» в `common-notes.md` и в диоцезиальных файлах.', '3. `conflicts.md`.', '4. «Готовы к утверждению», затем «Требуют проверки».']);
console.log('rendered');
