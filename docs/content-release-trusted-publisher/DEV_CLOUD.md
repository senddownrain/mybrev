# DEV Publisher в GitHub Actions

Тот же исполнитель `scripts/dev/editorial-worker.mjs`, что и на компьютере оператора. Второго Publisher нет. Запуск ручной, один запуск выполняет одну публикацию из очереди.

- **Вход.** Краткоживущий токен `dev-publisher` через WIF, без ключей. Другой проект, другой аккаунт и файл ключа отклоняются в `devFederation`.
- **Состояние.** Диск раннера исчезает, поэтому журнал и планы хранятся в закрытом бакете. Файл сохраняется до внешнего шага, который на него опирается: перед каждой фазой, каждой записью Firestore и активацией Hosting. Запись условная (`ifGenerationMatch`), второй исполнитель получает `conflict`.
- **Очередь с деплоем.** Общая группа `malitounik-dev-hosting` не даёт выпуску и деплою сайта пересечься. GitHub держит в группе только один ожидающий запуск: не запускайте публикацию, пока ждёт деплой, он будет вытеснен.
- **Логи.** Публичны. Печатаются только фазы, коды и ID.
- **Обрыв.** Запустить workflow ещё раз. Он продолжит тот же выпуск. На личном компьютере начатый в облаке выпуск не продолжать, и наоборот.

## Настройка владельцем, один раз

Нужны права администратора IAM в `malitounik-dev`. В условии провайдера закреплены репозиторий, ветка, workflow и ручной запуск. Обычный деплой сайта права `dev-publisher` не получает: у нового провайдера свой `subject`.

```bash
gcloud iam workload-identity-pools providers create-oidc dev-publisher --project=malitounik-dev --location=global --workload-identity-pool=github-dev --issuer-uri=https://token.actions.githubusercontent.com --attribute-mapping="google.subject='dev-content-publisher'" --attribute-condition="assertion.repository_id=='596520022' && assertion.ref=='refs/heads/develop' && assertion.event_name=='workflow_dispatch' && assertion.workflow_ref=='senddownrain/mybrev/.github/workflows/dev-publisher.yml@refs/heads/develop' && assertion.actor_id in ['8506065','65718268'] && assertion.runner_environment=='github-hosted'"
```

```bash
gcloud iam service-accounts add-iam-policy-binding dev-publisher@malitounik-dev.iam.gserviceaccount.com --project=malitounik-dev --role=roles/iam.workloadIdentityUser --member="principal://iam.googleapis.com/projects/1014733316034/locations/global/workloadIdentityPools/github-dev/subject/dev-content-publisher"
```

```bash
gcloud storage buckets create gs://malitounik-dev-publisher-state --project=malitounik-dev --location=europe-west1 --uniform-bucket-level-access --public-access-prevention
```

```bash
gcloud storage buckets add-iam-policy-binding gs://malitounik-dev-publisher-state --member=serviceAccount:dev-publisher@malitounik-dev.iam.gserviceaccount.com --role=roles/storage.objectUser
```

В бакете лежит снимок каталога вместе с закрытыми молитвами, поэтому доступ к нему равен доступу к ним. Законченные выпуски можно удалять через 30 дней правилом срока хранения.

В environment `development` репозитория добавить две переменные:

| Переменная | Значение |
|---|---|
| `DEV_PUBLISHER_WIF_PROVIDER` | `projects/1014733316034/locations/global/workloadIdentityPools/github-dev/providers/dev-publisher` |
| `DEV_PUBLISHER_STATE_BUCKET` | `malitounik-dev-publisher-state` |

Кнопка запуска появится, когда файл workflow попадёт и в `main`: GitHub показывает ручной запуск только для файлов из основной ветки. Запускать с ветки `develop`.
