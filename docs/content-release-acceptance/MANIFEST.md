# Content Release V1 · пины G7

Приёмка начата 13.12.2026. Компоненты закреплены по полным SHA. Совместный CI относится к итоговому head [#371](https://github.com/senddownrain/mybrev/pull/371).

| Компонент | Закреплённый SHA | HANDOFF |
| --- | --- | --- |
| C1.2b · [#370](https://github.com/senddownrain/mybrev/pull/370) | `9c7174b73eb9b75c6535eb9766376b035ff31390` | [Контракт и дельта корпуса](https://github.com/senddownrain/mybrev/blob/9c7174b73eb9b75c6535eb9766376b035ff31390/docs/content-release-trusted-publisher/DELTA_HANDOFF_CORPUS.md) |
| C1.2c · [#370](https://github.com/senddownrain/mybrev/pull/370) | `97a6028a4cb64a87b7f804945c3f218280a08914` | [Live adapters и bootstrap](../content-release-trusted-publisher/LIVE_HANDOFF.md) |
| G1 · [#367](https://github.com/senddownrain/mybrev/pull/367) | `b854969020e4ec9ede24a744969974cae282aac3` | [Fixtures и профиль A](https://github.com/senddownrain/mybrev/blob/b854969020e4ec9ede24a744969974cae282aac3/docs/content-release-client-fixtures/HANDOFF.md) |
| G2 · [#368](https://github.com/senddownrain/mybrev/pull/368) | `dbc79a170364609b1e92f5c65817e62e0c991c84` | Локальный HANDOFF G2 → G7 и [CI компонента](https://github.com/senddownrain/mybrev/actions/runs/49121685488) |
| G3 · Flutter [#191](https://github.com/senddownrain/ibreviarybyapp/pull/191) | `a35a404016d132b3d351f46ab7f2d49bb555443c` | [Flutter HANDOFF](https://github.com/senddownrain/ibreviarybyapp/blob/a35a404016d132b3d351f46ab7f2d49bb555443c/docs/content-release-client/HANDOFF.md) |
| G4 · [#363](https://github.com/senddownrain/mybrev/pull/363) | `29bd863227291d00f4c7311d24e77b92fcd11e0c` | [Writers, Functions и cutover](https://github.com/senddownrain/mybrev/blob/29bd863227291d00f4c7311d24e77b92fcd11e0c/docs/security/direct-writer-hardening/HANDOFF.md) |
| G5 · [#369](https://github.com/senddownrain/mybrev/pull/369) | `4aeecd920187c1173277dafa64692817138ccb45` | [Release gate и HANDOFF для G7](https://github.com/senddownrain/mybrev/blob/4aeecd920187c1173277dafa64692817138ccb45/docs/backup-recovery/RELEASE_GATE.md) |

| Вход | Значение |
| --- | --- |
| Контракт | C2 `c2.1-4`, профиль A, schema 1, Codec 1, liturgy data 1 |
| Общий fixture import | `163fc9b470af1ca09628929c8559aaf4fc199351` |
| Digest `SHA256SUMS` | `485b13c2008668f66fbdd7d570cdd5cc2d694349706fc1cfc4b0069970f1e5fd` |
| Состав fixture | 371 SHA-256, 54 overlay-вектора, `positive-v1` |
| SHA-256 локальной проекции A | `1b9267917bda36d5d02b2d3f8b27c5618cb6293db0a5375f95e5347b5c0105e3` |
| Manifest A, seq 1 | `d014907c0af3e86a710a40d66c2fee9186acdcd92746d4858aac37dc7df4a989` |
| Content version A | `11d53edc48759ca00a57d76652ececc670c68c7bf15f3ffaba4c4de9cc971ac8` |

## Интеграция

- G7 [#366](https://github.com/senddownrain/mybrev/pull/366) продолжает `architecture/content-release-v1-acceptance` от `09f08574ad01ff587bbcdfa420008568c1749f70`.
- RC [#371](https://github.com/senddownrain/mybrev/pull/371) продолжает `integration/content-release-v1-rc` от `f7b76bc79b79e1f112eb57bfa8ce94ecef5bab26`. Ветка предназначена исключительно для CI. Merge в main и deploy запрещены.
- Обычные merge-коммиты сохраняют историю RC. #367 уже содержит точный #370, который содержит #362. Проверяются достижимость обоих пинов, исходный импорт fixtures, G4 packager, разделение entrypoints и единый `contentReleaseControl/writers`.
- В merge #368 сохранены отложенная аттестация публичного V1 и обработка позднего токена из #345. Сохранились обе группы сценариев браузерного smoke. Они проходят на общем RC с мокированной аттестацией.
- Интеграционный адаптер архива Firestore Emulator использует точный guard финального G5 и отдельный синтетический корневой legacy-алиас из G1. Он проверяет оба alias URL и immutable-архив в режиме `codeOnly`. Артефакты профиля A и приватные данные в CI отсутствуют.
- Flutter #191 проверяется по отдельному закреплённому SHA. Подготовка мобильного релиза #192 входит в базу. Режим по умолчанию — `legacy`.
- После локальной проверки опубликовать итоговый RC в существующий #371 одним обновлением ветки. Зафиксировать точные head #366 и #371, ссылку и результат CI на head RC, а также проверку точного Flutter SHA. Локальная проекция и приватные квитанции остаются вне Git и CI.
