# C1.2a — Local Unified Integration

Интеграционная ветка `architecture/content-release-v1-integration` создана в существующем worktree от C1.1. Git включил закреплённые версии одним merge-коммитом `fc10eac2`, без конфликтов.

| Источник | Закреплённый SHA |
| --- | --- |
| main / A2 #358 | `5ba5d4fb9d3ac487613f0723239c14ea22c184d2` |
| A1 #357 | `6cfcfa1753efd3ec5cacfb5c8399cf479b7e6bd7` |
| C1.1 #360 | `ef5390bb1df92d2bc16b3208bc674c04aed1f09c` |
| C2.2 #359 | `75920cce94052af4ae29bec72886c48bd8940869` |
| C3.0 #361 | `775f002703312d66ca3b41c7a8d7db9ea205e50c` |

Удалённые refs совпали с заданием. Общий diff к main включает зависимые Draft PR. Собственные изменения начинаются с `4a427451` и `aa880434`.

## Воспроизведение

Node 22.13+ и зависимости из объединённого lockfile. Из корня репозитория в PowerShell выберите свободное имя `v1-*`.

```powershell
$cli = 'scripts/content/publisher/cli.mjs'
$local = @('--profile', 'v1-local-synthetic', '--state', 'v1-demo')
node $cli plan @local --task v1-antiphon --plan forward
# После просмотра плана задайте отдельно переданный одобренный SHA.
$approved = '<SHA forward>'
node $cli apply @local --plan forward --approved-sha $approved --apply
node $cli status @local --approved-sha $approved
node $cli rollback-plan @local --receipt-sha $approved --plan undo
# После независимой проверки плана компенсации.
$approvedUndo = '<SHA undo>'
node $cli apply @local --plan undo --approved-sha $approvedUndo --apply
node $cli apply @local --plan forward --approved-sha $approved --apply
```

Для неполного выпуска используйте `resume` с аргументами его `apply`. `status` показывает фазу, epoch и identity реализации из журнала. При смене кода незавершённый SHA требует ручной сверки. Сохраните локальную БД и план, проверьте фазу через `status` и для автоматического продолжения откройте их с той же версией кода, Node и lockfile. `reconciliation-required` требует отдельного решения после сравнения legacy, head и доказательств записей.

Планы, квитанции и SQLite хранятся в игнорируемом Git `outputs/content-publisher/v1-local-synthetic/<state>/`. Локальное задание читается как точный JCS UTF-8. Встроенный [v1-antiphon.json](../../scripts/content/publisher/fixtures/v1-antiphon.json) меняет один синтетический антифон. Повторный dry-run для уже применённого изменения возвращает `no-change` без плана или резерва. Отсутствие публичного изменения при компенсации блокирует её.

## Реализация

- [profile.mjs](../../scripts/content/publisher/profile.mjs) сохраняет профиль C1.1, [v1-profile.mjs](../../scripts/content/publisher/v1-profile.mjs) добавляет V1 со своим пространством имён и версией плана и state 2. У V1 есть 25 исходных записей в 13 коллекциях, четыре exclusion guards и отдельный allowlist из двух масок. Данные и права определяются синтетическим источником C3.
- Реальный C2 `c2.1-1` проверяет типизированные поля через C3 и целые итоговые Office, молитвы, категории и чтения через `assertDocumentContent` после публичной проекции. Реестр Office включает вложенные варианты и секции, C3 отдельно проверяет структуру правил и ссылки. Формат V1, Codec 1 и профиль A приходят из C3. Seal идентифицирует исходники, закреплённые и фактически установленные зависимости, версию рендера, политику, codec и профиль. В локальной модели каждая операция увеличивает ревизию и синтетический `readTime` на 1 мс, `publishedAt` вычисляется из итогового `readTime` и зарезервированного номера, записывается в seal и не зависит от часов процесса.
- C3 [verify.mjs](../../scripts/content/release-builder/verify.mjs) использует общий порядок проверок в двух режимах чтения. C1.2a использует синхронный режим SQLite. После подтверждения legacy Publisher проверяет фактически сохранённые immutable bytes и меняет pointer и alias в одной транзакции с проверкой epoch. Повторное чтение активных bytes проверяет структуру, хеши, lookup, alias и независимо пересобранную проекцию до выдачи квитанции. Старые manifests и objects хранятся по неизменным путям, разделяемые объекты записываются один раз.
- Локальные лимиты составляют 64 исходных документа, 2 операции, 64 файла, 32 выпуска, 512 KiB snapshot, 64 KiB план, 256 KiB артефакты, 15 секунд и 3 попытки на шаг. Форматные ограничения C3 действуют дополнительно. Это SQLite-симуляция раздельных коммитов legacy и CDN.

