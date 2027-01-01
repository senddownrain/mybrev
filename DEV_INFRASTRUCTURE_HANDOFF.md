# DEV-1 · Malitounik · 18.12.2026

**DEV** — [malitounik-dev](https://console.firebase.google.com/project/malitounik-dev/overview), № 1014733316034. Spark, billingEnabled=false, $0 в пределах квот. Firestore Native Standard (default), nam5 как в production, 6 индексов READY. Включены Anonymous и Email/Password. Чтение и активация кодов работают на Spark. Действующая функция редактора Web находится в functions-catalog и требует Blaze для облачного режима. [DEV-1.1](docs/dev-blaze.md). Storage, SMS и платные сервисы не подключались. Hosting [DEV](https://malitounik-dev.web.app/) пока содержит проверочную страницу и [CDN V1](https://malitounik-dev.web.app/content-release/v1/current.json).

| Репозиторий | main и тег dev1-baseline-20261218 | Передача |
|---|---|---|
| mybrev | `01f443012de20eafbfbe37b087ea63eb59b179c8` | [DEV-2](HANDOFF_DEV_WEB.md) |
| ibreviarybyapp | `78600554c9d7fb136bb1f5eed188c17dd98d89b8` | [DEV-3](https://github.com/senddownrain/ibreviarybyapp/blob/develop/HANDOFF_DEV_MOBILE.md) |

Теги фиксируют исходный код на момент разделения. Web Hosting и Android cloud build имеют успешные runs на этих SHA. Соответствие конкретному IPA в App Store не проверялось. В обоих репозиториях опубликован develop. Production ibreviaryby / com.prayerbook.app и магазины не изменялись. В develop убран default production из .firebaserc. Параметры DEV не переносить в production jobs.

Web, by.mybrev.playtest2026 и by.mybrev.testflight2026 зарегистрированы. Совпадают 3 SHA-256 тестового Android и Apple Team. На исходной регистрации нет SHA-1. Старые регистрации и подписи сохранены. App Check enforcement в новом проекте не включали. Правила DEV генерируются из действующих C6 без исключения legacyAdmin. Компилятор предупреждает о потенциальном null в проверке профиля. Проверены публичное чтение, отказ без grant, активация обоих кодов и отказ чужому профилю. Тестовые Auth users и их grants/claims удаляются после smoke.

## CI, права и действия владельца

- `gh` Admin в обоих репозиториях, Firebase CLI 15.28.1 и ADC работают. gcloud из локального SDK вне PATH без активного аккаунта проверен через процессный `CLOUDSDK_AUTH_CREDENTIAL_FILE_OVERRIDE` на локальный ADC. Дополнительный вход не нужен.
- `development` только develop, без reviewers. `production` только main, существующий mobile-production-android-cloud сохранён. DEV job проверяет клиентские регистрации и CDN. [Web CI](https://github.com/senddownrain/mybrev/actions/runs/50291368302) и [Mobile CI](https://github.com/senddownrain/ibreviarybyapp/actions/runs/50291391871) прошли.
- Провайдер `projects/1014733316034/locations/global/workloadIdentityPools/github-dev/providers/github-actions` ограничен owner ID 8506065, repository ID 596520022 / 690581669, push, refs/heads/develop, development и точным workflow_ref dev-infra.yml. На каждой SA только свой repository ID с roles/iam.workloadIdentityUser. `dev-web` и `dev-mobile` в домене malitounik-dev.iam.gserviceaccount.com имеют `projects/malitounik-dev/roles/devFirebaseClient` (чтение проектов и регистраций), Web дополнительно roles/firebasehosting.admin. Нет доступа CI к записям Firestore, IAM или production.
- **Перед Write второму разработчику** владелец переносит из repository secrets исходные значения в соответствующие environments и убирает общие копии после проверки потребителей. На Web это шесть VITE_FIREBASE_* из DEV-2, в production уже есть отдельный сервисный секрет. На Mobile это восемь имён из DEV-3. Привязать beta-release.yml и build-android-apk.yml к тестовому окружению только после перехода на DEV. Использовать отдельные полномочия магазинов для тестовых приложений. GitHub не возвращает значения существующих секретов, их перенос и изменение релизных jobs не выполнялись. [Риск Write](https://docs.github.com/en/actions/reference/security/secure-use).
- До этого оставить Read. Для работы через клиент IAM не нужен. При необходимости выдать devFirebaseClient только в DEV. Для серверной диагностики отдельно roles/datastore.viewer, редактирование контента предпочтительно через DEV Auth и роль в приложении. Не выдавать Owner, Editor, ключи SA или доступ к production. Перед совместными push защитить main Web (сейчас без защиты), проверять изменения workflows и ограничить force-push develop. Приглашения не отправлялись.

## Корпус и проверка

Исходный локальный Firestore-снапшот содержал только fixedDays. Использованы проверенные публичные экспорты. V1 seq 1 от 14.12.2026, профиль A, 13 коллекций и lookup с проверкой SHA-256, схем, связей и публичной проекции. Из assets/content Flutter добавлены songs, compendium, compendiumMeta, novenaDefinitions по закреплённым SHA-256. В DEV совпали все 17 счётчиков и 4512 документов, в том числе days 736, readings 821, prayers 433, songs 447. Повторный запуск дал 0 изменений. Закрытые записи только синтетические. Два новых кода хранятся у владельца в `~/.malitounik-dev/codes.json`, в Firestore только proofs и проекции. Исходные аккаунты, заметки, коды и закрытые тексты не импортировались.

Из mybrev на Node 22 после npm ci, рядом ibreviarybyapp указанного SHA. Для иного расположения передать `--bundle <assets/content>` и `--snapshot <каталог публичного V1>`. Не подставлять приватный бэкап. Для нового утверждённого выпуска обновить pin и хеши в scripts/dev/snapshot.mjs, использовать новый каталог для скачивания.

```sh
node scripts/dev/seed.mjs --fetch
node scripts/dev/seed.mjs
node scripts/dev/seed.mjs --diff
node scripts/dev/seed.mjs --apply
node scripts/dev/verify.mjs
node scripts/dev/verify.mjs --access --apply
gh run list --branch develop --limit 2
firebase apps:list --project malitounik-dev
```

Первая команда нужна только при отсутствии локального снимка. Она берёт неизменяемые публичные файлы Hosting, без запросов Firestore. Вторая полностью локальна. Diff читает только манифесты DEV через ADC. Apply синхронизирует изменённые строки, удаляет выбывшие ID предыдущего индекса и записывает DEV contentManifest последним. На время импорта исключить параллельное редактирование. После обрыва повторить apply. Изменения вне манифеста diff не обнаружит. Проверка с --access создаёт временных пользователей DEV.

Для подготовки CDN запустить `node scripts/dev/seed.mjs --site` в чистом checkout с локальным снимком и отсутствующим outputs/dev-site. До первой сборки Web этот каталог самодостаточен. Для следующего релиза сохранить прежние immutable paths и актуальную Web-сборку, заменить current.json и оба alias в полном дереве. Публиковать только полное дерево командой `firebase deploy --config firebase.dev.json --only hosting --project malitounik-dev`. Сверить current.json, manifest и SHA объектов. Правила и индексы отдельно — `node scripts/dev/rules.mjs`, затем `firebase deploy --config firebase.dev.json --only firestore --project malitounik-dev`. Production publisher и content:manifest для этой базы не запускать.
