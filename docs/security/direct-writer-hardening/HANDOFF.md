# C2.3 · Защита прямых путей записи

**NEEDS REVIEW** для локальной реализации. **BLOCKED** для включения в production. Ветка `architecture/direct-writer-hardening` основана на head Draft PR #359 `75920cce94052af4ae29bec72886c48bd8940869`. C1.2a не затронута. Чтения и записи в production — 0/0.

## Пути записи

| Путь и текущие права | Доверенная проверка | Остаток перед rollout |
| --- | --- | --- |
| **Active** · [`DayEditor.vue`](../../../src/views/admin/DayEditor.vue). Клиент пишет batch в `days`, `liturgicalProperTexts`, `invitatoriums`, `completoriums`. Sparse Proper меняет собственные поля и правила. После batch есть readback | Emulator-кандидат `patchOfficeText` правит зарегистрированные текстовые поля существующего `days` или sparse Proper. Сверяет исходные поля и роль в транзакции, проверяет итоговый документ и делает readback | Для маршрута полного batch нужен контракт создания, удаления, флагов и правил. Принять выбор физического Proper после [#203](https://github.com/senddownrain/mybrev/pull/203). Сохранить атомарность связанных частей и провести отдельную приёмку с клиентом и C6 |
| **Active** · [`ParsedReadingEditor.vue`](../../../src/views/admin/ParsedReadingEditor.vue). Плоское сохранение заменяет документ `readings`. При создании клиент проверяет наличие ID отдельным чтением и ставит `createdAt`. Для наборов сначала записывается источник, затем запрос `_massReadingsRef.doc` находит связанные документы. `projected: true` и `set` выбирают проекции для пересчёта, `cycle` задаёт цикл | Emulator-кандидат `patchReadingSetText` правит одно существующее `text` в структурированном чтении или Евангелии, включая альтернативу. Источник и затронутые плоские проекции обновляются одной транзакцией | Для полного плоского сохранения и создания нужны серверный контракт селекторов, проверка уникальности ID в транзакции и маски метаданных. Добавление или удаление наборов и секций, смена `flatSet`, связей и циклов требуют отдельной приёмки. Клиент по-прежнему пишет напрямую. Для переключения нужен серверный источник ревизии и C6 |
| **Active** · [`novenaAdminService.js`](../../../src/services/novenaAdminService.js). Сохранение черновика, публикация и снятие с публикации идут напрямую из Web | Emulator-кандидат `publishNovena` сверяет digest черновика, роль и публичные ссылки в транзакции. Проверяет итоговое определение и делает readback черновика и публикации | Сохранение неполного черновика требует отдельного контракта допустимой формы. Unpublish может быть узким серверным удалением с проверкой роли и версии без проверки HTML. Для обоих действий нужны тесты старых клиентов, переход на доверенный маршрут и C6 |
| **Active условно** · [`prayerStorageService.js`](../../../src/services/prayerStorageService.js), [`prayerCategoryService.js`](../../../src/services/prayerCategoryService.js) и [`prayerDraftService.js`](../../../src/services/prayerDraftService.js). Legacy writer использует транзакцию каталога и ревизию, draft worker пишет статус и audit | `canonicalCatalog` защищён C2.2 в действующем canonical-режиме. Rules допускают legacy-записи молитв и категорий до реестра тегов при соблюдении lock и приросте ревизии. Сохранение черновиков имеет отдельные admin Rules | C6 должен определить замену для legacy-развёртываний. Приёмка покрывает закрытые и публичные пути, переносы и доступ, индексы, атомарность статуса и audit. Сохранение черновиков требует доверенной проверки даже там, где публикация уже каноническая |
| Admin SDK [`cleanup-reading-structures.mjs`](../../../scripts/cleanup-reading-structures.mjs) | Проверка итогового `readings` в dry-run и после сверки живых редактируемых полей. Узкая маска, `lastUpdateTime`, приватная резервная копия и сверка сохранённых полей | Проверка apply на реальных данных и соответствие полного корпуса **NOT TESTED** |
| Admin SDK [`patch-xi-sunday-first-vespers.mjs`](../../../scripts/liturgy/patch-xi-sunday-first-vespers.mjs) | Узкий план `vesper1*`. Проверка полей источника и итогового `days` при планировании и в транзакции. Сравнение точного `updateTime` и прежний readback. `--snapshot` даёт локальный dry-run | Реальное содержимое и apply **NOT TESTED** |

### Остальные Admin SDK пути

`Active` означает доступную операторскую команду. Фактические production-запуски не проверялись. Admin SDK обходит Rules, поэтому C6 сам по себе их не закрывает.

| Скрипт | Статус и зависимость |
| --- | --- |
| [`import-hours-sources.mjs`](../../../scripts/liturgy/import-hours-sources.mjs) | **Unknown**. Узкая историческая команда записи `days`. Если нужна дальше, проверить итоговый create/update и сохранить план и backup. Для `create` закрепить precondition отсутствия, для update — ревизию после сверки |
| [`cleanup-psalm-cadence-breaks.mjs`](../../../scripts/cleanup-psalm-cadence-breaks.mjs) | **Active** как npm-команда. Можно подключить политику к конечным `days` в snapshot dry-run и при сборке apply, сохранив `lastUpdateTime`. Отдельно принять допустимые литургические переносы |
| [`cleanup-fixed-day-intercessions.mjs`](../../../scripts/cleanup-fixed-day-intercessions.mjs) | **Active** как npm-команда. Проверять итоговую запись и закрепить `updateTime` в batch после сверки с источником. Нужно проверить существующие правила переноса строк на синтетике |
| [`cleanup-reading-paragraphs.mjs`](../../../scripts/cleanup-reading-paragraphs.mjs) | **Active** как npm-команда. Проверять итоговый `readings` после слияния точечных `section.text`, сохранив структуру, хеш и `lastUpdateTime`. Отдельно принять форму старых полей и отсутствие непредусмотренных изменений |
| [`import-mass-english.mjs`](../../../scripts/import-mass-english.mjs) | **Active** как документированный create-only. Политику можно проверить на готовом документе до credentials. Перед допуском записи отдельно проверить принадлежность публичному каталогу и согласованность с canonical writer и Access Sets V2 |
| [`normalize-prayer-legacy.mjs`](../../../scripts/normalize-prayer-legacy.mjs) | **Active** как документированные dry-run, apply и restore. Проверять итоговые языковые поля перед apply. Отдельно согласовать поведение restore при отказе политики, чтобы не потерять проверку утверждённого digest, журнала, ревизий и исходных байтов |

## Кандидат и проверки

В [`functions-catalog`](../../../functions-catalog/direct-index.mjs) оба кандидата переиспользуют callable binder, проверку токена с отзывом, App Check и проверку администратора. Штатный package entrypoint не изменён. Существующий packager с `--direct-writer --out <отдельный каталог>` формирует отдельный entrypoint. Кандидат проверяет `demo-*` и локальные адреса обоих эмуляторов до инициализации Admin SDK. Для вызова требуется `action: 'save'` и `policyVersion: 'c2.1-1'`. Office принимает `{ collection, id, fields: [{ field, before, after }] }`. Новенна принимает `{ definition, expectedDraftDigest }`. `null` обозначает ожидаемое отсутствие черновика. Клиенту возвращаются диагностические коды и пути. При ошибке readback сначала перечитать запись, поскольку транзакция могла завершиться.

Файлы кроме документации — три модуля кандидата в `functions-catalog`, packager, два Admin SDK скрипта, `novena/{calendar,document,scheduleFields}.mjs` и `tests/direct-writer-hardening.test.mjs`. Константы и проверка гражданской даты вынесены из модуля календаря без изменения API. Это позволяет проверять форму новенны в изолированном пакете без импорта движка Ordo.

- Целевой набор `node --test tests/direct-writer-hardening.test.mjs` прошёл, 6/6 с Firestore Emulator и синтетическими записями. Проверены точные байты, отказы, версия, приватные пути, сохранение полей вне маски, два конкурирующих Office patch и readback.
- Изолированный `npm ci --ignore-scripts --no-audit --no-fund` прошёл. Из staged entrypoint импортированы оба callable. ESLint по изменённым файлам и `git diff --check` прошли.
- Актуальный локальный Firestore Emulator требует Java 21. Для транзакционных проверок использован `v1.19.8` на Java 17 без загрузки Rules. Эта версия не смогла обработать действующий файл Rules. Общий auth gate проверен с заглушкой Firebase Auth. HTTP через Functions Emulator, настоящая аттестация, Rules, реальные документы и Admin SDK apply — **NOT TESTED**.
- Локальный dry-run четырёх правок находится в `backups/c2.2-owner-edits/plan.json`. SHA-256 — `15e252edffa150bca0f07a9af33a3b86332cb475b2c222aa8e881ff866d14c94`. Операции Firestore для этих четырёх правок не выполнялись.

### C2.3b · Структурированные чтения

Стартовый HEAD #363 `5887d4e4fd24bd49199494b7d442cc8bbabbb117`. Все пять штатных проверок этого коммита прошли. Текущий статус CI привязан к [HEAD PR #363](https://github.com/senddownrain/mybrev/pull/363/checks). #203 меняет `DayEditor` и Proper persistence. В проверенных ветках B2 read paths пересечения с изменёнными файлами записи чтений не обнаружены. При соединении с #362 нужно сохранить его штатный список упаковки и отдельный `--direct-writer` список #363. Новые пункты C2.3b находятся только в списке кандидата.

Плоский редактор использует `buildParsedReadingPayload`. Он пересобирает `readingN`, `psalm`, `alleluia`, `sequence`, `gospel`, селекторы `_date` / `_feast` / `_period*`, `year`, `_variant`, `_dayId` и `_dayIds` на основе редактируемой формы и исходного документа. `setDoc` заменяет запись и ставит `updatedAt`. Для новой записи ID выводится из ссылки на день, периода или праздника либо генерируется SDK. Чтение на конфликт ID отделено от `setDoc`. В ветке `saveSets` `buildSetsPayload` также пересобирает плоские поля собственного `flatSet`, а `linkedProjectionUpdates` обновляет связанные документы отдельными `setDoc`. Web SDK сохраняет `snapshot.data()` в модели редактора. Получение серверной ревизии для нового маршрута потребует отдельного доверенного чтения при интеграции клиента.

`patchReadingSetText` принимает `action: 'save'`, `policyVersion: 'c2.1-1'`, `id`, `expectedUpdateTime: { seconds, nanoseconds }`, `setId`, `sectionIndex`, опциональный `alternativeIndex` и `text`. Ревизия берётся из snapshot Admin SDK. Изменяемый текст хранится без нормализации. Плоская форма использует существующий `projectSetToLegacy`, включая его обработку пробелов. Маршрут не принимает проекции или метаданные от клиента и поддерживает только замену непустого `text` в существующем наборе с текстом.

В транзакции маршрут повторно проверяет роль, точную ревизию источника и читает связанные документы. Для затронутых legacy-полей сверяет сохранённые значения с проекцией исходного набора. Расхождение блокирует весь commit. Маска источника содержит `massReadings` и изменившиеся поля его `flatSet`. В связанных документах обновляются только изменившиеся поля и `updatedAt`, документы с `projected: false` сохраняются. Маршрут проверяет итоговый payload всех планируемых записей и делает readback по маскам. Предел запроса — 100 связанных документов. При неизвестной форме, превышении предела или расхождении требуется отдельно проверить данные.

- Семь проверок `tests/reading-set-text-patch.test.mjs` прошли на Firestore Emulator v1.22.0 с Java 21 и текущим `firestore.rules`. Подтверждены атомарность, отказы по содержимому, ревизии и роли, неизменность полей вне маски, публичное чтение и запрет прямой анонимной записи. Проверку роли в транзакции выполнял реальный Firestore, внешняя callable-авторизация в тестах подменена. Для запуска на Windows использовалась локаль JVM `en_US` из-за отсутствующего в эмуляторе ресурса `ru_RU`.
- Выполнен один целевой smoke прежних кандидатов Office и новенн на том же Emulator. Изолированный `npm ci` прошёл, все три callable импортированы и отказались инициализироваться вне demo Emulator. ESLint и `git diff --check` прошли.
- HTTP-dispatch Functions Emulator, настоящая аттестация, миграция Web, старые клиенты на новом пути и C6 Rules cutover — **NOT TESTED**.

## Условия перехода

- **C1.2b**. Подключить реальную политику по контракту C2.2 к Publisher/Builder после проверок схемы и публичности. Связать версию политики и renderer с digest плана. Проверять итоговые записи и артефакты до seal и записи, сохранить preconditions, readback и resume. Утверждение и фактическое исполнение локального плана четырёх правок остаются отдельным шагом.
- **C6**. Согласовать судьбу каждого прямого пути и совместимость старых клиентов, затем проверить кандидат Rules в Emulator. Проверить сервисные учётные записи, разделение общедоступных и закрытых записей, отзыв доступа и offline-поведение. До утверждения порядка переключения прямые записи, разрешённые текущими Rules, сохраняются.

## C2.3c · Инвентарь, оставшиеся writers и подготовка C6

Стартовый HEAD `48f6a9b106e4b7d2ca102de560d549dae9a409bb`. Чтения и записи в production — 0/0, credentials в тестах нет. Ревизионный барьер C1.2b ещё не закреплён. Здесь нет второго маркера или lock. В Admin SDK есть одна точка подключения `checkReleaseBarrier()` в [`trusted-admin-write.mjs`](../../../scripts/lib/trusted-admin-write.mjs), она всегда сообщает `NOT INTEGRATED`.

**Инвентарь.** Единственный источник — [`writers.json`](writers.json). Из него генерируется [`WRITER_MATRIX.md`](WRITER_MATRIX.md) (path/role/revision/guard/test/compat/C6). [`tests/direct-writer-inventory.test.mjs`](../../../tests/direct-writer-inventory.test.mjs) падает, если появляется незарегистрированный Firestore writer V1-коллекций или guards. Тест также сверяет привязки npm и workflow, утверждения emulator-only, candidate и closed, а также актуальность матрицы. Живой writer со статусом unguarded или guarded может иметь только gate NO-GO. В инвентаре впервые учтён `yearOverridesAdminService.js` (`liturgicalYearOverrides`).

**Новые кандидаты** (только `--direct-writer`, demo Emulator). Каждый проверяет роль в транзакции, политику `c2.1-1` для итогового документа, точный `updateTime` или ожидаемое отсутствие, и делает readback:
- `saveOfficeBatch` — полный batch DayEditor: create, merge или sparse, плюс invitatoriums и completorium в одной транзакции. Удаления нет: редактор его не предлагает.
- `saveParsedReading` — плоское сохранение и создание. ID проверяется в транзакции, используется builder редактора.
- `saveNovenaDraft` и `unpublishNovena`.
- `writeYearOverride` — create, save, enabled и delete.

**Admin SDK.** Пять скриптов защищены общим хелпером: plan digest, маска, политика, preconditions, backup и readback. Это `cleanup-psalm-cadence-breaks`, `cleanup-fixed-day-intercessions`, `cleanup-reading-paragraphs`, `import-mass-english` и `normalize-prayer-legacy`. В последнем restore отказывает, если восстановленные данные не проходят политику. Для `import-hours-sources` `--apply` закрыт в коде.

**Проверки.** На Firestore Emulator v1.22.0 с Java 21 и текущими Rules: 65/65 (семь файлов, шаг добавлен в CI `draft-publication-emulator`). Также `test:prayer-normalization` 54/54, `test:novena` 20/20, `test:ordo` 236/236 и staged `--direct-writer`, который импортирует 8 callable. HTTP через Functions Emulator, настоящая аттестация, миграция клиентов, старые клиенты на новых маршрутах, Rules cutover, apply на реальных данных и batch больше 400 документов — **NOT TESTED**.

**Пробелы.**
- `saveParsedReading` отклоняет структурные наборы: для них есть `saveReadingSets`.
- Копия дня с полями вне `DAY_EDITOR_FIELDS` отклоняется.
- У коллекций Ordo нет реестра политики C2.
- `cleanup-psalm-cadence-breaks --apply` закрыт: потребителей `fixedDays` в Web, действующих Rules и Flutter не найдено.
- `import-mass-english` теперь завершается ошибкой, если документ уже существует.
- 32 пути со статусом `blocked` и причиной каждого — в матрице.

### C6 transition map

| Путь | Сейчас | C6-кандидат | Условие переключения |
| --- | --- | --- | --- |
| DayEditor | client batch, Rules admin | `saveOfficeBatch`, `patchOfficeText` | CAS C1.2b, адаптер за выключенным флагом, Rules deny для `days`, `liturgicalProperTexts`, `invitatoriums`, `completoriums` |
| ParsedReadingEditor flat | client setDoc | `saveParsedReading` | то же для `readings` |
| ParsedReadingEditor sets | client, не атомарно | `saveReadingSets`, `patchReadingSetText` | то же для `readings`; источник и проекции в одной транзакции |
| YearOverrides | client set, update, delete | `writeYearOverride` (`action: 'save'` + `operation`) | Rules deny; барьер уже в транзакции |
| Novena | client transaction | `saveNovenaDraft`, `publishNovena`, `unpublishNovena` | вне V1; адаптер передаёт digest |
| Legacy prayers, drafts, canonical | `priestContentControl/state` | уже барьер | окно через `lockUid` или `legacyWritesFrozen` |
| Admin SDK `transaction` | барьер в каждой транзакции записи | `writeWithReleaseBarrier()` | создан документ `contentReleaseControl/writers` |
| Admin SDK, REST и workflows `blocked` | operator, production environment | — | **NO-GO**: барьер или проверяемое закрытие на окно (G5) |

Trusted Publisher apply остаётся **BLOCKED**, пока каждый NO-GO путь из матрицы не участвует в барьере или не закрыт проверяемо.

## C2.3d · Общий барьер, упаковка и HTTP

Чтения и записи в production — 0/0. Deploy не выполнялся.

**Барьер.** [`release-barrier.mjs`](../../../scripts/lib/release-barrier.mjs) реализует сторону writer по контракту C1.2b из [#370](https://github.com/senddownrain/mybrev/pull/370) (`c4a6c6f6`, `REVISION_BARRIER.md`). Тот же документ `contentReleaseControl/writers` и та же схема 1, второго маркера нет. Отсутствующий, некорректный или замороженный барьер отклоняет запись. Успешная транзакция увеличивает `revision` ровно на один, no-op его не меняет. Подключены шесть V1-кандидатов и операторские скрипты `days`, `readings`, `prayers` со статусом `transaction`.

**Последствие для операторов.** Пока документ барьера не создан на live, `--apply` этих скриптов отказывает с `release-barrier-invalid`. Это требование контракта. Создаёт документ владелец C1.2b, не writer.

**Закрыто.** 21 разовый скрипт отклоняет `--apply` до чтения credentials, dry-run сохранён. Из них девять — публикации, завершение которых подтверждают журналы Actions, отчёты или запечатанная ревизия календаря. Доказательство указано у каждого пути в `writers.json`. Шаги apply в их workflow теперь завершаются ошибкой. Транспорт двух выпусков календаря открывается только на чтение.

**Импорты Ordo и миграции молитв.** `import-calendar`, `import-feasts` и `materialize-transfer-overrides` пишут контент, ревизию и барьер одной транзакцией. Если документ изменился после плана, не записывается ничего. `migrate-priest-access` и `prayer-import/apply` проверяют барьер и свой lock в каждом шаге. Publisher отказывается работать при занятом `lockUid`.

**Осталось 16 путей без барьера.** 7 клиентских ждут Rules C6 или cutover. 4 пути `canonicalCatalog` и 3 действующих публикатора нельзя подключить до создания живого документа барьера: остановятся сохранение молитв, выпуски и откат. По 2 REST-путям владелец решает, завершены ли они.

**Упаковка.** `stage-canonical-catalog-function.mjs` собирает два отдельных продукта. Штатный `canonicalCatalog` не изменён. `--direct-writer` пишет в `reports/direct-writer/callable-source`, не содержит `index.mjs` и отказывает вне `demo-*` с локальными эмуляторами. [`firebase.direct-writer.json`](../../../firebase.direct-writer.json) при deploy завершается ошибкой.

**HTTP.** Девять маршрутов проверены через Functions, Auth и Firestore Emulator: без токена, без App Check, не администратор, отозванная сессия, конфликт и успешная запись. Проверка обнаружила, что авторизация отклоняла `setEnabled` и `delete` в `writeYearOverride`. Теперь вид операции передаётся в `operation`.

**Проверки.** Команды для CI и число тестов — в `evening-v3/handoff/G4.md`. На `e9eab5c1`: Firestore Emulator 88/88. HTTP 16/16. Полный `npm test` 1683 pass, 43 skip (тесты эмулятора и браузера), 0 fail. ESLint без ошибок.

**NOT TESTED.** Настоящая аттестация App Check. Apply операторских скриптов проверен только в Firestore Emulator, не на копии реальных данных. Также не проверены корпус на соответствие политике, Rules и IAM на live.
