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

Результат на каждом профиле совпал по логическим версиям. В начальном выпуске 17 объектов с lookup. Правка `laudesAnt1` заменила один shard размером 460 байт. Delta 1 → 2 составляет 4 496 байт с pointer и manifest. Delta 2 → 3 составляет 4 059 байт при наличии предыдущих объектов в кэше. Выпуск 3 восстановил все SHA объектов выпуска 1 и получил новый manifest. При повторном сравнении того же manifest `contentChanged` равен `false`, расчёт учитывает только возможное тело pointer. Решение пропустить выпуск с прежним содержимым остаётся в C1.

Структурная проверка читает объекты по вычисленным путям, проверяет байты, схему, codec, projection shape, digest, полный lookup и согласованность alias. Локальный `verify` повторно строит ожидаемую проекцию с C2 и guards и сверяет её с сохранённым кандидатом. Целевой набор с закреплёнными исходниками прошёл **24/24**, включая A1, тест отказа при сбое до переключения и smoke C1.1. Автономные тесты проверяют codec, lookup и обязательность зависимостей. Без закреплённых модулей интеграционные тесты отмечены `NOT TESTED`. С `C3_INTEGRATION=1` их отсутствие приводит к отказу.

## Замер профилей days

Источник — отслеживаемый Flutter bundle на `4829499cec3a46c656417c8a82bdf52ca0094482` от 21.10.2026 и его gzip/string-table codec в `lib/content/content_bundle.dart`. Срез 13 коллекций V1 содержит 3 693 документа, включая 736 `days`. В нём отсутствуют доказательства согласованности, полный комплект guards и публикационная проверка C2. Проба применяет упаковку V1 к байтам bundle и выводит только статистику, без записи объектов. Для сравнения размеры пересчитаны на gzip level 6. Legacy bundle того же среза занимает 23,05 MB raw и 4,68 MB gzip.

```powershell
node scripts/content/release-builder/benchmark.mjs <локальный-клон-ibreviarybyapp> 4829499cec3a46c656417c8a82bdf52ca0094482
```

Числа ниже в десятичных kB/MB. Общий hard limit применяется в KiB/MiB.

| Показатель | A · 6 bits days | B · 5 bits days |
| --- | ---: | ---: |
| Объекты коллекций + lookup | 150 + 1 | 118 + 1 |
| Все shard, raw / gzip | 49,27 / 10,42 MB | 45,24 / 9,56 MB |
| Shard `days` | 64 | 32 |
| `days`, raw / gzip | 36,78 / 7,49 MB | 32,76 / 6,63 MB |
| `days`, min / median / max raw | 330,3 / 553,4 / 906,4 kB | 570,8 / 1 040,1 / 1 343,1 kB |
| `days`, min / median / max gzip | 68,7 / 113,1 / 180,6 kB | 118,1 / 208,7 / 269,7 kB |
| Наибольший раскрытый shard | 1,51 MB | 2,38 MB |
| Shard свыше 256 KiB gzip, отказы по hard limits | 0 / 0 | 1 / 0 |
| Lookup, 1 840 селекторов, raw / gzip | 134,5 / 18,8 kB | 134,5 / 18,8 kB |
| Manifest, raw / gzip | 20,0 / 7,8 kB | 16,2 / 6,4 kB |
| Полная загрузка, raw / gzip, расчёт уникальных GET | 49,43 / 10,45 MB, 153 | 45,40 / 9,59 MB, 121 |
| Изменённый shard `advent-w2-d5`, raw / gzip | 658,5 / 133,2 kB | 1 039,1 / 208,4 kB |
| Оценка patch с pointer + manifest, gzip, GET | 141,1 kB, 3 | 214,8 kB, 3 |
| Оценка первого открытия Часов, raw / gzip, GET | 4,37 / 0,85 MB, 20 | 5,71 / 1,12 MB, 20 |
| Оценка офлайн-окна Часы + Чытанні, raw / gzip, GET | 17,33 / 3,62 MB, 53 | 23,10 / 4,78 MB, 50 |

