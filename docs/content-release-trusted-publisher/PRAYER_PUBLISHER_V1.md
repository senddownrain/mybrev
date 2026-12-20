# Prayer Publisher V1: инструкция оператора и готовность

Состояние на 2026-12-20. На DEV пройден закрытый цикл и публичный `plan`; публичная публикация проверена только на Emulator. **Не готово к production и ещё не принято на DEV.**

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
| `legacy-refresh` | Отдельное одобрение; оба alias содержат байты с `legacySha` |

### Закрытый набор

`protected-plan` → `protected-apply` (после обрыва `protected-resume`) с тем же `publisherSha`. Hosting и публичный manifest не запускаются. После записи проверить читателей: без доступа, priest, priest+marian, нужный профиль.

### Ошибки и откат

- Потерян ответ: только `resume` / `protected-resume`. Импорт повторно не запускать.
- Откат: новый `releaseName`, `previousReleaseName` и `previousSha` вместо `task`, свежий план и одобрения. Любая более поздняя несовместимая ревизия блокирует откат.
- Коды доступа Publisher не создаёт и не меняет.

## Что проверено

- Emulator: создание и изменение с сохранением source, восстановление после потерянного ответа, компенсация; закрытый пакет изолирован, перепроверяется при повторе и откатывается.
- Rules Access Sets V2, барьер релиза, прямые writers.

## Что не проверено

- Публикация public на DEV, CDN, legacy-refresh, чтение в DEV Web и Flutter.
- Новая активация неизменённых синтетических кодов после публикации на новых UID (только существующими Rules-тестами, не после прогона Publisher).
- Подписанные iOS/Android.

## Доступ к DEV

Для цели `malitounik-dev` `live-cli.mjs` не принимает ключ. Он берёт ADC-логин оператора и получает краткоживущие токены DEV service account (impersonation). `GOOGLE_APPLICATION_CREDENTIALS` должен быть не задан. `principal` в запросе и одобрениях — email этого service account. Для других целей порядок прежний.

Разовая настройка, выполняет владелец проекта. `OPERATOR_EMAIL` заменить на аккаунт оператора.

```bash
gcloud services enable iamcredentials.googleapis.com --project malitounik-dev
```

```bash
gcloud iam service-accounts create dev-publisher --project malitounik-dev
```

```bash
gcloud projects add-iam-policy-binding malitounik-dev --member serviceAccount:dev-publisher@malitounik-dev.iam.gserviceaccount.com --role roles/datastore.user
```

```bash
gcloud projects add-iam-policy-binding malitounik-dev --member serviceAccount:dev-publisher@malitounik-dev.iam.gserviceaccount.com --role roles/firebasehosting.admin
```

```bash
gcloud iam service-accounts add-iam-policy-binding dev-publisher@malitounik-dev.iam.gserviceaccount.com --project malitounik-dev --member user:OPERATOR_EMAIL --role roles/iam.serviceAccountTokenCreator
```

Роль Hosting нужна только публичной ветке. Перед прогоном:

```bash
gcloud auth application-default login
```

После приёмки снять `serviceAccountTokenCreator`. Во время прогона не пушить в `develop`: DEV workflow публикует тот же Hosting.

Ещё нужны UID DEV-администратора с правом `accessSetsV2`, режим canonical и реестр тегов в DEV.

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
| `admins/dev-publisher-operator` | `role: superadmin`, синтетический UID без учётной записи Auth. Удалить после приёмки |
| `priestContentControl/prayerTags` | реестр из 31 тега, уже стоящих на молитвах DEV |
| `contentReleaseControl/head` | релиз 1 с SHA, опубликованным на DEV CDN |
| `contentReleaseControl/writers` | открытый барьер релиза; DEV writers теперь его проверяют |

Чтение всего каталога DEV (68 МБ) на фазу расходует заметную часть суточной квоты Spark: публичный цикл с откатом лучше разносить на два дня.

## Конфликт требований: уже выданные закрытые наборы

Закрытая ветка принимает только набор, который:

- активен и не равен `priest` / `marian`;
- имеет одноимённый профиль с `allowedSets` ровно из этого набора;
- не входит ни в один другой профиль;
- получает **новую** категорию и только **новые** молитвы.

Если набор сестёр эўхарыстак уже выдан иначе (входит в несколько профилей, профиль шире, категория уже есть), Publisher откажет. Права и коды менять нельзя. Ослабление проверки — отдельное решение владельца; в этом PR оно не делается.

## Пакеты молитв (Этап B)

Исходных пакетов на рабочей машине нет; фактическое состояние production не читалось. Цифры взяты из прежних отчётов и не проверены.

| Пакет | Правок по отчётам | Укладывается в 16 правок / 1 категорию | Открытый вопрос |
| --- | --- | --- | --- |
| Салезианский | 7 создать + 1 привязать + категория, до 9–10 | да, одним шагом, если набор публичный | Публичный или закрытый. Закрытая ветка не умеет привязывать существующую молитву |
| Эўхарысцкі | 15 создать + категория = 16 | да, впритык, при объёме до 512 КиБ | Какой набор и профиль уже выданы |

Если пакет окажется больше, разбивка для публичного каталога: первый шаг создаёт категорию с первыми молитвами, следующие добавляют молитвы и передают полный `prayerIds`. Закрытая ветка дополнять существующую категорию не умеет.

## Отдельно для production

Согласие владельца на read-only baseline; закрытие gates T1/T2, B1–B3, I1–I3, P1–P3, H1–H2 ([release gate](../backup-recovery/RELEASE_GATE.md)); подписанный smoke iOS/Android; затем отдельное решение о выпуске.
