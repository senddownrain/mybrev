# G1 · C3.1 — общие клиентские fixtures, lookup, контракт клиента

Статус **SYNTHETIC, LOCAL ONLY**. Не FULL, не PUBLISHABLE. Ветка `architecture/content-release-v1-client-fixtures`, база #370 `architecture/content-release-v1-trusted-publisher`, builder `d6896e613bcf2bfd525ccb49cac8fcce4c70cb56` (содержит #362 `222a6663`), влит обычным merge. Builder, publisher и остальной код C1.2b не изменены.

| Что | Значение |
| --- | --- |
| Fixture SHA, финальный (импортировать по нему) | `44034a2a3115b9af32d465f34f1b09ff2de2798d` |
| Заменённые SHA | `b0283478bba6d0a073f7e5b65ad3768fa8b4f6a3`, те же wire-байты, без `positive-v1`; `e82e29ef9c5f2771c2fe2f860b046dbbea20eff4`, те же wire-байты, прежний builder; `b14228b850bf86f3b248aa322dcf33f598adb418`, не импортировать: длины gzip зависели от сборки zlib |
| Fixture SHA Wave 1 | `136eac8c9fd65589bdc7c0f7f315fe9243495a86`; цепочка `synthetic-c12a` с тех пор не менялась |
| Первый checkpoint | `788e8d95cdef0fe36dc75ab4caf9081de2872422` (только `synthetic-c12a`, те же байты) |
| `SHA256SUMS` sha256 | финальный `baae3b1e2f116d57ead9c41d40385e3b0c53fe799ee1939c39a899f191f5ef25`; Wave 1 `626713398ad0bb2766ee546c95f5ae392e9d5d66a382ab78075fd954f8cfc504` |
| Policy / contract / codec / schema | `c2.1-1` / `content-release-v1` / 1 / 1, `requires {minReaderVersion 1, codecVersions [1], liturgyDataVersion 1}` |
| Профиль | A (days 6, readings 5, properTexts/prayers 4, templates/ordoNotes 3, прочие 0); B только сравнение |
| Генератор | `scripts/content/client-fixtures/*.mjs`, SHA-256 файлов в `FIXTURE.json` |

Состав и порядок использования — [README fixtures](../../tests/fixtures/content-release-v1/README.md).

## Wave 2

- [Норма чтения](CLIENT_CONTRACT.md) и 13 новых векторов. Выпуск `positive-v1` с новыми формами #370 оба клиента пока отвергают, таблица там же.
- [Спорные формы источника](EDGE_CASES.md): golden для 4 диоцезов, решения P1–P3 по факту builder #370, остаток реестра на опубликованном bundle, отпечаток полного входа.

| Потребитель | Что импортировано | Сверка |
| --- | --- | --- |
| G2 #368 `0cc27656` | 38 файлов | равны `788e8d95` 38/38; с `136eac8c` равны 35, отличаются только `FIXTURE.json`, `README.md`, `SHA256SUMS` |
| G3 #191 `788f9f4f` | 280 файлов | равны `136eac8c` 280/280; три `source-synthetic-input` намеренно опущены |
| G7 #366 `ca845c64` | байты G1 не импортированы | собственный прогон цепочки, закреплённые SHA manifest совпадают |

Всем трём следует закрепить финальный Fixture SHA. Таблица — сверка прежних импортов.

Финальная правка: длины gzip убраны из `PROFILE_COMPARISON.json`; 35 камплет с ID приложения; записи Пальмовой нядзели перенесены на `holyweek` week 1, которую запрашивают движки. Прежние файлы генератор давал одинаковыми на Node 22.23.5 и 24.2.0; выпуск с `positive-v1` проверен только на Node 24.2.0 Homebrew.

## Результаты

- `synthetic-c12a`: неизменённый C1.2a Publisher (SQLite) N→N+1→N+2; manifest SHA и contentVersion совпадают с таблицей C1.2a HANDOFF.
- `coverage-v1`: 103 входных документа (91 публичная запись + 12 protected canaries) во всех 13 коллекциях через C3 builder + реальный C2; seq 2 = правка + удаление, seq 3 = `rollbackCandidate` (все SHA объектов seq 1, тот же contentVersion). A и B дают одинаковые contentVersion и записи, разные manifests.
- 51 негативный вектор (38 Wave 1 + 13 Wave 2), каждый проверен против C3 verifier (ожидаемое сообщение, не просто отказ).
- Ни один canary/protected ID не попадает в публичные байты (проверено по всем файлам, кроме `source-synthetic-input`, где они есть намеренно).

