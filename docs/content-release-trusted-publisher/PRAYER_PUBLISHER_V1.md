# Prayer Publisher V1: инструкция оператора и готовность

Состояние на 2026-12-22. На DEV активен выпуск 2 (план `0230a2d1…`, manifest `4d6ecc73…`), барьер открыт. Публичные байты, DEV Web и V1-клиент Flutter проверены. Не сделан корневой `legacy-refresh`: до него выкладка DEV из `develop` останавливается на `DEV prayer aliases differ`. Повторять plan, reserve или apply этого выпуска не нужно.

Команды и поля запросов описаны в [LIVE_HANDOFF](LIVE_HANDOFF.md), раздел «Prayer Publisher V1».

## Порядок работы

Каждый вызов: `node scripts/content/publisher/live-cli.mjs PHASE PRIVATE_DIRECTORY REQUEST_NAME REQUEST_SHA`. Закрытая папка лежит вне Git.

Одобрение — это объект `{phase, target, principal, planSha, implementation, limits, expiresAt}`. В запрос кладутся объект и SHA-256 его канонического JSON. `phase` совпадает с фазой вызова (для `resume` — `resume`). Одно одобрение действует на одну фазу, цель, исполнителя, план и версию кода.

### Публичный набор

| Шаг | Что проверить перед следующим |
| --- | --- |
| `plan` (`readApproval`) | Список ID, create/update, категория, source, теги, число правок и операций, `publisherSha`, `hostingSha`, `legacySha` |
| `prepare` | Подготовленная версия Hosting совпадает с планом |
| `reserve` (`reserveApproval`) | Окно прямых записей закрыто этим планом |
| `apply` / `resume` (`applyApproval`, активация Hosting) | `current.json`, manifest, index и SHA объектов на CDN |
| `legacy-refresh` | Отдельное одобрение для корневого alias. Его байты должны совпасть с `legacySha`, а alias под `/content-release/v1/` — с дескриптором релиза V1 |

### Закрытый набор

`protected-plan` → `protected-apply` (после обрыва `protected-resume`) с тем же `publisherSha`. Hosting и публичный manifest не запускаются. После записи проверить читателей: без доступа, priest, priest+marian, нужный профиль.

### Ошибки и откат

- Порядок фаз и сохранение исходного `reserveApproval` закреплены в `release-runner.mjs`. Просроченную бронь без единой записи снимает фаза `cancel` с отдельным одобрением; если первая запись доказана, выпуск завершает `resume`.
- Потерян ответ: только `resume` / `protected-resume`. Импорт повторно не запускать.
- Откат: после успешного finalize взять актуальный Hosting baseline. Новый `releaseName`, `previousReleaseName` и `previousSha` вместо `task`, тот же приватный каталог с сохранённым состоянием, свежий план и одобрения. Откат выпускает следующий `releaseSeq`. Для компенсации провести отдельный `legacy-refresh` с её `legacySha`. Любая более поздняя несовместимая ревизия блокирует откат.
- Коды доступа Publisher не создаёт и не меняет.

## Что проверено

- Emulator: создание и изменение с сохранением source, восстановление после потерянного ответа, компенсация; закрытый пакет изолирован, перепроверяется при повторе и откатывается.
- Rules Access Sets V2, барьер релиза, прямые writers.

## Что не проверено

- Публикация public на DEV, переключение Web и Flutter на новый DEV-релиз, legacy-refresh и откат.
- Новая активация неизменённых синтетических кодов после публикации на новых UID (только существующими Rules-тестами, не после прогона Publisher).
- Подписанные iOS/Android.

## Доступ к DEV

Для цели `malitounik-dev` `live-cli.mjs` не принимает ключ. Он берёт ADC-логин оператора и получает краткоживущие токены DEV service account (impersonation). `GOOGLE_APPLICATION_CREDENTIALS` должен быть не задан. `principal` в запросе и одобрениях — email этого service account. Для других целей порядок прежний.

С текущим операторским ADC запрос к IAM Credentials возвращает `403 IAM_PERMISSION_DENIED` для `iam.serviceAccounts.getAccessToken`. Владелец может выдать `roles/iam.serviceAccountTokenCreator` только аккаунту оператора и только на существующем `dev-publisher`. `OPERATOR_EMAIL` заменить на email текущего ADC. По завершении окна владелец может снять этот binding.

```bash
gcloud iam service-accounts add-iam-policy-binding dev-publisher@malitounik-dev.iam.gserviceaccount.com --project malitounik-dev --member user:OPERATOR_EMAIL --role roles/iam.serviceAccountTokenCreator
```

Если нужен повторный вход именно под аккаунтом оператора:

```bash
gcloud auth application-default login
```

