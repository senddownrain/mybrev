# Handoff — Malitounik A1

Состояние на 11 декабря 2026 года. Владелец утвердил ADR. Ветка `architecture/content-release-v1-plan` синхронизирована с Web `main` на `e224dc4de4bd512ad9db952f3e13333a2a023fc7`. [PR #357](https://github.com/senddownrain/mybrev/pull/357).

| Источник сверки | Закреплённая версия |
| --- | --- |
| Web B2 [#364](https://github.com/senddownrain/mybrev/pull/364) | merged, Web main `e224dc4de4bd512ad9db952f3e13333a2a023fc7` |
| Flutter B9 [#184](https://github.com/senddownrain/ibreviarybyapp/pull/184) | merged, база B3 `bee8551905205575b3c0048b58f5e588c9decd31` |
| Flutter B3 [#189](https://github.com/senddownrain/ibreviarybyapp/pull/189) | merged в Flutter `main` коммитом `619f5a03da6af84a9c7ed183d09eb5312f85f1ad`. Проверенный HEAD `2ea59c83534cfd1bfe6c3da2b407669413733602`, CI 6/6. |

Матрицы сверены по комментариям #357 и по закреплённым исходникам. Нумерация Restart V2 — B2 Web и B3 Flutter. B6 / SEC-02 — номер исходного аудита. SHA версии handoff доступен в истории PR или через `git rev-parse HEAD`. [Передача Web B2](https://github.com/senddownrain/mybrev/pull/357#issuecomment-7611699881) · [Передача Flutter B3](https://github.com/senddownrain/mybrev/pull/357#issuecomment-7612659028).

## Что проверено по реализации

| Этап | Доказано на указанной версии |
| --- | --- |
| [C1.1 #360](https://github.com/senddownrain/mybrev/pull/360) · `ef5390bb` | Локальный Publisher, JCS/SHA, журнал SQLite, подтверждение, readback, возобновление и утверждаемая компенсация. |
| [C2.2 #359](https://github.com/senddownrain/mybrev/pull/359) · `75920cce` | Политика `c2.1-1` в Node/редакторской транзакции и проверке локального кандидата Hosting. Версия политики участвует в digest. Четыре утверждённые правки ещё требуют отдельного исполнения. |
| [C3.0 #361](https://github.com/senddownrain/mybrev/pull/361) · `775f0027` | Формат V1, Codec 1, lookup, alias и fail-closed allowlist на синтетическом профиле. Упаковка A (6 бит `days`) предварительно принята, B (5 бит) — единственный вариант сравнения. Размеры взяты из локального bundle, сетевые сценарии расчётные. |
| [C1.2a #362](https://github.com/senddownrain/mybrev/pull/362) · `222a6663` | Реальные C2/C3 в локальном цикле SQLite. 55 проверок в отчёте. В синтетике один изменённый shard, компенсация восстановила 17 исходных SHA, повтор approved SHA сохранил квитанцию. |
| [C2.3b #363](https://github.com/senddownrain/mybrev/pull/363) · `48f6a9b1` | В Emulator проверен `patchReadingSetText` для узкой замены текста с атомарным пересчётом плоских проекций. Кандидаты по Office и новеннам также существуют. Прямые Web/legacy пути, полный save/create и остальные Admin SDK writers требуют решений C1.2b/C6. |

## Решение владельца

- Утверждены ADR и четыре исключения B3. `prayers` и `prayerCategories` остаются до миграции публичного каталога на Content Release, `priestProtectedPrayers` и `priestProtectedCategories` — до отдельного legacy cutover D9. Полнота каталогов сохраняется. Закрытое содержимое исключено из CDN.
- Утверждён проверяемый ревизионный барьер для текстов, категорий, назначений тегов и access guards, включая Admin SDK. `publicPrayerTags` относится только к назначениям. CAS, fencing, preconditions, монотонный `releaseSeq` и отдельно утверждаемая компенсация остаются условиями допуска.
- Профиль A остаётся предварительно основным. Утверждено хранение последних 30 выпусков, всех выпусков за 90 дней и pins. Автоматического удаления нет. D7 и D8 отложены. Бюджет хранения, облачные параметры, rollout и D9 утверждаются отдельно.

## Условия старта C1.2b

1. Начать локальную ветку от проверенной интеграции C1.2a #362 на `222a6663c4e65cbfc6fb47f16df8299971fa7570` с закреплёнными C1.1 `ef5390bb`, C2.2 `75920cce` и C3.0 `775f0027`. Сверить с утверждённой версией #357 и актуальным Web main. Использовать узкие кандидаты и карту writers #363 как вход для сверки покрытия.
2. Реализовать строгий loader на едином `readTime` для 13 коллекций V1, control-ревизий и четырёх полных exclusion-проекций. Начать с локальных fixtures и Firestore Emulator. Для каждого writer показать транзакционную привязку к нужной ревизии либо воспроизводимое закрытие пути от preflight до readback. Неполный вход, незакрытый writer или сдвиг ожидаемого состава блокируют apply.
3. До допуска к staging доказать в Emulator CAS/fencing и preconditions, `SAFE CONTENT PATCH` с readback legacy indexes/current, повтор после неизвестного или частичного коммита, возобновление и компенсацию с новым seq. Локально проверить порт Hosting по утверждённым байтам и SHA. Четыре правки C2.2 остаются на отдельный проверяемый план. Для облачного прогона нужны отдельное разрешение, CI/IAM, staging и проверенный backup/restore.

Дальнейшие клиентские и эксплуатационные ворота описаны в [контракте](CONTENT_RELEASE_CONTRACT.md), [плане миграции](CONTENT_RELEASE_MIGRATION.md#ворота-допуска) и [плане приёмки](CONTENT_RELEASE_TEST_PLAN.md).

После синхронизации с main прошли `git diff --check`, проверка ссылок, точечный ESLint для теста фикстур и 7 локальных Node-тестов, включая точные fixtures A1, публичную проекцию и snapshot loader. Ранее подтверждены шесть GitHub CI-проверок B3 на указанном HEAD. Аудиты, замеры упаковки и сборки приложений не повторялись. Production Firestore reads/writes: **0**. Доверенный apply, полный согласованный публичный снимок, staging, трафик и расходы остаются непроверенными.
