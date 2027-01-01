# DEV-2 · mybrev

Работать от `develop`. Firebase `malitounik-dev` (1014733316034), Firestore `(default)` / nam5, Spark. Auth Anonymous + Email/Password. C6 без старых UID, Access V2 canonical, тестовые профили dev-alpha и dev-beta. Коды хранит владелец. CDN `https://malitounik-dev.web.app/content-release/v1/`, V1 seq 1. При недоступности сохранять локальное поколение. Обращения к production Firebase, CDN, аналитике и Sentry из DEV запрещены.

GitHub `development` допускает только develop. WIF уже работает при push в `.github/workflows/dev-infra.yml`. Расширять этот workflow, сохранить путь и environment. Переменные `GCP_WIF_PROVIDER`, `GCP_SERVICE_ACCOUNT`, `FIREBASE_PROJECT_ID`, `FIREBASE_PROJECT_NUMBER`, `FIREBASE_WEB_APP_ID`, `FIRESTORE_LOCATION`, `CONTENT_RELEASE_V1_ROOT`. Ключей сервисных аккаунтов нет.

- Web App ID `1:1014733316034:web:0870443100d3cf2b2ec05b`, authDomain `malitounik-dev.firebaseapp.com`. Сайт `malitounik-dev` сейчас отдаёт CDN, оба public-prayers-v1.json и страницу проверки. `dev-web@malitounik-dev.iam.gserviceaccount.com` управляет Hosting только в DEV.
- Задано `VITE_CONTENT_RELEASE_MODE=v1`. В development заданы секреты `VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_MESSAGING_SENDER_ID`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_STORAGE_BUCKET`. В этом checkout есть игнорируемый .env.development.local. Для чистого checkout использовать DEV SDK config из Hosting `/__/firebase/init.json`. Analytics выключить. Для App Check при необходимости настроить отдельный `VITE_FIREBASE_APP_CHECK_SITE_KEY`, не использовать production.
- Подключить сборку и автодеплой приложения через существующий WIF job. До сборки сверять project ID и app ID, при отсутствии DEV-конфига завершать с ошибкой. Проверить `src/plugins/firebase.js`, `priestFirebase.js`, `src/utils/contentRelease/index.js` (same origin), локальный прокси к DEV CDN, ключи кеша и service worker.
- Взять `firebase.dev.json` за основу, добавить SPA в **полный** каталог с CDN. Сохранить /__/firebase/*, обе копии каталога и все immutable releases/objects. Для исходного снимка см. DEV_INFRASTRUCTURE_HANDOFF.md. Не запускать production publisher, predeploy и экспорт из живой базы.

**Приёмка** — push develop собирает и выкладывает Web только в DEV. Проверить адреса сетевых запросов, отсутствие production fallback, CDN до и после деплоя, перезагрузку маршрутов, открытые молитвы и изоляцию двух кодов. Main и production workflows без изменений.

## DEV-1.1

Облачный редактор использует `canonicalCatalog` (Functions v2, Node.js 22). Для preview/save/verify нужен отдельный DEV-деплой на Blaze с DEV App Check и runtime IAM. Web, CDN, Auth и проверка кодов продолжают работать на Spark. В сборке сохранять `canonicalCatalog` привязанным к DEV-проекту и согласованному региону. Эмулятор подходит для локальной проверки редакторского пути. [Биллинг и ограничения](docs/dev-blaze.md).
