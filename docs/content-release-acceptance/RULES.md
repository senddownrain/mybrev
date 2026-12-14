# C6 — кандидат Firestore Rules и Emulator negative tests

**Активный `firestore.rules` не изменён и не деплоится.** Кандидат: [`rules-candidates/c6/firestore.candidate.rules`](../../rules-candidates/c6/firestore.candidate.rules), генерируется из активного файла шестью помеченными патчами [`scripts/c6/build-candidate-rules.mjs`](../../scripts/c6/build-candidate-rules.mjs) (`--check` ловит устаревание при любом изменении активных Rules).

## Что заменяет CDN и что остаётся (по B2/B3)

| Путь | После C4/C5 | В кандидате |
| --- | --- | --- |
| `days`, `readings`, `liturgicalProperTexts`, `liturgicalTemplates`, `invitatoriums`, `completoriums`, Ordo (5 коллекций), `contentManifest`, `publicPrayerTags` | Новый reader читает CDN; legacy Web, старые Android/iOS и DEV читают Firestore | **без изменений**: public get/list, без `limit` (B2: селекторы требуют полноты), incident-константа `restrictPublicLists` та же |
| `prayers`, `prayerCategories` полные списки | B3 исключение до перехода клиента на CDN-каталог | без изменений |
| `priestProtectedPrayers`, `priestProtectedCategories` полные списки | B3 исключение до D9 | без изменений (проверено статически и на Emulator) |
| Access Sets V2 (`accessSetsV2/*`, `protected*`, grants/codes/profiles) | вне CDN | без изменений |
| `songs`, `bible_*`, `compendium*`, `novena*` | вне V1 | без изменений |
| Прямые записи редакторов в V1 + `contentManifest` | закрываются на окно публикации | **новое: барьер** |

Сужение публичных чтений — это D9, оно **BLOCKED** до rollout/version-share evidence и решения владельца.

## Единственное изменение поведения: барьер прямых writers

`contentReleaseControl/writers` использует общую схему C1.2b. Доверенный Publisher и транзакционные writers G4 обновляют его через Admin SDK. При отсутствии документа или корректном открытом барьере из пяти полей с `directWritesFrozen: false` и `owner: null` редакторы сохраняют доступ. Заморозка или некорректный документ закрывают клиентские записи в 11 коллекциях V1 и их подколлекциях, `contentManifest`, `prayers`, `prayerCategories`, `priestProtected*` и `priestContentControl/state`. Матрица подтверждает публичные чтения и доступ к Novena. `explicitlyRuled()` исключает клиентские записи самого барьера через административный catch-all.

`revision` и `fence` должны быть Firestore Integer в диапазоне от 0 до `9007199254740991` включительно. На верхней границе корректный открытый барьер пропускает редакторов. Доверенный writer или Publisher отклоняет операцию до коммита, если ей нужно увеличить исчерпанный счётчик. Admin SDK обходит Rules. Для него действуют CAS/fencing C1.2b и изоляция G4/G5.

Путь и схему задаёт владелец C1.2b; кандидат с ними сверен в `tests/c6/release-window.emulator.test.mjs`. При другом выборе меняется одна функция `directEditorialWritesOpen()`.

## Результаты Emulator

`node scripts/c6/run-rules-matrix.mjs --out docs/content-release-acceptance/RULES_RESULTS.md` воспроизводит матрицу. Локальный прогон на Firestore Emulator v1.22.0 и Java 21 дал 112 из 112 проверок в каждом варианте, с 23 ожидаемыми различиями. Для двух вариантов использованы отдельные запуски проекта `demo-c6-rules`. Тест отправляет `9007199254740992` как Firestore Integer. [Таблица результатов](RULES_RESULTS.md)

Покрыто: OR-семантика пересекающихся match (вложенные приватные данные под `days`, неизвестные коллекции, protected namespaces, catch-all записи), лимиты (`days` без limit / 1 / 10000 разрешены как legacy; индекс Access Sets 25/100 allow, 101 и без limit deny), get by ID (в т. ч. отсутствующий protected doc), старые клиенты (Flutter `documentId in` ≤30, `contentManifest/*`, полные `prayers`/`prayerCategories`, `publicPrayerTags`), Access Sets V2 (разрешённый/чужой set, отозванный grant, отозванный profile, legacy priest grant и его отзыв), anonymous/anonymous-auth/signed-in/чужая роль на всех защищённых записях, direct-writer bypass (барьер, некорректное значение, снятие барьера, Admin SDK).

Офлайн-структура: [`tests/c6/rules-c6-static.test.mjs`](../../tests/c6/rules-c6-static.test.mjs) — кандидат = генератор(active), все отличия помечены, каждый литеральный top-level match есть в `explicitlyRuled()` (active и candidate), ни одна защищённая коллекция не публична, обе `priestProtected*` сохраняют grant-чтение, барьер покрывает 13 V1 + `contentManifest`, публичные чтения/list policy совпадают с active.

## Решение 10: отключённый код Access Sets V2 — не дыра

| Источник | Что сказано |
| --- | --- |
| Контракт `docs/access-sets-contract.md` | ротация отключает старый код, «выданные grants сохраняются»; `disabled` профиля закрывает и активации, и чтение его grants |
| UI `CodesPanel.vue` | «Адключэнне або замена кода спыняе толькі новыя актывацыі»; права устройств отзываются в «Прылады» |
| Rules | активация проверяет `code.status`, чтение — `grant.status` и `profile.status` |
| Сервер `accessSetsV2Admin.mjs` | `disableCode` меняет только код; отдельный `revokeDevice` отзывает grant |

Запрет новых активаций и отзыв выданного доступа — два разных действия, все источники согласованы. Правка безопасности не нужна, семантика не менялась. На Emulator закреплены обе стороны: grant с отключённым кодом читает; отозванный grant, `disabled` и `revoked` профиль — нет. Новую активацию по отключённому коду запрещает существующий `tests/access-sets-v2-rules.test.mjs`.

## Не входит / BLOCKED

- D9 (снятие публичных list и `priestProtected*`) — BLOCKED.
- D8 App Check enforcement Firestore — остаётся UNENFORCED, после B7/B10 и <2% unverified 4 недели.
- D7 Ed25519 — отложен.
- Deploy Rules кандидата — только отдельным release через G5 после C1.2b + G4.
