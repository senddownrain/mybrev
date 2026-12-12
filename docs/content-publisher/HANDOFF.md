# C1.1 Publisher Core

База `5ba5d4fb9d3ac487613f0723239c14ea22c184d2` включает A2 #358. Ветка `architecture/unified-content-publisher`. A1 #357 прочитан на `6cfcfa1753efd3ec5cacfb5c8399cf479b7e6bd7`, C2.0 #359 на `5b0ba586ff9eea5ae4e82227ab0770511c2d7293`. Оба PR остаются Draft. Отдельный файл Restart V2 `03_AFTER_GATES/C1_Unified_Publisher.md` отсутствует в доступных материалах. Для локальной реализации использована приложенная спецификация C1.1 и сверены A1 и C2.0.

## Локальный CLI

Запуск из корня репозитория на Node 22.13+ со встроенным `node:sqlite`. Для нового прогона выберите свободное имя `fixture-*`. Все выходные файлы находятся в игнорируемом Git каталоге `outputs/content-publisher/<state>/`. `plan` читает согласованный SQLite snapshot одной транзакцией. Для нового имени исходным snapshot служит встроенная синтетическая запись. Dry-run сохраняет отдельный файл плана и оставляет целевое состояние без изменений.

```powershell
node scripts/content/publisher/cli.mjs plan --state fixture-demo --task update --plan forward
node scripts/content/publisher/cli.mjs apply --state fixture-demo --plan forward --approved-sha <APPROVED_SHA> --apply
node scripts/content/publisher/cli.mjs status --state fixture-demo --approved-sha <APPROVED_SHA>
node scripts/content/publisher/cli.mjs rollback-plan --state fixture-demo --receipt-sha <APPROVED_SHA> --plan undo
```

Перед запуском замените `<APPROVED_SHA>` на 64-символьный `planSha256`, независимо переданный после просмотра `forward.plan.json`. SHA фиксирует одобренные байты. Авторизацию владельца должен обеспечить будущий CI/IAM. Для продолжения прерванной записи используйте `resume` с аргументами исходного `apply`. Для компенсации проверьте `undo.plan.json` и выполните `apply` с `--plan undo` и отдельным SHA этого плана. Статус `reconciliation-required` блокирует автоматическое продолжение.

Декларативное задание `update` лежит в [fixtures/update.json](../../scripts/content/publisher/fixtures/update.json). Собственное синтетическое задание можно поместить в `outputs/content-publisher/<state>/<name>.task.json` и выбрать через `--task <name>`. Входные JSON должны содержать точные UTF-8 байты JCS без BOM и завершающего перевода строки. Повторный запуск с тем же именем плана допускает те же байты. После изменения задания или baseline выберите новое имя и утвердите новый SHA.

## Пример результата

| Поле | Синтетический прогон |
| --- | --- |
| Маски в `forward.plan.json` | `days/fixture-day → laudesAnt1` и `liturgicalCalendarMeta/fixture-calendar → notesRevision` |
| Предусловия | Ревизия 1 для обеих записей, SHA-256 исходных документов, исходные значения полей |
| Квитанция применения | `releaseSeq: 2`, `parent.releaseSeq: 1`, `legacy.revision: 3`, `confirmedOperations: 2` |
| Квитанция компенсации | `releaseSeq: 3`, `parent.releaseSeq: 2`, `restoresReleaseSeq: 1` |

План и квитанция привязаны к реализации, имени локального состояния и точным байтам snapshot. Схема фиксирует полноту профиля из двух записей, версии проверки и guards, исходные ревизии, preimages, head/parent, хеши артефактов и локальные лимиты. Квитанция появляется после readback полей, ревизий, CDN head и байтов его артефактов.

## Переиспользование и временные интерфейсы

- Декодированная синтетическая запись суток взята из A1. JCS следует байтовому контракту A1. Чистые функции `planFieldPatch` и `applyPlan` из `scripts/liturgy/lib/field-patch.mjs` применяют маски после проверки точных значений и ревизии.
- SQLite фиксирует изменения legacy, CDN и журнала отдельными коммитами. Локальный mutex ограничивает окружение одним процессом записи, epoch отсекает устаревшие переходы. Каждая сторона сохраняет доказательство операции вместе с записью.
- C2 может подключить `checkContent(input, context)` с профилем `liturgical`, стадией `publish` и версией политики в seal. В C1.1 валидатор принимает точные строки синтетического примера. Проверка публичного состава и полноты guards выполняется отдельно.
- C3 может подключить поставщик кандидата `buildArtifacts({ documents, release })`, возвращающий версию контракта, байты манифеста и карту объектов. Publisher вычисляет `path/sha256/bytes`. Формат `c3-fixture-v1` описывает синтетический кандидат.

## Проверки и C1.2

```powershell
node --test tests/content-publisher.test.mjs tests/field-patch.test.mjs tests/firestore-snapshot-loader.test.mjs tests/ordo-approved-publisher.test.mjs tests/public-prayer-catalog.test.mjs
git diff --check
```

Production Firestore reads/writes: **0**. Firestore transactions, Emulator adapter и IAM/write-path coverage: **NOT TESTED**. После B6 сверить размеры и трафик, полноту селекторов, поведение Web/Flutter на разных поколениях и сохранность immutable URL при Hosting deploy. После утверждения A1 в C1.2 нужны проверяемый ревизионный барьер для всех writers, облачные preconditions и CI/IAM, интеграции C2/C3, проверка legacy SAFE CONTENT PATCH и отдельная проверка Hosting/staging. Пороги бюджета в C1.1 относятся к двум локальным записям.
