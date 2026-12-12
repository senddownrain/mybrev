# Спорные формы источника · решения 5–7 на builder C1.2b

Статус **SYNTHETIC**. Golden: `edge-cases-v1/CASES.json`, 4 диоцеза, 08.12.2026, 10.12.2026, 11.02.2027. Запросы строит реальный Web Ordo engine. Flutter — порт индексов `619f5a03` на JS, **Dart не выполнялся**. Колонка C3 — фактический результат builder #370 `cb93f7b49edea7398bd1728acdd0953bce70c68d`. Семантику записал владелец C1.2b в [WAVE2_READINESS.md](../content-release-trusted-publisher/WAVE2_READINESS.md), раздел «Схема источника».

| Форма | Web | Flutter | C3 #370 |
| --- | --- | --- | --- |
| `_obsolete` в `days`, `liturgicalProperTexts` | скрыт из выборок, доступен по ID | так же | публикует с `_obsolete`, без селекторов |
| `_obsolete` в `readings` | **показывает** | скрывает | **блокирует** |
| `enabled:false` в трёх календарных коллекциях | не применяется | не применяется | пропускает запись |
| readings с периодом без поля недели | недостижимо по периоду | так же | публикует с другим селектором, поле не добавляет; без единого селектора отвергает |
| readings, неделя `null` и `0` | план недели 0 запрашивает обе | `null` ≡ `0` | публикует, селекторы разные |
| days, смешанные типы week/day | по периоду не находит | находит | **блокирует**, в том числе с `_date` |
| days, `_feast` вместе с полным периодом | находит по периоду | не находит | **блокирует** |

## Решения

Прежние предложения P1–P3 приняты и реализованы в #370.

- **P1.** `_obsolete` day и Proper хранятся по ID без селекторов lookup. `_obsoleteReason` и `_supersededBy` не публикуются.
- **P2.** Выключенные celebration, diocese override и year override пропускаются при проекции.
- **P3.** Readings без поля недели сохраняют другие селекторы и отсутствие поля.
- **Блокировка.** Три несовпадающие формы builder теперь останавливает сам. `diagnoseSource()` остаётся диагностикой: даёт правило до сборки. Корпус автоматически не исправляется.

**Не решено:** две записи `days` на один день периода, `'2'/'3'` и `2/3`. Вопрос у Жени, см. [CLIENT_CONTRACT.md](CLIENT_CONTRACT.md).

## Реестр #370 на опубликованном Flutter bundle

`registry-gaps.mjs` на `619f5a03`, 4044 записи, только локальные данные. Реестр отвергает **1262**, прежде было 1275. Ещё 43 выключенные календарные записи пропускаются по P2. Bundle — экспорт, часть полей мог добавить packager, поэтому цифры проверяются на доверенном снимке.

| Записей | Причина |
| --- | --- |
| 773 readings | `_calendarDate` в виде `ДД.ММ.ГГГГ`, реестр ждёт ISO |
| 3 readings | форма `gospel` |
| 336 days | поле `_id` |
| 12 days | пустой `_feast` |
| 7 days | поля `monday`…`saturday` |
| 107 prayers | `importKey`, `sourceDraftId`, `sourceKind`, `sourceSha256`, `sourceUrl`, `translationGroupId` |
| 22 categories | `createdAt`, `updatedAt`, у трёх ещё `addToNewPrayers` |
| 1 calendarMeta | `counts`, `sourceSha256` |
| 1 celebration | `validFrom` |

Принятых стало на 13 больше: 11 year overrides `needs-review`, 1 Proper `_obsolete`, 1 reading с `alleluia.bible: null`.

Реестр называет первую ошибку записи. Если в локальной копии убрать перечисленные поля, под `_calendarDate` новых причин нет, а у days открываются ещё две: у одной записи с днями недели тоже пустой `_feast`, у одной `_kind` вне списка. Форм, блокируемых lookup, среди принятых записей нет. Проверены отдельные записи, зависимости между ними и C2 на bundle не проверялись.

## Отпечаток полного входа

```bash
node scripts/content/client-fixtures/import-trusted.mjs --input <файл вне git> --expected-sha256 <sha>
```

Вход — `{documents, snapshot, release}` в JCS, как `source-synthetic-input`. Файл внутри git отвергается. Сети и Firestore нет. Результат в игнорируемом `outputs/g1/`: SHA входа, состав, manifest, contentVersion, lookup и число селекторов, размеры и GET для A и B; без ID и текстов. Код 2 — `BLOCKED` с причинами.

По плану C1.2b полный корпус остаётся в приватном каталоге, G1 получает только SHA и агрегаты для registry, A/B и lookup. Облачный профиль источника C3 по-прежнему блокирует. Профиль A остаётся предварительным.
