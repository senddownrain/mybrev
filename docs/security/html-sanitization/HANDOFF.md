# C2.0 · Передача работы

- Исходная база аудита до слияния A2 — `8d7e08f851ace10585733369c2b6afc285ffdf8c`. Ветка `architecture/html-sanitization-audit` создана в отдельном worktree.
- [Аудит](HTML_AUDIT.md) описывает 31 активную привязку HTML в 13 компонентах, смежный DOM-разбор, пути публикации и результаты локального подсчёта публичной разметки.
- [Предварительно утверждённая политика](HTML_POLICY_PROPOSAL.md) включает решения владельца, проверку исторической HTTP-ссылки, границы проверки, интеграцию C1/C3 и план из четырёх этапов. PR #359 остаётся Draft.
- Источники — главы SEC-04 и D5 из архива независимого аудита от 26.11.2026, четыре документа A1 на `6cfcfa1753efd3ec5cacfb5c8399cf479b7e6bd7`, [Unified Reader](../../UNIFIED_READER_STANDARD.md) и [визуальные эталоны](../../../audit-evidence/unified-reader-v2/README.md). Публичный артефакт от 27.11.2026 проверен проектным валидатором по контрольной сумме из локальной квитанции. Сохранены только агрегаты.

## Связанные PR

| PR | Состояние | Head |
| --- | --- | --- |
| [A1 #357](https://github.com/senddownrain/mybrev/pull/357) | Draft, открыт. Направление предварительно утверждено, B6 ожидается | `6cfcfa1753` |
| [A2 #358](https://github.com/senddownrain/mybrev/pull/358) | Слит в `main` 09.12.2026, merge-коммит `5ba5d4fb9d3ac487613f0723239c14ea22c184d2` | `0de9679f6b` |
| [Ordo #356](https://github.com/senddownrain/mybrev/pull/356) | Draft, открыт | `14de362944` |
| [Web #345](https://github.com/senddownrain/mybrev/pull/345) | Открыт | `dae649e2cf` |
| [Flutter #184](https://github.com/senddownrain/ibreviarybyapp/pull/184) | Draft, открыт | `9d5ac801ae` |

## Проверки и следующий шаг

Инвентаризация относится к указанной базе до слияния A2. Для будущей приёмки Web reader использовать базу с A2 и сохранить улучшения типографики, контраста рубрик и антифонов и видимости клавиатурного фокуса. [Handoff A2 в merge-коммите](https://github.com/senddownrain/mybrev/blob/5ba5d4fb9d3ac487613f0723239c14ea22c184d2/HANDOFF.md)

В C2.0 выполнены статический анализ, локальная инвентаризация, точечная проверка внешней ссылки и `git diff --check`. Production reads/writes — 0. Браузер, сборки, полный CI, эмуляторы, Flutter, staged CSP и актуальный полный корпус — **NOT TESTED**.

Реализация C2 ожидает отдельного запуска. Первый этап — общая версионируемая политика и fixtures для комментария дня, Часослова и Unified Reader V2.5. Затем Web reader, writer/publisher и отдельно согласованный staging CSP. Массовая перезапись исходников и Firestore исключена.
