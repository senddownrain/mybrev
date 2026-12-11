# B6 — резервирование и восстановление (backup / recovery)

Состояние на 11.12.2026. База Web `e224dc4de4bd512ad9db952f3e13333a2a023fc7`. Live Hosting собран из `8d7e08f851ace10585733369c2b6afc285ffdf8c` (run [47515969489](https://github.com/senddownrain/mybrev/actions/runs/47515969489), version `8a0574b29aa4fb61`, release 2026-12-05T11:46:13Z).

Здесь «B6» означает backup/recovery. Это не B6 исходного аудита (B2/B3 Restart V2).

## 1. Факты о live проекте `ibreviaryby` (только метаданные)

Firebase CLI 15.11.0, 2026-12-11T14:20–14:21Z, записано в `evening-v3/LIVE_READS.md`. Ни одного документа Firestore не прочитано.

| Статус | Что проверено | Результат |
| --- | --- | --- |
| VERIFIED | `firestore:databases:list` | В проекте одна база `(default)`: `FIRESTORE_NATIVE`, Standard edition, `locationId nam5`, `freeTier: true`. |
| VERIFIED | PITR | `POINT_IN_TIME_RECOVERY_DISABLED`. `versionRetentionPeriod 3600s`, то есть прошлые версии доступны только за последний час. |
| VERIFIED | Защита от удаления | `DELETE_PROTECTION_DISABLED`. |
| VERIFIED | Расписания backup | `firestore:backups:schedules:list` возвращает `[]`. |
| VERIFIED | Backups | `firestore:backups:list` возвращает пусто. Управляемой резервной копии нет. |
| VERIFIED | Hosting | Один сайт `ibreviaryby` (DEFAULT_SITE). Preview channels отсутствуют. Канал `live`: `retainedReleaseCount 2147483647`, текущая version `8a0574b29aa4fb61`, 319 файлов, 5 256 891 B. История releases хранится, поэтому откат Hosting на прошлую version возможен. |
| VERIFIED | GitHub | Environment `production`: `protection_rules: []`, `deployment_branch_policy: null`. `FIREBASE_SERVICE_ACCOUNT_IBREVIARYBY` объявлен как **repository** secret (updated 2026-10-19), а не environment secret. Environment secrets у `production` нет. Rulesets пустые. Тело ключа не читалось. |
| UNKNOWN | Тарифный план / billing account / бюджет / alerts | `freeTier: true` и правило команды «Spark, 50k reads/day» указывают на Spark. У агента нет gcloud-учётки и прав Billing. **Владелец:** Firebase Console → Usage and billing → Details & settings. Запишите план и наличие billing account и budget alerts. |
| UNKNOWN | IAM / 2FA владельцев, ключи SA | Нет прав gcloud. **Владелец:** Google Cloud Console → IAM & Admin → IAM (список principals с Owner/Editor/datastore.*), Service Accounts → Keys (key ID, дата создания, без скачивания). Google Account → Security → 2-Step Verification у каждого Owner. |
| UNKNOWN | Webhooks репозитория | Без scope `admin:repo_hook` API возвращает 404. **Владелец:** GitHub → Settings → Webhooks и GitHub Apps. |
| UNKNOWN | Branch protection `main` | Без admin API возвращает 404. Rulesets пустые. B4 (#365) видел `protected: false`. |

**Вывод.** Для Firestore сейчас нет ни одного облачного механизма восстановления: нет PITR, нет backups, нет export. Восстановить данные можно только из локальных/приватных копий операторов, если они есть, и из истории git (seed/импорт). Hosting откатывается отдельно через историю versions.

## 2. Что говорит официальная документация (проверено 11.12.2026)

- Scheduled backups, PITR, managed export/import и clone требуют Blaze или включённого billing. На Spark их нет. [Firestore backups](https://firebase.google.com/docs/firestore/backups) · [PITR](https://cloud.google.com/firestore/native/docs/use-pitr) · [export/import](https://firebase.google.com/docs/firestore/manage-data/export-import)
- Restore из backup пишет только в **новую** базу с неиспользованным ID. Backup лежит в той же location, что и источник (`nam5`). Хранится до 14 недель. На базу допускается одно daily и одно weekly расписание. TTL policies и Security Rules в backup не входят. [backups](https://cloud.google.com/firestore/native/docs/backups)
- PITR хранит 7 дней, одну версию в минуту. Восстановление: чтение с `readTime`, `gcloud firestore export --snapshot-time` или clone в новую базу той же location. [PITR](https://cloud.google.com/firestore/native/docs/pitr) · [clone](https://cloud.google.com/firestore/native/docs/manage-databases)
- Restore и clone в **другой проект** в прочитанных страницах не описаны. Cross-project возможен только через export → import: импорт в другой проект документирован, нужен доступ service agent к bucket. Import **перезаписывает** документы с тем же ID, поэтому импорт в live запрещён.
- Стоимость: export = 1 read на документ, import = 1 write на документ, плюс хранение в GCS. Backup и PITR тарифицируются за GiB-month, restore — по размеру backup. Цены для `nam5` со страницы прайса получить не удалось. **Владелец:** сверьте их в [Firestore pricing](https://cloud.google.com/firestore/pricing) перед решением.
- IAM: `roles/datastore.backupSchedulesAdmin`, `roles/datastore.restoreAdmin` или `roles/datastore.owner`. Для export/import нужен `roles/datastore.importExportAdmin` плюс `roles/storage.admin` на bucket.

**Следствие для 21.12.** Проверенное восстановление в изолированном облачном target на Spark невозможно. Нужно решение владельца о переходе на Blaze с budget alert и о бюджете, см. §5. До этого trusted live запись в Firestore (C1.2b Publisher apply, C2.2 правки, C6 cutover) остаётся **NO-GO**.

## 3. Локальная воспроизводимая тренировка (Firestore Emulator)

```bash
npm run test:backup-recovery   # офлайн: guard, digest, projection, compensation, Hosting retention (8 тестов)
npm run test:backup-drill      # Emulator: полный drill, JSON отчёт, exit != 0 при любом провале
```

Нужны Java 21 и firebase-tools (в CI `15.28.1`). Код: `scripts/backup-recovery/`.

| Шаг | Что доказывается |
| --- | --- |
| Seed | Синтетический корпус из 34 документов в 17 коллекциях. Входят 13 V1 коллекций (4 диоцеза, temporal/Proper/Commons, чтения с альтернативами, I/II Нешпары, holyweek, `_feast/_dayIds`, string/number period), legacy `contentManifest/current` и `contentManifest/{collection}`, `priestContentControl/publicPrayerTags`, control revision `contentReleaseControl/current`, protected canaries (`canonicalCatalog` с подколлекцией, protected prayer/category, публичная prayer с access set). |
| Snapshot | Сохраняется точная REST-кодировка (integer и double различаются, timestamp, вложенные map/array). Digest: SHA-256 по canonical sorted-key JSON, отдельно по каждой коллекции и общий. Закреплено: snapshot `e14e8633f97a2c3f0bff2285b62d96060c36224fccfb854d3fd886d83aeae371`, public projection `5dedb5cdc0b9dc401f8d8ccb02bb50ea6f62df8ee915a27cba42f3b62b6a73a3`. |
| Guard | Отказ в пяти случаях: live ID `ibreviaryby` (включая подстроку), не `demo-*` проект, restore в source, не-loopback emulator host, заданный `GOOGLE_APPLICATION_CREDENTIALS`. Отказ также для изменённого snapshot и непустого target. Клиент строит URL только к emulator origin. |
| Restore | Target — отдельная база `demo-b6-restore`. Каждая запись идёт с precondition `exists:false`, поэтому перезапись невозможна в принципе. Сценарий: имитируется частичный commit (crash); restore без resume отказывает; resume с injected failure останавливается; повторный resume сверяет уже записанное побайтно и дописывает остальное. Затем readback digest и public projection сверяются с source. |
| Rollback | На изолированном target: N (seq 1) → плохой N+1 (seq 2: правка, удаление, лишний документ, revoke) → компенсация N+2 с **новым** seq 3. Все записи CAS по `updateTime`, control doc тоже CAS. Параллельный writer меняет control между plan и apply, и весь план отклоняется атомарно; после этого строится план заново. Revoked документ не воскрешается. Readback digest совпадает с ожидаемым в плане и записан в control. |
| Hosting | Отдельно от Firestore: retention union = last 30 ∪ 90 дней ∪ pins ∪ current. GC выдаёт только dry-run список. Code-only deploy обязан сохранить побайтно retained objects и releases, не уменьшать `releaseSeq` pointer (одинаковый seq с другим SHA отклоняется) и сохранить alias `/public-prayers-v1.json`. |

Результат 11.12.2026: два прогона подряд PASS, digest совпали. Emulator-запросов за прогон: source 109, restore 314. Live запросов 0.

**Чего это НЕ доказывает:** облачный RTO/RPO, права IAM на restore, реальный объём, поведение managed backup/clone. Локальная синтетика не равна cloud acceptance.

## 4. Runbook отката (только по решению владельца / релизного координатора)

Правила:
- Никакой cross-service atomicity: Firestore, Hosting и мобильные bundles откатываются отдельными шагами с отдельным readback.
- Firestore никогда не восстанавливается поверх live. Restore и clone идут в **новую** базу. Исправление live — это компенсирующий выпуск с новым `releaseSeq` через trusted Publisher (C1.2b) по sealed plan с CAS-preconditions. Ревизия никогда не откатывается назад.

### 4.1 Hosting (code-only или CDN)
1. Остановите дальнейшие deploy: отмените активные runs `Deploy Web to Firebase Hosting`.
2. Последняя рабочая version сейчас `8a0574b29aa4fb61` (`8d7e08f8`). Откатите её через Firebase Console → Hosting → Release history → ⋮ → Rollback. Это действие создаёт **новый** release с прежними байтами. CLI `hosting:clone` в `--help` 15.11.0 документирует только `<siteId>:<channelId>`. Клонирование по version ID не проверено, поэтому используйте Console.
3. Readback: `ETag`/`Last-Modified` на `/`, sha256 `/public-prayers-v1.json`, затем `/content-release/v1/current.json`, когда он появится.
4. V1 objects immutable: откат Hosting не удаляет их, а pointer меняется только новым seq.

### 4.2 Firestore содержимое V1
1. Остановите writers: барьер G7 `contentReleaseControl/writers.directWritesFrozen=true` (кандидат, не применён) и CAS/epoch C1.2b для Admin SDK.
2. Источник baseline — последний sealed release (immutable bytes на Hosting) или backup/PITR, если они будут включены. Restore или clone выполняется в новую базу `restore-YYYYMMDD`, затем readback digest.
3. Компенсирующий plan (`planCompensation`) строится так: новый seq, CAS на каждый документ и control, revoked не восстанавливаются, plan SHA-256 утверждает владелец.
4. Apply одним Publisher, затем readback digest, затем новый CDN release. При partial failure возобновление идёт по журналу; расхождение означает stop и эскалацию.

### 4.3 Stop conditions
Любое из следующего означает stop всех дальнейших публикаций и эскалацию владельцу: отклонён CAS или precondition, digest readback не совпал, reads выше бюджета операции, 5xx или 403 на публичных путях, протечка canary или закрытого текста.

## 5. Действия владельца (B6)

1. **Решение о Blaze** с budget alert, например 5 USD/мес с уведомлениями 50/90/100 %: Firebase Console → Usage and billing. Без этого нет ни backup, ни PITR, ни export.
2. После Blaze: Firestore → Disaster recovery → включите **PITR** (7 дней) и **daily backup schedule** с retention 14 дней (`firebase firestore:backups:schedules:create --recurrence DAILY --retention 14d --database "(default)"`). Это отдельное явное решение. Агент его не выполняет.
3. Restore drill в облаке: `firebase firestore:databases:restore --backup <backup-name> --database restore-drill-YYYYMMDD` в тот же проект и новую базу. Затем read-only сверка counts/digest скриптом из `scripts/backup-recovery/`. Расширение guard для облачного target — отдельный review. После этого удалите drill-базу. Учтите, что вторая база выходит за free tier.
4. Включите delete protection на `(default)`: `gcloud firestore databases update --database="(default)" --delete-protection`.
5. Заполните UNKNOWN из §1: план/billing, IAM/2FA, ключи SA, webhooks.
