# G7 · Интеграционная приёмка Content Release V1

[#371](https://github.com/senddownrain/mybrev/pull/371) предназначен исключительно для CI. Пины и исходные SHA закреплены в [MANIFEST.md](MANIFEST.md). [Облачные gates, OWNER_ACTIONS и последовательность выпуска](CLOUD.md).

## Матрица приёмки

PASS относится к указанному приёмочному прогону. Доказательства HANDOFF приводятся отдельно для каждого закреплённого компонента.

| Проверка | Статус | Доказательство или оставшаяся проверка |
| --- | --- | --- |
| SHA-256 входа A и контракт C2 `c2.1-4` | PASS | Закрытый локальный вход совпадает с закреплённым SHA-256. |
| Активные Rules и конфигурация Hosting | PASS | G7 ограничивает изменения кандидатами и сквозными тестами. |
| Candidate Rules, legacy, редакторы, Access Sets V2, защищённое чтение | PASS | По 112 проверок в двух запусках Firestore Emulator. Покрыты диапазон revision/fence, отсутствие, freeze, тип Firestore Integer и отклонение переполнения. Точный G4 также прошёл тест семи клиентских путей. [Матрица](RULES_RESULTS.md) |
| Общий fixture, 54 overlays и `positive-v1` на итоговом RC | NOT TESTED | Git-дерево fixture import совпадает с G1 и G2. Digest `SHA256SUMS` совпадает у Web и Flutter. На точном G2 Chrome прошёл 56 сценариев для 54 overlays. Точный Flutter #191 прошёл 60 тестов, включая `positive-v1`. |
| Реальный Web и Dart reader на A | NOT TESTED | Сверить 13 коллекций, 1824 селектора, 2663 связи и 360 period slots. |
| Календарь, ранги, Office, чтения и произвольные даты четырёх диоцезий | NOT TESTED | HANDOFF G3 подтверждает 1480 сравнений. Повторить проверку с итоговыми Web и Dart пинами. |
| Offline, атомарность, прерывания, rollback и компенсация новым seq | NOT TESTED | Объединить доказательства G2/G3/G5 с прогоном новых входов и конечных точек RC. |
| Публичное V1-чтение, 0 запросов Firestore и App Check | NOT TESTED | HANDOFF G2 фиксирует ноль запросов из чистого браузера. Подтвердить на итоговой сборке. |
| Publisher + writers, stale baseline, reserve, freeze, readback, finalize, resume | NOT TESTED | Проверить один общий барьер и SAFE CONTENT PATCH на синтетических данных в Firestore Emulator. |
| Hosting plan и readback, pointer, manifest, immutable-архив и оба алиаса | NOT TESTED | C1.2b предоставляет точный план и проверку дрейфа. Прочитать собранные файлы по HTTP из одной локальной версии. |
| Legacy alias 436/31, V1 alias 433/31 | PASS | Сверены число молитв и категорий, размеры 3 558 239 и 3 520 876 байт и SHA-256 из HANDOFF. HTTP readback указан отдельно. |
| Hosting Emulator, заголовки, 404 без SPA, immutable caching | NOT TESTED | Проверить production-подобную маршрутизацию с `firebase.c6-hosting.json`. |
| Packager и разделение Functions entrypoints | NOT TESTED | Повторить существующие тесты упаковки на итоговом RC с G4. |
| Сохранение #192 и legacy по умолчанию | PASS | База с #192 входит в точный SHA Flutter. Файлы Android, iOS и release automation совпадают с базой. Default в Dart — `legacy`. [Full Flutter CI](https://github.com/senddownrain/ibreviarybyapp/actions/runs/49129033512) |
| Один совместный CI на итоговом head #371 | NOT TESTED | Предстоит после локальной сборки и проверки RC. |

## Локальные команды

```bash
node --test tests/c6-acceptance.test.mjs
node scripts/c6/run-rules-matrix.mjs --out docs/content-release-acceptance/RULES_RESULTS.md
node scripts/c6/run-hosting-headers.mjs
node scripts/c6/run-hosting-app.mjs
node scripts/c6/run-release-window.mjs
```

Для Flutter использовать отдельный checkout на точном пине и локальную проекцию, как описано в [HANDOFF G3](https://github.com/senddownrain/ibreviarybyapp/blob/a35a404016d132b3d351f46ab7f2d49bb555443c/docs/content-release-client/HANDOFF.md).
