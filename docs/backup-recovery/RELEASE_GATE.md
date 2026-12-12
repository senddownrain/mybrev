# Release gate — публичная бета `malitounik.by` / Firebase `ibreviaryby`

Единый релизный координатор — G5. Состояние на 2026-12-11. Источник фактов: [RUNBOOK.md](RUNBOOK.md) §1, `evening-v3/LIVE_READS.md`, handoffs G1/G4/G6/G7. Разрешение тестировать не является разрешением deploy, merge или cloud apply. Каждую конкретную release-операцию утверждает владелец.

## 1. Текущий механизм выпуска (B4 не повторяется, используется матрица #365)

| Статус | Проверка |
| --- | --- |
| VERIFIED | Merge в `main` ничего не публикует. Все 7 workflows с Firebase credential запускаются только через `workflow_dispatch`. На `push` в `main` срабатывают `ci.yml` (офлайн, demo, emulators) и три path-filtered визуальных QA, которые только читают публичный сайт (`issue-198-visual-qa`, `readings-title-live-capture`, `xi-sunday-visual-acceptance`). |
| VERIFIED | `Deploy Web to Firebase Hosting` требует, чтобы `approved_sha` совпадал с `github.sha` на `refs/heads/main`. Цель выбирается одна: `hosting` или `firestore-rules`. Concurrency group не отменяет идущий run. `firebase-tools@15.28.1` закреплён. |
| VERIFIED | Code-only путь без чтения Firestore: при `published_catalog_sha256` export пропускается, alias скачивается и проверяется по SHA. Опубликованный сейчас каталог: sha256 `661b266fe42678922cd1ff9dd779e56818521b76324c118c346bc9cdefe5bc0b`, 3 529 499 B, 427 prayers / 31 categories, `publishedAt 2026-12-05T05:12:39.923Z`. Локально `verify-public-prayers-hosting.mjs` проходит с этим SHA. **Без SHA гейт отказывает** («generated in the last 24 hours»), и workflow тогда экспортирует каталог из live Firestore (сотни reads). Поэтому для code-only выпуска SHA обязателен. |
| OWNER ACTION | Environment `production` без required reviewers и branch policy. `main` без rulesets. SA-ключ хранится как repository secret, то есть доступен любому workflow с write-доступом. Минимум до первого выпуска: required reviewer + prevent self-review на `production`, deployment branch `main`, ruleset на `main` (запрет force-push и удаления, PR + 1 review). Это настройки GitHub, а не GCP: они не ломают текущий workflow. WIF #365 не активировать. |
| UNKNOWN | Webhooks/GitHub Apps, внешние CI, IAM и ключи SA (по метаданным). Нужен доступ владельца, см. RUNBOOK §5. |

## 2. Чеклист ворот

Колонки: **A** — code-only / App Check preview (ноль Firestore writes), **B** — trusted Publisher / C4 / C5 / C2.2 / C6 (любая запись в Firestore или новый CDN release).

| # | Ворота | A | B | Доказательство / владелец |
| --- | --- | --- | --- | --- |
| 1 | Точный approved SHA = tip `main`, CI зелёный на нём | OPEN | BLOCKED | #345 HEAD `57c662d5` зелёный, но не в `main`. У B нет кандидата (C1.2b у владельца, G2/G3 без PR). |
| 2 | Merge не публикует, выпуск только ручным reviewed workflow | VERIFIED | VERIFIED | §1 |
| 3 | Независимое одобрение выпуска (environment reviewers) | OWNER ACTION | OWNER ACTION | §1 |
| 4 | Ноль Firestore writes, reads по бюджету | VERIFIED (по коду, при `published_catalog_sha256`) | BLOCKED | Объём B не оценён без sealed plan. |
| 5 | Известный откат Hosting | VERIFIED | VERIFIED | Version `8a0574b29aa4fb61` (`8d7e08f8`), release history хранится. |
| 6 | Code-only deploy сохраняет immutable URL/bytes, pointer monotonic, alias | N/A (V1 на live нет) | OPEN | Проверка `verifyDeployPreserves` есть и покрыта тестами, но не подключена к workflow. Подключить к release job вместе с C4. |
| 7 | Headers / 404 | VERIFIED для текущей беты | OPEN | §3 |
| 8 | Backup + проверенный restore в изолированном target | не требуется (0 writes) | **BLOCKED** | PITR off, 0 backups, Spark. RUNBOOK §2/§5. |
| 9 | Inventory writers + проверяемый барьер | не требуется | BLOCKED | G4 W1–W20. Барьер для клиентов (G7 candidate rules) не применён. Admin SDK без CAS/epoch. |
| 10 | Совместимость старых клиентов | OPEN (B2 изменения в main не выпущены) | NOT TESTED | G7 |
| 11 | Нет protected leak | VERIFIED (alias проверен гейтом, код не меняет каталог) | VERIFIED только на синтетике | Drill + G1 canaries; реальный корпус NOT TESTED. |
| 12 | Retention last30 ∪ 90 дней ∪ pins, GC dry-run | N/A | VERIFIED локально | `tests/backup-recovery.test.mjs` |
| 13 | Rollback проверен | VERIFIED (Hosting) | VERIFIED локально (компенсация N+2 на Emulator) | Облако NOT TESTED. |
| 14 | Firestore App Check UNENFORCED, TTL 24h без изменений | ✔ ничего не менять | ✔ | |
| 15 | Один выпуск, один последовательный smoke | G5 | G5 | |

