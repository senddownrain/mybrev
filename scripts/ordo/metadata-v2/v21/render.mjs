#!/usr/bin/env node
/** Markdown for the V2.1 reports (from the generated JSON; nothing is read by the application). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const OUT = path.join(ROOT, 'reports', 'ordo-metadata-v2', 'v2.1');
const read = (f) => JSON.parse(fs.readFileSync(path.join(OUT, f), 'utf8'));
const write = (f, text) => fs.writeFileSync(path.join(OUT, f), `${text.trim()}\n`);
const common = read('common-catalog.json');
const diocesan = read('diocesan-catalog.json');
const sum = read('notes-summary.json');
const books = read('liturgical-books.json');
const short = (t, n = 230) => (t.length > n ? `${t.slice(0, n)}…` : t).replace(/\|/g, '\\|').replace(/\n/g, ' ');
const sel = (s) => (s ? `\`${JSON.stringify(s).slice(0, 110)}\`` : '—');

// --- common catalog -----------------------------------------------------------------
write('common-catalog.md', `
# V2.1 — компактный каталог общих заметок

Только предложение для редакторского утверждения. Ничего не публикуется, статусы «ready-for-approval» — не утверждение.

## 1. Правила и обычаи (${common.entries.length})
| id | дыяцэзіі | сфера | селектар | дні/год (2026–2032) | статус | тэкст |
|---|---|---|---|---|---|---|
${common.entries.map((e) => `| ${e.id.replace('om2-cur-', '')} | ${e.dioceses.length === 4 ? 'усе' : e.dioceses.join('+')} | ${e.level} | ${sel(e.selector)} | ${e.checks.perYear ? `${Math.min(...Object.values(e.checks.perYear))}–${Math.max(...Object.values(e.checks.perYear))}` : '—'} | ${e.status} | ${short(e.text, 160)}${e.hold ? ` _(${short(e.hold, 120)})_` : ''} |`).join('\n')}

## 2. Что движок уже выводит сам (проверено по дням 2027) — не публикуется как заметка
| семейство | заметок | дней | совпало | источник нормы |
|---|---|---|---|---|
${common.derivedRules.map((d) => `| ${d.family} | ${d.notes} | ${d.days} | ${d.ok} | ${d.authority} |`).join('\n')}

Правило: заметка считается «выводимой» только если все дни её селектора, проверенные движком, подтверждают предикат (ранг, колер, пропущенный успамін, вечар перад нядзелёй). Остальные оставлены как есть (kept-derivation-not-confirmed).

## 3. Кандидаты в общие нормы из остатка (${common.candidates.length})
${common.candidates.map((c) => `- **${c.family}** (${c.scope}; ${c.dioceses.join(', ')}; объединено ${c.mergedNotes}): ${short(c.text, 200)}`).join('\n')}
`);

// --- diocesan catalog ----------------------------------------------------------------
const byDio = {};
diocesan.groups.forEach((g) => g.dioceses.forEach((d) => { (byDio[d] ||= []).push(g); }));
write('diocesan-catalog.md', `
# V2.1 — каталог особых епархиальных заметок

${diocesan.groups.length} групп (одинаковый по смыслу текст объединён внутри епархии/между епархиями).
Статус \`checked-by-automation\` — селектор сработал на днях печати и в 2027, проблем не найдено; \`needs-colleague-check\` — осталась причина из V2 (одно появление, привязка к периоду и т. п.). Это не утверждение.

${Object.entries(byDio).map(([d, list]) => `## ${d} (${list.length})\n${Object.entries(list.reduce((a, g) => { (a[g.family] ||= []).push(g); return a; }, {})).map(([fam, gs]) => `### ${fam} (${gs.length})\n${gs.map((g) => `- ${g.status === 'checked-by-automation' ? '✓' : '?'} ${sel(g.selector)} — ${short(g.text, 190)}${g.mergedNotes > 1 ? ` _(объединено ${g.mergedNotes})_` : ''}`).join('\n')}`).join('\n\n')}`).join('\n\n')}
`);

// --- books -----------------------------------------------------------------------------
write('liturgical-books.md', `
# V2.1 — предложение по литургическим книгам

Статус: ${books.status}. Страницы изданий не публикуются, пока не подтверждены титульные листы.

## Решения
${books.decisions.map((d) => `- ${typeof d === 'string' ? d : JSON.stringify(d)}`).join('\n')}

## Издания
${books.editions.map((e) => `- **${e.title}** (\`${e.id}\`, ${e.status})${e.note ? ` — ${e.note}` : ''}`).join('\n')}

## Тома по периодам (одобренные правила)
${books.volumeRules.map((r) => `- ${typeof r === 'string' ? r : `${r.id || ''} ${JSON.stringify(r).slice(0, 220)}`}`).join('\n')}

## Литургия часов и Лекционарий: проверка резолвера
${Object.entries(books.checks).filter(([k]) => k !== 'vigilChanges').map(([k, v]) => `- ${k}: \`${JSON.stringify(v).slice(0, 160)}\``).join('\n')}
- vigilChanges (Литургия часов на субботу вечером / накануне): ${books.checks.vigilChanges.count}

## Дадатак 2017 (Пинск 2026): ${books.supplement2017.length} ссылок
${books.supplement2017.map((s) => `- ${s.date} ${s.title} — ${s.relation}`).join('\n')}

## Характер чтений
${Object.entries(books.readingsCharacter).map(([k, v]) => `- ${k}: ${typeof v === 'string' ? v : JSON.stringify(v).slice(0, 160)}`).join('\n')}
`);

// --- corrections -----------------------------------------------------------------------
const d = sum.dispositions;
write('corrections-log.md', `
# V2.1 — журнал самопроверки и исправлений

Живых записей V2 на входе: ${sum.liveV2Notes}. Распределение:

| решение | записей |
|---|---|
${Object.entries(d).map(([k, v]) => `| ${k} | ${v} |`).join('\n')}

## Самопроверенные записи
- **derived-from-engine** (${d['derived-from-engine'] || 0}): запрет заупокойных/«жалобных» месс, таямніца дня в ЭМ, колер, пропущенный успамін, вечерняя месса с воскресенья. Каждый день селектора сверен с движком по рангу/периоду/вечеру (проверка по 2027); норма — GIRM 380–381 и кан. 1248 проверены по текстам Ватикана.
- **replaced-by-novena-entry** (${d['replaced-by-novena-entry'] || 0}): «N-й дзень навэнны» заменены одной записью навэнны с началом/концом от подвижной даты.
- **moved-to-books-references** (${d['moved-to-books-references'] || 0}): ссылки на Агенду/Імшал/ЛГ — в справочник книг; страницы не публикуются.
- **merged-into-common-rule** (${d['merged-into-common-rule'] || 0}): нормы поста/устрымання сведены в общие правила (кан. 1250–1252; решение ККББ 2019 — условно).
- **kept-as-printed / kept-derivation-not-confirmed**: ${(d['kept-as-printed'] || 0) + (d['kept-derivation-not-confirmed'] || 0)} записей → ${sum.keptGroups} групп (одинаковые по смыслу объединены: ${sum.mergedAwayByIdenticalText}).

## Исправленные дефекты
- Тексты, ошибочно привязанные в V2 к Пінску/Віцебску: 17 «заметок, не срабатывающих в день печати» — рубрики Рождества (печатаются 24.12, т. е. в вигилию), правило «Песні жальбы» (первое воскресенье месяца → воскресенья Великого поста; слито с \`lamentations\`).
- Крыжовы дні (Пінск с. 8, 86) — добавлены (пн–ср VI недели Пасхи).
- Рараты: добавлена запись 17–24.12 (формуляры дня с раратным характером); местные разрешения не выводились.
- Квартальные дни молодёжи (третья неделя сентября): селектор не публикуется (hold).
- Диспенсация ККББ 2019: пятница октавы Рождества — селектор, 1–2 дня/год; святилища Будслава/Браслава/Логишина/Трок — только условие, даты не вычислялись.
- Страницы Дадатка 2017 и Лекционария: ссылки по изданиям, без публичных номеров страниц.
- Расхождения календаря и печати (9 цветов, 1 праздник: Гродно 2027-12-06/04) — не правились; утверждённый календарь не менялся.

## Ограничения
- Нормы Enchiridion Indulgentiarum и Рымскага Імшала по официальному тексту не проверялись (не загружены): индульгенции остаются «как напечатано».
- ${sum.groupStatuses['needs-colleague-check'] || 0} групп остаются needs-colleague-check: причины перечислены по записи; это работа для коллеги-литурга, не для владельца.
`);

write('owner-questions.md', `
# Вопросы владельцу (только спорные литургические)

1. **Титульные листы** Лекционария (том IV и VI), «Дадатка 2017», Рымскага Імшала и Агенды: без них страницы не публикуются. Нужна фотография титула/выходных данных.
2. **Пінск, третья неделя сентября** (квартальные дни молодёжи): ответ «unknown» — запись остаётся held, селектор не публикуется. Нужен источник правила.
3. **Рараты**: опубликован только безопасный поднабор (17–24 декабря: формуляры дня). Местные разрешения (белый колер, Gloria, прэфацыя, час) в данные не вносились — нужны отдельные документы дыяцэзій.
4. **Диспенсация ККББ 2019**: оригинал решения не получен. Публикуется только по Віцебску (пятница октавы Рождества); дни святилищ Будслава/Браслава/Логишина/Трок не вычисляются без решения.
5. **Гродно 2027, Гадавіна пасвячэння катэдры**: печать — 6.12 (свята), цвет 4.12 — фиолетовый; календарь не менялся. Нужно решение, какая дата верна.
`);

write('checks.md', `
# V2.1 — автоматические проверки

- Общие записи: ${sum.commonEntries}; селекторы проверены по 2026–2032 × 4 епархии (дни в году — в common-catalog.json).
- Нулевые годы: ${sum.commonZeroYears.join(', ') || 'нет'} (св. Блажей 2030 — воскресенье, успамін пропущен календарём).
- Канонический день (primary, ранг, колер, альтернативы, памяти, пропущенные) с общими записями vs без: ${sum.canonicalCheck.days} дней, изменилось **${sum.canonicalCheck.changed}**.
- Книги (резолвер): ${books.checks.days} дней, дней без тома времени: ${books.checks.noTemporalVolume}, память → VI: ${books.checks.commemorationGivesVI}, ссылка на Імшал в Вялікую пятніцу: ${books.checks.goodFridayLink}, misreads: ${books.checks.volumeMisreads}.
- Production Firestore не читался и не изменялся; сравнение с ревизией 8 — только после согласования бюджета чтений (50 тыс./день).
`);

write('integration-plan.md', `
# V2.1 — план интеграции Web и Flutter

1. **Данные** (отдельный PR после утверждения): \`liturgicalOrdoNotes\` + \`liturgicalBooks/current\` с \`booksRevision\`; одна атомарная публикация (meta обновляется последней), устаревшие документы удаляются (prune) только после успешной записи.
2. **Fail-closed**: клиент принимает набор, только если ревизия строго новее и схема известна; иначе остаётся встроенный \`src/data/ordo\`.
3. **Откат**: возврат meta на предыдущую ревизию; документы старой ревизии сохраняются до следующего релиза.
4. **Бюджет чтений**: один документ meta + батч заметок; без циклических публикаторов; перед любым чтением production — согласование.
5. **Старые клиенты**: неизвестные поля игнорируются; частичное отображение допустимо (заметки без книг).
6. **Web**: резолвер книг (\`v21/books.mjs\`) переносится в \`src/utils/ordo\` с тестами из V2.1; выводимые правила (запрет месс за памерлых и т. п.) показываются из ранга, а не из заметок.
7. **Flutter** (\`ibreviarybyapp\`): тот же резолвер книг и manifest-проверка ревизии; паритет — одинаковые результаты на 4 епархіях × 2026–2032 (golden-файл из этих проверок).
8. **До публикации**: titles изданий, колеги проверяют ${sum.groupStatuses['needs-colleague-check'] || 0} групп, владелец решает вопросы из owner-questions.md.
`);
console.log('rendered');
