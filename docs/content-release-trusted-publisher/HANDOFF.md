# C1.2b · Trusted Publisher

Дополнение по повторным транзакциям SDK, зависимостям G1/G5/G7, schema gaps, read-only бюджету и Hosting передано в [WAVE2_READINESS.md](WAVE2_READINESS.md). Таблица ниже фиксирует исходную приёмку C1.2b.

Одноразовый read-only сбор, проверка квоты и порядок передачи G1/G2/G3 описаны в [DISCOVERY_READ_ONLY.md](DISCOVERY_READ_ONLY.md).

Ветка `architecture/content-release-v1-trusted-publisher` основана на #362 `222a6663c4e65cbfc6fb47f16df8299971fa7570`. Merge `43b0d0c7` включает актуальный Web main `9572019d556c1ba19a5894b0e2e723db656647f5` с утверждённым A1 #357. HEAD закрытого A1 — `36cc3f5c495614ffd8fef4d9b621890bf8d13fdf`. B2 #364 уже в базе. Flutter CDN и #356 не входят в этот этап.

| Вход | Проверенный SHA |
| --- | --- |
| G4 writer registry и hook #363 | `fa3b7067279ce8bc704998f545c753feabce7970` |
| G1 общие fixtures #367 | `bac7d164eee1536e4cf0b051d9b5a9faf0b96f6d` |
| G7 Rules candidate и harness #366 | `ca845c64dfd22d6563e2b3f3bf824ac8e264f053` |
| G5 recovery drill #369 | `8880dde73385313e5ea55d5959b6a337b5a1e4ed` |

Первый checkpoint `4b73c91ed1df62472f2e9a7d27d87aba491ab05c` опубликован для согласования с G4. Он закрепляет один документ `contentReleaseControl/writers`, транзакционный `checkReleaseBarrier(tx, db)` и одноразовый `advanceReleaseBarrier(tx, ticket)`. Групповые маркеры остаются в контракте. [Точный контракт G4 и вход G1](REVISION_BARRIER.md)

## Результат

| Этап | Доказательство |
| --- | --- |
| 1 · VERIFIED, Emulator | `8b4ebdc5` подтвердил один Firestore SDK read-only transaction и точное равенство `readTime` всех get и запросов. Источник G1 — 71 запись из 13 коллекций, control documents и четыре полные проекции guards с field masks. Digest привязывает состав, данные и `updateTime`; actual readTime сохраняется с наносекундами. Вход и закрытые проекции остаются в приватном плане. |
| 1 · BLOCKED, live coverage | Реестр #363 содержит 81 запись, из них 39 `unguarded`, всего 52 с gate `NO-GO`. Открыты прямые DayEditor и ParsedReadingEditor (особенно создание и структурные операции), YearOverrides, guarded Admin SDK без общего barrier, незакрытые Admin SDK/REST/scripts/workflows. Существующие canonical/draft/legacy markers требуют связи с общим барьером, а не только проверки группы. Владелец G4 подтверждает каждый участвующий маршрут. G7 проверяет Rules, G5 закрывает операции с обходом Rules. [Реестр с полным списком](https://github.com/senddownrain/mybrev/blob/fa3b7067279ce8bc704998f545c753feabce7970/docs/security/direct-writer-hardening/WRITER_MATRIX.md) |
| 2 · VERIFIED, изолированный fixture | Тот же C1 state machine исполняет эффекты Firestore между короткими SQLite транзакциями. Firestore CAS связывает target, SHA, seq, fence, source and updateTime. Каждая транзакция с контентом фиксирует отдельное неизменяемое доказательство; readback сверяет точный updateTime записи с commit proof и полный frozen snapshot, включая состав, guards и grouped controls. Использован реальный классификатор `planPatchManifest`. В Emulator обновлены `contentManifest/days`, `contentManifest/liturgicalCalendarMeta` и `current` в старом wire format. |
| 2 · VERIFIED, локальные артефакты | Профиль A C3 и C2 `c2.1-1` используют точный вход G1. Manifest A для N — `95923422c8aff53ec8b30ab92dbbbfc6ef26a8cccf58b93c07ea4f2be7ef4708`; профиль B сравнивается по pinned fixture G1, manifest `f566943ff9c5665621590ac151292f24a220a5312600c995e745c9bbf5d9c490`; оба имеют `contentVersion e9858340c894952a65af6fc21d8ac0af4e37becb4c7e9017898eaf6d005776a9`. Антифон меняет ровно один shard. Совместный тест антифона и поля календаря проходит 1 → 2 → 3 и восстанавливает исходное содержимое при росте legacy versions 1 → 2 → 3. Replay возвращает прежнюю квитанцию при неизменном Firestore snapshot. |
| 2 · VERIFIED, recovery | После потери подтверждения Firestore один и тот же SHA возобновляется из заново открытого SQLite. Проверены прерывания до и после активации локального CDN и старый fence. Изменение состава между plan и freeze блокирует первую правку и переводит выпуск на сверку. G5 retention используется из закреплённого Git blob, сохраняются последние 30, 90 дней, текущий seq и pins, GC выдаёт только список. |

Выпуск в Emulator предполагает контролируемый изолированный demo target. За пределами этой модели **BLOCKED**. Ветка не включает изменения G4 writers, Rules, Hosting, клиентов, App Check и IAM. Проводить независимый G1/G2/G3 parity по закреплённым файлам, финальная интеграция остаётся за общим gate. До rollout флаг выключен.

