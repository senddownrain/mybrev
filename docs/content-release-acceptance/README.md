# C6 — сквозная приёмка, Rules, совместимость (G7)

Ветка `architecture/content-release-v1-acceptance`, база #362 `222a6663`. Draft, не мержить, не деплоить. Production reads/writes = 0. Все данные синтетические: ни FULL, ни PUBLISHABLE.

- [MANIFEST.md](MANIFEST.md) — точные SHA, RC, порядок merge.
- [RULES.md](RULES.md), [RULES_RESULTS.md](RULES_RESULTS.md) — кандидат Rules, решение 10.
- [CLOUD.md](CLOUD.md) — что действительно требует облака.

```bash
node --test tests/c6-acceptance.test.mjs      # офлайн; адаптеры G1/G2/G4/G5 работают в RC, здесь skip
node scripts/c6/run-rules-matrix.mjs          # Firestore Emulator, Java 21
node scripts/c6/run-hosting-headers.mjs       # Hosting Emulator
node <web>/scripts/c6/e2e/serve-chain.mjs flutter test test/flutter_http_port_test.dart  # из checkout Flutter
```

## Результаты
| Проверка | Результат |
| --- | --- |
| Rules active / candidate | 97/97 и 97/97, 12 ожидаемых различий |
| Writers G4 на active и candidate Rules | 73/73 и 73/73 |
| Reference reader, цепочка N→N+1→N+2 | PASS |
| G1 coverage, 13 коллекций, правка + удаление + компенсация | PASS |
| C4 Web client (#368) через HTTP-порт: обновление, компенсация, stale, corrupt, 404, офлайн, нет запросов вне V1 | PASS, Node; записи совпали с reference reader |
| C5 Flutter (#191) через тот же порт | PASS 4/4, VM |
| G5 retention gate: code-only, pruned, откат pointer, потеря alias | PASS |
| Две точки входа packager | PASS |

## Находки
1. **Активный `firebase.json` не задаёт кэш для `/content-release/v1/*`.** Pointer уйдёт без `no-cache`. Кандидат: `firebase.c6-hosting.json` (генерируется, активный файл не тронут).
2. **404 отсутствующего объекта получает `immutable` на год** с таким правилом (Hosting Emulator). Если настоящий Hosting ведёт себя так же, клиент может запомнить 404. До включения V1: проверить на настоящем Hosting; G2 — повторять чтение отсутствующего объекта в обход HTTP-кэша.
3. **Admin SDK writers (#363) не проверяют барьер:** `checkReleaseBarrier()` = NOT INTEGRATED. Тест `KNOWN GAP` покраснеет при подключении и потребует настоящего доказательства окна.

## Матрица совместимости
| Сценарий | Статус |
| --- | --- |
| Legacy Web, старый Flutter: публичные чтения под candidate Rules | VERIFIED (Emulator); устройства NOT TESTED |
| priestProtected*, Access Sets V2, отзыв | VERIFIED (Emulator) |
| Прямая редактура без барьера / в окне | VERIFIED (Emulator) |
| Admin SDK writers в окне | BLOCKED: API барьера C1.2b |
| Предусловия каждого writer | 73 теста кандидатов PASS; остальные пути — по WRITER_MATRIX #363, не доказаны |
| Web V1 | VERIFIED в Node; Service Worker и браузер — evidence G2, в RC не повторялись |
| Flutter V1 | VERIFIED в VM; Chrome и устройства NOT TESTED |
| Компенсация (откат содержимого новым seq) | VERIFIED, синтетика |
| Restore | локальный drill G5; облако NOT TESTED |
| Настоящий Hosting | NOT TESTED |
| Mobile 21.12 | stable legacy fallback: Flutter main `619f5a03` + цепочка B1 владельца, без C5 |

## Blockers
C1.2b: барьер, loader, CAS/fencing, SAFE PATCH readback. G4: остальные unguarded writers. Полный доверенный корпус. Gate G5.

## После 21.12
B4 WIF и B5; D5 CSP Report-Only 14 дней; D8 после B7/B10 и <2% unverified четыре недели; D9 после rollout-evidence; барьер Rules отдельным release.