Текущий операторский ADC подтвердил `canonical` и совпадение Firestore head с CDN на релизе №1. Деплой DEV Hosting 2026-12-22 сменил версию после `reserve` релиза №2. С согласия владельца и после остановки прежнего Publisher одноразовая DEV-команда сверила неизменные с момента `reserve` барьер и журнал, `epoch=0`, пустой `proofs` и действующий Hosting. В одной транзакции она добавила отметку `cancelled` в журнал и открыла барьер при `revision=2`, `fence=2`. Firestore head и Hosting подтверждены повторным чтением. Доказательства и одноразовая команда сохранены локально вне Git.

Перед `plan` перепроверить canonical, открытый барьер и совпадение Firestore head с CDN. Подтвердить запас чтений и Hosting вместе с резервом на компенсацию. Во время окна приостановить публикации на общий DEV Hosting, включая деплой при push в `develop`.

Ещё нужны UID DEV-администратора с правом `accessSetsV2` и реестр тегов в DEV. План и approval привязаны к реализации: для нового CLI после добавления `--dev-legacy-refresh` нужен свежий `plan`, даже если родитель CDN всё ещё `releaseSeq=1`.

### Корневой legacy alias на DEV

После `apply` взять текущий `versionId` и release resource Hosting. Использовать `node scripts/content/publisher/hosting-workflow.mjs --dev-legacy-refresh` с `HOSTING_MODE=legacy-refresh`, `HOSTING_PRINCIPAL=dev-publisher@malitounik-dev.iam.gserviceaccount.com`, `HOSTING_BASELINE_VERSION`, `HOSTING_BASELINE_RELEASE`. В `RUNNER_TEMP` указать тот же закрытый каталог, где сохраняются отметки попыток активации. `HOSTING_LEGACY_FILE` указывает на `<releaseName>.legacy.json`, `HOSTING_LEGACY_SHA` равен `legacySha` этого плана. Сохранить точные байты файла из Publisher.

1. `HOSTING_PHASE=plan` печатает план замены корневого `/public-prayers-v1.json`. Сохранить `plan` в закрытом каталоге. Проверить, что остальные файлы совпадают с текущей версией.
2. `HOSTING_PHASE=prepare` с одобренным `HOSTING_PLAN_SHA` подготавливает полную версию. Сохранить `versionId` в `HOSTING_PREPARED_VERSION`.
3. `HOSTING_PHASE=activate` требует `HOSTING_I1_SHA`, `HOSTING_ACTIVATION_EXPIRES` и канонический digest `{planSha, versionId, exclusivityEvidenceSha, expiresAt}` в `HOSTING_ACTIVATION_SHA`. Во время активации удерживать согласованное окно. Если ответ потерян, передать сохранённый план в `HOSTING_REVIEWED_PLAN_FILE` и использовать `HOSTING_PHASE=readback`.
4. Проверить SHA корневого alias и отдельно проверить V1 alias по манифесту. В DEV Web открыть опубликованную молитву обычным читателем. Во Flutter проверить тот же переход через DEV V1 reader или тест контракта на тех же выпущенных байтах. Сохранить `releaseSeq`, SHA manifest, дескрипторы обоих alias и результат проверки читателей.

## DEV-прогон 2026-12-20

| Этап | Результат |
| --- | --- |
| Impersonation для Firestore и Hosting | работает |
| Закрытый пакет в `dev-alpha`: plan, apply, повторная сверка, откат | пройден, каталог 2 → 4, записи после отката удалены |
| Изоляция | анонимное чтение закрытых документов 403, публичных копий нет, CDN и алиасы не менялись, профили и коды не менялись |
| Публичный `plan` | пройден, релиз 2 поверх релиза 1, расхождений источника нет |
| Публичные `prepare`, `reserve`, `apply`, legacy-refresh, откат | не выполнялись |

Для закрытой ветки вместо доказательств по подписанным клиентам записан SHA-256 строки «подписанные клиенты не проверялись, синтетика DEV» (согласовано только для DEV). Приёмку клиентов это не заменяет. Новая активация кодов не проверялась: синтетических кодов DEV на этой машине нет.

По ходу найдены и устранены:

- Публичный пакет с ID, которые сортируются не в конце каталога, не проходил проверку релиза (`Alias diverges from release projection`). Записи теперь собираются в порядке путей.
- gRPC через прокси оператора не укладывался в 30 с на вызов. DEV-клиент использует REST; лимиты не менялись.
- `stateId` для live-запросов должен начинаться с `live-`.

Для Publisher в DEV созданы четыре служебных документа, которых засев `seed.mjs` не делает:

| Документ | Содержимое |
| --- | --- |
| `admins/dev-publisher-operator` | `role: superadmin`, синтетический UID без учётной записи Auth |
| `priestContentControl/prayerTags` | реестр из 31 тега, уже стоящих на молитвах DEV |
| `contentReleaseControl/head` | релиз 1 с SHA, опубликованным на DEV CDN |
| `contentReleaseControl/writers` | открытый барьер релиза; DEV writers теперь его проверяют |

Публичный CDN 2026-12-22 вернул `releaseSeq=1`, manifest `8476925833a818021dad7cd634689bc6eadd4b9b5a66af0690e293fe980a2c21`. Web reader верифицировал манифест, 17 объектов каталога и V1 alias. В каталоге 433 молитвы и 31 категория. Оба alias на этой базе совпали. Синтетический Flutter-контракт на `a35a404` подтвердил установку N→N+1→N+2, согласованность молитв и тегов и исключение закрытых записей из публичного кэша. Один тест нативного офлайн-каталога не дождался результата в групповом прогоне и прошёл отдельно.

Чтение всего каталога DEV давало около 68 МБ за проход. Суточная бесплатная норма Firestore — 50 000 document reads. Cloud Billing API уже сообщает `billingEnabled=true` для проекта. После отмены Monitoring показывал 14 чтений и 2 записи с начала суток. Перед запуском заново сверить метрики с учётом их задержки, оценить фактический объём полных чтений и зарезервировать бюджет компенсации.

## Конфликт требований: уже выданные закрытые наборы

Закрытая ветка принимает только набор, который:

- активен и не равен `priest` / `marian`;
- имеет одноимённый профиль с `allowedSets` ровно из этого набора;
- не входит ни в один другой профиль;
- получает **новую** категорию и только **новые** молитвы.

Если набор сестёр эўхарыстак уже выдан иначе (входит в несколько профилей, профиль шире, категория уже есть), Publisher откажет. Права и коды менять нельзя. Ослабление проверки — отдельное решение владельца; в этом PR оно не делается.

## Пакеты молитв (Этап B)

Оба локальных `candidate.json` и `task.json` найдены в приватных каталогах `backups/salesian-dry-run` и `backups/eucharistki-dry-run`. SHA файлов совпали с локальной приёмкой. Production-статус ждёт отдельно разрешённой проверки. Локальный snapshot молитв от августа слишком ранний для подтверждения публикации.

| Пакет | Состав кандидата | Категория | Проверка перед планом |
| --- | --- | --- | --- |
| Салезианский | Публичный. 7 create с источником «Уласныя малітвы айцоў салезіянаў», тег «Салезіянцы». У `cn_f041231580425a01` итоговые теги «Марыя» и «Салезіянцы» | `4fJ62GMI0O0j8RfhKxQr` | Сверить существующую категорию, тег `tag_883561d3e714d1982bccca141642cfb3`, новую семёрку по ID и содержимому. Проверить сохранность `cn_4a9292ed31e93d5b` и `cn_98e6cdf23d32cb44`. При частичной публикации спланировать только оставшийся diff |
| Эўхарысцкі | Закрытый `eucharistki`. 15 молитв по порядку 1–15, источник «Уласныя малітвы сясцёр эўхарыстак», без общих тегов | `pc_a951e3c35490d75bb963`, родитель `qUmzRwzqIfSPHc2eZURa` | Сверить наличие категории и молитв, текущий набор, профиль, `allowedSets` и его клиентскую проекцию. Проверить изоляцию от обоих публичных alias. При конфликте согласовать узкий выпуск в уже выданный набор с сохранением профилей и кодов |

Если пакет окажется больше, разбивка для публичного каталога: первый шаг создаёт категорию с первыми молитвами, следующие добавляют молитвы и передают полный `prayerIds`. Закрытая ветка дополнять существующую категорию не умеет.

## Отдельно для production

Согласие владельца на read-only baseline и отдельное решение о выпуске. По [release gate](../backup-recovery/RELEASE_GATE.md) остаются доказательства для итогового production SHA и цели: approval и credentials, backup/restore, изоляция писателей и эксклюзивность Hosting, проверка точного плана с бюджетом и облачные readback/rollback. Принятые локальные проверки Publisher, Emulator и Rules можно использовать как доказательства той же версии. Для закрытого пакета нужен signed smoke совместимых Android/iOS с соответствующим профилем. Последний iOS DEV workflow прошёл `verify`, но остановился на запросе сборки Codemagic с `JSONDecodeError`.

Production Release V2 принимает `content_patch` для Office. Для Prayer нужна явно одобренная публикация по Publisher, включая `SAFE CONTENT PATCH` для Firestore legacy-индексов и отдельный `legacy-refresh` для корневого CDN alias.
