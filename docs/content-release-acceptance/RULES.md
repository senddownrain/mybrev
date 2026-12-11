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

`contentReleaseControl/writers {directWritesFrozen}` пишет только доверенный Publisher (Admin SDK, IAM). Нет документа или `false` → поведение идентично активным Rules (доказано: 83 из 95 кейсов совпадают, остальные 12 различаются только при существующем барьере или при попытке записать сам барьер). `true` или любое некорректное значение → закрыты клиентские записи редактора в 11 V1-коллекциях (+ вложенные подколлекции), `contentManifest`, `prayers`/`prayerCategories`/`priestProtected*` (через `contentWrite()`) и bump `priestContentControl/state`. Чтения не затрагиваются. Novena не замораживается (вне V1, G4 W6/W7 — решение владельца). Документ барьера добавлен в `explicitlyRuled()`: в активных Rules его мог бы перезаписать любой admin через catch-all (кейс «editor writes barrier doc» = allow в active).

Admin SDK обходит Rules всегда (кейс «Admin SDK still writes while frozen» = allow в обоих). Барьер для W13–W20 из инвентаря G4 — только CAS/fencing C1.2b и IAM.

Имя документа и поля — **предложение** владельцу C1.2b (вопрос 3 G4). При другом выборе меняется одна функция `directEditorialWritesOpen()`.

## Результаты Emulator

`node scripts/c6/run-rules-matrix.mjs --out docs/content-release-acceptance/RULES_RESULTS.md` (Java 21, firebase-tools 15.11.0 локально; CI использует 15.28.1). Одинаковые 95 кейсов против обоих вариантов в отдельных Emulator, проект `demo-c6-rules`, синтетические данные. Таблица: [RULES_RESULTS.md](RULES_RESULTS.md).

Покрыто: OR-семантика пересекающихся match (вложенные приватные данные под `days`, неизвестные коллекции, protected namespaces, catch-all записи), лимиты (`days` без limit / 1 / 10000 разрешены как legacy; индекс Access Sets 25/100 allow, 101 и без limit deny), get by ID (в т. ч. отсутствующий protected doc), старые клиенты (Flutter `documentId in` ≤30, `contentManifest/*`, полные `prayers`/`prayerCategories`, `publicPrayerTags`), Access Sets V2 (разрешённый/чужой set, отозванный grant, отозванный profile, legacy priest grant и его отзыв), anonymous/anonymous-auth/signed-in/чужая роль на всех защищённых записях, direct-writer bypass (барьер, некорректное значение, снятие барьера, Admin SDK).

Офлайн-структура: [`tests/c6/rules-c6-static.test.mjs`](../../tests/c6/rules-c6-static.test.mjs) — кандидат = генератор(active), все отличия помечены, каждый литеральный top-level match есть в `explicitlyRuled()` (active и candidate), ни одна защищённая коллекция не публична, обе `priestProtected*` сохраняют grant-чтение, барьер покрывает 13 V1 + `contentManifest`, публичные чтения/list policy совпадают с active.

## Наблюдение для владельца (не изменено)

Grant V2, активированный кодом, который позже `disabled`, **продолжает читать** закрытые данные (`v2GrantPermits` не проверяет `code.status`). Отключение кода останавливает новые активации; существующие устройства отзываются через grant или profile. Если ожидалось иное — отдельная правка Rules с собственным тестом.

## Не входит / BLOCKED

- D9 (снятие публичных list и `priestProtected*`) — BLOCKED.
- D8 App Check enforcement Firestore — остаётся UNENFORCED, после B7/B10 и <2% unverified 4 недели.
- D7 Ed25519 — отложен.
- Deploy Rules кандидата — только отдельным release через G5 после C1.2b + G4.
