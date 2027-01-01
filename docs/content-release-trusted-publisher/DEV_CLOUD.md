# DEV Publisher в облаке

Редактор нажимает «Апублікаваць», и правка выходит сама: ни GitHub, ни компьютер разработчика не нужны. Исполнитель тот же, `scripts/dev/editorial-worker.mjs`. Второго Publisher нет.

1. Функция `editorialContent` проверяет право, запечатывает правки, ставит их в очередь и запускает задание Cloud Run `dev-publisher`. Заданию ничего не передаётся: оно само читает очередь.
2. Задание берёт текущий `develop`, ждёт блокировку Hosting и выпускает всё, что есть в очереди.
3. Если задание не запустилось или не закончило, публикация остаётся в очереди. Его снова запустит следующая публикация или открытая страница «Змены на публікацыю» у того, кто может публиковать.

- **Вход.** Задание работает под `dev-publisher` без ключей, аккаунт подтверждает платформа (`devRuntime`). Функция может запустить только это задание.
- **Состояние.** Диск задания исчезает, поэтому журнал и планы хранятся в закрытом бакете. Файл сохраняется до внешнего шага, который на него опирается: перед каждой фазой, каждой записью Firestore и активацией Hosting. Запись условная (`ifGenerationMatch`), второй исполнитель получает `conflict`.
- **Блокировка Hosting.** Выпуск и деплой сайта берут один объект `lock/hosting.json` (`hosting-lease.mjs`). Второй ждёт первого. Блокировка остановленного выпуска снимается через 10 минут, деплоя через 25.
- **Логи.** Cloud Logging, задание `dev-publisher`. Печатаются только фазы, коды и ID.
- **Обрыв.** Новый запуск продолжит тот же выпуск. На личном компьютере начатый в облаке выпуск не продолжать, и наоборот.
- **Запасной запуск.** Workflow «DEV Publisher» с ветки `develop` делает то же самое с той же блокировкой.

## Настройка владельцем, один раз

### Автоматический запуск

Сначала создать задание, потом разрешить функции его запускать, а деплою сайта менять только объект блокировки. После этого развернуть функцию: [DEV Blaze](../dev-blaze.md#развёртывание-dev-canonicalcatalog).

```bash
gcloud run jobs replace scripts/dev/publisher-job.yaml --region=europe-west1 --project=malitounik-dev
```

```bash
gcloud run jobs add-iam-policy-binding dev-publisher --region=europe-west1 --project=malitounik-dev --member=serviceAccount:dev-catalog-writer@malitounik-dev.iam.gserviceaccount.com --role=roles/run.invoker
```

```bash
gcloud storage buckets add-iam-policy-binding gs://malitounik-dev-publisher-state --member=serviceAccount:dev-web@malitounik-dev.iam.gserviceaccount.com --role=roles/storage.objectUser --condition="title=hosting-lock,expression=resource.name.startsWith('projects/_/buckets/malitounik-dev-publisher-state/objects/lock/')"
```

### Бакет и запасной запуск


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
