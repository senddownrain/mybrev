# Малітоўнік · Production Release V2

## Обычный выпуск

Любой из двух release managers (`senddownrain` и `glebanya13`) запускает [Production Release V2](https://github.com/senddownrain/mybrev/actions/workflows/deploy-firebase-hosting.yml) на `main` после продвижения проверенных изменений из `develop`. Выберите Web, Android, iOS в любой комбинации, для iOS укажите публичные `ios_notes`. Включённый `dry_run` даёт только тесты. Для выпуска снимите флажок.

Проверьте Summary с целями, SHA, версиями и хешами. Любой из двух менеджеров, включая инициатора, один раз нажимает **Review deployments → production → Approve and deploy** в течение 6 часов. Повторный запуск через Re-run блокируется даже для менеджеров. Для повторной попытки нужен новый dispatch и новый approval. Только job `deliver` использует production. Проверьте результат Hosting, затем Play и Apple. Магазины проводят внешнее рассмотрение. После допуска запрошен публичный выпуск.

Контент отдельно или вместе с платформами — публичный `content_patch` вида `{"schemaVersion":1,"edits":[{"kind":"set","path":"days/DOCUMENT_ID","field":"laudesAnt1","value":"<p>Тэкст</p>"}]}`. Для content-only снимите все флажки платформ. До четырёх существующих полей Office. V1 Publisher валидирует SAFE CONTENT PATCH, резервирует barrier, обновляет legacy manifest и V1, проверяет readback до завершения. Массовое обновление, схема и bootstrap вне этого процесса.

## Порядок включения для владельца

### A. Закрыть доступ в обход main

| Где | Что установить |
|---|---|
| [Web rulesets](https://github.com/senddownrain/mybrev/settings/rules) · [Mobile rulesets](https://github.com/senddownrain/ibreviarybyapp/settings/rules) | **Active**, только `main`. **Require a pull request before merging**, approvals **0**, **Require status checks to pass** с актуальной веткой (Web — `Lint & Build`, Mobile — сохранить `Flutter Settings contract`). **Block force pushes**, **Restrict deletions**, без bypass. Отдельно **Restrict updates** с исключением для `senddownrain` и `glebanya13` **For pull requests only**. |
| [Web production](https://github.com/senddownrain/mybrev/settings/environments/24742952230/edit) уже настроен · [Mobile production](https://github.com/senddownrain/ibreviarybyapp/settings/environments/31283259862/edit) для резервных сборок | **Selected branches and tags → branch main**, без тегов. **Required reviewers → senddownrain, glebanya13**. **Prevent self-review** и **Allow administrators to bypass configured protection rules** выключить. V2 запрашивает только Web production. |
| [Web development](https://github.com/senddownrain/mybrev/settings/environments/31283249676/edit) · [Mobile development](https://github.com/senddownrain/ibreviarybyapp/settings/environments/31283254756/edit) | Оставить только branch `develop`. Исключить доступ DEV-ключей и Codemagic к production. |
| [Mobile secrets](https://github.com/senddownrain/ibreviarybyapp/settings/secrets/actions) | Восемь старых repository secrets доступны workflow из ветки с Write. Используйте порядок переноса ниже. |
| [Web variables](https://github.com/senddownrain/mybrev/settings/variables/actions) · [Web secrets](https://github.com/senddownrain/mybrev/settings/secrets/actions) | `PROD_WEB_FIREBASE_CONFIG` — публичный Firebase Web SDK JSON с apiKey, authDomain, projectId, storageBucket, messagingSenderId и appId. Сверить App Check и MYBREV_WEB_ANALYTICS_ENABLED. Проверить потребителей старых ключей. Ключ C6 Rules оставить в production без прав Hosting и записи данных. [Пустое окружение](https://github.com/senddownrain/mybrev/settings/environments/31296585564/edit) убрать после проверки ссылок. |

#### Перенос мобильных ключей

| Ключи | Назначение |
|---|---|
| `ANDROID_KEY_ALIAS`, `ANDROID_KEY_PASSWORD`, `ANDROID_KEYSTORE_BASE64`, `ANDROID_KEYSTORE_PASSWORD`, `GOOGLE_PLAY_SERVICE_ACCOUNT_JSON_BASE64` | Для сохранения старого beta-release перенести те же пять имён в **Mobile production** из проверенного хранилища. APK для ручной раздачи использует первые четыре. Оба старых workflow рассчитаны на тестовый пакет `by.mybrev.playtest2026`. Доступ Play проверить именно для этого приложения. |
| `APP_STORE_CONNECT_ISSUER_ID`, `APP_STORE_CONNECT_KEY_ID`, `APP_STORE_CONNECT_PRIVATE_KEY_BASE64` | Старые имена использует локальный beta Fastlane. У DEV есть отдельные `DEV_APP_STORE_CONNECT_*`. В V2 Codemagic подписывает IPA, а Actions отправляет его с `PROD_ASC_*` в **Web production**. Переносить старую тройку только при подтверждённом доступе к production-приложению. |
| Android V2 | Использовать подтверждённый ключ production upload и Firebase client JSON в Secret Manager. Alias `upload` задан в коде. Play delivery использует `PROD_PLAY_JSON_BASE64` в **Web production**. Не подставлять тестовые ключи. |
| Android cloud fallback | Перенести три `PROD_ANDROID_*` из старого `mobile-production-android-cloud` в **Mobile production** из исходного хранилища. До обновления main старое окружение имеет доступ без reviewer. Согласовать отключение старого workflow или добавить обоих reviewers в его окружение на переходный период. |

Загрузить из доверенного локального хранилища через stdin в `gh secret set NAME --repo senddownrain/ibreviarybyapp --env production` либо через GitHub UI. API позволяет сверить имена, значения существующих secrets получить нельзя. Сверить назначение store API-ключей и отпечатки upload key по имеющимся данным, затем проверить появление имён и потребителей на защищённом main. При отсутствии исходного ключа остановить этот канал. Только после отдельного решения владельца удалить восемь имён **на уровне репозитория**. Не отзывать сертификаты и ключи в магазинах.

Перед D подтвердить ограничения Codemagic на стороне сервиса. DEV API token и assignment групп/профилей должны исключать публикацию и использование production signing из develop или PR. Не объединять права DEV и production даже при общем сертификате Apple Distribution. Не принимать вариант #200 с публикацией до approval. Старые активные file paths из Actions сверять с Git refs перед удалением секретов. Если локальный self-hosted runner понадобится для fallback, использовать изолированный одноразовый runner без доступных production credentials вне утверждённого запуска.

### B. PROD-4 · Web-only dry-run

До продвижения #378 через `develop` в default branch `main` проверять локально. По тому же пути в Actions пока доступен старый workflow. После разрешённого продвижения убедиться, что имя **Production Release V2**. Выбрать только Web и `dry_run`. Ожидается один зелёный `plan` с demo-mybrev-ci без OIDC, production secrets, approval и публикации.

```sh
gh workflow view deploy-firebase-hosting.yml --repo senddownrain/mybrev --ref main --yaml
gh workflow run deploy-firebase-hosting.yml --repo senddownrain/mybrev --ref main -f web=true -f dry_run=true
```

Вторую команду запускать только после проверки имени и входов в первой. В результате `seal`, `mobile-check`, `mobile` и `deliver` должны быть пропущены.

### C. Первый Web release после отдельного согласования

- Один WIF pool `prod-release`, provider `github`, issuer `https://token.actions.githubusercontent.com`. Вывести точные google.subject и attribute condition без подключения к облаку
  ```sh
  node --input-type=module -e "import {subjectMapping,condition} from './scripts/content/publisher/production-authority.mjs';console.log(subjectMapping,condition)"
  ```
- Два SA без ключей. На каждом единственный **Workload Identity User** с префиксом `principal://iam.googleapis.com/projects/344097781816/locations/global/workloadIdentityPools/prod-release/subject/`. Для `prod-reader` добавить `repo:senddownrain/mybrev:ref:refs/heads/main`, для `prod-publisher` — `repo:senddownrain/mybrev:environment:production`.
- Обоим SA нужны Hosting Viewer и чтение IAM для I1. Для Web у publisher дополнительно требуется только `firebasehosting.sites.update` (custom role `mybrevWebHostingRelease`). Reader может подготовить план. Для обоих запрещены лишние проектные права, включая запись Firestore и выпуск токенов. Ручные I1-файлы не нужны.
- `PROD_BUCKET` указывает на закрытый GCS в ibreviaryby с Uniform access, Public access prevention и retention ≥ 24 ч. Оба SA читают metadata. Reader создаёт план, publisher читает его и создаёт журнал в `v2/`. Запись использует `ifGenerationMatch=0`.
- Выбрать только Web без dry_run. Перед единственным approval сверить baseline, SHA и доступный rollback. После активации проверить readback, Firebase init и V1 smoke. Оставить `PROD_CONTENT_ENABLED` выключенным.

#### Что проверяет автоматический I1

Для Web code-only и Web rollback I1 проверяет актуальные правила GitHub Environment, точные WIF issuer, mapping и condition, единственный provider, роли обоих SA, отсутствие пользовательских ключей и прямые и унаследованные пути impersonation. Публичный GitHub API получает только запросы метаданных окружения. Проверка повторяется при подготовке и перед активацией. Любая ошибка закрывает выпуск. Для запроса с content patch действует прежняя глобальная эксклюзивность IAM, SAFE CONTENT PATCH и Firestore barrier.

Граница доверия включает проверенных людей с административными правами и конкретные пары Google service agent + штатная роль. Обычные runtime SA и группы с правом выпуска ключей, смены IAM или impersonation останавливают Web. При условном проектном гранте, область которого I1 не может доказать, перенесите необходимый доступ на сам целевой ресурс. Изменение состава администраторов проверяется отдельным PR.

Владелец GCP может вручную обновить Hosting или изменить IAM, администратор GitHub может изменить правила. Ключ G7 и задания, запущенные с прямым правом изменения Hosting (включая Compute default с Editor), действуют независимо от Actions. Ограничьте доступ к созданию таких заданий. Не выполняйте ручные операции с Hosting во время релиза. Concurrency сериализует запуски V2. Между последней проверкой live head и POST активации остаётся короткое окно для внешнего изменения. При несовпадении baseline или readback остановитесь и сверьте журнал и live head.

#### Однократный переход с G7

1. Разовый push-workflow `deploy-catalog-prayer-tags.yml` отключён после завершения доставки canonicalCatalog. Старое разрешение `HOSTING_APPROVED_RUN_ID` для завершённого запуска удалено. У G7 остаются активный ключ и Hosting Admin. До отзыва установить потребителей ключа вне Actions и проверить отдельный C6 Rules. Сохранить IAM policy с etag. После согласования снять только Hosting Admin у G7, сохранив необходимые права чтения и доступ к данным. Дождаться истечения выданных токенов, затем проверить IAM и логи. Не возвращать разовый workflow для отката Web.
2. Сохранить IAM policy с etag. У Compute default и App Engine default есть Editor с созданием ключей и `actAs`. У `mybrev-catalog-writer` и App Engine default есть также проектный Service Account User. `github-hosting-deploy` имеет `actAs` на обоих default SA. Compute default использовался в Cloud Build, catalog-writer обслуживает действующую функцию.
3. **Предлагаемая точечная миграция**. Оператор IAM Deny помечает только `prod-reader` и `prod-publisher` отдельным Resource Manager tag. В одной deny policy проекта с условием `resource.matchTagId(...)` этого тега запретить `iam.googleapis.com/serviceAccounts.actAs` и `iam.googleapis.com/serviceAccountKeys.create` для Compute default и App Engine default. Для `mybrev-catalog-writer` достаточно запрета `actAs`. До применения сверить, что метка отсутствует у проекта и остальных ресурсов, а указанные SA не могут снять её с V2 или изменить deny policy. Права владельцев, системных агентов и сборки на остальных ресурсах сохраняются.
4. Проверить read-only через Policy Troubleshooter v3 каждую комбинацию principal, permission и V2 SA. I1 принимает только явные `CANNOT_ACCESS` и `DENY_ACCESS_STATE_DENIED` для точного запроса. Для контрольного legacy runtime проверить сохранение нужного доступа. Затем выдать `mybrevWebHostingRelease` только `prod-publisher` и повторить I1. В workflow каждый SA также проверяет свои эффективные права Hosting через `testIamPermissions`. Если изоляция недоказуема, выпуск остаётся закрытым. Для отката IAM сначала снять новый grant publisher, дождаться истечения токенов, затем отменить только новое deny-правило и метки.

Policy Troubleshooter включён. Для двух V2 SA существующая audit-роль дополнена чтением deny policy и effective tags. Роль активации создана без назначения. Миграция deny и проверка под реальными WIF identities ещё предстоят.

### D. Mobile после DEV-3

Продвигать #201 только после DEV-3. Изменения tool/release при слиянии в develop запускают DEV delivery. Сохранить build-only `ios-production-build` без publishing из #200. При отсутствии изоляции Codemagic не включать iOS.

- WIF subject `mobile-sign` напрямую получает чтение metadata бакета, создание store.tar и Secret Accessor только на `PROD_ANDROID_KEYSTORE_BASE64`, `PROD_ANDROID_KEYSTORE_PASSWORD`, `PROD_ANDROID_FIREBASE_JSON_BASE64`, `PROD_CODEMAGIC_API_TOKEN`. Сохранить действующий upload key.
- [Web production secrets](https://github.com/senddownrain/mybrev/settings/environments/24742952230/edit) — `PROD_PLAY_JSON_BASE64`, `PROD_ASC_KEY_ID`, `PROD_ASC_ISSUER_ID`, `PROD_ASC_PRIVATE_KEY_BASE64` для com.prayerbook.app. [Web variables](https://github.com/senddownrain/mybrev/settings/variables/actions) — `PROD_CODEMAGIC_APP_ID`, `PROD_IOS_SIGNER_SHA256`, `PROD_IOS_PROFILE_NAME`.
- Сверить 5.0.<номер запуска> (`PROD_VERSION_LINE`) и build UTC seconds минус 1700000000 с магазинами. Проверить dry-run и native smoke по AGENTS.md. Android DEV delivery оставить выключенным до активации DEV upload key. После проверки credentials и изоляции включить только готовые платформы через `PROD_ANDROID_ENABLED=true` и `PROD_IOS_ENABLED=true`. По умолчанию обе выключены. [Mobile Production Runbook](https://github.com/senddownrain/ibreviarybyapp/blob/main/docs/release/MOBILE_PRODUCTION_RUNBOOK.md#production-release-v2)

## Откат и сбои

- **Web** — отметьте только Web, укажите в `rollback_run` ID успешного выпуска с доступным `hosting-web-build` (до 90 дней). Код возвращается поверх текущих V1, legacy и Firebase init. Не откатывайте весь Firebase site.
- **Контент** — выпустите обратную правку с новым SEQ, сверив текущее значение и старый текст в закрытом плане. При незавершённой резервации, потерянном ответе или ошибке readback остановитесь. Сверьте live head, маркер и журнал с `gs://PROD_BUCKET/v2/RUN_ID/` по [порядку восстановления](docs/content-release-trusted-publisher/LIVE_HANDOFF.md). Не снимайте barrier вручную и не повторяйте активацию.
- **Магазины** — остановите доступный rollout или отмените рассмотрение в консоли. Для уже доставленной версии выпустите исправление с новым номером. Каналы независимы, при частичном успехе выберите только оставшиеся цели в новом запуске. Re-run запрещён.
