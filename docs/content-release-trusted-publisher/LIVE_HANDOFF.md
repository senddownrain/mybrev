# C1.2c · Publisher и первый выпуск V1

База C1.2b `9c7174b73eb9b75c6535eb9766376b035ff31390`. G5 #369 интегрирован на `4aeecd920187c1173277dafa64692817138ccb45`. C2 `c2.1-4`, раскладка A, корпус, клиенты и wire schema 1 сохранены.

## Как связаны проверки

- **Firestore.** `live-cli.mjs` использует общую state machine и транзакционные proofs. Профиль проверяет точную базу и service account, единый readTime, сгруппированные controls и legacy-индексы. Reserve закрывает существующий ревизионный барьер. Каждый шаг сверяет owner/fence, preimage и updateTime. Finalize требует полного Firestore readback и независимого Hosting readback. Ошибка оставляет окно закрытым. Локальный SQLite и связанная с ним закрытая папка сохраняются до выпуска и компенсации.
- **Legacy SAFE CONTENT PATCH.** Квитанция плана показывает числа расхождений живых строк с опубликованным legacy-индексом. Bootstrap сохраняет все прежние индексы. Последующий патч требует точного совпадения исходной версии каждой изменяемой записи с опубликованным индексом и сохраняет остальные хеши.
- **Hosting.** Канал и полный inventory берутся из API, basename версии и release resource сверяются до и после чтения. Подготовка создаёт полную версию сайта. REST upload получает SHA-256 gzip-байтов, Publisher одобряет SHA-256 исходных байтов. G5 guard сравнивает полное дерево. Он допускает code-only до первого V1 и сохраняет все прежние immutable paths после него. Попытка activation записывается до запроса. При потере ответа следующий вызов подтверждает тот же release marker по API либо переходит к reconciliation.
- **Bootstrap.** Firestore head отсутствует, Hosting inventory полностью доказан и namespace V1 пуст. Пустой task разрешён только для `releaseSeq=1`, `parent=null`. Требуется одобренный content version VERIFIED CORPUS. Сайт, конфигурация и корневой legacy-каталог сохраняются. Для первого выпуска записываются только управляющие документы и proofs. Контентная компенсация выпускается с новым seq.
- **Штатный Web workflow.** Code-only, rollback приложения и legacy refresh имеют явные режимы. Prepare и activation идут отдельными вызовами. Для legacy refresh требуется артефакт с одобренными байтами и SHA. Для rollback требуется одобренный предыдущий Web build. Оба режима сохраняют текущий V1. Исторические workflows Issue 198 и XI Sunday закрыты до выдачи credentials.

## Входы оператора

После отдельного закрытия облачных gates каждый вызов использует `node scripts/content/publisher/live-cli.mjs PHASE PRIVATE_DIRECTORY REQUEST_NAME REQUEST_SHA`. Файл `REQUEST_NAME.request.json` хранится в защищённом каталоге вне Git и имеет канонический JSON SHA-256. Фазы `plan`, `prepare`, `reserve`, `apply`, `resume` принимают один и тот же `stateId` и `releaseName`. `target` содержит projectId и databaseId. `principal` точно совпадает с явно предоставленным service account. `hosting.target` содержит siteId и channel. `hosting.baseline` содержит тот же target, versionId, releaseName и HTTPS origin, наблюдавшиеся для этого канала.

1. **Plan.** Передать `task` и отдельно подписанные `readApproval` / `readSha`. Для bootstrap task имеет `schemaVersion=1`, `edits=[]`, а `expectedContentVersion` совпадает с одобренной квитанцией корпуса. Для компенсации передать `previousSha` подтверждённой операции и исходные пары path/field в `fields`. Оператору передаются SHA Publisher и полного Hosting-плана. Приватные файлы плана и baseline остаются локально.
2. **Prepare.** Передать `publisherSha` и `hostingSha` после рассмотрения обоих планов. Зафиксировать полученный `versionId` и убедиться, что он FINALIZED. Подготовка не активирует версию.
3. **Reserve.** Добавить отдельно утверждённые `reserveApproval` и `reserveSha`. До первой транзакции проверяется точная подготовленная версия. После freeze считывается полный baseline.
4. **Apply.** Добавить отдельно утверждённые `applyApproval` / `applySha` и `activationApproval` / `activationSha`. Только активированный и полностью прочитанный Hosting release разрешает finalize. При сбое сохранить локальный журнал. Resume требует нового одобрения с фазой `resume` для того же Publisher SHA. Старые попытки Hosting наблюдаются по факту.

Firestore approval содержит `phase`, `target`, `principal`, `planSha`, `implementation`, `limits` и `expiresAt`. Для read-only plan поле `planSha` равно digest входа `{target,principal,hosting,stateId,task,previousSha,fields,expectedContentVersion}`. Отсутствующие task, previousSha и expectedContentVersion представлены null, fields — пустым массивом. Бюджет сверяется с `LIVE_LIMITS` из версии Publisher. Hosting activation approval содержит `planSha`, `versionId`, `exclusivityEvidenceSha` для I1 и `expiresAt`. В GitHub production environment дополнительно закрепляется один `HOSTING_APPROVED_RUN_ID`. Повтор workflow не отправляет activation.

