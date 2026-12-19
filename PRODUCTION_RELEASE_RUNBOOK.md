# Малітоўнік · Production Release V2

## Обычный выпуск

Владелец запускает [Production Release V2](https://github.com/senddownrain/mybrev/actions/workflows/deploy-firebase-hosting.yml) на `main` после продвижения проверенных изменений из `develop`. Выберите Web, Android, iOS в любой комбинации, для iOS укажите публичные `ios_notes`. Включённый `dry_run` даёт только тесты. Для выпуска снимите флажок.

Проверьте Summary с целями, SHA, версиями и хешами. Один раз нажмите **Review deployments → production → Approve and deploy** в течение 6 часов. Только job `deliver` использует production. Проверьте результат Hosting, затем Play и Apple. Магазины проводят внешнее рассмотрение. После допуска запрошен публичный выпуск.

Контент отдельно или вместе с платформами — публичный `content_patch` вида `{"schemaVersion":1,"edits":[{"kind":"set","path":"days/DOCUMENT_ID","field":"laudesAnt1","value":"<p>Тэкст</p>"}]}`. Для content-only снимите все флажки платформ. До четырёх существующих полей Office. V1 Publisher валидирует SAFE CONTENT PATCH, резервирует barrier, обновляет legacy manifest и V1, проверяет readback до завершения. Массовое обновление, схема и bootstrap вне этого процесса.

## Порядок включения для владельца

### A. Закрыть доступ в обход main

| Где | Что установить |
|---|---|
| [Web rulesets](https://github.com/senddownrain/mybrev/settings/rules) · [Mobile rulesets](https://github.com/senddownrain/ibreviarybyapp/settings/rules) | **Active**, только `main`. **Require a pull request before merging**, approvals **0**, **Require status checks to pass** с актуальной веткой (Web — `Lint & Build`, Mobile — сохранить `Flutter Settings contract`). **Block force pushes**, **Restrict deletions**, без bypass. Отдельно **Restrict updates** с исключением для владельца **For pull requests only** (Repository admin, если он единственный admin). |
| [Web production](https://github.com/senddownrain/mybrev/settings/environments/24742952230/edit) уже настроен · [Mobile production](https://github.com/senddownrain/ibreviarybyapp/settings/environments/31283259862/edit) для резервных сборок | **Selected branches and tags → branch main**, без тегов. **Required reviewers → senddownrain**. **Prevent self-review** и **Allow administrators to bypass configured protection rules** выключить. V2 запрашивает только Web production. |
| [Web development](https://github.com/senddownrain/mybrev/settings/environments/31283249676/edit) · [Mobile development](https://github.com/senddownrain/ibreviarybyapp/settings/environments/31283254756/edit) | Оставить только branch `develop`. Исключить доступ DEV-ключей и Codemagic к production. |
| [Mobile secrets](https://github.com/senddownrain/ibreviarybyapp/settings/secrets/actions) | Write может запросить все восемь repository secrets. Проверить `ANDROID_*` и Play у beta-release и build-android-apk (тестовый пакет), старые ASC-ключи. Перевести потребителей на ограниченные ключи, ротировать прежние. После переноса резервной подписи вывести [старое окружение](https://github.com/senddownrain/ibreviarybyapp/settings/environments/30757922378/edit) из эксплуатации. |
| [Web variables](https://github.com/senddownrain/mybrev/settings/variables/actions) · [Web secrets](https://github.com/senddownrain/mybrev/settings/secrets/actions) | `PROD_WEB_FIREBASE_CONFIG` — публичный Firebase Web SDK JSON с apiKey, authDomain, projectId, storageBucket, messagingSenderId и appId. Сверить App Check и MYBREV_WEB_ANALYTICS_ENABLED. Проверить потребителей старых ключей. Ключ C6 Rules оставить в production без прав Hosting и записи данных. [Пустое окружение](https://github.com/senddownrain/mybrev/settings/environments/31296585564/edit) убрать после проверки ссылок. |

### B. Web-only dry-run

До продвижения #378 через `develop` в default branch `main` проверять локально. По тому же пути в Actions пока доступен старый workflow. После разрешённого продвижения убедиться, что имя **Production Release V2**. Выбрать только Web и `dry_run`. Ожидается один зелёный `plan` с demo-mybrev-ci без OIDC, production secrets, approval и публикации.

### C. Первый Web release после отдельного согласования

- Один WIF pool `prod-release`, provider `github`, issuer `https://token.actions.githubusercontent.com`. Вывести точные google.subject и attribute condition без подключения к облаку
  ```sh
  node --input-type=module -e "import {subjectMapping,condition} from './scripts/content/publisher/production-authority.mjs';console.log(subjectMapping,condition)"
  ```
- Два SA без ключей. На каждом единственный **Workload Identity User** с префиксом `principal://iam.googleapis.com/projects/344097781816/locations/global/workloadIdentityPools/prod-release/subject/`. Для `prod-reader` добавить `repo:senddownrain/mybrev:ref:refs/heads/main`, для `prod-publisher` — `repo:senddownrain/mybrev:environment:production`.
- Обоим дать чтение Hosting, IAM проекта и предков, ролей, provider, политик и списка ключей обоих SA. Активация только publisher. Закрыть старые пути деплоя и дождаться истечения токенов. Конфликтующие права Owner/Editor и impersonation блокируют I1. При отказе остановиться, сохранить доступ владельца и проверить права. Ручных I1 и HOSTING_APPROVED_RUN_ID нет.
- `PROD_BUCKET` — имя закрытого GCS bucket в ibreviaryby. **Uniform**, **Public access prevention → Enforced**, retention ≥ 24 ч, ограниченный lifecycle. Обоим чтение metadata. Reader создаёт планы, publisher читает планы и пакеты, создаёт квитанции и журнал. Без удаления, перезаписи и доступа разработчиков, включая унаследованные права.
- Выбрать только Web без dry_run. Сверить baseline, SHA и доступный rollback до approval, затем readback, Firebase init и V1 smoke. `PROD_CONTENT_ENABLED` оставить выключенным до проверки квоты, backup, barrier и изоляции писателей Firestore.

### D. Mobile после DEV-3

Продвигать #201 только после DEV-3. Изменения tool/release при слиянии в develop запускают DEV delivery. Сохранить build-only `ios-production-build` без publishing из #200. При отсутствии изоляции Codemagic не включать iOS.

- WIF subject `mobile-sign` напрямую получает чтение metadata бакета, создание store.tar и Secret Accessor только на `PROD_ANDROID_KEYSTORE_BASE64`, `PROD_ANDROID_KEYSTORE_PASSWORD`, `PROD_ANDROID_FIREBASE_JSON_BASE64`, `PROD_CODEMAGIC_API_TOKEN`. Сохранить действующий upload key.
- [Web production secrets](https://github.com/senddownrain/mybrev/settings/environments/24742952230/edit) — `PROD_PLAY_JSON_BASE64`, `PROD_ASC_KEY_ID`, `PROD_ASC_ISSUER_ID`, `PROD_ASC_PRIVATE_KEY_BASE64` для com.prayerbook.app. [Web variables](https://github.com/senddownrain/mybrev/settings/variables/actions) — `PROD_CODEMAGIC_APP_ID`, `PROD_IOS_SIGNER_SHA256`, `PROD_IOS_PROFILE_NAME`.
- Сверить 5.0.<номер запуска> (`PROD_VERSION_LINE`) и build UTC seconds минус 1700000000 с магазинами. Проверить dry-run и native smoke по AGENTS.md. Затем `PROD_MOBILE_ENABLED=true`. Начать с одной платформы.

## Откат и сбои

- **Web** — отметьте только Web, укажите в `rollback_run` ID успешного выпуска с доступным `hosting-web-build` (до 90 дней). Код возвращается поверх текущих V1, legacy и Firebase init. Не откатывайте весь Firebase site.
- **Контент** — выпустите обратную правку с новым SEQ, сверив текущее значение и старый текст в закрытом плане. При незавершённой резервации, потерянном ответе или ошибке readback остановитесь. Сверьте live head, маркер и журнал с `gs://PROD_BUCKET/v2/RUN_ID/` по [порядку восстановления](docs/content-release-trusted-publisher/LIVE_HANDOFF.md). Не снимайте barrier вручную и не повторяйте активацию.
- **Магазины** — остановите доступный rollout или отмените рассмотрение в консоли. Для уже доставленной версии выпустите исправление с новым номером. Каналы независимы, при частичном успехе выберите только оставшиеся цели в новом запуске. Re-run запрещён.
