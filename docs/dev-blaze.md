# DEV-1.1 · Blaze и контроль расходов

`malitounik-dev` (1014733316034) остаётся на Spark. Владелец утвердил переход на Blaze через My Billing Account (…704E21, PLN) и бюджет 20 PLN в месяц с уведомлениями при расходах 4, 12 и 20 PLN.

18.12.2026 Cloud Billing API дважды отклонил привязку проекта с `FAILED_PRECONDITION` и `Cloud billing quota exceeded` для этого платёжного аккаунта. Повторная проверка API показала `billingEnabled=false`. API бюджета отклонил создание бюджета с фильтром DEV до привязки. Бюджет DEV отсутствует. Для продолжения нужно увеличение квоты на подключение проектов на [согласованном платёжном аккаунте](https://support.google.com/code/contact/billing_quota_increase).

DEV Web с reCAPTCHA Enterprise опубликован. В браузере проверены получение токена и его подпись, audience и DEV Web App ID. Сервисный аккаунт callable и счётчик каталога DEV подготовлены. Публичный endpoint callable вернул HTTP 404. Облачные `preview/save/verify` ждут успешной привязки, установки бюджета и деплоя.

## Что требует Blaze

- Облачный `canonicalCatalog` (Functions v2, Node.js 22, codebase `s4-catalog`) обслуживает preview/save/verify редактора Web, включая публикацию черновиков. Это живой путь в коде. DEV-1 описывал только пользовательский путь Spark и архив `functions/`. Реальный callable находится в `functions-catalog/`. [Контракт S4](access-sets-s4-callable.md).
- Firestore (default), Rules и индексы, Auth Anonymous/Email, обычный Firebase Hosting/CDN, App Check и WIF работают на текущем тарифе. Чтение закрытого каталога и активация тестовых кодов идут через Auth и Rules. У Flutter зависимости от callable нет.
- Firebase Storage, App Hosting, SMS Auth и дополнительные базы Firestore требуют биллинга и пока не нужны. Поле `storageBucket` в SDK-конфиге не подтверждает наличие бакета. [Тарифы Firebase](https://firebase.google.com/pricing) · [Требования Storage](https://firebase.google.com/docs/storage/faqs-storage-changes-announced-sept-2024).

## Переход и бюджет

Связать только `malitounik-dev` с подтверждённым аккаунтом. Бюджет ограничить проектом `projects/1014733316034` и календарным месяцем. Три порога по фактическим расходам 20%, 60%, 100%, с исключением кредитов из расчёта. Уведомления по умолчанию получают администраторы и пользователи Cloud Billing аккаунта. USD допускается только на аккаунте в USD. Согласованный эквивалент в PLN задаётся фиксированной суммой в PLN.

Создать и прочитать бюджет до привязки, если API принимает фильтр ещё не привязанного проекта. Затем проверить `gcloud billing projects describe malitounik-dev`, сумму и фильтр бюджета, `node scripts/dev/verify.mjs`, и последний CI на develop в обоих репозиториях. Сам переход на Blaze не имеет фиксированной платы. Выход за бесплатные квоты оплачивается, в том числе по текущим Firestore и Hosting. Уведомления о расходах могут задерживаться. [Бюджеты Google Cloud](https://cloud.google.com/billing/docs/how-to/budgets) · [Тарифы Firebase](https://firebase.google.com/docs/projects/billing/firebase-pricing-plans).

Для согласованного варианта в PLN команды ниже рассчитаны на авторизованный gcloud. После увеличения квоты сначала проверить, что бюджет с этим именем и фильтром DEV ещё отсутствует. Привязка предшествует созданию бюджета, поскольку API отклонил фильтр непривязанного проекта.

```powershell
$devBillingAccount = '<полный ID подтверждённого платёжного аккаунта>'
gcloud billing projects link malitounik-dev --billing-account=$devBillingAccount
gcloud billing budgets create --billing-account=$devBillingAccount --display-name="Malitounik DEV" --filter-projects=projects/1014733316034 --budget-amount=20PLN --calendar-period=month --credit-types-treatment=exclude-all-credits --threshold-rule=percent=0.2 --threshold-rule=percent=0.6 --threshold-rule=percent=1.0
```

Сразу после привязки создать бюджет и проверить его настройки через API до деплоя callable.

## Развёртывание DEV canonicalCatalog

- `firebase.dev-catalog.json` использует отдельный пакет S4 для `malitounik-dev` в `europe-west1`. Callable сохраняет `enforceAppCheck: true`, допускает аттестацию только DEV Web App и проверяет сессию и явную роль редактора в DEV. CORS разрешает DEV Hosting. Глобальный enforcement Firestore и Auth выключен.
- Runtime SA `dev-catalog-writer@malitounik-dev.iam.gserviceaccount.com` нужна запись каталога в DEV Firestore и чтение пользователей DEV Auth для проверки отзыва токенов. Использовать DEV `roles/datastore.user` и `roles/firebaseauth.viewer`. Проверять редактор синтетическим DEV аккаунтом с явной ролью.
- Сохранить `minInstances=0`, `concurrency=1` и `timeoutSeconds<=60`. Для DEV начать с `maxInstances=1` (в текущем binder задано 2). Проверить параметры реально активной ревизии. Оставить Auth, App Check, роль и проверку размера запроса до чтений. Без фоновых триггеров, расписаний и автоматических повторов записи. WIF Web и Mobile не получает прав деплоя Functions или управления биллингом. Отдельно следить за Firestore reads, Hosting transfer и Cloud Build. [Настройки Functions](https://firebase.google.com/docs/functions/manage-functions).
- При первом разрешённом деплое включить очистку образов Artifact Registry через сутки. Регулярно проверять вызовы, биллинг и логи. Ограничения масштабирования снижают скорость расходов. Если расход неожиданный, остановить проблемный DEV workload, закрыть его вход и проверить SKU по проекту. Отключение биллинга может прервать работу DEV и требует решения владельца. Автоматического отключения через Pub/Sub или дополнительных сервисов сейчас нет.

После включения Blaze и настройки runtime IAM запускать из `develop`:

```sh
node scripts/dev/init-catalog.mjs --apply
node scripts/stage-canonical-catalog-function.mjs --dev
firebase deploy --config firebase.dev-catalog.json --project malitounik-dev --only functions:s4-catalog --non-interactive
firebase functions:artifacts:setpolicy --project malitounik-dev --location europe-west1 --days 1 --non-interactive
```

Инициализация создаёт только недостающий счётчик каталога DEV. Затем проверить отказ callable без токена и preview/save/verify с действительным токеном на синтетической записи. Обычный Web push публикует Hosting через WIF независимо от Functions.
