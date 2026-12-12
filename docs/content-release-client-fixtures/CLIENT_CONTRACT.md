# Content Release V1 · норма чтения для клиентов

Владелец нормы и общих негативных векторов — G1 (#367). Web (G2) и Flutter (G3) прогоняют одни и те же байты `tests/fixtures/content-release-v1/negative/` по закреплённому SHA. Основание — утверждённый A1 (#357) и решение 7 Wave 2. Норма не меняет Publisher, C3 и wire.

## Порядок

1. **Pointer.** ≤ 4 KiB, JCS, ровно `schemaVersion, releaseSeq, manifest{sha256, bytes}`. `schemaVersion ≠ 1` → *keep-previous*. Лишний ключ → *reject*.
2. **Последовательность.** `releaseSeq` меньше активного → *ignore*. Равен при другом SHA → *reject*.
3. **Manifest.** Длина, SHA-256, строгий JCS, затем `schemaVersion` и `requires`, затем остальная форма.
4. **Решение о совместимости принимается здесь, до первого запроса к `objects/`.**
5. Объекты и lookup, проверка содержимого, атомарная активация.

## Совместимость (`requires`)

Поддержка доказывается явно, общего сравнения `<=` нет:

| Поле | Условие чтения | Иначе |
| --- | --- | --- |
| `schemaVersion` | ровно 1 | keep-previous |
| `minReaderVersion` | ≤ версии reader (сейчас 1) | keep-previous |
| `codecVersions` | каждый элемент есть в списке поддерживаемых (сейчас `[1]`) | keep-previous |
| `liturgyDataVersion` | есть в списке поддерживаемых (сейчас `[1]`) | keep-previous |
| форма `requires` | ровно три ключа, положительные целые, `codecVersions` непустой и строго возрастает | reject |

## Расширяемость

- Неизвестный ключ **только верхнего уровня manifest** игнорируется, выпуск устанавливается. Клиент не использует его значение.
- Publisher вправе добавить такой ключ, только если он не меняет обязательные поля и их смысл. Иначе он повышает `requires` или `schemaVersion`.
- Внутри pointer, `requires`, `parent`, дескрипторов, shard и lookup неизвестные ключи запрещены.
- Неизвестная или отсутствующая коллекция → reject. Публичное поле записи вне реестра V1 → reject, даже если все SHA, digest и contentVersion согласованы. Новое публичное поле требует повышения `requires`.

## Целостность

Строго: длина и SHA-256 до разбора, UTF-8, JCS, лимиты, shard identity, partition ID, уникальность ID, count, digest, `contentVersion`, порядок и ссылки lookup. Полный reader сверяет lookup со всеми записями. Оконный reader сверяет его для каждой загруженной записи: все селекторы записи обязаны содержать её ID. `parent` нужен только для аудита.

## Результаты

| `expect.client` | Активное поколение | Что видит вызывающий код |
| --- | --- | --- |
| `reject` | прежнее | ошибка целостности или схемы |
| `keep-previous` | прежнее | нужен новый reader, это не повреждение |
| `ignore` | прежнее | устаревший pointer |
| `accept` | новое | установлено |

Смешанного поколения и молчаливого перехода на Firestore нет ни в одном случае. `expect.reason` — имя проверки для диагностики, клиентский код ошибки может называться иначе. `expect.fetchObjects: false` — ни одного запроса к `objects/`. В векторах `before-fetch-*` объекты намеренно отсутствуют: reader, который сначала скачивает, даст «нет объекта» вместо нужного результата. Три вектора `alias-*` относятся только к читателям alias.

`expect.c3` — ошибка проверяющего кода Publisher. Он строже клиента: отвергает и `manifest-extra-metadata`, и `parent-mismatch`.

## Состояние клиентов на 51 векторе

Web: функции проверки #368 `0cc27656`, без IndexedDB state machine (поэтому `stale-pointer`, `seq-conflict` и `alias-*` не оценивались). Flutter: собственный тест #191 `788f9f4f` с этими fixtures, Flutter 3.41.4; 48 PASS вместе с тестами цепочек, 3 `alias-*` пропущены, 2 FAIL.

| Вектор | Web G2 | Flutter G3 |
| --- | --- | --- |
| `manifest-extra-metadata` | **FAIL**: отвергает | PASS |
| `pointer-unknown-schema` | PASS | **FAIL**: исключение вместо `appReleaseRequired`; поколение сохраняется |
| `unknown-public-field` | **FAIL**: принимает | **FAIL**: устанавливает |
| `lookup-missing-selector` | **FAIL**: принимает | PASS |
| остальные применимые | PASS | PASS |
