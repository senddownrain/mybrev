# Malitounik Web DEV

## Разработка и публикация

Node.js 22, `npm ci`, затем `npm run dev:dev` на http://localhost:3000. Vite берёт публичный SDK-конфиг из DEV Hosting, сверяет Firebase project и Web App ID, проксирует DEV CDN на тот же origin. `npm run build:dev` собирает такой же клиент. Feedback, Google/Firebase Analytics, локальная телеметрия и Sentry отключены.

Обычный push или merge в `develop` запускает [DEV infrastructure](https://github.com/senddownrain/mybrev/actions/workflows/dev-infra.yml). Тесты, сборка и Hosting deploy идут автоматически через WIF в environment `development`. Workflow копирует активный каталог CDN целиком, включая старые immutable objects и releases, оба `public-prayers-v1.json` и Firebase init. Обновления контента и Web Hosting проводить последовательно, чтобы оба процесса работали с актуальной версией.

Сайт [malitounik-dev.web.app](https://malitounik-dev.web.app/), опубликованный SHA в [dev-build.json](https://malitounik-dev.web.app/dev-build.json). Лог smoke проверяет SHA, содержимое CDN и прямые маршруты. Повторить браузерную проверку можно через `node scripts/dev/smoke-web.mjs` после `npx playwright-core install chromium`. Проверка закрытых сборников с временными устройствами и очисткой описана в [DEV-1](DEV_INFRASTRUCTURE_HANDOFF.md).

## Callable и домен

Клиент вызывает `canonicalCatalog` через DEV Firebase App. После отдельного деплоя [DEV-1.1](docs/dev-blaze.md) задать в GitHub environment `development` публичный `VITE_DEV_APP_CHECK_SITE_KEY` и, если регион отличается от `europe-west1`, `VITE_CANONICAL_CATALOG_REGION`. Следующий push в `develop` включает эти параметры. Локально те же значения можно задать в игнорируемом `.env.malitounik-dev.local`. После подключения проверить preview/save/verify на синтетическом черновике DEV.

Домен `dev.malitounik.by` добавлен к сайту Hosting `malitounik-dev` и в Firebase Auth Authorized domains. Firebase запросил `CNAME dev.malitounik.by → malitounik-dev.web.app`. Сверить запись в [Firebase Hosting](https://console.firebase.google.com/project/malitounik-dev/hosting/sites/malitounik-dev) перед её добавлением. После TLS проверить вход и прямые маршруты на новом домене. До готовности DNS и TLS основной адрес DEV — `malitounik-dev.web.app`.
