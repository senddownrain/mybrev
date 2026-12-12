# Release gate — публичная бета `malitounik.by` / Firebase `ibreviaryby`

Единый релизный координатор — G5. Состояние на 2026-12-12. Источник фактов: [RUNBOOK.md](RUNBOOK.md) §1, `evening-v3/LIVE_READS.md`, handoffs G1/G4/G6/G7. Разрешение тестировать не является разрешением deploy, merge или cloud apply. Каждую конкретную release-операцию утверждает владелец.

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
| 1 | Точный approved SHA = tip `main`, CI зелёный на нём | OPEN | BLOCKED | #345 HEAD `adca9d74` зелёный, но не в `main`. Tip `main` `9572019d` (#357, только docs) влит с `[skip ci]`, своего CI у него нет. У B нет принятого кандидата. |
| 2 | Merge не публикует, выпуск только ручным reviewed workflow | VERIFIED | VERIFIED | §1 |
| 3 | Независимое одобрение выпуска (environment reviewers) | OWNER ACTION | OWNER ACTION | §1 |
| 4 | Ноль Firestore writes, reads по бюджету | VERIFIED (по коду, при `published_catalog_sha256`) | BLOCKED | Объём B не оценён без sealed plan. |
| 5 | Известный откат Hosting | VERIFIED | VERIFIED | Version `8a0574b29aa4fb61` (`8d7e08f8`), release history хранится. |
| 6 | Code-only deploy сохраняет immutable URL/bytes, pointer monotonic, alias | N/A (V1 на live нет) | OPEN | Проверка `verifyDeployPreserves` есть и покрыта тестами, но не подключена к workflow. Подключить к release job вместе с C4. |
| 7 | Headers / 404 | VERIFIED для текущей беты | OPEN | §3 |
| 8 | Backup + проверенный restore в изолированном target | не требуется (0 writes) | **BLOCKED** | PITR off, 0 backups, тариф UNKNOWN. OWNER_ACTIONS §1. |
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

## 4. GO / NO-GO на 2026-12-12