Размеры файлов и изменённого shard измерены. Оценки GET и сети предполагают пустой кэш. Для 10.12.2026 и окна 09–17.12.2026 в Минско-Могилёвской архиепархии проба использует текущие функции Ordo, calendar/Hours base, ветки period/fixed/dynamic/Proper и адаптер запросов чтений. Это расчёт возможного набора ответов. Фактический запросный граф будущего клиента, приоритеты загрузки, транспортные заголовки и перераспределение по проверенной публичной проекции **NOT TESTED**. Полный агрегат замера сохранён локально в `outputs/content-release/bundle-size.json`.

Для первого релиза рекомендован **A**. В пробе он даёт меньший shard для правки, меньший объём первого открытия и запас до gzip-предупреждения. Профиль B уменьшает полную загрузку примерно на 0,86 MB gzip и на 32 GET. Выбор требует утверждения после замера согласованного публичного снимка.

## Что нужно для C1.2 и C4/C5

- Локальный `firestore-snapshot` от 27.08.2026 содержит только `fixedDays` (743 записи). `firestore-snapshot-prayers` от 28.08.2026 содержит только `prayers` (85 записей). Нет единого read barrier для 13 коллекций V1, `prayerCategories`, `priestProtectedCategories`, `priestProtectedPrayers`, `protectedCategories`, `protectedPrayers`, контролей перехода/ревизий и публичной ревизии тегов. Обязателен согласованный вход от доверенного загрузчика C1.2 с этими доказательствами, строгим разбором исходных байтов, проверкой актуальности и ограничением доступа к закрытым guard-проекциям.
- Сверить реестры полей и вложенных форм с утверждённым полным снимком. В частности проверить legacy-варианты селекторов и статус годовых переносов, полные ветви структурированных чтений, аудиторские поля календаря, покрытие ссылок на Proper/Common и tag-метаданных. Сейчас синтетический профиль блокирует незарегистрированные варианты. Отдельно сопоставить candidate lookup с реальными Web query и кешированием при Первых вечернях, переносах, диоцезах и всех циклах чтений. Зелёные golden cases и паритет поддержанных селекторов на fixtures не доказывают полноту production lookup.
- В C1.2 заменить `c2-test-only-v1` реальным Node checker и закрепить policy/renderer/guard/codec/contract/partition versions в seal. Заменить fixture provider и двухфайловый `artifactIndex` проверкой V1. Независимо вычислять исходные SHA и длины всех файлов, выводить пути, проверять alias, связь pointer/manifest/objects, повторять публичную проекцию по доверенному снимку, сравнивать наборы и запрещать лишние объекты.
- В C1.2 расширить `release` полями `publishedAt` и `catalogTagRevision`, опускать fixture `restoresReleaseSeq: null`, заменить двухзаписочный allowlist и лимиты конфигурацией V1. Не резервировать лишний seq для неизменившейся логической версии. Проверить readback, idempotency, recovery, CAS и rollback под действующей политикой/guards. Сохранить регрессии C1.1. Smoke достиг реального C1.1 provider-порта, затем штатный fixture `artifactIndex` отклонил несовместимый V1 bundle. Полный C1 apply **NOT TESTED**.
- До C4/C5 владелец подтверждает A1, partition-профиль, lookup и общие fixtures. Для Flutter также требуется #184. Три старых якоря и HTTP-ссылка из журнала C2.2 остаются блокерами для затронутого выпуска до утверждённых исправлений. В новых исходниках C2 политика сохранена без исключений. [Обоснование C2.2](https://github.com/senddownrain/mybrev/blob/abf7c4b63f5ab3f27efb25ff56ccd85cd61c8700/docs/security/html-sanitization/HANDOFF.md)
- До staging нужны B6, доверенные writers C2.2, C1.2, CI/IAM/backup и отдельное согласие владельца. План Hosting предусматривает перепроверяемый pointer, immutable manifest/objects, JSON Content-Type, 404 без SPA fallback, хранение объединения последних 30 выпусков, всех выпусков за 90 дней и pins. GC только dry-run с отдельным решением на удаление.

Production Firestore reads/writes **0**. Полный production-корпус, трафик и цена, legacy apply, клиенты, staging и CI на удалённой ветке **NOT TESTED**. GitHub API вернул 401 для сохранённой CLI-сессии. Draft PR требует разрешения владельца на отправку и действующей аутентификации. Реализация хранится в локальной ветке, её текущий HEAD показывает `git rev-parse HEAD`. Первые два блока зафиксированы в `a47b97e6` и `6d194ce6`.
