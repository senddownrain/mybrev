# Облачные gates · OWNER_ACTIONS

Локальная приёмка и CI дают право рассматривать кандидат к выпуску. Каждую операцию с облаком утверждает владелец отдельно по точному SHA, цели и бюджету. Статусы ниже относятся к этой приёмке.

## Технические блокеры LIVE

- **Firestore Publisher.** CLI принимает локальные профили и `v1-isolated-firestore-emulator`. В RC отсутствует интегрированный live-транспорт для reserve, mutate, транзакционных proofs, Firestore readback, resume и finalize. Read-only сбор корпуса решает отдельную задачу. [CLI Publisher](https://github.com/senddownrain/mybrev/blob/9c7174b73eb9b75c6535eb9766376b035ff31390/scripts/content/publisher/cli.mjs)
- **Firebase Hosting.** `planHostingVersion` и `prepareHostingVersion` проверяют байты контентного namespace. `readBackHostingVersion` требует внедрённых `observeVersion` и `readBytes`. Живой адаптер определения version ID и inventory, полной подготовки/активации и readback в контуре Publisher отсутствует. В штатном release workflow отсутствует обязательный вызов `verifyDeployPreserves` для полного дерева. [Hosting version](https://github.com/senddownrain/mybrev/blob/9c7174b73eb9b75c6535eb9766376b035ff31390/scripts/content/publisher/hosting-version.mjs)
- **Первый V1 bootstrap.** `planHostingVersion` проверяет V1 pointer/manifest/alias в baseline до подготовки следующего поколения. Для первого выпуска нужен отдельно принятый путь с доказанным отсутствием V1 pointer и предыдущего parent, точной исходной Hosting-версией и сохранением корневого legacy-алиаса. Локальный прогон 1 → 2 использовал готовый V1 baseline. [RUNBOOK G5](https://github.com/senddownrain/mybrev/blob/4aeecd920187c1173277dafa64692817138ccb45/docs/backup-recovery/RUNBOOK.md)

## Обязательные gates G5

OPEN означает, что владелец ещё не закрыл gate. NOT TESTED означает отсутствие фактического прогона соответствующей поверхности. [Критерии G5](https://github.com/senddownrain/mybrev/blob/4aeecd920187c1173277dafa64692817138ccb45/docs/backup-recovery/RELEASE_GATE.md)

| Gate | Локально | Облако | Условие допуска |
| --- | --- | --- | --- |
| T1 · Точный RC | См. [Checks #371](https://github.com/senddownrain/mybrev/pull/371/checks) | OPEN | Принять пины, diff, целевую среду и бюджеты. Штатный выпуск требует отдельно одобренного SHA. |
| T2 · GitHub и credentials | NOT TESTED | OPEN | Независимый reviewer, правила ветки и environment, точный SHA/target. Проверить метаданные потенциального раскрытия, заменить и отозвать затронутые ключи. |
| B1 · PITR и backups | NOT TESTED | OPEN | Согласовать бюджет и квоту. Подтвердить PITR, delete protection, пригодный READY backup и ежедневное расписание с хранением 14 дней. |
| B2 · Изоляция восстановления | PASS, drill G5 | OPEN | Проверить отдельную закрытую БД, client deny, effective IAM, отсутствие маршрутов и триггеров production, terminal restore success. |
| B3 · Доказательства восстановления | PASS, drill G5 | OPEN | Сверить typed digest, count, подколлекции, индексы и controls с независимой точкой. Измерить RPO/RTO и закрыть временные доступы. |
| I1 · Изоляция writers | NOT TESTED | OPEN | Сверить 83 пути G4 и дополнения RC. Закрыть старые Functions, SDK/REST, S5 и PR245 execute/resume/rollback. Учесть in-flight, повторы, выпущенные токены и эксклюзивность Hosting. |
| I2 · Rules и writers | PASS | OPEN | Подтвердить совместимое включение с границами счётчиков, отсутствие seed, open и freeze. Отдельно доказать изоляцию путей, обходящих Rules. |
| I3 · Cutover | PASS, Emulator | OPEN | Один seed с `exists:false` и строгий флаг для принятых Functions, CLI и PR245. Проверить Access Sets V2, групповые ревизии и полный legacy manifest. Зафиксировать запас по документам, запросу, операциям и времени транзакции. |
| P1 · Sealed approval | PASS для преемника V1 | OPEN | Закрыть блокеры live-транспорта и bootstrap. Одобрить Git SHA, оба sealed плана, exact target, parent, seq, оба alias descriptors и бюджеты. |
| P2 · Freeze и baseline | PASS, Emulator | OPEN | Reserve сверяет revision/fence и owner. После freeze подтвердить единый readTime, состав, updateTimes, guards, legacy и proof до первой записи. |
| P3 · Apply и журнал | PASS, Emulator | OPEN | Утвердить apply отдельно. Сверить CAS, proofs, legacy SAFE CONTENT PATCH, полный Firestore и Hosting readback до finalize. Проверить resume с новым fence и сохранение freeze при ошибке. |
| H1 · Hosting preflight | PASS для локального namespace | OPEN | Принять полный site tree, версию для отката приложения, сохранность старых immutable путей и обоих алиасов. Подключить проверку к штатному release job. |
| H2 · Hosting readback | PASS, Emulator | OPEN | Прочитать одну наблюдаемую версию до и после, сверить inventory и SHA/size двух алиасов, pointer, manifest и объектов. Проверить CDN headers, ETag/304, gzip, Brotli при наличии, 404 без SPA и latency. |
| C1 · Клиенты | PASS, Web и Dart | OPEN | Подтвердить обычное чтение с 0 запросов Firestore/App Check и реальную аттестацию защищённого доступа. Native Android/iOS acceptance и реальный App Check имеют статус NOT TESTED. |
| R1 · Rollback | PASS в цепочке Emulator | OPEN | Подтвердить штатное восстановление Hosting и компенсацию новым seq, с legacy и групповыми ревизиями и закрытым отозванным доступом. Cloud rollback имеет статус NOT TESTED. |

Hosting Emulator с POSIX-нормализацией вернул `immutable` также для 404 отсутствующих object и manifest. До включения V1 проверить отрицательное кэширование на CDN и доступность объекта после публикации.

## Последовательность контролируемого выпуска

1. Владелец и G5 сверяют итоговый CI, точные пины, reviewed target, бюджеты и план восстановления. Для выпуска готовят отдельно одобренный SHA по пути штатного релиза.
2. Закрывают gates восстановления и ключей. Проверяют полный legacy manifest, фиксируют согласованный baseline Firestore и версию Hosting для восстановления. Готовят совместимые writers и проверенный forward/rollback. Отдельным reviewed release вводят candidate Rules до создания барьера и подтверждают совместимость открытого пути.
3. Останавливают и дожидаются завершения старых writers, изолируют PR245 и операторские копии. В изолированном окне создают seed и включают `CONTENT_RELEASE_BARRIER_REQUIRED=1` для закреплённых writers и среды PR245. Проверяют отказ PR245 до доступа к credentials и open/freeze для редакторов, Access Sets V2 и Admin SDK writers.
4. После закрытия технических блокеров запечатывают оба плана и отдельно утверждают reserve. Publisher закрывает окно и сверяет полный frozen baseline. Для mutate и Hosting activation требуется отдельное решение. После SAFE CONTENT PATCH сверяют документ, индексы и `contentManifest/current`, затем наблюдаемую Hosting-версию, immutable-архив и оба алиаса. Только подтверждённый readback разрешает finalize.
5. При сбое сохраняют журнал, proof, owner и fence. Resume допускается для того же SHA и seq после установления владения. Компенсация использует отдельный проверенный план с новым seq и актуальными preconditions.
6. После CDN, App Check и native acceptance владелец отдельно разрешает включение V1. Web и Flutter начинают со штатного legacy по умолчанию. [G5 OWNER_ACTIONS](https://github.com/senddownrain/mybrev/blob/4aeecd920187c1173277dafa64692817138ccb45/docs/backup-recovery/OWNER_ACTIONS.md)
