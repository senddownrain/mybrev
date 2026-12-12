# C6 — закреплённый интеграционный манифест

## RC от 12.12.2026, третья сборка (актуально)

Web main `9572019d556c1ba19a5894b0e2e723db656647f5`. Обычные merge поверх второй сборки `b4cff23e67bd920a2036b2f29684146e3c7a03ad`, без force-push.

| PR | SHA в RC | Изменился | Текстовый конфликт |
| --- | --- | --- | --- |
| #345 B7 | `adca9d740d9ebe6f2e85333fadbd28caaf52269b` | нет | нет |
| #369 G5 | `a42a4d9005a3d7befc1d9ea642526b349cd9792a` | нет | нет |
| #363 G4 | `533959a53808d166961284d35a653135bcf6551b` | нет | нет |
| #370 C1.2b (несёт #362 и main) | `d6896e613bcf2bfd525ccb49cac8fcce4c70cb56` | да | нет |
| #367 G1 (база #370) | `f5e4afa720791a6a7574389492a7cc409b9598e1` | да | нет |
| #368 G2 | `f405bf6fcf1357b619e4a47e2ce8890e742fed67` | да | нет |
| #366 G7 | head этого PR | да | нет |

Fixture import `44034a2a3115b9af32d465f34f1b09ff2de2798d`, SHA256SUMS `baae3b1e2f116d57ead9c41d40385e3b0c53fe799ee1939c39a899f191f5ef25`: дерево одинаково в #367, #368 и RC. Flutter #191 — отдельный репозиторий; закреплённый head и результат HTTP-проверки — в описании #371.