## Воспроизведение

Node 22.13+ с repo lockfile, Firestore Emulator v1.22.0 с Java 21 на `127.0.0.1:8894`. Использовался текущий `firestore.rules`, JVM locale `en_US`. Получить read-only Git refs #367 и #369, если объекты отсутствуют.

```powershell
node --input-type=module -e "import { prepareFixtureFiles } from './scripts/content/publisher/emulator-fixture.mjs'; prepareFixtureFiles();"
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8894'
node --test tests/trusted-publisher.emulator.mjs
$env:C3_INTEGRATION = '1'
node --test tests/content-publisher.test.mjs tests/content-release-builder.test.mjs tests/content-release-integration.test.mjs docs/content-release/fixtures/verify.test.mjs
node node_modules/eslint/bin/eslint.js scripts/content/publisher tests/trusted-publisher.emulator.mjs
git diff --check
```

Пять тестов Firestore Emulator и 53 целевых регрессии прошли, пропусков нет. Для регрессий C3 использовались реальные закреплённые модули из объединённого checkout. Локальный CI не подменяет штатный CI Draft PR.

Для ручного прогона выберите новый demo project и новое локальное состояние. Seed вызывает только `create()` в Emulator. Тестовая БД и планы закрыты игнорируемым `outputs/`.

```powershell
node --input-type=module -e "import { readFileSync } from 'node:fs'; import { openPublisherEmulator } from './scripts/content/publisher/emulator-snapshot.mjs'; import { seedPublisherEmulator } from './scripts/content/publisher/emulator-fixture.mjs'; const db=openPublisherEmulator('demo-c12b-walkthrough'); try { await seedPublisherEmulator(db, readFileSync('outputs/c12b/source-synthetic-input-1.json')); } finally { await db.terminate(); }"
$cli = 'scripts/content/publisher/cli.mjs'
$local = @('--profile','v1-isolated-firestore-emulator','--state','emu-walkthrough','--project','demo-c12b-walkthrough')
node $cli plan @local --task emulator-antiphon --plan forward
# Задать SHA после независимой проверки плана.
node $cli apply @local --plan forward --approved-sha $approved --apply
node $cli status @local --approved-sha $approved
node $cli rollback-plan @local --receipt-sha $approved --plan undo
# Задать отдельный SHA компенсации после проверки.
node $cli apply @local --plan undo --approved-sha $approvedUndo --apply
node $cli retention @local --pins 1
```

`resume` принимает аргументы исходного `apply`. При `reconciliation-required` сохранить точный plan, SQLite и Firestore journal/proofs. Сопоставить owner, fence, revision и updateTimes на обеих сторонах перед ручным решением, окно остаётся закрытым. Если доказана только первая запись публикации из админки, а её сверка не может сойтись, оператор возвращает документы к запечатанным исходным значениям фазой `undo` (на DEV: один запуск задания `dev-publisher` с `PUBLISHER_UNDO=<ID публикации>`). Она проверяет владельца окна, доказательство и время каждой записи, неизменность manifest и отсутствие активации Hosting, иначе ничего не пишет. После неё те же правки планируются заново. Удалять состояние для повтора разрешается только для одноразового изолированного fixture с повторным seed в новом demo project.

Ошибка до первой записи обрабатывается так. Правки, которые не проходят правила публикации, сразу возвращаются редактору с названием поля. Если те же правила не проходит уже опубликованное содержимое (`source-content`), это работа оператора, правки остаются в очереди. Остальные сбои повторяются. После 12 неудачных попыток до первой записи правки возвращаются редактору, после первой записи продолжается только тот же выпуск. Правки без эффекта для читателей возвращаются с пометкой, выпуск не создаётся. В журнале видны фаза, её длительность, код проверки и поле в форме `collection.field`, без ID и текстов.

Лимиты Emulator: 200 исходных и guard документов на согласованное чтение, 1 MiB snapshot, 20 секунд на чтение, до 2 операций, до 512 KiB plan, 3 попытки на шаг и 120 секунд orchestration. Форматные лимиты C3 и ограниченный SQLite архив наследуются от C1.2a. Реализация Firestore SDK и обоих портов входит в identity.

## Gate владельца

**Вердикт NEEDS REVIEW для кода, BLOCKED для LIVE APPLY.** Production Firestore reads/writes = 0/0, deployments = 0. [G5 release gate](https://github.com/senddownrain/mybrev/blob/8880dde73385313e5ea55d5959b6a337b5a1e4ed/docs/backup-recovery/RELEASE_GATE.md)

- Согласовать контракт с G4/G7 и подтвердить все маршруты на реальном инвентаре, включая Admin SDK. Реальный Rules cutover и IAM **NOT TESTED**.
- G5 утверждает точный SHA и target, подтверждает reviewed manual gate, изолированный backup/restore, бюджет чтений, записей, storage/traffic и rollback. В этой ветке нет утверждённого live-бюджета, live-адаптера или реального Hosting rollback. Публичный beta smoke и отложенные B5/WIF не закрывают эти требования.
- Четыре правки C2.2 остаются отдельным планом после согласованной сверки. G5 подтверждает legacy readback и immutable URL после code-only deploy. G1/G2/G3 подтверждают полноту селекторов и совместимость обоих клиентов, G6 отвечает за App Check, G7 за финальный Rules и E2E gate.