## 3. Headers / 404 — факт и требования

Факт (curl, 2026-12-11T14:44Z, build `8d7e08f8`): HTTPS + HSTS `max-age=31556926`, http→https 301. На всех ответах есть `X-Frame-Options: DENY` и CSP `frame-ancestors 'none'; object-src 'none'; base-uri 'self'`. SPA маршруты и `sw.js`/`registerSW.js`/manifest отдаются с `no-cache`. `/prayer-source-policy.json` с `no-store`. Alias: `application/json; charset=utf-8`, `public, max-age=300, s-maxage=1800`, заканчивается LF. Неизвестный путь, `/day/x.y` и `/content-release/v1/current.json` возвращают **HTML 404** (`text/html`, `max-age=3600`) без SPA-fallback. Хэшированные `/assets/*` отдаются с `max-age=3600` (не `immutable`) и `nosniff`. На HTML/JSON `nosniff` нет.

Требования к `firebase.json` для V1. Патч не применён: файл деплоя меняет только G5 и только по утверждённому SHA. G2 handoff не получен, поэтому требования ниже взяты из контракта A1:
- `/content-release/v1/current.json`: `Cache-Control: no-cache`, `Content-Type: application/json`, `X-Content-Type-Options: nosniff`.
- `/content-release/v1/releases/**`, `/content-release/v1/objects/**`: `Cache-Control: public, max-age=31536000, immutable`, `nosniff`.
- Rewrites не должны захватывать `/content-release/**`: отсутствующий object обязан давать 404, а не `index.html`. Сейчас это выполняется. Клиенты C4/C5 должны отклонять HTML 404.
- Alias `/public-prayers-v1.json` и его headers сохраняются.

## 4. GO / NO-GO на 2026-12-11

| Решение | Статус | Почему |
| --- | --- | --- |
| BETA TEST текущей беты (read-only smoke) | **GO, выполнен** | G5 HTTP smoke (17 запросов) + G6 browser smoke. 0 writes, прямых Firestore-запросов агентов нет. |
| BETA TEST кандидата (#345 preview / code-only) | **NO-GO сейчас** | Ворота 1 и 3 открыты, нужно решение владельца по пути G6 (временный ключ или следующий live deploy). В `main` есть невыпущенные B2/#358 изменения (36 файлов). |
| LIVE APPLY (любая запись в Firestore, Publisher, C2.2, C6, Rules) | **NO-GO** | Ворота 8 и 9 BLOCKED, у B нет кандидата. |
| MOBILE RELEASE | вне G5 | G6 B10 checklist NOT TESTED. |

## 5. Предложение release-операции

Ворота не пройдены, поэтому **предложение владельцу не подаётся**. Ниже заготовка для ближайшего допустимого выпуска. Она станет предложением только когда ворота 1 и 3 закрыты:

- **Scope:** code-only Hosting. `main` после merge #345 включает B2 #364 и #358, которые ещё не на live.
- **Target:** `ibreviaryby` Hosting `live`, workflow `Deploy Web to Firebase Hosting`, `target=hosting`.
- **SHA:** tip `main` на момент одобрения (полный SHA). CI зелёный на этом SHA.
- **Catalog:** `published_catalog_sha256=661b266fe42678922cd1ff9dd779e56818521b76324c118c346bc9cdefe5bc0b`.
- **Ожидаемый объём:** Firestore reads/writes самим выпуском = 0. Hosting: 1 новая version. Читатели после выпуска делают обычные reads. Их изменение из-за B2 #364 на live не измерено, поэтому проверяется одним smoke.
- **Rollback:** Console → Hosting → Rollback на `8a0574b29aa4fb61`.
- **Stop conditions:** red step в run; `/` не 200; sha256 alias ≠ pin; 5xx; рост ошибок первого текста в одном smoke. При срабатывании — rollback и стоп.
- **Smoke после выпуска (один):** тот же curl-набор + один guest Chrome open (G6 сценарий §5), запись в `LIVE_READS.md`.