Ветка `integration/content-release-v1-rc`, CI-only Draft [#371](https://github.com/senddownrain/mybrev/pull/371). Итоги CI — в его описании.

### Как разрешены конфликты

Ручных правок чужих файлов нет, текстовых конфликтов не было.

- **#370 ↔ #367, семантика сборщика — решено в #367.** Fixture перегенерирован на сборщике #370, `CASES.json` и ожидание `registry gaps` обновлены. Это были два единственных падения второй сборки.
- **#370 ↔ #368, новые формы — решено в #368.** Reader принимает `_obsolete` и `_fromDayFields`, не выдаёт устаревшие записи по селекторам.
- **#362 ↔ main.** #362 целиком входит в #370, отдельно его можно не мержить.

### Рекомендуемый порядок merge

#345 → #369 → #363 → #370 → #367 → #368 → #366. До merge #363: пока на live нет `contentReleaseControl/writers`, его 22 пути отказывают в записи, включая импорты Ordo. #371 не мержить.

### Прежние сборки 12.12.2026

- RC A без #370, `509f36f343ffd350b9ddddfc4abce18de3b360e4`: CI зелёный.
- RC B с #370 `cb93f7b4` и #367 `3d0d28cc`, `b4cff23e67bd920a2036b2f29684146e3c7a03ad`: два падения fixture, см. выше.

## Wave 1, 11.12.2026 (история)

Снято 11.12.2026 после `git fetch` (Web `senddownrain/mybrev`, Flutter `senddownrain/ibreviarybyapp`). SHA — фактические HEAD на момент проверки, а не утверждение, что ветки не изменятся. Ничего не смержено, ничего не задеплоено.

## Web

| Этап | PR | Закреплённый HEAD | База (merge-base с main) | Ahead / behind main | Статус | CI на HEAD |
| --- | --- | --- | --- | --- | --- | --- |
| Web main (+A2 #358, B2 #364) | — | `e224dc4de4bd512ad9db952f3e13333a2a023fc7` | — | — | merged | — |
| A1 ADR/контракт | [#357](https://github.com/senddownrain/mybrev/pull/357) | `bd1c04becb91a714ea75c3e5a7b76e2f93237044` | `e224dc4d` | 7 / 0 | Ready, merge у владельца | нет checks (`[skip ci]`) |
| C2.0–2.2 политика | [#359](https://github.com/senddownrain/mybrev/pull/359) | `75920cce94052af4ae29bec72886c48bd8940869` | `5ba5d4fb` | 12 / 4 | Draft | — |
| C1.1 Publisher core | [#360](https://github.com/senddownrain/mybrev/pull/360) | `ef5390bb1df92d2bc16b3208bc674c04aed1f09c` | `5ba5d4fb` | 4 / 4 | Draft | — |
| C3.0 Builder | [#361](https://github.com/senddownrain/mybrev/pull/361) | `775f002703312d66ca3b41c7a8d7db9ea205e50c` | `5ba5d4fb` | 4 / 4 | Draft | — |
| C1.2a интеграция | [#362](https://github.com/senddownrain/mybrev/pull/362) | `222a6663c4e65cbfc6fb47f16df8299971fa7570` | `5ba5d4fb` | 29 / 4 | Draft | 5/5 pass |
| C2.3b writers | [#363](https://github.com/senddownrain/mybrev/pull/363) | `48f6a9b106e4b7d2ca102de560d549dae9a409bb` (G4 работает, локально `2ade6cea`) | `5ba5d4fb` | 14 / 4 | Draft, интегратор G4 | 5/5 pass |
| B4 release CI / WIF | [#365](https://github.com/senddownrain/mybrev/pull/365) | `23bf25ffa97db81fa2d7cadbcce5ed027a17045d` | `e224dc4d` | 1 / 0 | Draft, не активирован | 4 pass, 1 skip |
| B7 App Check | [#345](https://github.com/senddownrain/mybrev/pull/345) | `dae649e2` → G6 `57c662d5eb74ef03e622ff8574c2b2b69e2c40a7` (merge main) | `a6e98a5f` → `e224dc4d` | 11 / 31 до merge G6 | Ready, G6 | 4 pass, 1 skip на `dae649e2` |
| C1.2b trusted Publisher | — | **нет** (ведёт владелец) | — | — | NOT HANDED OVER | — |
| G1 fixture checkpoint | — | `788e8d95cdef0fe36dc75ab4caf9081de2872422` (база #362) | `5ba5d4fb` | — | SYNTHETIC | локально 5/5 |
| G2 C4 Web reader | — | `a4396862` (в работе, нет handoff) | `e224dc4d` | — | не интегрирован | — |
| G7 C6 (эта ветка) | Draft (см. README) | см. README | `5ba5d4fb` через #362 | — | Draft | — |

### Ancestry (проверено `git merge-base --is-ancestor`)

| Содержит → | #357 | #359 | #360 | #361 | #362 | #363 |
| --- | --- | --- | --- | --- | --- | --- |
| #359 `75920cce` | — | ✔ | — | — | ✔ | ✔ |
| #360 `ef5390bb` | — | — | ✔ | — | ✔ | — |
| #361 `775f0027` | — | — | — | ✔ | ✔ | — |
| #357 `bd1c04be` | ✔ | — | — | — | — | — |

- #362 содержит #359, #360, #361 целиком и **ранние** коммиты A1 `b5286954…6cfcfa17`; финальные три коммита #357 (`e8651472`, `fe742c9a`, `bd1c04be`, только docs) в #362 отсутствуют.
- #363 стоит на #359 (свои 2 коммита `5887d4e4`, `48f6a9b1`) и **не** содержит #360/#361/#362.
- #359/#360/#361/#362/#363 отстают от main на 4 коммита B2 (`5de24bcd`, `7dcc2b21`, `52f9c4e0`, merge `e224dc4d`).
- B2 добавил шаг в `ci.yml` (read guard); #365 меняет `ci.yml` и все release workflows. #362/#363 не трогают `.github/`, `firebase.json`, `firestore.rules`; меняют `package.json` (dompurify, parse5) и `functions-catalog/package.json`.

### Текстовые конфликты: нет

`git merge-tree --write-tree` по парам main+#362, #362+#363, #362+#357, #362+#365, #363+#365, main+#345, #362+#345 — все без конфликтов. Последовательный локальный merge `main → #357 → #362 → #363 → G7` (ветка `local/c6-integration-rc`, не пушится) — без конфликтов; результат полного `npm test` — в README.

### Семантические конфликты

1. **Packager #363 (`--direct-writer`) vs стандартная точка входа.** `scripts/stage-canonical-catalog-function.mjs` после #359 принимает `--out`; #363 добавляет режим `--direct-writer`, который дописывает 13 файлов и **переписывает `package.json.main` на `functions-catalog/direct-index.mjs`**. `direct-index.mjs` экспортирует только `publishNovena`, `patchOfficeText`, `patchReadingSetText` и в рантайме требует `demo-*` проект и loopback Emulator. Риски: (a) деплой каталога из `--direct-writer` staging заменил бы реальный `canonicalCatalog` эмуляторными кандидатами (callable отказывают вне Emulator, но действующий writer пропадёт); (b) оба режима по умолчанию пишут в разные `--out`, но режим `--direct-writer` без `--out` запрещён — это единственная защита. Предложение для G4/владельца: до любого cloud deploy — отдельная точка входа (`index.mjs` реэкспортирует кандидатов за флагом или отдельный codebase в `firebase.json`), тест «стандартный staging не содержит `direct-index.mjs`, main = `index.mjs`» и запрет `--direct-writer` в release workflow. G7 этот файл не меняет.
2. **Workflows B2/B4.** B2 (main) добавил шаг в `ci.yml`; #365 добавляет ещё один шаг и переписывает `deploy-firebase-hosting.yml` под WIF-кандидат. Конфликта строк нет, но #365 до решения по ролям/approvals нельзя мержить перед релизом без G5: он меняет тот самый ручной workflow, через который пойдёт beta/live. G4 предупредил, что может добавить Emulator-шаг в `ci.yml` — тогда `ci.yml` правят B4 и G4; G7 `ci.yml` не трогает (офлайн-проверки C6 подключены через `tests/c6-acceptance.test.mjs` в стандартный glob).
3. **Тесты #362 в CI.** `tests/content-*.test.mjs` попадают в `npm test`, но интеграционные C3-кейсы требуют `C3_INTEGRATION=1` / совпадающих файлов зависимостей, иначе часть помечается `PINNED C1/C2 SOURCES NOT TESTED`. В интеграционном кандидате включить переменную явно.
4. **A1 дубли коммитов.** После merge #357 в main четыре ранних A1-коммита в #362 станут уже-влитыми; это не конфликт, но diff #362 к main должен уменьшиться только на docs — проверить при rebase/merge.

## Flutter

| Этап | PR | HEAD | Merge-base с main `619f5a03` | Ahead / behind | Статус |
| --- | --- | --- | --- | --- | --- |
| Flutter main (+B9 #184, B3 #189) | — | `619f5a03da6af84a9c7ed183d09eb5312f85f1ad` | — | — | merged 11.12 |
| B1 терминология | #186 | `396d9710` | `619f5a03` | 2 / 0 | Ready |
| B1 поиск в категориях | #187 | `22dc08da` | `cff58d8` | 1 / 13 | Draft |
| B1 Reader V2 форматирование | #188 | `ed6229b2` | `cff58d8` | 1 / 13 | Ready |
| B1 доступность | #190 | `f091962c` | `bee8551` | 4 / 4 | Draft |
| C5 ContentStore (G3) | — | `79aa972` (в работе, нет handoff) | — | — | не интегрирован |

Попарные `merge-tree` #186/#187/#188/#190 и main+#190 — без конфликтов. Последовательность #186 → #187 → #188 → #190 у владельца (B1), G7 её не меняет.

## Предлагаемая безопасная последовательность (не выполнять без владельца)

1. **#357 A1** → main (владелец; только docs).
2. **#345 B7** — отдельный code-only App Check preview через G5 gate; merge после evidence G6. Независим от контент-стека.
3. **Контент-стек одним интегратором, без поштучного merge #359/#360/#361:** новая ветка интеграции от main после шага 1 → merge #362 (несёт #359/#360/#361) → merge #363 (G4 HEAD) → G1 финальный fixture → C1.2b (владелец) → G2 C4 / G3 C5 под выключенным флагом → G7 acceptance. Каждая ступень — Draft PR со своей базой; полный CI на кандидате; оригинальные ветки не переписываются.
4. **Rules кандидат C6** — только после C1.2b (имя барьера) и G4 (все writers охвачены); отдельный Rules release через G5, не вместе с кодом. D9 — не раньше rollout-evidence.
5. **#365 B4** — после 21.12 (WIF, роли, approvals), если G5 не решит иначе для минимального guard.
6. **Flutter:** B1 цепочка у владельца → stable legacy-fallback кандидат (см. MATRIX) для 21.12; C5 в отдельном PR под выключенным режимом после G1 full gate.
