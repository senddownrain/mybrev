# Handoff — Malitounik A1

Состояние на 11 декабря 2026 года. Ветка `architecture/content-release-v1-plan`. Сверка завершена, ADR ждёт окончательного решения владельца. [Draft PR #357](https://github.com/senddownrain/mybrev/pull/357).

| Источник сверки | Закреплённая версия |
| --- | --- |
| Web B2 [#364](https://github.com/senddownrain/mybrev/pull/364) | merged, Web main `e224dc4de4bd512ad9db952f3e13333a2a023fc7` |
| Flutter B9 [#184](https://github.com/senddownrain/ibreviarybyapp/pull/184) | merged, база B3 `bee8551905205575b3c0048b58f5e588c9decd31` |
| Flutter B3 [#189](https://github.com/senddownrain/ibreviarybyapp/pull/189) | Draft, HEAD `2ea59c83534cfd1bfe6c3da2b407669413733602`, CI 6/6 |

Матрицы сверены по комментариям #357 и по закреплённым исходникам. Нумерация Restart V2 — B2 Web и B3 Flutter. B6 / SEC-02 — номер исходного аудита. SHA версии handoff доступен в истории PR или через `git rev-parse HEAD`. [Передача Web B2](https://github.com/senddownrain/mybrev/pull/357#issuecomment-7611699881) · [Передача Flutter B3](https://github.com/senddownrain/mybrev/pull/357#issuecomment-7612659028).

## Что проверено по реализации

| Этап | Доказано на указанной версии |
| --- | --- |
| [C1.1 #360](https://github.com/senddownrain/mybrev/pull/360) · `ef5390bb` | Локальный Publisher, JCS/SHA, журнал SQLite, подтверждение, readback, возобновление и утверждаемая компенсация. |
| [C2.2 #359](https://github.com/senddownrain/mybrev/pull/359) · `75920cce` | Политика `c2.1-1` в Node/редакторской транзакции и проверке локального кандидата Hosting. Версия политики участвует в digest. Четыре утверждённые правки ещё требуют отдельного исполнения. |
| [C3.0 #361](https://github.com/senddownrain/mybrev/pull/361) · `775f0027` | Формат V1, Codec 1, lookup, alias и fail-closed allowlist на синтетическом профиле. Упаковка A (6 бит `days`) предварительно принята, B (5 бит) — единственный вариант сравнения. Размеры взяты из локального bundle, сетевые сценарии расчётные. |
| [C1.2a #362](https://github.com/senddownrain/mybrev/pull/362) · `222a6663` | Реальные C2/C3 в локальном цикле SQLite. 55 проверок в отчёте. В синтетике один изменённый shard, компенсация восстановила 17 исходных SHA, повтор approved SHA сохранил квитанцию. |
| [C2.3b #363](https://github.com/senddownrain/mybrev/pull/363) · `48f6a9b1` | В Emulator проверен `patchReadingSetText` для узкой замены текста с атомарным пересчётом плоских проекций. Кандидаты по Office и новеннам также существуют. Прямые Web/legacy пути, полный save/create и остальные Admin SDK writers требуют решений C1.2b/C6. |

## Решение для владельца

- **B3 #189 можно принимать на проверенном HEAD**, если владелец подтверждает четыре исключения. `prayers` и `prayerCategories` остаются до миграции публичного каталога на Content Release, `priestProtectedPrayers` и `priestProtectedCategories` — до отдельного legacy cutover D9. Для полноты каталогов сохраняются существующие списки. Закрытое содержимое исключено из CDN безусловно.
- Утвердить ADR и ревизионный барьер для текстов, категорий, тегов и access guards. `publicPrayerTags` подтверждает только назначения. Снимок и контрольное окно покрывают все пути записи, включая Admin SDK. CAS, fencing, preconditions, монотонный `releaseSeq` и утверждаемая компенсация остаются условиями допуска.
- Сохранить предварительный профиль A, 30 выпусков плюс все за 90 дней и pins. Автоматического удаления нет. D7 и D8 отложены. Бюджет хранения, облачные параметры, rollout и D9 остаются отдельными решениями после соответствующих проверок.

## Следующий шаг

После решения владельца открыть C1.2b по воротам миграции. Сначала доверенный loader и проверяемый ревизионный барьер, затем emulator apply/readback. C4/C5 используют утверждённый контракт и общие fixtures, C6 требует готовности совместимых клиентов и каждого доверенного маршрута редактора. [Контракт](CONTENT_RELEASE_CONTRACT.md) · [Ворота допуска](CONTENT_RELEASE_MIGRATION.md#ворота-допуска) · [План приёмки](CONTENT_RELEASE_TEST_PLAN.md).

В этой сверке прошли `git diff --check`, проверка ссылок и 7 локальных Node-тестов, включая точные fixtures A1, публичную проекцию и snapshot loader. Отдельно подтверждены шесть GitHub CI-проверок B3 на указанном HEAD. Аудиты, замеры упаковки и сборки приложений не повторялись. Production Firestore reads/writes: **0**. Доверенный apply, полный согласованный публичный снимок, staging, трафик и расходы остаются непроверенными.
