# Handoff — Malitounik A1

Состояние на 9 декабря 2026 года. Ветка `architecture/content-release-v1-plan`. Базы проверены через GitHub и получены локально.

| Репозиторий | Проверенный `origin/main` |
| --- | --- |
| Web / mybrev | `8d7e08f851ace10585733369c2b6afc285ffdf8c` |
| Flutter / ibreviarybyapp | `cff58d82a945c58ed68cd60755d81f1f7e0ba67f` |

Первый коммит ADR, контракта и миграции: `b5286954d78b011051c4ba33831924e162ee46b8`. Точный SHA коммита с этой версией handoff — `git rev-parse HEAD`. A1 находится в mybrev; ссылки на Flutter закреплены по SHA актуального main. Отдельная документация в Flutter не требуется.

**Статусы перед началом.** Через GitHub REST подтверждены: [Web #356](https://github.com/senddownrain/mybrev/pull/356) открыт, Draft; [Web #345](https://github.com/senddownrain/mybrev/pull/345) открыт, Ready; [Flutter #184](https://github.com/senddownrain/ibreviarybyapp/pull/184) открыт, Draft. Указанные ветки не входят в A1.

**Изучено.** Публичный экспорт и callable canonicalCatalog, Web кэш/Workbox и источники литургии, legacy manifest и Flutter ContentStore/ContentUpdater/Hive, правила публичного и защищённого доступа, требования Access Sets V2, workflow публикации и readback, fixtures Ordo/часов. Локальный snapshot из основной копии прочитан через `openFirestoreSnapshot`; доступные данные слишком старые и неполные для производственной сметы. В ADR приведены агрегаты из отслеживаемых Flutter bundle на базовом SHA и проба разбиения. Данные snapshot не вынесены в репозиторий.

**Решения черновика.** Firestore остаётся редакционным, существующий Firebase Hosting отдаёт content-addressed публичные объекты. Оба клиента сохраняют локальные движки и целиком переключают согласованную генерацию. Legacy и Access Sets сохраняют текущую совместимость. [ADR](ADR_CONTENT_RELEASE_V1.md) · [Контракт](CONTENT_RELEASE_CONTRACT.md) · [Миграция](CONTENT_RELEASE_MIGRATION.md).

**Открытые вопросы.** Утвердить границы V1, публичный допуск в долговечный архив, покрытие ревизионного барьера, правила legacy/rollback, бюджет и хранение. Разделы 08/09/11/13 независимого аудита и финальные B6 Web/Flutter в доступных материалах не подтверждены. Использован [предыдущий локальный аудит квоты](../firestore-spark-quota-audit.md) и фактические точки входа обоих main. До утверждения A1 нужно сверить итоговые B6; полнота текущих запросов и доступный quota headroom — **NOT TESTED**.

**Проверки.** Проверены ветки, базы и состояния связанных PR; выполнен локальный размерный замер. Прошли 7 целевых Node-тестов (байты fixture, hash, усечение, цепочка отката, существующая публичная проекция и snapshot loader), проверка относительных ссылок и `git diff --check`. См. [план приёмки](CONTENT_RELEASE_TEST_PLAN.md) и [синтетические примеры](fixtures/README.md). Production Firestore reads/writes: **0**. Актуальные настройки Firebase, CDN smoke, приложения и устройства — **NOT TESTED**.

**Доступ к публикации PR.** Чтение публичных GitHub refs и REST работает. Сохранённая авторизация GitHub CLI возвращала HTTP 401 при проверке, Git Credential Manager не предоставил учётные данные. Для отправки ветки и Draft PR необходим рабочий GitHub-сеанс с правами записи.

**Следующий шаг.** Открыть Draft PR на `main`, при ревью сверить B6 и получить решение владельца по пунктам ADR. После утверждения A1 начать C1 с формата запечатанного плана, preconditions и локального forced-failure readback; C2 может идти параллельно.
