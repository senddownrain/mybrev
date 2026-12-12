# C1.2b · Wave 2

## Зафиксированные зависимости

| Владелец | Проверенный источник | Использование |
| --- | --- | --- |
| G1 | #367 HEAD `5c8a732bd07ad91712218fcb05aef549b12be2fb`, fixture `b14228b850bf86f3b248aa322dcf33f598adb418` | `prepareFixtureFiles()` проверяет полный SHA256SUMS `83e50c495d42ff3ff756a61e405d59d7a956c4459dabe940f544743248b2bf89` и прежний SHA входа seq 1 `3ee95d09719476de901c817d7df6556abcb811f9bc132a852f72e31ac04b71e1`. |
| G4 | #363 `e9eab5c1dae8e827615382d27a3dcdaaeaca22f9` | Берём точную реализацию стороны writer для проверки взаимодействия. Прежний stub был на `fa3b7067279ce8bc704998f545c753feabce7970`. |
| G7 | #366 `18af43aea1d61324c5443a0719ea4301356494fb`, проверенный HEAD `b62e6d00264ff7595003b01f92cfc6cf44b6a8ce` | Запрошенный commit — предок HEAD. Отличается только `MANIFEST.md`. Оба SHA содержат одинаковые кандидаты Rules и Hosting config. |
| G5 | #369 `b9ea108d89c5ca4d2dfd7d4cf413b4b3ec61e92d` | Retention helper закреплён на прежних байтах с SHA `de17a3296baa94235b35a5ee1771c51c6726d87739933a3fa538e23bf9a1c1ff`. Новый OWNER_ACTIONS фиксирует статус billing UNKNOWN и перечень условий владельца. |

