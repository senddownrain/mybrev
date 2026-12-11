# P0. Сохранение canonicalCatalog, 4 декабря 2026 года

## Установленные факты

- Web `main` в момент диагностики — `523492bd7f8c52afd9da51b9726b6042741b77e4`. Успешный запуск с этим SHA выполнил шаг **Deploy Hosting only**. Оба домена отдавали одинаковый `index.html` с `assets/index-DjeFDeWS.js`. [GitHub Actions](https://github.com/senddownrain/mybrev/actions/runs/47285630067/job/144881527895)
- Целевые чтения служебных документов Firestore показали `mode=canonical`, `version=1092`, `lockUid` пуст и `prayerTags.schemaVersion` хранится как Firestore Integer со значением `1`. Это состояние на момент диагностики.
- В существующем реестре `schemaVersion` из Firestore возвращается как `1n`, поскольку writer использует `useBigInt: true`. Старая проверка размера снимка для аудита тегов вызывала `JSON.stringify` и падала с `TypeError: Do not know how to serialize a BigInt` уже в `preview`. Этот путь используют создание, переименование, смена видимости и допустимое удаление тега. Регрессионный тест воспроизвёл исключение после первой транзакции с тегом. Теперь оценка размера использует тот же типизированный кодек, что и хеширование каталога. Значения, помещаемые в транзакцию и в аудит, сохраняют свои типы.
- Cloud Logging, Cloud Functions, Cloud Run, Hosting release API и чтение IAM-политики ответили сервисной учётной записи окружения `403 PERMISSION_DENIED`. Активную ревизию, IAM-привязки, фактическое исключение инцидента и причину отказа категорий предстоит подтвердить по production-журналу. В частности, путь записи категорий не строит снимок аудита тегов.
- Репозиторная роль Firestore покрывает `batchGet`, `runQuery`, начало, commit и rollback транзакции. Для чтения Firebase Auth при проверке отзыва токена предусмотрена отдельная роль с `firebaseauth.users.get`. Условие на имя базы соответствует рекомендованной модели Firestore. Фактическое применение прав проверяется на активном runtime-аккаунте. [Разрешения методов](https://docs.cloud.google.com/firestore/native/docs/security/iam#permissions) · [IAM по базе](https://docs.cloud.google.com/firestore/native/docs/manage-databases#configure_per-database_access_permissions)

## Подтверждение в Cloud Shell

```sh
gcloud logging read 'resource.type="cloud_run_revision" AND resource.labels.service_name="canonicalcatalog" AND resource.labels.location="europe-west1" AND timestamp>="2026-12-04T08:45:00Z" AND timestamp<="2026-12-04T09:45:00Z"' \
  --project=ibreviaryby --limit=100 --format=json

gcloud functions describe canonicalCatalog --gen2 --region=europe-west1 --project=ibreviaryby \
  --format='yaml(state,updateTime,buildConfig.build,buildConfig.source,serviceConfig.revision,serviceConfig.serviceAccountEmail,serviceConfig.allTrafficOnLatestRevision)'

gcloud run services describe canonicalcatalog --region=europe-west1 --project=ibreviaryby \
  --format='yaml(status.latestReadyRevisionName,status.traffic,spec.template.spec.serviceAccountName)'

gcloud projects get-iam-policy ibreviaryby --flatten='bindings[].members' \
  --filter='bindings.members=serviceAccount:mybrev-catalog-writer@ibreviaryby.iam.gserviceaccount.com' \
  --format='table(bindings.role,bindings.condition.title,bindings.condition.expression)'
```

Для старого инцидента сопоставьте записи запроса Cloud Run и сообщения функции по `trace`, времени и ревизии. 12:15 в Минске соответствует 09:15 UTC. Зафиксируйте этап, Firebase code и обезличенный текст исключения. Для новой ревизии сопоставьте показанный в Web код запроса с `jsonPayload.requestId` в Cloud Logging. Ошибки, отклонённые SDK до входа в Callable, проверяйте по записям **Callable request verification** и полю `verifications`. При IAM-отказе укажите точный RPC, роль, условие и отсутствующее разрешение до изменения доступа. [Cloud Logging](https://console.cloud.google.com/logs/query?project=ibreviaryby) · [Cloud Run](https://console.cloud.google.com/run/detail/europe-west1/canonicalcatalog/revisions?project=ibreviaryby) · [Hosting](https://console.firebase.google.com/project/ibreviaryby/hosting/sites)

## Production-приёмка

1. В существующей сессии обычного администратора откройте `/admin/prayer-categories`. В разделе тегов начните создание тега с уникальным согласованным префиксом, нажмите **Праверыць**, зафиксируйте успешный `preview` и нажмите **Скасаваць**. Повторите в сессии superadmin. Для проверки общего пути создайте черновик формы пустой категории и отмените системное подтверждение сразу после успешного `preview`. В DevTools → Network записывайте только время, callable action, Firebase code и идентификатор ошибки. Полные заголовки и тела запросов и ответов могут содержать закрытые данные.
2. После согласования временных записей создайте отдельный корень и подкатегорию для каждого из `public`, `priest` и `marian`. Используйте уникальный тег на набор с именем, которое допустимо зарезервировать и после удаления. Меняйте только тестовые объекты. Для каждой области создайте молитву, измените текст, теги и категории. Проверьте переименование категории, назначение и исключение молитвы, изменение тегов категории, перенос подкатегории и отказ удалить родителя со связанной подкатегорией.
3. Переименуйте тестовый тег, скройте его из фильтров и восстановите видимость. Сверьте категории и состав молитв после каждого шага. Проверьте, что `preview` удаления единственного тега тестовой категории заблокирован. После снятия зависимости удалите тестовый тег.
4. Сохраните заранее подготовленный изолированный черновик, затем опубликуйте его отдельной молитвой без замены существующей. Используйте согласованные тестовые черновики для каждой области. Проверьте результат после перезагрузки. В обычной сессии читателя проверьте, что виден `public`. С тестовыми правами читателя `priest` и `marian` проверьте, что каждый видит соответствующие закрытые записи. Для `priest` ожидается также legacy-зеркало. Для `marian` ожидается только canonical-запись и индекс набора.
5. Удалите тестовые молитвы, пустые подкатегории и корни. Владелец отдельно убирает подготовленные тестовые черновики по согласованному списку ID. Штатные квитанции аудита и резервирование имён удалённых тегов сохраняются. Сверьте очистку в интерфейсе после перезагрузки. Укажите роль, область, время, ревизию Web и Functions, результат каждого сценария и идентификатор каждого отказа.

## Публикация после согласования

Используйте утверждённый SHA из `main`. Подготовьте релиз функции командой `node scripts/stage-canonical-catalog-function.mjs`, затем запустите `firebase deploy --config firebase.s4-catalog.json --project ibreviaryby --only functions:s4-catalog:canonicalCatalog`. Проверьте активную ревизию и повторите авторизованный недеструктивный preview. Web публикуется через **Deploy Web to Firebase Hosting** с `target=hosting` и утверждённым SHA. При релизе только кода можно передать проверенный SHA-256 опубликованного публичного каталога через `published_catalog_sha256`, чтобы использовать уже созданный артефакт. Приёмка закрывается после подтверждения согласованных production-записей и очистки. [Workflow Hosting](https://github.com/senddownrain/mybrev/actions/workflows/deploy-firebase-hosting.yml)