## Lookup parity

`tests/content-release-lookup-parity.test.mjs` прогоняет реальный Web Ordo engine (`resolveRuntimeDay`, `planReadings`, `readingQueriesOfPlan`, `extraFixedDatesOf`, `dynamicFeastCodesOf`) на 29.11.2026–04.12.2027 × 4 диоцеза и строит те же Firestore-запросы, что `liturgicalDayService.js`/`readingsService.js` (B2). Все запросы отображаются ровно в 8 типов селекторов контракта (все 8 встречаются за год). На coverage-корпусе (A и B, seq 1–3) ответ lookup = объединение результатов Firestore-запросов с семантикой Firestore (строгий тип, `== null` только явный null, `_dayId ∪ _dayIds`).

Требования к адаптерам (для G2/G3):
1. Web days period: запрашивать **оба** селектора `[..,"w","d"]` и `[..,w,d]`, объединять по ID; порядок «строковый, затем числовой», первая подходящая запись — как `findPeriodDay` (`variants[0]`). Канонический ID читать напрямую из shard.
2. Даты: обе формы `DD.MM` и `D.M`; `extraFixedDates` для переносов. Feast: обе формы `x` и `feast-x`.
3. Readings week 0: план даёт `[0, null]` — оба селектора. Отбор `hasReadingDocumentContent`, `_place`, циклов, альтернатив остаётся у адаптера.
4. **Расхождение Flutter (B3)**: локальный индекс приводит week/day к int (`'2'`≡`2`) и week `null`≡`0`. Для строк без смешанных типов результат объединения совпадает; смешанный кортеж (`'2'`, `3`) Web не находит, Flutter находит. C3 такие days без `_date` отвергает, с `_date` молча не индексирует по period. Flutter ставит полное поколение и может фильтровать локально — lookup ему не обязателен.
5. `holyweek → lent` для камплеты — клиентское отображение (`useCompletorium`), селектора lookup нет; fixture содержит `lent-d1`…`lent-d7`.

## Формы источника и реестр

Builder #370 закрыл прежние пробелы `_obsolete`, `enabled:false`, readings без недели, смешанные типы days и `_fromDayFields`. Точные результаты и остаток по Flutter bundle (12 записей не проходят реестр, ещё 620 — политику текста C2) — [EDGE_CASES.md](EDGE_CASES.md). Значения `_kind` шаблонов, якоря и ранги сверяются на доверенном снимке.

## Профиль A vs B

Новый замер не делался (нет нового полного входа). Авторитетный — замер C3 по Flutter bundle `4829499c` (HANDOFF C3): полная загрузка A 10,45 MB gzip / 153 GET vs B 9,59 / 121; patch одного shard A 141 kB vs B 215 kB (3 GET); первое открытие Часов A 0,85 MB vs B 1,12 MB (20 GET); 9-дневное окно Часы+Чытанні A 3,62 MB / 53 GET vs B 4,78 MB / 50; наибольший shard A 1,51 MB раскрытый, B 2,38 MB и 1 shard > 256 KiB gzip. Синтетика G1 (`PROFILE_COMPARISON.json`) только подтверждает, что профиль меняет упаковку, а не логику.

**Рекомендация: A.** Меньше cold/9-day/patch, нет предупреждений по gzip; B выигрывает только полную загрузку (Flutter full generation, ~0,86 MB и 32 GET). Профиль остаётся предварительным до полного согласованного входа.

## Проверки

```bash
node scripts/content/client-fixtures/generate.mjs --check
node --test tests/content-release-client-fixtures.test.mjs tests/content-release-client-edge-cases.test.mjs tests/content-release-client-positive.test.mjs tests/content-release-lookup-parity.test.mjs
C3_INTEGRATION=1 node --test tests/content-publisher.test.mjs tests/content-release-builder.test.mjs tests/content-release-integration.test.mjs tests/trusted-content-writer.test.mjs docs/content-release/fixtures/verify.test.mjs
```

## NOT TESTED

Полный/реальный публичный корпус и lookup на нём; Flutter-движок (Dart) — сверен только по коду B3; реальные сетевые измерения, HTTP-сжатие и заголовки Hosting; Web IndexedDB state machine G2 на новых векторах; индексы Dart на спорных формах; доверенный полный вход C1.2b. Production reads/writes 0, deploy 0. Штатный CI (`ci.yml`) срабатывает только на PR в `main`, на stacked PR не запускается.
