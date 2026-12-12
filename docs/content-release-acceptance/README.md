# C6 — сквозная приёмка, Rules, совместимость (G7)

Ветка `architecture/content-release-v1-acceptance`, база #362 `222a6663`. Draft, не мержить, не деплоить. Production reads/writes = 0.

- [MANIFEST.md](MANIFEST.md) — закреплённые SHA, ancestry, конфликты, последовательность merge.
- [RULES.md](RULES.md) + [RULES_RESULTS.md](RULES_RESULTS.md) — кандидат Rules (барьер writers) и 95 Emulator-кейсов на active и candidate.
- Harness: `node --test tests/c6-acceptance.test.mjs` (25 pass, 8 skip = NOT TESTED слоты). Emulator: `node scripts/c6/run-rules-matrix.mjs` (Java 21).

## Проверено
| Проверка | Результат |
| --- | --- |
| Rules matrix active / candidate (Emulator) | 95/95 и 95/95, 12 ожидаемых различий |
| Rules static | 11/11 |
| E2E: #362 Publisher N→N+1→N+2 → local Hosting port → reference reader | 14/14: upgrade (1 shard), компенсация из кэша, отказ от понижения seq, corrupt/404/SPA HTML/конфликт seq, retention, alias, canaries |
| Байты цепочки == G1 fixture `788e8d95` | 27/27 файлов идентичны |
| Локальный RC `main → #357 → #362 → #363 → G7` (не пушится) | merge без конфликтов; `C3_INTEGRATION=1 npm test`: 1763 tests, 1724 pass, 0 fail, 39 skip |

## Матрица совместимости / релиза
| Сценарий | Статус |
| --- | --- |
| Текущий legacy Web (public reads Firestore) под candidate Rules | VERIFIED (Emulator) |
| Старые Android/iOS: `documentId in`, `contentManifest/*`, полные prayers/categories, publicPrayerTags | VERIFIED Rules-уровень (Emulator); устройства NOT TESTED |
| Protected: priestProtected* legacy, Access Sets V2, отзыв | VERIFIED (Emulator) |
| Admin editing без барьера / с барьером | VERIFIED (Emulator); Admin SDK не ограничивается Rules — BLOCKED на C1.2b CAS |
| Новый CDN reader контракт (reference) | VERIFIED локально, синтетика |
| C4 Web (G2) / C5 Flutter (G3) адаптеры | NOT TESTED (нет handoff) |
| Candidate Web/Flutter legacy flag | NOT TESTED |
| C1.2b trusted publisher, Firestore CAS/fencing, legacy SAFE PATCH readback | BLOCKED (у владельца) |
| Реальный Hosting headers/404/retention | NOT TESTED (G5 gate) |
| Failure recovery: resume/lost ack | VERIFIED только SQLite #362; cloud NOT TESTED |
| Mobile 21.12 | Рекомендация: stable legacy-fallback = Flutter main `619f5a03` (+B1 цепочка владельца), без C5/CDN; не зависеть от cloud rollout |

## Blockers
C1.2b (имя барьера, revision/CAS, loader); G4 охват writers W13–W20 Admin SDK; G1 full fixture; G2/G3 адаптеры; G5 backup/restore + release gate; packager `--direct-writer` (MANIFEST §семантика 1).

## После 21.12
B5 изолированный проект + B4 WIF; D5 CSP Report-Only 14 дней без private paths/report-sample; D8 после B7/B10 и <2% unverified 4 недели; D9 после rollout/version-share evidence; Rules барьер — отдельным release; без раннего удаления legacy.
