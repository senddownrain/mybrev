# Действия владельца: backup и защита выпуска

Состояние на 12.12.2026. Это подготовка. Агент ничего из списка не выполнял. Каждый платный или необратимый шаг требует отдельного согласия.

## 1. Billing и backup

**Тариф: UNKNOWN.** Прежний вывод «Spark» снят.
- `freeTier: true` означает только, что база получает бесплатную квоту. Тариф это не доказывает.
- В проекте развёрнута функция второго поколения `canonicalCatalog` (`europe-west1`). Для deploy функций нужен Blaze, значит, billing был включён в момент deploy. Текущее состояние это не доказывает.

| # | Шаг | Где |
| --- | --- | --- |
| 1 | Записать тариф, billing account, расходы за месяц и существующие budgets | Firebase Console → Usage and billing |
| 2 | Записать размер базы и число документов | Firestore → Usage |
| 3 | Создать budget. Предложение: 10 USD/мес сверх текущих расходов, уведомления 50/90/100 % | Cloud Billing → Budgets & alerts |
| 4 | Отдельно согласиться на delete protection, PITR и daily backup | Команды ниже |
| 5 | Отдельно согласиться на один restore и, после сверки, на удаление восстановленной базы | Команды ниже |

Budget alert только уведомляет и **не ограничивает** расходы ([документация](https://docs.cloud.google.com/billing/docs/how-to/budgets)).

### Оценка стоимости

Размер базы неизвестен. Цены `nam5` получить не удалось: в таблице [Firestore pricing](https://cloud.google.com/firestore/pricing) не был виден регион. Её значения похожи на почасовые; при пересчёте ×730 выходит около 0,15 USD/GiB-мес для PITR, 0,03 для backup и 0,20 USD/GiB за restore. Для запаса все цены ниже удвоены. Это ориентир, а не смета.

| Размер базы | PITR 7 дней, в месяц | 14 daily backups, в месяц | Один restore | Первый месяц |
| --- | --- | --- | --- | --- |
| 0,25 GiB | 0,08 | 0,21 | 0,10 | ≈ 0,4 USD |
| 1 GiB | 0,30 | 0,84 | 0,40 | ≈ 1,5 USD |
| 5 GiB | 1,50 | 4,20 | 2,00 | ≈ 7,7 USD |

Расчёт: цена × размер, backup × 14 копий. Не учтены хранение восстановленной базы и reads при сверке: у второй базы нет бесплатной квоты. Delete protection — настройка базы, отдельной платы в прочитанной документации не указано. Перед согласием сверить цены `nam5` в калькуляторе.

### Точные параметры (НЕ выполнять без согласия)

```bash
gcloud firestore databases update --project=ibreviaryby --database="(default)" --delete-protection
```
```bash
gcloud firestore databases update --project=ibreviaryby --database="(default)" --enable-pitr
```
```bash
gcloud firestore backups schedules create --project=ibreviaryby --database="(default)" --recurrence=daily --retention=14d
```
```bash
gcloud firestore backups list --project=ibreviaryby --location=nam5
```
```bash
gcloud firestore databases restore --project=ibreviaryby --source-backup=projects/ibreviaryby/locations/nam5/backups/BACKUP_ID --destination-database=restore-drill-20261212
```

`BACKUP_ID` берётся из списка и должен быть в состоянии `READY`. Дату в ID базы заменить на день запуска. Параметры сверены с `--help` установленного gcloud; команды не запускались.

Условия restore:
- Цель — только новая база. `(default)` не указывать никогда.
- Доступ — отдельный временный principal: `roles/datastore.viewer` с IAM condition `resource.name == "projects/ibreviaryby/databases/restore-drill-20261212"`. Restore запускает владелец. Principals с широкими ролями проекта всё равно увидят новую базу, поэтому сначала проверить IAM.
- Rules в backup не входят. **До любой сверки** доказать, что клиентский запрос без входа к новой базе получает отказ. Если не получает, остановиться и закрыть доступ.
- Сверка: число документов и digest по коллекциям, без вывода текстов. Полный проход стоит примерно один read на документ. Локальный guard облако не допускает, облачный read-only вариант требует отдельного review.
- Записать время начала и конца: это первый реальный RTO. При ежедневной копии RPO — до 24 часов, с PITR — около минуты.
- До restore проверить, что приложения и функции обращаются к `(default)`.

### Что Firestore backup не покрывает

| Объект | Сейчас сохраняется? | Что нужно |
| --- | --- | --- |
| Документы Firestore | **Нет** | PITR + daily backup |
| Индексы | Частично, есть расхождение: на live 1 составной индекс (`days`), в `firestore.indexes.json` 6 других | Выгрузить live-конфигурацию и согласовать файл. **Не делать** deploy индексов из git до этого |
| TTL policies | Нет, в backup не входят | Записать список политик |
| Firestore Rules | В git. Совпадение с live UNKNOWN | Сравнить в Console |
| Hosting | Да: release history live-канала, текущая version `8a0574b29aa4fb61` | Не менять retention. Код есть в git, каталог закреплён SHA-256 |
| Публичный каталог | Только на Hosting | Хранить копию файла вне Firebase |
| Auth | Нет | Решить, нужен ли защищённый export: он содержит персональные данные |
| Storage | UNKNOWN. В коде Web, `functions/` и `functions-catalog/` обращений к SDK нет | Проверить bucket в Console |
| Functions | Код в git. Соответствие live UNKNOWN | Записать revision и параметры |
| App Check, API keys, IAM, домены | Нет | Записать настройки без секретов |
| GitHub secrets | Нет, прочитать обратно нельзя | Хранить в менеджере паролей владельца |

## 2. GitHub

Проверено 12.12: `main` не защищён, у `production` нет reviewers и ограничения веток. Доступ к репозиторию имеют двое: `senddownrain` (admin) и `glebanya13` (write).

- [ ] **Ruleset для `main`:** PR и одно одобрение, сброс одобрения при новых коммитах, запрет force push и удаления, без bypass. Обязательные проверки: `Lint & Build`, `Draft publication Firestore emulator`, `Full web test suite`.
- [ ] **Environment `production`:** ветка только `main`, required reviewer, **Prevent self-review**, без обхода для администраторов. Reviewers — оба участника: один запускает, другой одобряет.
- [ ] **Ключ:** перенести `FIREBASE_SERVICE_ACCOUNT_IBREVIARYBY` из repository secrets в secrets среды `production`, затем удалить repository-копию. Пока она существует, новый workflow из любой ветки может прочитать ключ в обход `production`. Нужен исходный JSON у владельца: GitHub его не показывает.
- [ ] Проверить после настройки: запуск без одобрения ждёт, запускающий не может одобрить сам себя.
- [ ] Просмотреть Webhooks, GitHub Apps и IAM-роли этого service account.

WIF #365 не включать. **Пока первые три пункта не выполнены, deploy заблокирован.**

### Потребители ключа

Все семь jobs уже привязаны к `environment: production`, поэтому перенос секрета в эту среду не требует правок YAML.

| Workflow | Проверка approved SHA | Что меняет |
| --- | --- | --- |
| `deploy-firebase-hosting` | да | Hosting или Rules |
| `basilicas-color-firestore-patch` | да | Firestore |
| `high-priest-targeted-release` | да | Firestore |
| `issue-198-approved-release` | да | Firestore / выпуск |
| `release-xi-sunday-first-vespers` | да | Firestore / выпуск |
| `john-paul-ii-firestore-patch` | **нет**, только ветка `main` | Firestore |
| `pr245-reviewed-content` | **нет**, только `main` и SHA плана | Firestore |

Последние два до исправления не запускать. Ещё 37 файлов в `scripts/` и функциях ссылаются на локальный `serviceAccountKey`. Тот ли это ключ и у кого есть копии, из репозитория не видно. Flutter-репозиторий этого секрета не имеет.
