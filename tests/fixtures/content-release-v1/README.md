# Content Release V1 — общие клиентские fixtures (G1 · C3.1)

**Статус: SYNTHETIC, `full: false`, `publishable: false`.** Байты собраны из синтетического источника `v1-local-synthetic` на финальном #370 `9c7174b7`. Набор предназначен для локальных проверок. Профиль разбиения A основной кандидат.

Импортировать только по закреплённому SHA коммита (см. `docs/content-release-client-fixtures/HANDOFF.md`). Не пересчитывать вручную: все хеши, размеры и ожидаемые результаты лежат рядом с байтами.

## Состав

| Путь | Что это |
| --- | --- |
| `FIXTURE.json` | Пин #370, contract `content-release-v1`, schema 1, codec 1, `requires`, policy `c2.1-4`, профиль A, пути обоих алиасов, лимиты, цепочка seq/manifest/contentVersion, SHA-256 файлов генератора. |
| `SHA256SUMS` | `sha256  path` для каждого файла кроме README, `.gitattributes` и самого себя. |
| `synthetic-c12a/hosting/content-release/v1/{releases,objects}/` | Immutable manifest и объекты всех трёх выпусков (объединение, как на Hosting). Точные JCS UTF-8 байты без BOM и финального LF. |
| `synthetic-c12a/states/<seq>/content-release/v1/current.json` | Pointer в состоянии seq (изменяемый адрес). |
| `synthetic-c12a/states/<seq>/content-release/v1/public-prayers-v1.json` | Алиас V1 для seq, JCS с одним завершающим LF. |
| `synthetic-c12a/states/<seq>/public-prayers-v1.json` | Корневой legacy-алиас. Одни и те же baseline-байты на всех seq, три дополнительные legacy-молитвы. |
| `synthetic-c12a/expected/<seq>.json` | Дескрипторы pointer, manifest, V1 alias, legacy alias, lookup, shards (пути в пространстве Hosting), counts/digests, `recordHash` каждой записи, ответы lookup и дельта к предыдущему выпуску. |
| `synthetic-c12a/expected/<seq>.records.json` | Декодированные публичные записи по коллекциям (результат Codec 1). |
| `synthetic-c12a/edit-task.json` | Правка N → N+1 (один `laudesAnt1`). |

Метаданные (`FIXTURE.json`, `expected/*`) — JCS + LF, это не wire-артефакты.

## Цепочка

| Seq | Parent | Restores | Manifest SHA | contentVersion |
| --- | --- | --- | --- | --- |
| 1 | — | — | `29c02b5d04ce…` | `c05dc723f76d…` |
| 2 | 1 | — | `9c23b18bd57e…` | `ed8cf53b75f6…` |
| 3 | 2 | 1 | `286b86ec5a65…` | `c05dc723f76d…` (как у 1) |

Полные значения — в `FIXTURE.json` и `expected/`. 1→2 меняет один shard `days/0e`; lookup и остальные 16 объектов те же. 3 восстанавливает все 17 SHA объектов выпуска 1 с новым seq и новым manifest.

## Как использовать в клиенте

1. Смонтировать `hosting/` как origin. Наложить файлы `states/<seq>/`, сохраняя относительные пути pointer и обоих алиасов. В `positive-v1` и `coverage-v1` есть V1-алиас; сценарий с обоими URL расположен в `synthetic-c12a`.
2. Reader: pointer → manifest (SHA/bytes) → объекты (SHA/bytes) → Codec 1 → `recordHash`/`digest`/`contentVersion` → lookup. Сравнить с `expected/<seq>.json` и `expected/<seq>.records.json`.
3. Переход 1→2→3 проверять как обновление поверх уже проверенного набора (delta, повторное использование по SHA).

## Расширенный набор (после checkpoint)

| Путь | Что это |
| --- | --- |
| `coverage-v1/profile-{a,b}/hosting/…`, `states/<seq>/…` | Цепочка C3 с C2 `c2.1-4`: N (seq 1), N+1 (правка `days/advent-w2-d4` и удаление `readings/r-delete-me`), N+2 компенсация (`restoresReleaseSeq: 1`, тот же contentVersion и все SHA объектов N). |
| `coverage-v1/profile-*/expected/<seq>.json`, `.records.json` | Ожидаемые дескрипторы, `lookupEntries` целиком, декодированные записи. |
| `coverage-v1/COVERAGE.json` | Карта «признак → записи»: 4 диоцеза, temporal/sanctoral/Proper/Commons, переносы, циклы A/B/C и годы I/II, альтернативы и наборы, `_date/_feast/_dayId/_dayIds`, строковые и числовые week/day, week 0/null, I/II Нешпары, 35 камплет `<period>-d<1–7>` с текстом из своего ID (holyweek→lent), sparse Proper, notes, молитвы/категории/наследование, tag refs/comments, удаление. |
| `coverage-v1/PROFILE_COMPARISON.json` | Исходные размеры/GET/delta A vs B на синтетике (не репрезентативно). Длин gzip нет: они зависят от сборки zlib. |
| `coverage-v1/source-synthetic-input/<seq>.json` | Синтетический вход builder. **Содержит protected canaries намеренно**; не публичные байты, не монтировать. |
| `negative/<case>/` + `negative/INDEX.json` | 54 непубликуемых overlay-вектора поверх `synthetic-c12a/states/<n>`. В `case.json` указаны head, изменения файлов, `expect.client`, `expect.reason` и регулярное выражение для ошибки C3. Три новых period-вектора полностью пересчитаны, включая lookup, contentVersion и SHA. |
| `positive-v1/` | Самостоятельный выпуск (seq 1, профиль A) с финальными формами #370 и синтетическими редакционными ссылками. В `expected/1.json` находятся `forms`, `retired`, `absent` (выключенные и отложенные записи), `lookupQueries`. |
| `edge-cases-v1/CASES.json` | Спорные формы источника (решения 5–7) × 4 диоцеза: ответы Web и Flutter, диагностика, результат C3. Не wire. См. `docs/content-release-client-fixtures/EDGE_CASES.md`. |

Норма чтения и смысл `expect` — `docs/content-release-client-fixtures/CLIENT_CONTRACT.md`.

Для overlay взять `hosting/` и `states/<n>` базы, удалить `removed`, наложить `negative/<id>/hosting/…`, при `pointerOverride`/`aliasOverride` заменить pointer/V1-алиас внутри `content-release/v1/`. Клиент с заданным `head` должен дать `expect.client`.

## Перегенерация и проверка (Node 22.13+)

```bash
node scripts/content/client-fixtures/generate.mjs --check
node --test tests/content-release-client-fixtures.test.mjs tests/content-release-client-edge-cases.test.mjs tests/content-release-client-positive.test.mjs tests/content-release-lookup-parity.test.mjs
```

`--check` прогоняет локальный Publisher со SQLite во временном каталоге и сравнивает каждый байт. Для перезаписи запустить генератор без `--check` в ветке G1.
