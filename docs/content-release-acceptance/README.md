# C6 — сквозная приёмка, Rules, совместимость (G7)

Ветка `architecture/content-release-v1-acceptance`, база #362 `222a6663`. Draft, не мержить, не деплоить. Production reads/writes = 0. Все данные синтетические: ни FULL, ни PUBLISHABLE.

- [MANIFEST.md](MANIFEST.md) — точные SHA, RC, порядок merge.
- [RULES.md](RULES.md), [RULES_RESULTS.md](RULES_RESULTS.md) — кандидат Rules, решение 10.
- [CLOUD.md](CLOUD.md) — что действительно требует облака.

```bash
node --test tests/c6-acceptance.test.mjs      # офлайн; адаптеры G1/G2/G4/G5 работают в RC, здесь skip
node scripts/c6/run-rules-matrix.mjs          # Firestore Emulator, Java 21
node scripts/c6/run-hosting-headers.mjs       # Hosting Emulator
node scripts/c6/run-hosting-app.mjs           # Hosting Emulator + Chrome; нужен RC с #367, #368
node scripts/c6/run-release-window.mjs        # Firestore Emulator; нужен RC с #363, #368, #370
node <web>/scripts/c6/e2e/serve-chain.mjs flutter test test/flutter_http_port_test.dart  # из checkout Flutter
```

## Результаты
| Проверка | Результат |
| --- | --- |
| Rules active / candidate | 103/103 и 103/103, 18 ожидаемых различий |
| Emulator-тесты G4: барьер, наборы, apply, Ordo / миграции / упаковка / HTTP | 51 / 14 / 4 / 16, skip 0 |
| Publisher C1.2b: loader с единым `readTime`, CAS, fencing, resume, компенсация, read-only сбор | PASS 15/15, Emulator |
| Окно выпуска: настоящий Publisher + writers G4 + candidate Rules + один барьер | PASS, Emulator: 4 writer и 5 клиентских записей отклонены на каждом шаге окна |
| SAFE CONTENT PATCH readback: документ, индекс, `contentManifest/current`, затем HTTP → Web client | PASS, Emulator |
| Reference reader, цепочка N→N+1→N+2 | PASS |
| G1 coverage, 13 коллекций, правка + удаление + компенсация | PASS |
| C4 Web client (#368) через HTTP-порт: обновление, компенсация, stale, corrupt, 404, офлайн, нет запросов вне V1 | PASS, Node; записи совпали с reference reader |
| G1 `positive-v1` через порт: Web client и reference reader | PASS: активация, все записи совпали, все селекторы офлайн; устаревшие записи не выданы, выключенные определения отсутствуют |
| Выключенное календарное определение в публичном shard, 3 коллекции | PASS: оба reader отклоняют выпуск и остаются на прежнем; такой же выпуск с `enabled: true` принят |
| Сборка RC в режиме V1 за Hosting Emulator с кандидатом заголовков, Chrome (сценарий G2) | PASS: 404 без SPA, Service Worker, офлайн-навигация, 0 запросов Firestore |
| C5 Flutter (#191) через тот же порт | PASS 4/4 на `64423145`, VM; новый head — в описании #371 |
| G5 retention gate: code-only, pruned, откат pointer, потеря alias | PASS |
| Две точки входа packager | PASS |

## Находки
1. **Активный `firebase.json` не задаёт кэш для `/content-release/v1/*`.** Pointer уйдёт без `no-cache`. Кандидат: `firebase.c6-hosting.json` (генерируется, активный файл не тронут).
2. **404 отсутствующего объекта получает `immutable` на год** с таким правилом (Hosting Emulator). Если настоящий Hosting ведёт себя так же, клиент может запомнить 404. Web client повторяет такое чтение в обход HTTP-кэша, но копию на CDN обойти не может. До включения V1: проверить на настоящем Hosting.
3. **Окно закрывает не все пути.** 16 путей `blocked` в `writers.json` (#363) барьер не читают. Запись редактора через Rules не двигает `revision`; её ловит только сверка полного baseline в Publisher.

## Матрица совместимости
| Сценарий | Статус |
| --- | --- |
| Legacy Web, старый Flutter: публичные чтения под candidate Rules | VERIFIED (Emulator); устройства NOT TESTED |
| priestProtected*, Access Sets V2, отзыв | VERIFIED (Emulator) |
| Прямая редактура без барьера / в окне | VERIFIED (Emulator) |
| Подключённые Admin SDK writers в окне | VERIFIED (Emulator) |
| 16 путей `blocked` в окне | BLOCKED: решения владельца и документ барьера на live |
| Предусловия каждого writer | 73 теста кандидатов PASS; остальные пути — по WRITER_MATRIX #363, не доказаны |
| Web V1 | VERIFIED в Node; Service Worker и офлайн — Chrome за Hosting Emulator; устройства NOT TESTED |
| Flutter V1 | VERIFIED в VM; Chrome и устройства NOT TESTED |
| Компенсация (откат содержимого новым seq) | VERIFIED, синтетика |
| Restore | локальный drill G5; облако NOT TESTED |
| Настоящий Hosting | NOT TESTED |
| Mobile 21.12 | stable legacy fallback: Flutter main `619f5a03` + цепочка B1 владельца, без C5 |

## Blockers
G4/владелец: 16 `blocked` путей. Владелец: создание документа барьера, полный доверенный корпус. Gate G5.

## После 21.12
B4 WIF и B5; D5 CSP Report-Only 14 дней; D8 после B7/B10 и <2% unverified четыре недели; D9 после rollout-evidence; барьер Rules отдельным release.
