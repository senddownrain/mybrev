# Content Release V1 — общие клиентские fixtures (G1 · C3.1)

**Статус: SYNTHETIC.** Не FULL и не PUBLISHABLE. Байты собраны из синтетического источника `v1-local-synthetic` (C3 и C1.2a из builder #370 `d6896e61`). Не загружать в Hosting, не считать production-корпусом. Профиль разбиения A предварительный.

Импортировать только по закреплённому SHA коммита (см. `docs/content-release-client-fixtures/HANDOFF.md`). Не пересчитывать вручную: все хеши, размеры и ожидаемые результаты лежат рядом с байтами.

## Состав

| Путь | Что это |
| --- | --- |
| `FIXTURE.json` | Метаданные: base #370 SHA (builder), contract `content-release-v1`, schema 1, codec 1, `requires`, policy `c2.1-1`, профиль A и биты, лимиты, цепочка seq/manifest/contentVersion, SHA-256 файлов генератора. |
| `SHA256SUMS` | `sha256  path` для каждого файла кроме README, `.gitattributes` и самого себя. |
| `synthetic-c12a/hosting/content-release/v1/{releases,objects}/` | Immutable manifest и объекты всех трёх выпусков (объединение, как на Hosting). Точные JCS UTF-8 байты без BOM и финального LF. |
| `synthetic-c12a/states/<seq>/content-release/v1/current.json` | Pointer в состоянии seq (изменяемый адрес). |
| `synthetic-c12a/states/<seq>/public-prayers-v1.json` | Совместимый alias в состоянии seq: JCS + ровно один LF. |
| `synthetic-c12a/expected/<seq>.json` | Ожидаемое: pointer/manifest/alias/lookup/objects (`path`, `sha256`, `bytes`, collection, partition, count), counts/digests, `recordHash` каждой записи, ответы lookup на фиксированные селекторы (включая пустые), delta к предыдущему выпуску. |
| `synthetic-c12a/expected/<seq>.records.json` | Декодированные публичные записи по коллекциям (результат Codec 1). |
| `synthetic-c12a/edit-task.json` | Правка N → N+1 (один `laudesAnt1`). |

Метаданные (`FIXTURE.json`, `expected/*`) — JCS + LF, это не wire-артефакты.

## Цепочка

| Seq | Parent | Restores | Manifest SHA | contentVersion |
| --- | --- | --- | --- | --- |
| 1 | — | — | `e9c096210c61…` | `349a434590db…` |
| 2 | 1 | — | `8b6bf186fa35…` | `ac0495d4eefd…` |
| 3 | 2 | 1 | `7249c008726f…` | `349a434590db…` (как у 1) |

Полные значения — в `FIXTURE.json` и `expected/`. 1→2 меняет один shard `days/0e`; lookup и остальные 16 объектов те же. 3 восстанавливает все 17 SHA объектов выпуска 1 с новым seq и новым manifest.

## Как использовать в клиенте

1. Смонтировать `hosting/` как origin. Для состояния seq положить `states/<seq>/content-release/v1/current.json` в `content-release/v1/current.json`, alias — в корень.
2. Reader: pointer → manifest (SHA/bytes) → объекты (SHA/bytes) → Codec 1 → `recordHash`/`digest`/`contentVersion` → lookup. Сравнить с `expected/<seq>.json` и `expected/<seq>.records.json`.
3. Переход 1→2→3 проверять как обновление поверх уже проверенного набора (delta, повторное использование по SHA).

## Расширенный набор (после checkpoint)

| Путь | Что это |
| --- | --- |
| `coverage-v1/profile-{a,b}/hosting/…`, `states/<seq>/…` | Цепочка покрытия V1 через неизменённый C3 builder + реальный C2 `c2.1-1`: N (seq 1), N+1 (правка `days/advent-w2-d4` + удаление `readings/r-delete-me`), N+2 компенсация (`restoresReleaseSeq: 1`, тот же contentVersion и все SHA объектов N). Профиль A — кандидат, B — только для сравнения. |
| `coverage-v1/profile-*/expected/<seq>.json`, `.records.json` | Ожидаемые дескрипторы, `lookupEntries` целиком, декодированные записи. |
| `coverage-v1/COVERAGE.json` | Карта «признак → записи»: 4 диоцеза, temporal/sanctoral/Proper/Commons, переносы, циклы A/B/C и годы I/II, альтернативы и наборы, `_date/_feast/_dayId/_dayIds`, строковые и числовые week/day, week 0/null, I/II Нешпары, 35 камплет `<period>-d<1–7>` с текстом из своего ID (holyweek→lent), sparse Proper, notes, молитвы/категории/наследование, tag refs/comments, удаление. |
| `coverage-v1/PROFILE_COMPARISON.json` | Исходные размеры/GET/delta A vs B на синтетике (не репрезентативно). Длин gzip нет: они зависят от сборки zlib. |
| `coverage-v1/source-synthetic-input/<seq>.json` | Синтетический вход builder. **Содержит protected canaries намеренно**; не публичные байты, не монтировать. |
| `negative/<case>/` + `negative/INDEX.json` | 51 непубликуемый overlay-вектор поверх `synthetic-c12a/states/<n>`: `case.json` (head клиента, заменённые/удалённые файлы, `expect.client` ∈ reject/keep-previous/ignore/accept, `expect.reason`, `expect.c3` — regex ожидаемой ошибки C3). Re-sealed случаи пересчитывают SHA вверх по цепочке, чтобы срабатывала ровно названная проверка. |
| `positive-v1/` | Один самостоятельный выпуск (seq 1, профиль A) с формами, которые builder #370 публикует, а `coverage-v1` не содержит: `_obsolete` days и Proper рядом с текущими, `_fromDayFields`, reading без недели, `null` в разделах, `needs-review`. `expected/1.json`: `forms`, `retired`, `absent` (выключенные определения), `lookupQueries` с ответами, включая пустые. Раскладка как у `synthetic-c12a`. |
| `edge-cases-v1/CASES.json` | Спорные формы источника (решения 5–7) × 4 диоцеза: ответы Web и Flutter, диагностика, результат C3. Не wire. См. `docs/content-release-client-fixtures/EDGE_CASES.md`. |

Норма чтения и смысл `expect` — `docs/content-release-client-fixtures/CLIENT_CONTRACT.md`.

Применение overlay: взять `hosting/` и `states/<n>` базы, удалить `removed`, наложить `negative/<id>/hosting/…`, при `pointerOverride`/`aliasOverride` заменить pointer/alias. Клиент с заданным `head` должен дать `expect.client`.

## Перегенерация и проверка (Node 22.13+)

```bash
node scripts/content/client-fixtures/generate.mjs --check
node --test tests/content-release-client-fixtures.test.mjs tests/content-release-client-edge-cases.test.mjs tests/content-release-client-positive.test.mjs tests/content-release-lookup-parity.test.mjs
```

`--check` заново прогоняет неизменённый C1.2a Publisher (SQLite во временном каталоге) и сравнивает каждый байт. Перезапись — без `--check`, только в ветке G1.
