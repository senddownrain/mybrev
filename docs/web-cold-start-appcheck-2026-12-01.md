# Холодный запуск Web и ожидание App Check — 1 декабря 2026

Продолжение #334 и #337. Опубликованная сборка на момент замеров — `feea9fa3`
([deploy](https://github.com/senddownrain/mybrev/actions/workflows/deploy-firebase-hosting.yml));
код запуска в `main` после неё не менялся.

## Причина

1. Firestore не отправляет первый запрос, пока не получит ответ App Check.
2. Провайдер ограничивал аттестацию 8 с **на каждый вызов**. После первого
   таймаута SDK вызывал провайдер снова, запускалась ещё одна аттестация, и
   первый запрос ждал её тоже: до двух пределов подряд.
3. У читателя один срок на все чтения — 10 с (`createReadSession`). Он истекал
   раньше, чем уходил первый запрос: вместо молитвы появлялась ошибка с кнопкой
   «Паўтарыць». Текст позже появлялся и без нажатия (механизм повторной загрузки
   отдельно не трассировался).

На стенде при зависшей или заблокированной reCAPTCHA первый запрос уходил на
17,5 с; в одном прогоне из пяти с зависшим скриптом текст не появился за 30 с.

## Что изменено в первом варианте

`src/plugins/boundedAttestation.js`: один предел на одну попытку аттестации.

- В первом варианте предел составлял **8 с**.
- Пока просроченная попытка не завершилась, следующие вызовы получают отказ
  сразу и не запускают новый `grecaptcha.execute`.
- Если она всё же успешна, токен сохраняется и сразу передаётся SDK
  (`getToken(appCheck)`), так что дальнейшие запросы идут аттестованными.

Rules, режим enforcement, TTL, ключи, облачная конфигурация, тексты и чтения
Firestore не менялись. Debug-токенов и второго клиента нет.

## A/B на локальном стенде

Chrome, профиль Pixel 7, CPU ×2, 80 мс, 10/5 Мбит/с; Firestore Emulator
(2 239 документов из бандла Flutter `696b7108`); reCAPTCHA и обмен токена
имитируются с заданными задержками. Варианты чередовались. Тексты во всех
успешных прогонах совпали. Service Worker отключён.

Задержки имитации (скрипт / `execute` / обмен): fast 0,3/0,3/0,2 с; slow
2,5/2,5/0,5 с; very slow 5/6/0,5 с.

### Ютрань буднего дня (27.11), медиана 5 прогонов, до первого текста, с

| Аттестация | `main` | PR (8 с) | Диапазон PR | Для сравнения: 4 с |
| --- | ---: | ---: | --- | ---: |
| fast | 2,75 | 2,80 | 2,74–3,21 | 2,80 |
| slow | 7,47 | 7,54 | 7,43–7,98 | 5,95 |
| very slow, 200 | 16,66 | **9,98** | 9,96–10,02 | 5,95 |
| very slow, 403 | 16,65 | **9,98** | 9,95–10,23 | 5,95 |
| reCAPTCHA заблокирована | 18,15 | **9,97** | 9,95–10,28 | 5,98 |
| скрипт не отвечает | 18,20 (1 из 5 без текста за 30 с) | **10,02** | 9,93–10,10 | 5,97 |

Экран ошибки в четырёх нижних строках: `main` — в каждом прогоне, PR — ни разу.
Вызовов `execute` в медленных сценариях: 3 → 1.

### Памятный день (16.11) и desktop, медиана 3 прогонов, с

| Сценарий | `main` | PR |
| --- | ---: | ---: |
| память, fast | 3,95 | 3,93 |
| память, very slow | 17,92 | **11,14** |
| память, заблокирована | 19,41 | **11,15** |
| desktop будни, fast | 1,02 | 1,03 |
| desktop будни, very slow | 14,84 | **8,27** |
| desktop будни, заблокирована | 16,29 | **8,25** |

### Медленный Firestore (задержка каждого запроса), медиана 3 прогонов, с

`✗` — в прогонах показывался экран ошибки.

| Сценарий | `main` | PR (8 с) | 4 с |
| --- | ---: | ---: | ---: |
| +1 с, very slow 403 | 21,8 ✗ | 17,0 ✗ | **8,1** |
| +1 с, заблокирована | 23,3 ✗ | 17,1 ✗ | **8,1** |
| +2 с, very slow 403 | 26,7 ✗ | 20,3 ✗ | **10,0** |
| +2 с, заблокирована | 30,7 ✗ | 20,6 ✗ | **10,2** |
| +2 с, slow (аттестация успевает) | 22,0 ✗ | 22,0 ✗ | 22,0 ✗ |

Первые прогоны имитации держали один callback на все виджеты reCAPTCHA. После
исправления сценарии very slow повторены (16,77 / 10,03 / 5,97 с), расхождений с
таблицей нет. Таблица медленного Firestore снята до этого исправления.

## Настоящие reCAPTCHA и Firestore

Сеть измерительной машины во время замеров была очень слабой: `networkQuality`
показывал 0,5–1,2 Мбит/с на приём и около 600 мс задержки. Эти числа нельзя
сравнивать с замерами #334/#337.

### Опубликованный сайт, холодный профиль, с

| Прогон | Таймаут App Check | Ошибка чтения | Первый запрос | Текст |
| --- | ---: | ---: | ---: | ---: |
| desktop headless | 11,4 | 12,8 | 15,6 | 19,6 |
| desktop headless | 13,6 | 15,2 | 17,8 | 24,9 |
| Pixel 7 headless | 15,8 | 16,9 | 17,4 | 22,7 |
| desktop, без признака automation | 14,7 | 16,3 | 16,1 | 19,9 |
| desktop, обычное окно | 12,5 | 14,2 | 13,9 | 19,6 |
| Pixel 7, без признака automation | 14,0 | 15,1 | 14,7 | 20,2 |
| desktop, память 16.11 | 11,5 | 13,0 | 12,5 | 18,5 |
| desktop (403 до таймаута) | — | 12,8 | 10,5 | 18,3 |
| desktop, reCAPTCHA заблокирована | 11,5 | 13,1 | 19,5 | 24,1 |

Ещё один прогон Pixel 7 не показал текст за 40 с. `enterprise.js` запрашивался на
3–8 с после начала навигации; `recaptcha__ru.js` грузился 1,5–4,7 с.

### A/B без публикации

Обе сборки с публичной конфигурацией живого сайта подставлялись только в
тестовый браузер вместо `malitounik.by` (JS отдавался локально), desktop, по 4
чередующихся прогона.

| | `main` | PR |
| --- | --- | --- |
| Первый запрос Firestore, с | 9,1 / 13,1 / 13,1 / 16,4 | 8,2 / 8,3 / 8,3 / 8,3 |
| Экран ошибки, с | 10,2 во всех | 10,2 во всех |
| Первый текст, с | 16,4 / 16,7 / 17,3 / 20,3 | 15,7 / 16,0 / 16,8 / 18,6 |

**Ускорение текста на настоящих сервисах не доказано.** Запрос уходит раньше, но
на такой сети чтения не укладываются в оставшиеся ~2 с общего срока читателя.
Выигрыш PR доказан только на стенде.

### HTTP 403

Обмен токена возвращал 403 и в headless, и в обычном окне под управлением
Playwright. После 403 SDK не повторяет обмен сутки. Причина не установлена:
read-only доступа к настройкам и метрикам App Check / reCAPTCHA не было.
Поведение у настоящих пользователей этими замерами не проверено.

## Проверки

- `npm test`: все прошли, пропущены тесты, требующие эмуляторов.
- `tests/app-check-attestation-limit.test.mjs`: общий предел, отсутствие второй
  попытки, передача опоздавшего и просроченного токена, повтор после отказа.
- `scripts/smoke-firebase-app-check.mjs`: основной, priest и editor клиенты,
  заблокированная reCAPTCHA.
- `benchmark-web-startup.mjs --recovery-only`: пропавший чанк, повторный сбой,
  таймаут Firestore и «Паўтарыць», две вкладки, офлайн.
- Стенд: сохранённый день при заблокированной reCAPTCHA — 0 запросов Firestore,
  0,35 с; офлайн 0,26 с; две вкладки; IndexedDB +750 мс — 1,37 с против 1,36 с,
  0 запросов.
- Стенд: после опоздавшей аттестации первый запрос идёт с placeholder,
  следующий — с токеном.
- Один из первых повторов very slow 403 не показал текст за 30 с без экрана
  ошибки; в 12 следующих повторах на вариант не воспроизвёлся. Причина не
  установлена.

Не проверено: реальный телефон, Safari и Firefox, поведение при включённом
enforcement.

Расход production: 18 холодных открытий публичной Ютрани. Прочитанные документы
не измерялись (оценка — сотни при квоте 50 000 в сутки).

## Повторное сравнение на настоящих сервисах, 2 декабря

Chrome headless на Windows, публичная Ютрань 27.11, новый профиль на каждый
прогон. Три локальные сборки чередовались и отдавались только тестовому
браузеру под origin `malitounik.by`. Firestore и обмен токена оставались
реальными. Базовый Web main — `db90b17a`, кандидат — `a70b2c88`.
Service Worker и аналитика выключены. Нормальный профиль — 80 мс, 10/5 Мбит/с.
Слабый профиль — 600 мс, 0,85/0,40 Мбит/с. На вариант и профиль пришлось
по четыре холодных открытия, всего 24. Число прочитанных документов
не измерялось.

| Профиль | Сборка | Первый запрос Firestore, медиана | Первый текст, медиана | Экран ошибки | Текст появился после ошибки |
| --- | --- | ---: | ---: | ---: | ---: |
| Нормальный | main | 4,06 с | 4,85 с | 0/4 | 0/4 |
| Нормальный | PR, 8 с | 3,73 с | 4,47 с | 0/4 | 0/4 |
| Нормальный | PR, 4 с | 3,87 с | 4,66 с | 0/4 | 0/4 |
| Слабый | main | 10,10 с | 16,11 с | 4/4 | 4/4 |
| Слабый | PR, 8 с | 8,43 с | 13,22 с | 2/4 | 2/4 |
| Слабый | PR, 4 с | 4,49 с | 6,40 с | 0/4 | 0/4 |

На слабом профиле PR отправлял первый запрос раньше во всех четырёх
прогонах. При 8 с запас до срока чтения в 10 с оставался мал, и в двух
прогонах экран ошибки появился около 10,4 с. Все шесть показанных ошибок
на слабом профиле восстановились без нажатия «Паўтарыць».

HTTP 403 при обмене токена наблюдался во всех прогонах main и PR 8 с.
У PR 4 с на нормальном профиле — в трёх из четырёх. На слабом профиле
все четыре прогона PR 4 с завершили наблюдение при появлении текста до
ответа обмена. Ни один прогон не зафиксировал успешный обмен.
Поэтому измерения показывают эффект на слабом профиле в данном сценарии,
а влияние на клиенты с успешной аттестацией и причину 403 ещё нужно
подтвердить по метрикам App Check и reCAPTCHA и на реальном устройстве.

## Находки аудита

| Находка | Статус |
| --- | --- |
| PERF-01 / OBS-04 / B4 | Причина подтверждена; двойное ожидание убрано. Остаётся решение о пределе 4 с |
| PERF-04 / OPS-07 / B8 | Открыта: метка `malitounik:first-prayer-text` есть, агрегации нет |
| PERF-03 | Не трогалась: основная задержка не в ней |
| REL-04 | Экран восстановления из #334 проверен |
| REL-05 | Сохранённый день при медленной IndexedDB не ухудшен |
| REL-06 | Открыта: новый день на слабой сети упирается в общий срок 10 с |

## Вопросы по результатам 1 декабря

1. **Предел 4 с** (одна константа). На стенде убирает экран ошибки при медленной
   или заблокированной reCAPTCHA и даёт текст на 6 с (до 10 с при медленном
   Firestore). Цена: у кого аттестация идёт 4–8 с, первые запросы уйдут с
   placeholder; токен всё равно доставляется после. В мониторинге это только
   снижает долю verified, при enforcement такие запросы будут отклонены. Долю
   успешных аттестаций и их длительность перед этим стоит посмотреть в консоли.
2. **Срок чтения читателя (REL-06).** Не засчитывать в 10 с ожидание App Check
   или повторять чтение один раз после ошибки. Отдельный PR.
3. **403.** Проверить в консоли: домены ключа, порог score, метрики App Check по
   Web; открыть сайт на настоящем телефоне. До этого enforcement для Web не
   включать.
4. **PERF-04.** Минимальное изменение — одно событие с корзиной времени и типом
   запуска (cold / saved / failed) в существующей аналитике по согласию. Это новая
   схема, поэтому в PR не вошло.

`preconnect` к reCAPTCHA не добавлен: эффект не измерялся.

## Кандидат 4 с и диагностика 3 декабря 2026 г.

По решению владельца лимит одной попытки App Check в этом PR — **4 с**.
Срок сессии чтения Firestore остаётся **10 с**. Сравнение выше сохраняет
исходные 24 прогона и прежний экспериментальный статус вариантов.
На нормальном профиле медианы времени до текста составили 4,85 / 4,47 / 4,66 с
для main / 8 с / 4 с. На слабом — 16,11 / 13,22 / 6,40 с. Экраны ошибки
на слабом профиле — 4/4, 2/4 и 0/4. Ни один из тех прогонов не зафиксировал
успешный обмен токена. Эти сравнения относятся к одному публичному тексту,
четырём прогонам на вариант и синтетическому ограничению сети.

### Что известно о 403

- Один диагностический POST из обычной конфигурации headless Chrome на
  опубликованной странице 3 декабря в 06:38:21 МСК вернул
  `403 PERMISSION_DENIED`, сообщение «App attestation failed.» и ни одного
  структурированного `ErrorInfo.reason`. Ответ получен примерно через 13,8 с
  от начала навигации. Firestore в браузере диагностики был заблокирован.
- Из опубликованного чанка `firebase-DQSGnRQl.js` прочитана публичная
  конфигурация. Проект `ibreviaryby`, Web App ID
  `1:344097781816:web:93ffb2d167ed7765fd8ecd` и Firebase API key совпали
  с `firebase apps:sdkconfig WEB` по этому App ID. Параметры запроса обмена
  совпали с чанком. Site key чанка совпал с GitHub Actions variable и с
  `recaptcha_mybrev` в Cloud Console. Точный Firebase API key также совпал
  с записью `Browser key (auto created by Firebase)`. У записи нет
  ограничений по приложению или referrer, а Firebase App Check API входит
  в список из 42 разрешённых API. Сравнение выполнено без вывода ключей.
- По проверке владельца домены `malitounik.by` и `www.malitounik.by`
  разрешены для `recaptcha_mybrev`. Регистрация Web, порог 0,5 и TTL 24 ч
  подтверждены, Firestore в Monitoring. За семь дней около 226 тыс.
  Firestore-запросов, 76% verified, 18% outdated, 1% unknown origin и
  4% invalid, проценты округлены. Это сводка всех платформ. За 30 дней
  Fraud Defense показывает 4 891 assessment с преобладанием низкого риска.
  Эта агрегация не характеризует отдельный запрос.
- Возможны низкий score, недействительный proof или отказ на стороне
  оценки. Автоматизация — гипотеза. Совпадение ID, ключей и разрешённого
  API снижает вероятность ошибки развёртывания. В Logs Explorer за
  03:38:20–03:38:38 UTC получено 0 записей assessment. В Fraud Defense →
  Settings → Platform logging выключены журналы оценок и аннотаций.
  Score, valid, invalidReason и action конкретного 403 недоступны.
  В ответе нет явного `API_KEY_SERVICE_BLOCKED` либо причины referrer.
- Firebase `10.14.1` использует `@firebase/app-check 0.8.8`.
  SDK проверяет кэш, разделяет выполняющийся обмен между вызовами и после
  403/404 выставляет 24-часовой throttling на экземпляре провайдера.
  Код приложения не сбрасывает throttling. Длительность получения proof
  влияет на попадание в 4 с, сама по себе она не объясняет HTTP 403.

### Поведение загрузки

Firestore ждёт результат App Check как часть подготовки заголовков перед
первым сетевым RPC. Читатель может сразу показать полноценную локальную копию,
а её фоновое обновление начинается после отображения. Router и календарь
инициализируются параллельно, независимые шаблоны читаются параллельно.
Новый клиент Firebase для публичных текстов не нужен. Именованные клиенты
священника и редактора создаются при первом обращении, в обычном публичном
старте используется `[DEFAULT]`.

В пределах 4 с первый RPC получает выпущенный токен. После истечения лимита
при Monitoring RPC может уйти без действительной аттестации. Запоздалый
токен подхватывается штатным SDK, сохраняется в его кэше и используется
следующими RPC. Истёкший токен отбрасывается. Параллельные потребители
делят одну выполняющуюся попытку. Если загрузка скрипта остаётся в
подвешенном состоянии, повторное открытие страницы создаёт новую попытку.
Появление токена само по себе не запускает повторное чтение приложения.

При будущем enforcement первый RPC без действительного токена может быть
отклонён. Успешный поздний обмен не превращает уже отклонённый RPC в
успешный. Отдельная проверка в staging нужна для холодного входа и
восстановления защищённых маршрутов. Firebase Rules продолжают проверять
права доступа. Лимит не добавляет обращения Firestore или аттестации в
контролируемых сценариях. В реальном трафике возможны изменения частоты
повторов и доли verified при задержке 4–8 с, поэтому расход документов
и метрики следует сравнить при разрешённом выпуске.

### Контролируемый браузерный тест

Playwright запустил установленные SDK App Check и Firestore Lite.
Обмен и Firestore подменены только в тестовом браузере. В таблице время
от начала обмена до первого RPC, задержка чтения в позднем сценарии — 1,2 с.

| Ответ обмена | Первый RPC | Токен в первом RPC | Токен в следующем RPC | Обмены |
| --- | ---: | --- | --- | ---: |
| Успех сразу | 11 мс | Да | Да | 1 |
| Успех за 3,4 с | 3,43 с | Да | Да | 1 |
| Успех за 5,8 с | 4,02 с | Нет | Да | 1 |
| HTTP 403 | 22 мс | Нет | Нет | 1 |

В позднем сценарии SDK записал токен в IndexedDB до следующего чтения или
явного запроса токена. После перезагрузки третий RPC использовал его без
второго обмена. Отдельно проверены ленивая
инициализация трёх клиентов и недоступность скрипта reCAPTCHA.

### Ручная проверка опубликованной сборки 3 декабря

Владелец открыл malitounik.by в обычном Chrome на Windows, в гостевом профиле,
без автоматизации и эмуляции телефона. Обмен токена Firebase App Check
вернул HTTP 200 (Fetch 227 мс). Preflight вернул HTTP 200 (240 мс).
DOMContentLoaded — 709 мс, Load — 1,19 с. Эти измерения относятся к
опубликованной сборке. Результат подтверждает настоящую Web-аттестацию
на этом сайте и согласуется с гипотезой о влиянии автоматизации на прежние
403. Точная причина отказов остаётся неизвестной.

### Предлагаемая ручная приёмка кандидата на Preview Channel

> **Заменено 11.12.2026.** Preview Channel с временным ключом и Web App
> не используется. #345 выпускается отдельным code-only Hosting-выпуском
> вместе с уже принятыми A2/B2 (без CDN V1 и writers) и проверяется на бете
> одним smoke после отдельно одобренного выпуска (раздел «Приёмка после
> выпуска» ниже). План ниже оставлен для истории.

Достаточно одного открытия в гостевом Chrome и одного запроса токена из
минимальной страницы, собранной из модуля App Check коммита кандидата.
Бюджет проверки — **0 чтений production Firestore**. Критерий приёмки — POST
`exchangeRecaptchaEnterpriseToken` со статусом 200 для временного Web App ID
и подтверждение получения токена через SDK в рамках лимита 4 с. Срок чтения
10 с и поздний обмен уже проверены на стенде. Страница проверяет код App Check
кандидата. Время загрузки полного приложения в этом сценарии не измеряется.

1. Создать канал `pr-345` на сайте `ibreviaryby` через Hosting REST API.
   Команда CLI `hosting:channel:create` пытается добавить домен в Firebase
   Authentication, а для App Check это не требуется. В Cloud Shell проекта:

   ```bash
   curl -fsS -X POST \
     -H "Authorization: Bearer $(gcloud auth print-access-token)" \
     -H 'Content-Type: application/json' --data '{"ttl":"86400s"}' \
     'https://firebasehosting.googleapis.com/v1beta1/sites/ibreviaryby/channels?channelId=pr-345' |
     jq '{url, expireTime}'
   ```

   Взять точное имя хоста из `url`, без `https://` и пути. Preview URL
   публичный. Передать его только участникам приёмки. [Hosting API](https://firebase.google.com/docs/reference/hosting/rest/v1beta1/sites.channels/create) ·
   [Изоляция и срок жизни Preview Channel](https://firebase.google.com/docs/hosting/manage-hosting-resources).
2. В проекте `ibreviaryby` открыть Google Cloud → Fraud Defense → **Create key**.
   Имя `pr-345-preview`, Web, score-based. Добавить только полученный хост
   `ibreviaryby--pr-345-….web.app`. Проверка домена должна быть включена,
   challenges и режим **testing purposes only** с фиксированным score —
   выключены. Это отдельный ключ для проверки с реальной оценкой риска.
   Production-ключ не редактировать. [Настройка ключа](https://firebase.google.com/docs/app-check/recaptcha-keys).
3. В Firebase → **Project settings → General → Your apps → Add app → Web**
   зарегистрировать `pr-345-preview`, пропустив привязку Hosting. Сохранить
   публичный `firebaseConfig` нового приложения. В **App Check → Apps**
   зарегистрировать это приложение с провайдером **reCAPTCHA Enterprise**
   и новым site key. Оставить значения TTL и порога, совпадающие с текущей
   production-регистрацией (24 ч и 0,5). Выпуск токена проверяется для нового
   App ID. Приложения одного проекта по-прежнему используют общие сервисы.
   [Регистрация App Check для Web](https://firebase.google.com/docs/app-check/web/recaptcha-enterprise-provider) ·
   [Backend для Preview Channel](https://firebase.google.com/docs/hosting/test-preview-deploy).
4. Собрать отдельную статическую страницу с Vite в локальном временном
   каталоге в корне worktree. В качестве конфигурации Vite использовать
   отдельный `vite.config.mjs` с `export default {}`. HTML содержит кнопку
   `id="attest"`, элемент `<output>` и подключает `smoke.js` как ES-модуль.
   В локальном `preview-config.js` экспортировать `firebaseConfig` и
   `siteKey` временного приложения. Временный каталог не добавлять в Git.

   ```js
   import { initializeApp } from 'firebase/app';
   import {
     getClientAppCheckToken,
     initializeClientAppCheck,
   } from '../src/plugins/firebaseAppCheck.js';
   import { firebaseConfig, siteKey } from './preview-config.js';

   const app = initializeApp(firebaseConfig);
   const output = document.querySelector('output');
   document.querySelector('#attest').addEventListener('click', async (event) => {
     event.currentTarget.disabled = true;
     initializeClientAppCheck(app, siteKey);
     const token = await getClientAppCheckToken(app);
     output.textContent = token ? 'App Check OK' : 'App Check token unavailable';
   }, { once: true });
   ```

   Из этого каталога выполнить `node ../node_modules/vite/bin/vite.js build`.
   Для публикации использовать отдельный `firebase.preview.json` с содержимым
   `{"hosting":{"site":"ibreviaryby","public":"dist"}}`.

   ```bash
   firebase hosting:channel:deploy pr-345 --project ibreviaryby --expires 1d \
     --no-authorized-domains --config firebase.preview.json
   ```

   В страницу не включать клиент Firestore, Auth, Analytics и другие модули
   приложения. Сверить URL с результатом шага 1. Публиковать только в Preview Channel.
5. В гостевом Chrome на Windows открыть DevTools → Network, включить
   Preserve log, один раз открыть preview и нажать кнопку. Записать SHA,
   дату и часовой пояс, статус и длительность POST и текст из `<output>`.
   При 200 после таймаута записать HTTP 200 и отдельно отметить, что SDK
   не вернул токен в пределах 4 с. При 403 сохранить `error.status` и
   `details[].reason`, если есть. Для отчёта достаточно этих полей.
   Тела запросов, значения токенов и HAR не передавать. Закрыть вкладку
   после проверки. После неё канал истечёт автоматически, а временный
   ключ и Firebase Web App владельцу нужно удалить отдельно.

### Проверка через Cloud Shell с правами чтения

Конфигурация проверена через Firebase Management CLI и Google Cloud Console.
Для повторной проверки или выдачи доступа другому участнику достаточно
следующих прав в проекте `ibreviaryby`.

| Что читать | Роль или минимальные права |
| --- | --- |
| App Check, привязка Web и режим Firestore | `roles/firebaseappcheck.viewer` или `firebaseappcheck.recaptchaEnterpriseConfig.get` и `firebaseappcheck.services.get` |
| Ключ Fraud Defense и агрегированные метрики | `roles/recaptchaenterprise.viewer` или `recaptchaenterprise.keys.list`, `recaptchaenterprise.keys.get`, `recaptchaenterprise.metrics.get` |
| Метаданные Firebase API key | Пользовательская роль с `apikeys.keys.lookup` и `apikeys.keys.get`. При просмотре списка в консоли также `apikeys.keys.list`. Готовая `roles/serviceusage.apiKeysViewer` включает чтение строки ключа, для этой задачи оно лишнее. |
| Platform logs ключа | `roles/logging.viewer` или доступ к выделенному log view через `roles/logging.viewAccessor`. Только для уже имеющихся закрытых Data Access logs дополнительно нужен `roles/logging.privateLogViewer` либо доступ администратора к отфильтрованному представлению. |
| Графики Cloud Monitoring, если понадобятся | `roles/monitoring.viewer` или `monitoring.timeSeries.list` и `monitoring.metricDescriptors.get` |

В Cloud Shell выполните команды чтения. Они выводят только параметры
конфигурации и выбранные поля журнальных записей.

~~~bash
set +x
project=ibreviaryby
number=344097781816
app=1:344097781816:web:93ffb2d167ed7765fd8ecd
module=https://malitounik.by/assets/firebase-DQSGnRQl.js

site_resource=$(gcloud recaptcha keys list --project="$project" \
  --filter='displayName=recaptcha_mybrev' --format='value(name)')
site_id=$(basename "$site_resource")
deployed=$(curl -fsS "$module")
deployed_site=$(printf '%s' "$deployed" | grep -oE '6L[A-Za-z0-9_-]{38}' | sort -u)
deployed_api=$(printf '%s' "$deployed" | sed -nE 's/.*[{,]apiKey:"([^"]+)".*/\1/p')
cloud_bearer=$(gcloud auth print-access-token)
api=https://firebaseappcheck.googleapis.com/v1/projects/$number

curl -fsS -H "Authorization: Bearer $cloud_bearer" \
  "$api/apps/$app/recaptchaEnterpriseConfig" |
  jq --arg key "$site_id" --arg deployed "$deployed_site" \
    '{name, tokenTtl, minValidScore: .riskAnalysis.minValidScore,
      siteMatchesFraudDefense: (.siteKey == $key), siteMatchesHosting: (.siteKey == $deployed)}'
curl -fsS -H "Authorization: Bearer $cloud_bearer" "$api/services/firestore.googleapis.com" |
  jq '{name, enforcementMode}'
unset cloud_bearer

if [ -n "$deployed_api" ]; then
  api_key_name=$(gcloud services api-keys lookup "$deployed_api" --format='value(name)')
  if [ -n "$api_key_name" ]; then
    gcloud services api-keys describe "$api_key_name" --project="$project" --format='json(name,restrictions)'
  fi
fi
unset deployed deployed_api deployed_site
~~~

Проверьте в ограничениях ключа разрешённые referrer и наличие
`firebaseappcheck.googleapis.com` среди API targets, если задан allowlist.
Для нового прогона замените границы времени на окно вокруг замера.
Для диагностического запроса 3 декабря используйте:

~~~bash
from=2026-12-03T03:36:00Z
to=2026-12-03T03:42:00Z
gcloud logging read \
  "log_id(\"recaptchaenterprise.googleapis.com/assessment\") AND resource.labels.key_id=\"$site_id\" AND timestamp>=\"$from\" AND timestamp<=\"$to\"" \
  --project="$project" --limit=30 --format=json |
  jq '[.[] | {time:.timestamp, score:.jsonPayload.riskAnalysis.score,
    valid:.jsonPayload.tokenProperties.valid,
    invalidReason:.jsonPayload.tokenProperties.invalidReason,
    reasons:.jsonPayload.riskAnalysis.reasons,
    action:.jsonPayload.tokenProperties.action,
    assessedAt:.jsonPayload.tokenProperties.createTime}]'
~~~

[Регистрация Firebase Web](https://console.firebase.google.com/project/ibreviaryby/settings/general) ·
[App Check](https://console.firebase.google.com/project/ibreviaryby/appcheck) ·
[Fraud Defense](https://console.cloud.google.com/security/recaptcha?project=ibreviaryby) ·
[API Credentials](https://console.cloud.google.com/apis/credentials?project=ibreviaryby) ·
[Logs Explorer](https://console.cloud.google.com/logs/query?project=ibreviaryby)

Если ручной прогон кандидата вернёт 403, сохранить результат и остановиться.
Дальнейшая диагностика по assessment logs потребует отдельного согласования.
В этой проверке настройки журналирования не менялись.
[Документация platform logs](https://docs.cloud.google.com/recaptcha/docs/platform-logging) ·
[Интерпретация assessment](https://docs.cloud.google.com/recaptcha/docs/interpret-assessment-website) ·
[Ограничения Firebase API key](https://firebase.google.com/docs/projects/api-keys)

Ручная аттестация кандидата ожидается. Merge и production deployment
требуют окончательной приёмки и согласования владельца.

## Проверка текущей беты 11 декабря 2026 г.

Это наблюдение за **опубликованной сборкой**, а не за кандидатом #345.
Опубликован `8d7e08f851ace10585733369c2b6afc285ffdf8c` (Deploy Web,
05.12, Hosting Last-Modified 2026-12-05 11:46 UTC). В её бандле прежний
предел 8 с на каждый вызов провайдера. Коммиты #345 в неё не входят.

Одно холодное открытие `malitounik.by` во встроенном браузере Claude
Desktop (Chromium 156, новый профиль, без входа, без эмуляции телефона),
11.12 около 14:23 UTC. Агент сам не делал запросов к Firestore.

| Событие | Время от навигации |
| --- | ---: |
| DOMContentLoaded / Load | 3,07 с / 4,75 с |
| Загрузка `enterprise.js` и `recaptcha__ru.js` | 4,9–9,7 с |
| Ошибки SDK «App Check attestation timed out» | 3 |
| POST `exchangeRecaptchaEnterpriseToken`, 3 запроса | 13,7–14,2 с, HTTP **403**, 1,2–1,6 с |
| Первый запрос Firestore `Listen/channel` | 15,4 с, HTTP 200 |
| Экран | «Памылка пры загрузцы» (Public content read timed out), затем текст дня к 30 с без действий пользователя |

После трёх 403 SDK отключил обмен на 24 часа в этом профиле
(`appCheck/throttled`). Firestore работает в режиме наблюдения, поэтому
чтения прошли без токена. Причина 403 не диагностировалась: встроенный
браузер приложения не эквивалентен обычному Chrome, а прежняя ручная
проверка 03.12 в гостевом Chrome дала HTTP 200.

Наблюдение подтверждает исходную проблему на опубликованной сборке:
медленная аттестация удержала первое чтение Firestore дольше 10-секундного
срока чтения, и пользователь сначала увидел ошибку. Кандидат #345
ограничивает такое ожидание одним интервалом 4 с. Эффект кандидата на
настоящих сервисах **не проверен**. Нужна отдельная ручная приёмка через
Preview Channel по плану выше и общий release gate.

## Приёмка после выпуска

После отдельно одобренного владельцем выпуска (`Deploy Web to Firebase
Hosting`, `target=hosting`, полный SHA tip `main`, pin опубликованного
каталога) — один запуск в обычном Chrome, новый гостевой профиль, без входа:
холодное открытие и обычное повторное открытие. Записать live build SHA,
количество и статусы обменов, время первого текста и первого запроса
Firestore, экран ошибки, новые типы ошибок Console. Ожидание: не больше
одного обмена, первое чтение не позже ≈4 с после начала аттестации,
текст без экрана ошибки, при повторном открытии обменов нет.
HTTP 403 фиксируется без повторов и не считается доказательством причины.
При регрессии — стоп и возврат прежней версии Hosting по решению владельца.
Ни один шаг не меняет App Check, reCAPTCHA, TTL, Rules или данные Firestore.
