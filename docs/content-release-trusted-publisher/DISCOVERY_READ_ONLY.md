# C1.2b · Сбор полного корпуса Firestore

Цель одного прохода — зафиксировать полную выборку V1 и минимальные проекции guard-коллекций на одном `readTime`. Цель по метаданным Firestore — `projects/ibreviaryby/databases/(default)`, `nam5`, `FIRESTORE_NATIVE`, Standard. Список коллекций, control paths и масок закреплён в `corpus-read-plan.mjs`. В начале `batchGet` получает серверный `readTime` по `contentReleaseControl/writers`. Если документа ещё нет, его отсутствие фиксируется в отчёте. Все остальные point reads и страницы используют ровно этот `readTime`. Он подтверждает согласованность снимка для анализа. Условия выпуска G4/G5/G7 действуют отдельно.

| Параметр одного прохода | Значение |
| --- | ---: |
| Предварительная оценка чтений | 5 080 |
| Максимум read units по модели плана | 7 000 |
| Максимум документов, включая найденные control docs | 6 500 |
| Максимум query pages, включая пустые | 96 |
| Максимум документов на странице | 250 |
| Максимум закрытого артефакта | 128 MiB |
| Максимум времени попытки | 20 минут |

Драйвер резервирует до `limit` read units на запрос. За пустую страницу учитывается один read unit. При неизвестном результате этот резерв сохраняется верхней оценкой в отчёте, а проход завершается. Страницы идут по `__name__` с эксклюзивным курсором. Последняя страница каждой коллекции должна быть короче её фактического `limit`, включая пустую страницу после точного заполнения. Префикс корпуса не считается полным. Оба Cloud Firestore RPC, `batchGet` и `runQuery`, читают данные без открытия серверной транзакции. [RunQuery](https://docs.cloud.google.com/firestore/docs/reference/rest/v1/projects.databases.documents/runQuery) · [Firestore billing](https://firebase.google.com/docs/firestore/pricing)

## Границы этапов

- **RAW CAPTURE** сохраняет каждый подтверждённый ответ Firestore REST отдельным `NNNN.raw.json`. Файлы содержат исходные байты, включая типы значений Firestore и результаты отсутствующих point reads. На этом этапе действуют проверки цели, времени чтения, размеров, курсоров и масок. При ошибке успешно записанные страницы остаются в закрытом каталоге с `INCOMPLETE.json`. При прерывании процесса каталог без `RAW_COMPLETE.json` также считается неполным.
- **LOCAL VALIDATION** перечитывает страницы в порядке манифеста, сверяет хеши, бюджеты и полноту, затем применяет текущие проверки control-документов, guards, формата V1 и контент-политики. Ошибка возвращает код правила. Повторный запуск работает с теми же файлами после отключения временного доступа.
- **VERIFIED CORPUS** выдаёт локальную квитанцию со счётчиками и хешами проекции. Квитанция сохраняет `publishable: false`. Допуск к сборке или публикации определяется действующими условиями C1.2b, G4, G5 и G7.

Первый проход сохранил квитанции запуска и остановки. Страницы, соответствующие 4 186 учтённым документам, на диск не записывались.

## Согласование и запуск

1. Сформировать план локально. Его SHA-256 связывает цель, инвентарь, лимиты, версию Node, код и закреплённые зависимости. Перед согласованием проверить тот же SHA на машине запуска.

   ```powershell
   node --input-type=module -e "import {v1Implementation} from './scripts/content/publisher/identity.mjs'; import {cloudDiscoveryProposal} from './scripts/content/publisher/corpus-cloud.mjs'; console.log(JSON.stringify(cloudDiscoveryProposal(v1Implementation(process.cwd(),{discovery:true})), null, 2));"
   ```

2. Подтвердить цель запросом метаданных базы. Для отдельного существующего read-only service account подтвердить эффективные `datastore.entities.get` и `datastore.entities.list` для целевой базы, отсутствие полномочий на запись и возможность impersonation под локальным ADC. Проверка IAM не меняет bindings. Базовые роли, содержащие права на запись, для запуска не подходят. [Firestore IAM permissions](https://docs.cloud.google.com/iam/docs/roles-permissions/firestore)
3. Сверить `document/read_ops_count` в текущем суточном окне Pacific. Для бесплатного прохода подтвердить остаток не меньше 7 000 read units с запасом на задержку метрик и текущую нагрузку. Для режима `blaze-paid` подтвердить активную привязку Cloud Billing и согласованный платный бюджет до 1 USD. Остаток бесплатной квоты в этом режиме справочный. Оценка для 7 000 платных чтений и трафика — до **0,722950 USD** по опубликованным ставкам. Драйвер ограничивает суммарный объём полученных ответов 128 MiB. В оценку включён запас 3 GiB на один ответ, передачу которого сервер мог начать до остановки клиента. [Тарификация Firestore](https://cloud.google.com/firestore/pricing) · [Пример тарификации nam5](https://docs.cloud.google.com/firestore/native/docs/billing-example) · [Мониторинг Firestore](https://firebase.google.com/docs/firestore/monitor-usage)
4. Проверить существующий закрытый локальный каталог вне любого Git worktree. Создать там `approval.json` в каноническом формате Publisher. Поля файла `schemaVersion: 1`, `plan`, `planSha256`, `targetEvidenceSha256`, `principal`, `quota` и `privateDirectory`. В `principal` входят `serviceAccount` и `permissionEvidenceSha256`. В `quota` входят `availableReadUnits`, `observedAt`, `validUntil` и `evidenceSha256`. Для `blaze-paid` в `quota` добавляются `mode`, `billingEnabled`, `billingEvidenceSha256`, `freeReadUnitsRemaining`, `maxSpendUsdMicros` и `estimatedMaxUsdMicros`. В `principal` добавляется `expiresAt`, который должен покрывать 20 минут после закрытия окна запуска. Время указывается в UTC с миллисекундами. Окно актуальности доказательства ограничено 15 минутами. Хеши ссылаются на проверенные локальные доказательства. Токены и ключи в файл не входят.
5. Локально проверить синтаксис и ветки команды запуска до активации reader. Представить владельцу SHA-256 канонического `approval.json` вместе с SHA плана и итогами проверок. После отдельного согласования точного SHA выполнить один проход в пределах окна квоты. Использовать закрытую команду запуска с отзывом обеих временных привязок и отключением reader в `finally` сразу после RAW CAPTURE или ошибки. Вызов захвата внутри команды выглядит так.

   ```powershell
   node scripts/content/publisher/corpus-cloud.mjs --approval-file $privateApprovalFile --approved-sha $approvedEnvelopeSha
   ```

Драйвер берёт токен Firestore только для указанного service account. До аутентификации файл попытки эксклюзивно создаётся и синхронизируется на диск. Потеря ответа, истечение времени, несовпадение `readTime` или любой исчерпанный лимит останавливают проход. Повтор с тем же SHA блокируется. После успешного захвата команда возвращает `rawSha256` манифеста. После отзыва доступа передайте его локальному валидатору.

```powershell
node scripts/content/publisher/corpus-local.mjs --archive $privateRawArchive --raw-sha $rawSha256
```

## Воспроизведение и передача

```powershell
node --input-type=module -e "import {prepareFixtureFiles} from './scripts/content/publisher/emulator-fixture.mjs'; prepareFixtureFiles();"
$env:FIRESTORE_EMULATOR_HOST = '127.0.0.1:8894'
$env:C12B_TEST_RAW_ROOT = $privateTestDirectory
node --test --test-concurrency=1 tests/corpus-discovery.emulator.mjs tests/corpus-cloud.test.mjs tests/trusted-publisher-wave2.test.mjs
```

После подтверждённого прохода исходные документы, транскрипт с ID и служебные значения остаются в закрытом каталоге. G1 сначала сверяет полноту и применяет текущую классификацию с отказом при неизвестной схеме. G2/G3 прогоняют профили A и B на одном одобренном входе. Отчёт фиксирует отличия по публичным путям, хешам чанков и `contentVersion`, а также пропуски по существующей семантике клиентов. Глеб получает проверенную публичную проекцию, агрегаты, schema gaps, хеши и общие fixtures, прошедшие ту же проверку публичности.
