# G5 · Release gate и HANDOFF для G7

**G5 PREPARATION READY · LIVE NO-GO.** Готовы порядок, роли и критерии приёмки. Каждая облачная операция требует отдельного разрешения владельца. Точный пин G5 для сборки — head-коммит Draft PR #369 с этим документом. G7 записывает полный SHA G5 и полного RC в закрытую карточку.

## 1. Входы RC #371

| Вход | Точный пин и статус |
| --- | --- |
| C1.2b #370 | `9c7174b73eb9b75c6535eb9766376b035ff31390`, VERIFIED CORPUS, C2 `c2.1-4`, профиль A. [Дельта](https://github.com/senddownrain/mybrev/blob/9c7174b73eb9b75c6535eb9766376b035ff31390/docs/content-release-trusted-publisher/DELTA_HANDOFF_CORPUS.md) |
| G1 #367 | `b854969020e4ec9ede24a744969974cae282aac3`. Fixture SHA `163fc9b470af1ca09628929c8559aaf4fc199351`. [Handoff](https://github.com/senddownrain/mybrev/blob/b854969020e4ec9ede24a744969974cae282aac3/docs/content-release-client-fixtures/HANDOFF.md) |
| G4 #363 | `29bd863227291d00f4c7311d24e77b92fcd11e0c`, FINAL LOCAL READY. [Handoff](https://github.com/senddownrain/mybrev/blob/29bd863227291d00f4c7311d24e77b92fcd11e0c/docs/security/direct-writer-hardening/HANDOFF.md) |
| G2 #368 | `dbc79a170364609b1e92f5c65817e62e0c991c84`, FINAL LOCAL READY. [Web](https://github.com/senddownrain/mybrev/tree/dbc79a170364609b1e92f5c65817e62e0c991c84/src/utils/contentRelease) |
| G3 Flutter | Синхронизация завершается. G7 требует точный Flutter SHA, тот же fixture/policy, результаты штатного Dart reader и ABI мобильного клиента. |
| G7 Rules #366 | Исходный кандидат G4 `09f08574ad01ff587bbcdfa420008568c1749f70`. Релизный SHA фиксирует G7 после проверки верхних границ и перекрывающихся matches. |

## 2. Обязательные gates

