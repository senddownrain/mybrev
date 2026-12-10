# C3.0 Content Release Builder V1

Статус **LOCAL ONLY**. База `5ba5d4fb9d3ac487613f0723239c14ea22c184d2` включает #358. Ветка `architecture/content-release-v1-builder`. Обновлённые HEAD зависимостей проверены через `git ls-remote`.

| Зависимость | Проверенный SHA |
| --- | --- |
| A1 #357 | `6cfcfa1753efd3ec5cacfb5c8399cf479b7e6bd7` |
| C2 #359 | `abf7c4b63f5ab3f27efb25ff56ccd85cd61c8700` |
| C1.1 #360 | `ef5390bb1df92d2bc16b3208bc674c04aed1f09c` |

На HEAD #359 Node API C2.1 сохраняет `POLICY_VERSION = 'c2.1-1'`. PR также содержит изменения writer C2.2. Builder подключает Node API. Файл Restart V2 из задания в доступных материалах отсутствовал.

## Порт

`createReleaseBuilder({ canonicalApi, policy, partitionProfile })` принимает реальный модуль C1.1 и реальный Node API C2.1. `buildArtifacts({ documents, release, snapshot })` принимает C1 map `path → {revision,data}`, где `data.id` совпадает с ID пути. `release` расширен фиксированным `publishedAt` и `catalogTagRevision`. Неиспользуемый `restoresReleaseSeq` опускается. `snapshot` несёт provenance, revision, readTime, инвентарь коллекций, ревизии guard и tag, четыре минимальные проекции исключений. Поддержан профиль `v1-local-synthetic`. Полный профиль блокируется до подключения доверенного загрузчика C1.2 и завершения проверки схем.

Выходные строки содержат точные UTF-8 байты JCS при передаче через `Buffer.from(str, 'utf8')`. Bundle включает `contractVersion`, `manifest`, `objects`, `pointer`, `alias`, дескрипторы `path / sha256 / bytes` и локальные версии профиля и политики. Alias использует прежний wire format и завершающий LF. Дата выпуска передаётся в manifest и alias. C1 canonical требует safe integers, корректный Unicode и глубину до 32. Входные байты принимаются как канонический envelope. Существующий loader Firestore snapshot использует `JSON.parse` и не сохраняет информацию о дубликатах ключей, поэтому его снимки не принимаются в выпуск как доказательство.

Все 13 коллекций V1 имеют явные реестры полей для поддержанного среза. Используются доменные валидаторы `app-content.mjs`, типы полей часов, правила сезонных вариантов, структура чтений, календаря и Ordo. Правила `publicPrayerRows` и wire-проекция `buildPublicPrayerCatalog` общие с Hosting. Builder проверяет оригинальные тексты через C2 и сохраняет их. Преобразования ограничены разрешёнными полями epoch ms, существующей нормализацией комментария/корневых расширений каталога, сортировкой полей-множеств и исключением перечисленных служебных полей. Кодек V1 использует тот же порог и префикс, что и Flutter bundle, с обходом UTF-16 и строгой проверкой таблицы, ссылок и бюджета раскрытия.

## CLI и проверка

Подготовка исходников зависимостей для Node 22.13+ из корня репозитория. Архивы извлекаются в Git-ignored каталог. Отдельная локальная интеграционная копия сохраняет исходные байты, включая canonical fixtures A1. В рабочую ветку зависимости не добавляются. Требуется штатный набор Node-зависимостей и `parse5@8.1.1` из lockfile C2.

```powershell
git fetch --no-tags origin refs/pull/357/head refs/pull/359/head refs/pull/360/head
$c3 = 'outputs/content-release/dependencies'
New-Item -ItemType Directory -Force $c3 | Out-Null
git archive --format=tar --output=$c3/a1.tar 6cfcfa1753efd3ec5cacfb5c8399cf479b7e6bd7 docs/content-release
git archive --format=tar --output=$c3/c2.tar abf7c4b63f5ab3f27efb25ff56ccd85cd61c8700 src tests/fixtures/html-content-policy.mjs
git archive --format=tar --output=$c3/c1.tar ef5390bb1df92d2bc16b3208bc674c04aed1f09c scripts/content/publisher scripts/liturgy/lib/field-patch.mjs
foreach ($archive in 'a1', 'c1', 'c2') { tar -xf "$c3/$archive.tar" -C $c3 }
```

Для альтернативного расположения исходников задайте `C3_DEPENDENCY_ROOT`. Если рабочий checkout после merge содержит нужные модули и fixtures, передайте корень checkout. Для совместимого локального запуска до merge использован локальный набор зависимостей C2 с `parse5 8.1.1`, `markdown-it 15.0.0` и `turndown 7.2.4`.

```powershell
node scripts/content/release-builder/cli.mjs demo A
node scripts/content/release-builder/cli.mjs demo B
node scripts/content/release-builder/cli.mjs build A 1
node scripts/content/release-builder/cli.mjs build A 2
node scripts/content/release-builder/cli.mjs verify A 3
node scripts/content/release-builder/cli.mjs delta A 1 2
node scripts/content/release-builder/cli.mjs rollback A
$env:C3_INTEGRATION = '1'
node --test tests/content-release-builder.test.mjs tests/liturgy-golden-cases.test.mjs tests/public-prayer-catalog.test.mjs outputs/content-release/dependencies/docs/content-release/fixtures/verify.test.mjs
node node_modules/eslint/bin/eslint.js --max-warnings 0 scripts/content/release-builder tests/content-release-builder.test.mjs
git diff --check
```

`demo` выполняет сборку 1, обновление 2 и подготовку rollback 3. `build`, `verify`, `delta` и `rollback` доступны по отдельности. Каталоги `outputs/content-release/fixtures/A` и `B` содержат отдельные `objects/`, `releases/` и `candidates/<seq>/current.json`. Alias хранится рядом с pointer-кандидатом. Повторный запуск проверяет байты существующих файлов. CLI записывает кандидатов. Атомарное переключение pointer выполняется только в тестовом каталоге с одним writer. Объекты и старые manifest сохраняются. Файловые lock-каталоги защищают локальные immutable пути во время записи. При аварийном завершении процесса сохранённый lock нужно осмотреть перед повторной записью.

Результат на каждом профиле совпал по логическим версиям. В начальном выпуске 17 объектов с lookup. Правка `laudesAnt1` заменила один shard размером 460 байт. Delta 1 → 2 составляет 4 496 байт с pointer и manifest. Delta 2 → 3 составляет 4 059 байт при наличии предыдущих объектов в кэше. Выпуск 3 восстановил все SHA объектов выпуска 1 и получил новый manifest. При повторном сравнении той же версии `contentChanged` равен `false`. Решение пропустить такой выпуск остаётся в C1.

Структурная проверка читает объекты по вычисленным путям, проверяет байты, схему, codec, projection shape, digest, полный lookup и согласованность alias. Локальный `verify` повторно строит ожидаемую проекцию с C2 и guards и сверяет её с сохранённым кандидатом. Целевой набор с закреплёнными исходниками прошёл **24/24**, включая A1, тест отказа при сбое до переключения и smoke C1.1. Автономные тесты проверяют codec, lookup и обязательность зависимостей. Без закреплённых модулей интеграционные тесты отмечены `NOT TESTED`. С `C3_INTEGRATION=1` их отсутствие приводит к отказу.