[G1 HANDOFF](https://github.com/senddownrain/mybrev/blob/5c8a732bd07ad91712218fcb05aef549b12be2fb/docs/content-release-client-fixtures/HANDOFF.md) · [G1 EDGE_CASES](https://github.com/senddownrain/mybrev/blob/5c8a732bd07ad91712218fcb05aef549b12be2fb/docs/content-release-client-fixtures/EDGE_CASES.md) · [G7 Cloud evidence](https://github.com/senddownrain/mybrev/blob/18af43aea1d61324c5443a0719ea4301356494fb/docs/content-release-acceptance/CLOUD.md) · [G5 OWNER_ACTIONS](https://github.com/senddownrain/mybrev/blob/b9ea108d89c5ca4d2dfd7d4cf413b4b3ec61e92d/docs/backup-recovery/OWNER_ACTIONS.md)

## Стыковка с G4 и G7

Firestore SDK повторно вызывает callback с тем же объектом транзакции. Тест в Emulator принудительно возвращает retryable `ABORTED`, проверяет повторный callback, отклонение устаревшего ticket, отмену записей первой попытки и один bump. Новый ticket заменяет прежний и выдаётся после нового чтения барьера.

G4 подключил `checkReleaseBarrier(tx, db)` и `advanceReleaseBarrier(tx, ticket)` в своём пакете на `e9eab5c1`. Совместный тест берёт точные байты модуля G4. Транзакция G4 меняет тестовую групповую ревизию и общий revision. C1.2b отклоняет старый baseline, замораживает окно по свежему, G4 отказывает в той же базе и снова пишет после открытия. Путь, схема и атомарность совпали. Закрыто 12 исторических apply-маршрутов, 32 заблокированных пути по-прежнему требуют доказательства перед live. Групповые canonical и legacy writers сохраняют свой контракт и требуют привязки к общему окну. BulkWriter и отдельный preflight сами по себе окно не доказывают.

G7 уже использует `contentReleaseControl/writers.directWritesFrozen`, а C1.2b проверяет все поля и согласованность owner. У существующего Rules-документа без поля `directWritesFrozen` кандидат #366 сейчас подставляет `false`. Для окна G7 должен отдельно доказать запрет malformed marker и пересекающихся allow paths. Отсутствие документа вне rollout — отдельная совместимость, которую G7 сохраняет. Подтверждение production coverage G4/G7 ожидается. [Контракт](REVISION_BARRIER.md) · [G4 HANDOFF](https://github.com/senddownrain/mybrev/blob/e9eab5c1dae8e827615382d27a3dcdaaeaca22f9/docs/security/direct-writer-hardening/HANDOFF.md) · [G7 Rules](https://github.com/senddownrain/mybrev/blob/18af43aea1d61324c5443a0719ea4301356494fb/docs/content-release-acceptance/RULES.md)

## Схема источника

| Форма | Решение C3 |
| --- | --- |
| Устаревший day / Proper | Сохранять по ID с `_obsolete` и без lookup-селекторов. `_obsoleteReason` и `_supersededBy` остаются служебными. |
| Выключенные celebration / diocese override / year override | Пропускать при проекции, сохраняя исходный inventory. Ссылки из действующих записей всё ещё проверяются. |
| Readings без поля недели | Сохранять другие селекторы и исходное отсутствие поля. Явный `null` и `0` остаются разными query keys. |
| `_fromDayFields` | Сохранять массив только зарегистрированных Office-полей. Web и Flutter используют его при разрешении происхождения текста. |
| Nullable `bible`, `title`, `comment` раздела чтений | Сохранять `null`, которое уже пишет ParsedReadingEditor и принимает Flutter. Поля текста проходят прежнюю C2 проверку, форма `gospel` остаётся строгой. |
| `needs-review` в year overrides | Сохранять строку из действующего списка статусов Web. Оба движка применяют активные записи независимо от этого статуса. Ничего не подтверждать автоматически. |
| `_obsolete: true` в readings, смешанные week/day и day с feast + полным period | Блокировать как расхождение движков, включая day с валидной датой. |

Остальной корпус требует измерения и отдельных решений. Для `_calendarDate` в формате `ДД.ММ.ГГГГ` сначала сравнить фактические вызовы и зависимости обоих движков, затем проверить эквивалентность на тех же входных данных. `_id` и prayer import metadata исключать только по явной классификации полей. Пустой `_feast` требует доказательства эквивалентности отсутствующему селектору. `monday…saturday` требуют подтверждённого consumer и соответствующих C2 profiles. Не удалять `validFrom` и не расширять формы `gospel`, ранги, `_kind` и календарные якоря по одному экспортированному bundle. В отчёте о первом полном входе публиковать counts по правилу. ID и значения остаются в приватном отчёте.

## Read-only предложение для полного корпуса

`planCorpusReadOnly()` запечатывает project/database, implementation, порядок запросов, поля и численные пределы. `verifyCorpusReadTranscript()` проверяет согласованные read times, контрольные записи, каждую страницу, упорядоченные ID, курсоры, границы и наличие терминальной страницы для всех 17 scans. `verifyPrivateCorpusPayload()` сверяет точные приватные байты с digest и требуемыми минимальными полями guards. Полный capture нельзя выдать за доверенный, пока отсутствуют доказательства полномочий, происхождения байтов и покрытия особых форм.

1. Владелец отдельно утверждает точный SHA read-only плана, проект, базу, идентичность принципала, квоту и приватный каталог вне репозитория. До этого облачный транспорт отключён. Backup/restore для будущего apply подчиняется отдельным G5 gates.
2. Будущий отдельный read-only драйвер одним точечным запросом получает server `readTime` барьера. Этот ответ входит в 19 point reads. Зафиксировать время в приватном журнале и включить то же значение в каждый последующий `batchGet` и `runQuery`. Контрольные точки собирают глобальную и групповые ревизии, legacy current и indexes. Таймстамп должен оставаться в допустимом окне, а ответы подтверждать его с microsecond precision. [Firestore RunQuery](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/runQuery)
3. Пройти 13 source collections и 4 exclusion sources в порядке `__name__ ASC` через exclusive cursor без offset и без filter, скрывающего документы. В категориях guards запрашивать только ID, `tags`, `prayerIds`; в prayer guards только ID. Проекции сохраняют серверные updateTime. Страница на лимите требует следующей, даже если она пустая. Ввести покомпонентное доказательство полноты, включая документы legacy из V1, указанные в `contentManifest/current`. G4/G7 отдельно подтверждают, что четыре источника исчерпывают действующие правила exclusion.
4. Проводить запросы последовательно. До каждого списать из бюджета worst-case page limit или число point reads. Не повторять запрос с неизвестным результатом и не менять readTime посреди прогона. По исчерпании любого лимита остановиться, оставить отчёт `INCOMPLETE` и исключить использование как `FULL`. После сверки данных с приватными JCS digests отправлять G1 только SHA и агрегаты для registry, A/B и lookup.
5. Будущий доверенный профиль C3 открывать только по отдельно проверенному evidence, включая target, SHA read-only плана, snapshot digest, method, access/tag revisions, полный inventory, source projection и результат C2. Самостоятельно подписанный JSON, локальный импорт или изменённый synthetic profile такого допуска не дают. Нынешний C3 продолжает блокировать облачный профиль.

Предварительная модель — опубликованный Flutter bundle из 4044 записей как ориентир, 1000 guards как сценарий, 17 возможных пустых terminal queries, до 19 point reads. Оценка **5080 document reads**. Для одного согласования предложены 250 на страницу, до 6500 документов, 96 страниц, жёсткий потолок запроса в 7000 read units, 128 MiB закрытых данных и 20 минут. Эти значения требуют решения владельца. При запросах с одним range field `__name__` index entry reads обычно не тарифицируются. Пустой query стоит минимум один read. Повторный аудит, чтения G5 при восстановлении и egress в оценку не входят. Квота, тариф и стоимость региона остаются UNKNOWN. [Firestore billing](https://firebase.google.com/docs/firestore/pricing)

200 документов, 1 MiB и две операции принадлежат только профилю Emulator. Для реального Publisher лимит apply и полный production budget утверждаются после discovery, C3 A/B и наблюдений G5.

Проверяемый локальный вывод предложения из checkout фиксирует SHA реализации. Команда не выполняет запросы.

```powershell
node --input-type=module -e "import { v1Implementation } from './scripts/content/publisher/identity.mjs'; import { planCorpusReadOnly } from './scripts/content/publisher/corpus-read-plan.mjs'; const implementation = v1Implementation(process.cwd(), { emulator: true }); console.log(JSON.stringify(planCorpusReadOnly({ target: { projectId: 'ibreviaryby', databaseId: '(default)' }, implementation, limits: { pageSize: 250, maxDocuments: 6500, maxPages: 96, maxReadUnits: 7000, maxPrivateBytes: 134217728, maxMilliseconds: 1200000 }, estimates: { sourceDocuments: 4044, guardDocuments: 1000 } }), null, 2));"
```

## Hosting

[`hosting-version.mjs`](../../scripts/content/publisher/hosting-version.mjs) готовит version tree только из запечатанного плана Publisher и одобренных байтов. Проверяет alias, pointer, manifest и объекты через C3, проверяет архивные зависимости, запрещает менять immutable bytes и сохраняет все предыдущие immutable пути. Публикация полной карты сайта остаётся отдельной от подготовки namespace. Readback проверяет version ID и inventory до и после чтения, запрещает redirects и требует точного SHA/size каждой записи по несжатым bytes. Подготовка и readback проверены с локальным транспортом.

- **C1.2b** отвечает за Publisher SHA, approved namespace tree, детерминированную проверку mutable pointer/alias и exact byte readback.
- **G5** владеет загрузкой полной site version с обычным кодом, версией config, reviewed target, compare-before-activation, облачным version ID, rollback и сохранением immutable URL при code-only deploy. Должен предоставить read-only version metadata и scoped bytes без редиректов. Список на GC остаётся dry-run по политике G5.
- **G7** владеет независимой проверкой header/404/ETag, сжатия, immutable paths, совместимости alias и probe после отдельно одобренной активации. Требуются реальные response bytes и подтверждённое состояние Hosting; результат локального транспорта не является cloud readback.

Ветка не содержит Hosting deploy client. LIVE APPLY, Rules/IAM cutover и облачное чтение остаются BLOCKED. Production Firestore reads/writes 0/0, Hosting actions 0.

## Повторная проверка

Локально прошли 60 целевых регрессий, 7 тестов Firestore Emulator и ESLint изменённых файлов. Emulator использовал активный файл Rules. Интеграция schema и Hosting проверена на синтетических данных. Доказательство реальной Hosting version и новый CI отмечаются отдельно в #370.