| Решение | Статус | Почему |
| --- | --- | --- |
| BETA TEST текущей беты (read-only smoke) | **GO, выполнен** | G5 HTTP smoke (17 запросов) + G6 browser smoke. 0 writes, прямых Firestore-запросов агентов нет. |
| BETA TEST кандидата (#345 code-only) | **NO-GO сейчас** | Ворота 1 и 3 открыты, проверка возможна только после одобренного Hosting-выпуска (§5). Вариант с preview и временным ключом снят. В `main` есть невыпущенные B2/#358 изменения (36 файлов). |
| LIVE APPLY (любая запись в Firestore, Publisher, C2.2, C6, Rules) | **NO-GO** | Ворота 8 и 9 BLOCKED, у B нет кандидата. |
| MOBILE RELEASE | вне G5 | G6 B10 checklist NOT TESTED. |

## 5. Предложение владельцу: code-only выпуск #345

**Статус: подготовлено, НЕ запускать.** Открыты ворота 1 и 3: нужен merge #345 с зелёным CI и независимое одобрение ([OWNER_ACTIONS.md](OWNER_ACTIONS.md) §2). Итоговый SHA появится только после merge, его нужно одобрить отдельно.

| Поле | Значение |
| --- | --- |
| Цель | Firebase `ibreviaryby`, Hosting `live`, workflow `Deploy Web to Firebase Hosting`, ветка `main` |
| Кандидат | #345 `adca9d740d9ebe6f2e85333fadbd28caaf52269b` поверх `main` `9572019d556c1ba19a5894b0e2e723db656647f5`. Пробное слияние без конфликтов |
| `target` | `hosting` |
| `approved_sha` | Полный SHA tip `main` после merge, если кроме #345 ничего не добавилось |
| `published_catalog_sha256` | `661b266fe42678922cd1ff9dd779e56818521b76324c118c346bc9cdefe5bc0b` |
| Войдёт в выпуск | #345 (2 runtime-файла), #364 (чтение Firestore), #358 (доступность UI), #357 (только docs) |
| Не войдёт | Rules, индексы, записи manifest, export каталога, V1 pointer, CDN, writers |
| Firestore от workflow | 0 reads, 0 writes. Шаг export пропускается, только если SHA каталога указан |
| Firestore от smoke | Только обычное чтение приложения в одном гостевом Chrome. Точное число документов из браузера не видно |
| Откат | Firebase Console → Hosting → Release history → version `8a0574b29aa4fb61` (код `8d7e08f851ace10585733369c2b6afc285ffdf8c`) |

### Порядок
1. Владелец вливает #345 **без `[skip ci]`** в заголовке и описании коммита. Дождаться зелёного CI на новом tip.
2. G5 сверяет, что к `main` добавился только #345, и повторяет сверку SHA каталога. Если изменилось что-либо, предложение готовится заново.
3. Записать текущую live version Hosting: это цель отката. Если она не `8a0574b29aa4fb61`, предложение готовится заново. Владелец одобряет точный SHA. Один участник запускает, другой одобряет среду.
4. В логе: `Export public prayers` и `Deploy Firestore Rules only` — skipped, `Reuse the published public prayer catalog` и `Deploy Hosting only` — success.
5. G5 проверяет HTTP: `/` 200, SHA каталога равен pin, неизвестный путь 404, headers прежние.
6. G6 проводит один холодный заход сразу на страницу часа и одно повторное открытие по сценарию `G6-postdeploy-smoke.md`. На каждое открытие — 40 с без нажатий.

### Stop и откат
- **До публикации:** другой tip, красный шаг, каталог ≠ pin, пропуск reuse. Остановиться, ничего не повторять.
- **После публикации, STOP:** текст не появился за 40 с, `/` не 200, 5xx или каталог ≠ pin. Остановить выпуски и предложить владельцу откат. Откат — отдельное подтверждение; он вернёт назад и #358/#364.
- **Записать, решает владелец:** экран ошибки был, но текст появился сам; обменов App Check больше нормы; новые ошибки в консоли; ответ 403. Автоматическим основанием для отката это не является. Дальнейшие выпуски ждут решения владельца.
- **PASS:** текст появился без экрана ошибки, обмены в норме и с HTTP 200, при повторном открытии обменов нет, новых типов ошибок нет.

Как читать результат:
- **Экран ошибки** сам по себе не регрессия #345: в сравнении 1 декабря он появлялся и в `main`, и в сборке #345. Общий срок чтения 10 с #345 не меняет.
- **Норма обменов App Check без входа:** один до первого текста и не больше двух всего. Фоновая проверка доступа после первого текста может создать второй клиент Firebase со своим обменом.
- **403** не доказывает причину. Не обходить и не повторять. Текст должен появиться и при 403.

- После отката: `/` 200, прежний `index.html` ETag `0f1a50943b3812cce5ab7b425f2a06cc23ac038a89251adc7b3109b6e17e1d63`, SHA каталога равен pin.

## 6. Проверка сохранности и отката

Локально собраны `8d7e08f8` и #345 `98867f25` с одинаковыми demo-настройками. Текущий HEAD `adca9d74` отличается от `98867f25` только отчётом в `docs/`, поэтому сборка не повторялась:
- **Постоянные URL:** список файлов вне `/assets/` одинаков, ни один путь не пропадает. Каталог и policy добавляются вне `vite build` и проверяются workflow.
- **Конфигурация:** `firebase.json`, deploy workflow, проверка каталога, `vite.config.js`, lock-файл и `public/` не менялись.
- **Старые `/assets/*` не сохраняются:** 138 из 287 хэшированных файлов меняют имя. Вкладка, открытая до выпуска, может получить 404 на ещё не загруженный chunk. Для ошибок перехода в обеих версиях есть перезагрузка страницы (`routeError`). Для других ленивых загрузок это не доказано.
- **Кэш при откате:** #364 добавляет ключи `static-completorium`. Прежняя сборка их не использует и пропускает при обновлении. Новая сборка читает старый общий ключ камплеты.
- **V1:** на live нет `/content-release/`, терять нечего. После появления V1 обычный deploy удалит его файлы, если их нет в `dist`. До подключения `verifyDeployPreserves` к workflow такие выпуски запрещены.

NOT TESTED: сам откат в Console, переход реального service worker между версиями и обратно.