| ID | Где и кто | Условие PASS / статус |
| --- | --- | --- |
| T1 · Точный RC | G7 + владелец, до облака | Зафиксированы все SHA, точный diff/target, policy A, выключенный исходный V1 rollout, CI и итог совместного Emulator/E2E. Включены оба пакета Functions, оба барьера, exact Rules/Hosting configs и проверяемые адаптеры. Перед release SHA работы должен совпадать с одобренным tip `main`. Merge сам не публикует. **OPEN** |
| T2 · GitHub и credentials | Владелец + независимый reviewer | Active ruleset, required checks, independent environment approval, exact main/SHA/target, no bypass, секреты с узким scope без доступного repo/org дубликата, проверка и ротация старых credential по метаданным. Негативные проверки workflow без production доступа. **OPEN** |
| B1 · Backup readiness | Владелец + G5 | Подтверждены budget/квота, PITR, `earliestVersionTime`, delete protection, daily 14d, READY backup правильного source UID и допустимой свежести. Отдельно согласована стоимость чтений/drill. **OPEN** |
| B2 · Restore isolation | G5 + G7 | Новый exact named target, client deny, effective IAM, отсутствие production routings/triggers, scoped read-only verifier, terminal restore success. **OPEN** |
| B3 · Restore evidence | G5 + G7 | Counts, typed digest и вложенные коллекции на той же контрольной точке, indexes и canaries, измеренные RPO/RTO, отсутствие production side effects, отзыв временных прав и решение владельца об удалении target. Два старых Emulator drills остаются локальным доказательством. **OPEN** |
| I1 · Privileged isolation | G5 + владелец | Приватные доказательства для каждого маршрута final G4 (83) и добавлений RC. PR245 coordinated execute/resume/rollback, S5, старые CLI, Functions и workflows закрыты с учётом IAM propagation, уже выданных токенов, гонок и in-flight/retries. Hosting activation эксклюзивна. Проверить до seed и повторно перед reserve, удерживать до finalize. **OPEN** |
| I2 · Rules и writers | G7 + G4 | Для семи прямых маршрутов проверить прежние права в open и без seed, deny при freeze во всех matches, разрешённые чтения, работу с приватным черновиком и запрет записи control клиентом. Для каждого из `revision` и `fence` проверить отсутствие, неверный тип, `-1`, дробь, `9007199254740991` и максимум + 1. Верхняя граница валидна, увеличение сверх неё атомарно отклоняется. Проверить Admin SDK bypass отдельно от Rules. **OPEN на итоговом RC** |
| I3 · Cutover | G4 + G5 + G7 | Порядок [RUNBOOK §3](RUNBOOK.md#3-cutover-общего-revision-barrier). Один seed с create precondition, строгий флаг в Functions/CLI/environment, старая версия доказуемо отсечена. Open-save ровно один revision bump, no-op/ошибка без bump. Групповые маркеры, Access Sets V2 и legacy manifest/SAFE CONTENT PATCH совместимы. **OPEN на итоговом RC** |
| P1 · Sealed approval | Владелец + G5 | Пин Git SHA и отдельный plan SHA, project/database, site/channel, parent, seq, C2/A, immutable inventory и оба alias descriptors, private references, бюджеты reads/writes/retries/storage/transfer и stop. Live адаптер и bootstrap первого выпуска отдельно приняты. **OPEN** |
| P2 · Freeze и baseline | G7 + Publisher | Stale revision/fence и конкурирующий reserve отклоняются. После reserve свежий согласованный snapshot совпадает по составу, updateTimes, guards, legacy и proof. Ни одной содержательной записи до подтверждения. **OPEN** |
| P3 · Apply и журнал | G7 + Publisher | Отдельный LIVE APPLY approval. Транзакционные proofs, CAS, ожидаемые increments, exact Firestore readback, legacy SAFE CONTENT PATCH, exact Hosting readback. Проверить прерывания перед/после commit и activation. После остановки прежнего процесса возможен resume того же SHA/seq с новым fence. Stale fence и отсутствие proof блокируют продолжение. Только verified finalize открывает окно. **OPEN на итоговом RC** |
| H1 · Hosting preflight | G5 + G7 | Полная версия сайта и готовый rollback приложения с текущим content tree. В release job обязательны оба aliases, pointer, immutable namespace, retained objects/manifests, проверка старых URLs и верификация exact content bytes. Raw deploy с неполным dist заблокирован. **OPEN** |
| H2 · Hosting readback | G5 + G7 | Actual Hosting version/namespace до и после чтения, оба aliases SHA/size, pointer/objects SHA/size, immutable cache, revalidation/ETag, настоящий 404 без SPA, отсутствие protected leak, identity/gzip и Brotli если отдаётся. Проверки облака только после разрешения, в согласованном бюджете. **OPEN** |
| C1 · Клиенты | G2/G3/G6/G7 | Cold/warm, установленный кэш, legacy fallback/SAFE CONTENT PATCH, Web и Flutter reader на A и закреплённом fixture, сверка разрешённой проекции, отказ на несовместимом candidate. По одному последовательному G6 smoke на одобренной поверхности. Убедиться, что App Check/TTL соответствуют принятому плану совместимости. **OPEN** |
| R1 · Rollback | G5 + G7 | Один локальный RC сценарий с ошибкой и N → N+1 → N+2, monotonic pointer/legacy/grouped revisions, revoked остаются закрыты, сохранены aliases/архив. Наблюдаемый облачный rollback/readback там, где он отдельно одобрен, иначе отметить ограничение и не заявлять cloud rollback verified. **OPEN на итоговом RC** |

## 3. Hosting и совместимость

| Surface | Приёмка |
| --- | --- |
| `/content-release/v1/current.json` | `application/json; charset=utf-8`, `nosniff`, `no-cache, max-age=0, must-revalidate`, проверка ETag. Monotonic seq, то же значение допускает только тот же неизменный pointer. |
| `/content-release/v1/releases/**`, `/content-release/v1/objects/**` | Точные decoded SHA/size, `public, max-age=31536000, immutable`, `nosniff`, отсутствующий путь даёт 404. При сохранении полной версии проверить архивные ссылки и pinned/retained paths. |
| `/public-prayers-v1.json` | Точный независимый legacy baseline, совместимые текущие headers, прежний клиент и URL. Root alias не переключается на V1-проекцию. |
| `/content-release/v1/public-prayers-v1.json` | Точная проверенная V1-проекция, JSON и `nosniff`, revalidation для изменяемого URL. Ни одного protected текста или служебного поля. Требования финальной дельты #370 по двум путям имеют приоритет над прежним описанием одного alias в A1. |

[Контракт A1](https://github.com/senddownrain/mybrev/blob/9c7174b73eb9b75c6535eb9766376b035ff31390/docs/content-release/CONTENT_RELEASE_CONTRACT.md) · [Финальный контракт alias](https://github.com/senddownrain/mybrev/blob/9c7174b73eb9b75c6535eb9766376b035ff31390/docs/content-release-trusted-publisher/DELTA_HANDOFF_CORPUS.md)

Code-only beta #345 до первого V1 сохраняет собственную процедуру reviewed Hosting и smoke, с пином корневого каталога для пропуска экспорта из Firestore. Перед одобренным выпуском повторно закрепить exact tip и baseline из действующего состояния. После первого V1 применяются H1/H2 и общий эксклюзивный контроль Hosting. [Процедура #345 и критерии G6](https://github.com/senddownrain/mybrev/blob/a42a4d9005a3d7befc1d9ea642526b349cd9792a/docs/backup-recovery/RELEASE_GATE.md#5-предложение-владельцу-code-only-выпуск-345)

## 4. Что передать G7

1. Забрать текущий SHA #369 и пины из §1 в RC #371. Выполнить один интеграционный синтетический сценарий с финальными Rules, shared barrier, двумя aliases, N → N+1 → N+2 и негативными проверками §§2–3. Использовать зафиксированные результаты прежних drill, если их исходные условия сохраняются.
2. Зафиксировать результаты по каждому gate, exact SHA, CI/run links, budgets и закрытые evidence IDs. До owner approval и при любом OPEN обязательного gate сохранить **LIVE NO-GO**. Проводить отдельно cutover, reserve, mutate/activate/readback и finalize с доказательствами, которые возникают на каждой фазе. При ошибке сохранять freeze.
3. Оставшиеся облачные действия перечислены по порядку в [OWNER_ACTIONS.md](OWNER_ACTIONS.md). WIF и полный отдельный staging остаются отложенными. Локальный VERIFIED CORPUS и FINAL LOCAL READY подтверждают соответствующие входы RC. Изоляция, IAM, paid backup/restore, живой transport и smoke требуют своих квитанций.
