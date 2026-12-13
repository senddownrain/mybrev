# G7 · Интеграционная приёмка Content Release V1

[#371](https://github.com/senddownrain/mybrev/pull/371) предназначен исключительно для CI. Точный итоговый SHA и результаты удалённых проверок видны в [Checks #371](https://github.com/senddownrain/mybrev/pull/371/checks). Пины и исходные SHA закреплены в [MANIFEST.md](MANIFEST.md). [Облачные gates, OWNER_ACTIONS и последовательность выпуска](CLOUD.md)

## Матрица приёмки

PASS относится к указанному приёмочному прогону. Доказательства HANDOFF приводятся отдельно для каждого закреплённого компонента.

| Проверка | Статус | Доказательство или оставшаяся проверка |
| --- | --- | --- |
| SHA-256 входа A и контракт C2 `c2.1-4` | PASS | Закрытый локальный вход совпадает с закреплённым SHA-256. |
| Активные Rules и конфигурация Hosting | PASS | G7 ограничивает изменения кандидатами и сквозными тестами. |
| Candidate Rules, legacy, редакторы, Access Sets V2, защищённое чтение | PASS | По 112 проверок в двух запусках Firestore Emulator. Покрыты диапазон revision/fence, отсутствие, freeze, тип Firestore Integer и отклонение переполнения. Точный G4 также прошёл тест семи клиентских путей. [Матрица](RULES_RESULTS.md) |
| Общий fixture, 54 overlays и `positive-v1` | PASS | Дерево RC совпадает с импортом G1. Проверены 371 checksum. Целевой набор RC дал 204 PASS, 0 FAIL, 4 известных внешних сценария вынесены в отдельные проверки. Chrome на G2 прошёл 56 сценариев для 54 overlays. Точный Flutter #191 прошёл 60 проверок, включая `positive-v1`. |
| Реальный Web и Dart reader на A | PASS | Web reader из RC прочёл и сверил все 13 коллекций через Hosting Emulator. Точный Dart #191 подтвердил хранилище, digest всех коллекций, 1824 селектора, 2663 связи и 360 period slots. Для повторного локального Dart-прогона увеличен тайм-аут тестового harness. |
| Календарь, ранги, Office, чтения и произвольные даты четырёх диоцезий | PASS | Точный Flutter #191 прошёл 1 480 сравнений, включая пять дат 2024–2050 в каждом диоцезии. Эталоны, заново рассчитанные из итогового Web RC, совпали побайтно с использованными Dart эталонами. |
| Offline, атомарность, прерывания, rollback и компенсация новым seq | PASS | Цепочка N → N+1 → N+2 и отказ откату pointer прошли на RC. Точный Dart #191 прошёл 4/4 через HTTP-порт RC. Browser IndexedDB, прерывания и отсутствие смешанных поколений подтверждены в HANDOFF G2/G3. Отдельно проверено прерывание Publisher и resume на RC. |
| Публичное V1-чтение, 0 запросов Firestore и App Check | PASS | Chrome из чистого профиля открыл чтения и Ютрань из сборки RC, затем впервые открыл следующую дату офлайн. Зафиксировано 0 Firestore/App Check запросов. Отдельный smoke проверил защищённые маршруты с мокированной аттестацией. |
| Publisher + writers, stale baseline, reserve, freeze, readback, finalize, resume | PASS | 9/9 в Firestore Emulator на RC. Устаревший план отказывает до reserve. Во время freeze отклонены четыре G4 writers и пять клиентских маршрутов. Resume сохраняет SHA/seq без повторной записи. Компенсация N+2 восстановила содержимое, сохранила архив N/N+1 и увеличила legacy version, revision и fence. |
| Hosting plan и readback, pointer, manifest, immutable-архив и оба алиаса | PASS | C1.2b подготовил точное дерево и сверил по HTTP 156 файлов одной локальной версии, включая 151 объект, два манифеста, pointer и оба алиаса. Корневой алиас и immutable baseline сохранены побайтно. |
| Legacy alias 436/31, V1 alias 433/31 | PASS | Сверены число молитв и категорий, размеры 3 558 239 и 3 520 876 байт и SHA-256 из HANDOFF. HTTP readback указан отдельно. |
| Hosting Emulator, заголовки, 404 без SPA, immutable caching | PASS | На Windows проверка кандидата прошла с POSIX-нормализацией URL в тестовом процессе Emulator. Оба mutable V1 файла требуют revalidation, immutable-объекты получают годовой кэш. Несуществующие object и manifest возвращают 404 без SPA shell. |
| Hosting Emulator 15.28.1 со стандартной нормализацией URL на Windows | FAIL | Встроенный matcher преобразует URL в путь с обратными косыми чертами и пропускает пользовательские headers. Совместный CI запускает синтетический Hosting probe на Ubuntu. |
| Packager и разделение Functions entrypoints | PASS | Тесты C6 прошли. Packager, два entrypoint и writer-модуль общего барьера совпадают с точным G4. Publisher-модуль барьера и C2 policy совпадают с #370. |
| Сохранение #192 и legacy по умолчанию | PASS | База с #192 входит в точный SHA Flutter. Файлы Android, iOS и release automation совпадают с базой. Default в Dart — `legacy`. [Full Flutter CI](https://github.com/senddownrain/ibreviarybyapp/actions/runs/49129033512) |

## Локальные команды

```bash
node --test tests/c6-acceptance.test.mjs
node scripts/c6/run-rules-matrix.mjs --out docs/content-release-acceptance/RULES_RESULTS.md
node scripts/c6/run-hosting-headers.mjs
node scripts/c6/run-hosting-app.mjs
node scripts/c6/run-release-window.mjs
```

Для Flutter использовать отдельный checkout на точном пине и локальную проекцию, как описано в [HANDOFF G3](https://github.com/senddownrain/ibreviarybyapp/blob/a35a404016d132b3d351f46ab7f2d49bb555443c/docs/content-release-client/HANDOFF.md).
