# Публикация пакета Адвэнт/Нараджэнне — (разрешена владельцем 29.11.2026)

Статус и вопросы — `AUDIT_STATUS.md`. Фактический результат миграции и OTA — в конце файла; релизы — в описаниях PR.

## Готовые артефакты

- Web PR ветки `fix/advent-christmas-final-20261128` (включает коммиты #331).
- Flutter PR той же ветки (включает #153). Старые #331 / #153 после мержа новых закрыть, отдельно не мержить.
- Манифест: `reports/liturgy/advent-christmas-2026/manifest.json` — 35 документов, 69 полей, SHA-256 патча и отката.
- Патч с полными текстами **не в git**, на машине владельца:
  `~/Documents/GitHub/senddownrain/audit-advent-christmas/patches/data/final-2026-11-29/`
  - `patch.private.json` — `c22cb77dbbbcafaffeca633df9fb6f46befa659bb31a0971572cfb3ddbe10771`
  - `rollback.private.json` — `ed80d7231e2e26987a94f1d18df0addb3d4d94b46a7dfb6428175e05bfa9cee4`
  - сборщик: `audit-advent-christmas/tools/build-final-patch.py`.

## Порядок

Данные совместимы со старыми клиентами (замена строк в существующих полях, календарь — по номеру revision),
поэтому сначала данные, затем код. Мерж в `main` сам Hosting не разворачивает.

1. Перед записью — проверка предусловий (35 чтений, 0 записей), из корня mybrev, `P` — папка патча:

```bash
node scripts/liturgy/apply-field-patch.mjs --patch $P/patch.private.json --live --service-account <ключ ibreviaryby>
```

Ожидается `documents: 35, fields: 69, conflicts: []`. Любой конфликт — стоп: пересобрать патч по новым данным и показать diff.
Базой был бандл, а не живой Firestore, поэтому конфликт возможен.

2. Применение: одна транзакция, 70 чтений + 35 записей; резервная копия и повторное чтение внутри скрипта.

```bash
node scripts/liturgy/apply-field-patch.mjs --patch $P/patch.private.json --apply --confirm c22cb77dbbbcafaffeca633df9fb6f46befa659bb31a0971572cfb3ddbe10771 --backup <папка вне git> --service-account <ключ>
```

Ожидается `mode: applied, readbackMismatches: []`.

3. Манифест приложений (OTA) — точечно, без чтения коллекций: 35 документов + 5 документов манифеста.

```bash
node scripts/content/publish-patch-manifest.mjs --patch $P/patch.private.json --service-account <ключ>
```

Ожидается `verdict: SAFE CONTENT PATCH`; затем та же команда с `--apply` (одна транзакция, 5 записей).
Остальные записи манифеста не меняются, даже если в live есть другие неопубликованные правки.

4. Смержить Web PR (CI зелёный), запустить workflow `Deploy Web to Firebase Hosting`:
   `approved_sha` = SHA вершины main, `target` = `hosting` (не `firestore-rules`), `published_catalog_sha256` =
   SHA-256 опубликованного `public-prayers-v1.json` (каталог молитв не перечитывается и не меняется).
   `CONTENT_REVISION` в PR уже поднят; если данные изменятся после деплоя — `npm run content:version:bump` и повторный деплой.
5. Flutter: смержить PR (бандл в нём обновлён тем же патчем для новой установки без сети), затем
   `MyBrev Android Beta Release` (closed testing alpha) и локально `bundle exec fastlane ios beta` (TestFlight).
   Исправления Dart доходят только с новой сборкой.

## Проверка после публикации

- 09.12: будзень + св. Хуана Дыега по выбору (4 диоцезии).
- 08.12 дневные часы: три псалма, над первым — рубрика замены.
- 20.12 дневные часы: Рым 13 / 1 Тэс 3 / 2 Тэс 1.
- 07.01 перад поўднем: одна антифона; апоўдні — «Прыйшоўшы, Езус».
- 30.11 Ютрань: гимн «…Ты быў родным братам Пятровым…».
- 04.01 Нешпары: «Слова сталася целам, * аллелюя, аллелюя».
- 02.01 и 07.01 дневные часы: нет адвентских антифонов.

## Откат

```bash
node scripts/liturgy/apply-field-patch.mjs --patch $P/rollback.private.json --apply --confirm ed80d7231e2e26987a94f1d18df0addb3d4d94b46a7dfb6428175e05bfa9cee4 --backup <папка> --service-account <ключ>
```

Календарь откатывается вперёд: поля святого прежние, `revision` = 8 (меньший номер клиенты не примут).
После отката снова опубликовать манифест; код откатывать revert-коммитом, учитывая, что в его bundled-календаре revision 7.

## Фактически выполнено 29.11.2026

- Проверка предусловий: 35 чтений, конфликтов нет.
- Патч `c22cb77d…`: 35 документов / 69 полей, одна транзакция, 70 чтений + 35 записей, расхождений при повторном чтении нет.
  Резервная копия вне git: `senddownrain/_import-backups/advent-2026-11-29/`.
- Манифест (точечно): contentVersion `1795939144875`; `days` v8 (30 документов), `liturgicalProperTexts` v2 (3);
  3 записи; около 125 чтений на пробные запуски и публикацию.
- **Календарные коллекции в опубликованном манифесте отсутствуют**: установленные приложения изменения календаря
  по OTA не получают. Св. Хуан Дыега (09.12) приходит в Android/iOS только с новой сборкой, где календарь
  revision 7 вшит в бандл. Web берёт календарь из Firestore.

