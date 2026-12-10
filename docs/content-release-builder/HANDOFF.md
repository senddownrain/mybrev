# C3.0 Content Release Builder V1

Статус **LOCAL ONLY**. База `5ba5d4fb9d3ac487613f0723239c14ea22c184d2` включает #358. Ветка `architecture/content-release-v1-builder`. Обновлённые HEAD зависимостей проверены через `git ls-remote`.

| Зависимость | Проверенный SHA |
| --- | --- |
| A1 #357 | `6cfcfa1753efd3ec5cacfb5c8399cf479b7e6bd7` |
| C2 #359 | `abf7c4b63f5ab3f27efb25ff56ccd85cd61c8700` |
| C1.1 #360 | `ef5390bb1df92d2bc16b3208bc674c04aed1f09c` |

На HEAD #359 Node API C2.1 сохраняет `POLICY_VERSION = 'c2.1-1'`. PR также содержит изменения writer C2.2. Builder подключает Node API. Файл Restart V2 из задания в доступных материалах отсутствовал.

## Порт

`createReleaseBuilder({ canonicalApi, policy, partitionProfile })` принимает реальный модуль C1.1 и реальный Node API C2.1. `buildArtifacts({ documents, release, snapshot })` принимает C1 map `path → {revision,data}`, где `data.id` совпадает с ID пути. `release` расширен фиксированным `publishedAt` и `catalogTagRevision`. Неиспользуемый `restoresReleaseSeq` опускается. `snapshot` несёт provenance, revision, readTime, инвентарь коллекций, ревизии guard и tag, четыре минимальные проекции исключений. Поддержан профиль `v1-local-synthetic`. Полный профиль блокируется до подключения доверенного загрузчика C1.2 и завершения проверки схем.

Выходные строки содержат точные UTF-8 байты JCS при передаче через `Buffer.from(str, 'utf8')`. Bundle включает `contractVersion`, `manifest`, `objects`, `pointer`, `alias`, дескрипторы `path / sha256 / bytes` и локальные версии профиля и политики. Alias использует прежний wire format и завершающий LF. Дата выпуска передаётся в manifest и alias. C1 canonical требует safe integers, корректный Unicode и глубину до 32. Входные байты принимаются как канонический envelope. Существующий loader Firestore snapshot использует `JSON.parse` и не сохраняет информацию о дубликатах ключей, поэтому его снимки не принимаются в выпуск как доказательство.

Все 13 коллекций V1 имеют явные реестры полей для поддержанного среза. Используются доменные валидаторы `app-content.mjs`, типы полей часов, правила сезонных вариантов, структура чтений, календаря и Ordo. Правила `publicPrayerRows` и wire-проекция `buildPublicPrayerCatalog` общие с Hosting. Builder проверяет оригинальные тексты через C2 и сохраняет их. Преобразования ограничены разрешёнными полями epoch ms, существующей нормализацией комментария/корневых расширений каталога, сортировкой полей-множеств и исключением перечисленных служебных полей. Кодек V1 использует тот же порог и префикс, что и Flutter bundle, с обходом UTF-16 и строгой проверкой таблицы, ссылок и бюджета раскрытия.