## Результат синтетического прогона

| Seq | Parent | Restores | Legacy revision | Content version | Manifest SHA |
| --- | --- | --- | --- | --- | --- |
| 1 | — | — | 1 | `349a434590dbcba207b9e57c3f7df179cd1aa6342d0e6b48037be494114ccb62` | `e9c096210c617eccc8410c199ca55592304488bab18f5429e69def69c2cf6386` |
| 2 | 1 | — | 2 | `ac0495d4eefd5306e3497e688215584719484565ccde31167abd122b315b290f` | `8b6bf186fa3521307d3f07e33f108c712772f0a0c5dabc01909ec25ebcfe6f18` |
| 3 | 2 | 1 | 3 | `349a434590dbcba207b9e57c3f7df179cd1aa6342d0e6b48037be494114ccb62` | `7249c008726f52f1ce5abcab460617ca94c4cba3c495e1b23a01156ec647aa6b` |

В `1 → 2` поменялся один shard `days/0e`, его SHA изменился с `fc6d661d6d3277b815f095adc89365117c787ca27110b3ceb3104efb2486a251` на `82fa34449896a86d67de144776de1837cec4b62043c0fad09b9a43b46d1cdecb`. Повторно использовано 16 объектов, включая календарь и lookup `08ba44441500542604c9cf3240563ae57fa70d67d06898d85191f653667a180b`. В `2 → 3` восстановлены все 17 SHA объектов исходного выпуска. Две квитанции. Повтор применения первого SHA до и после компенсации возвращает те же байты квитанции и делает 0 записей SQLite.

## Проверки и незакрытые этапы

```powershell
$env:C3_INTEGRATION = '1'
$env:C3_DEPENDENCY_ROOT = (Get-Location).Path
node --test tests/content-publisher.test.mjs tests/content-release-builder.test.mjs tests/content-release-integration.test.mjs tests/trusted-content-writer.test.mjs docs/content-release/fixtures/verify.test.mjs
$changed = git diff --name-only fc10eac2 HEAD | Where-Object { $_ -match '\.(mjs|js)$' }
node node_modules/eslint/bin/eslint.js @changed
git diff --check 5ba5d4fb..HEAD
```

Целевой набор дал 55 pass, 0 fail, 0 skip. Включены 21 проверка сквозной интеграции и точные байты A1. Прогоны использовали Node 22.13.1. Production reads = 0, production writes = 0, deployments = 0.

- **C1.2b, NOT TESTED.** После B6 Web/Flutter и решения владельца по A1 нужны доверенный Firestore snapshot с общей границей чтения, полный публичный допуск, облачные preconditions, ревизионный барьер всех writers, CAS/fencing, IAM/CI и отдельный Emulator adapter. Требуются проверка legacy SAFE CONTENT PATCH, legacy index/manifest readback, замеры storage/network/cost и release window.
- **C2.3.** Прямые Web и legacy writers, включая DayEditor, ParsedReadingEditor, новенны, legacy prayers/drafts и специализированные импорты. Исторический CRLF вынесен отдельно.
- **До C4/C5.** Подтвердить lookup, профиль A и паритет селекторов на согласованном публичном снимке. Проверить первую вечерню, Proper/Common, переносы, диоцезы, альтернативы и циклы. Для Flutter остаётся #184. Измерить клиентское окно 9 дней.
- **До staging/rollout.** B6, IAM/backup и staging, строгий Hosting gate и actual version/readback, сохранение immutable URL за 30 выпусков и 90 дней с pins, отдельно CSP Report-Only на 14 дней, отдельные D7/D8. Четыре одобренные редакционные правки C2.2 требуют нового согласованного снимка и отдельной публикации. Их исходные тексты и план в этой ветке отсутствуют.