Рабочие потолки рассчитаны на полный снимок и несколько повторных сверок. В них входят 6500 документов, 128 MiB закрытого снимка, 4 безопасных правки, 8 MiB на данные транзакции, 100 записей на проход и консервативный учёт до пяти транспортных попыток чтения. Hosting переносит до 40 000 файлов и 512 MiB дерева. Архив сохраняется целиком. При достижении границы нужен новый согласованный бюджет.

## Prayer Publisher V1

Для публичного каталога передать в `plan` дополнительный `prayerUid` уполномоченного администратора и включить его в digest входа readApproval. Требуются режим canonical и существующий родитель V1. Не смешивать с Office. Пример одной правки в `task` приведён ниже.

```json
{"schemaVersion":1,"edits":[{"kind":"prayers","id":"example","action":"update","patch":{"tags":["Old","New"]}}]}
```

Для `prayers` и `categories` поддержаны create и update по стабильным ID. Для новой молитвы нужны title, text, textFormat=mybrev-markdown, textFormatVersion=1 и ручной source. При назначении тегов передавать полный список, включая прежние. Канонический writer разрешает ссылки по реестру. Проверить ID тегов, членство, источники и полный diff до prepare.

Один атомарный шаг каталога ограничен 16 правками, одной категорией и 512 КиБ входа. План содержит число правок и операций writer. Отдельно учитываются контрольные записи, аудит и proofs. Общие лимиты и четыре правки Office сохранены. Дополнительно к полному снимку V1 нужен проход writer по каноническому каталогу при планировании и перед записью. Лимит прохода составляет 2500 чтений плюс controls и маркеры наборов. Закрытые строки этого прохода остаются внутри writer. Заранее подтвердить квоту с учётом повторных сверок и LIVE_LIMITS.

После SAFE CONTENT PATCH и подтверждения V1 сверить `releaseName.legacy.json` с `legacySha` из плана. Передать точные байты в режим `legacy-refresh`, который обновляет корневой `public-prayers-v1.json`. На общем DEV использовать [`--dev-legacy-refresh`](PRAYER_PUBLISHER_V1.md#корневой-legacy-alias-на-dev) с impersonation. Подтвердить полный Hosting inventory, актуальность V1 и каждый alias по его собственному дескриптору. При сбое refresh проверить фактический head и сохранённую отметку активации перед следующим действием.

Закрытая ветка CLI использует `protected-plan`, затем отдельно одобренный `protected-apply` или `protected-resume` с тем же publisherSha. До планирования проверить подписанные клиенты и штатно подготовить отдельный активный набор и одноимённый профиль с единственным allowedSets. В `clientEvidence.android` и `clientEvidence.ios` передать SHA-256 рассмотренных доказательств. CLI связывает их с планом. Подпись и поведение клиента проверяет оператор. Для readApproval использовать digest от `{binding,input}`, где binding содержит target, principal, implementation, clientEvidence, а input содержит uid из prayerUid, setId и edits из task версии 1. Передать одну новую категорию с parentId и prayerIds, упорядоченные новые молитвы с categoryIds и возрастающим order. На всех записях нужен одинаковый accessSets из одного элемента. Общие теги исключены.

Закрытый план остаётся в приватном `releaseName.protected.json`. Writer в одной транзакции проверяет барьер, профиль, проекцию прав и версию каталога, записывает закрытые документы и индексы и продвигает ревизию. После commit сверяются audit, digest и parity. Не запускать Hosting или публичный manifest для этого шага. После проверки изоляции отдельно разрешить выдачу кода через Access Sets V2 и передать его владельцу приватно.

Для компенсации сохранить каталог состояния, назначить новый releaseName, передать previousReleaseName и previousSha вместо task. Закрытый input для digest включает исходные edits, prior из сохранённого catalog и previousSha. Нужен свежий план и отдельные одобрения. Любая последующая несовместимая ревизия блокирует откат. Публичная компенсация восстанавливает объекты с новым seq и монотонной ревизией тегов. Повторить проверку legacy-refresh. Управление кодами остаётся отдельной операцией Access Sets V2.

Публикация из админки обновляет корневой `public-prayers-v1.json` в той же версии Hosting и теми же байтами, что и V1 alias. Отдельный `legacy-refresh` после неё не нужен.

## Cloud acceptance pending

До облачного вызова закрыть T1/T2, B1–B3, I1–I3 из G5. Затем отдельно подтвердить P1–P3 и H1–H2 на точных SHA, target и бюджете. API Hosting не поддерживает CAS по baseline версии. I1 должен закрыть все внешние пути активации. Native/App Check и cloud rollback остаются отдельными проверками C1/R1. Источники и критерии приведены в [G5 release gate](../backup-recovery/RELEASE_GATE.md).
