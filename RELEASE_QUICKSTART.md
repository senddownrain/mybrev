# Малітоўнік · разработка и релизы

## Разработка и тестовая сборка

- Создайте ветку от `develop`, проверьте изменение и верните его через PR. Локальный Web DEV запускается командой `npm run dev:dev` в `mybrev`. Для Flutter используйте конфиг MyBrev Test из [DEV Mobile Runbook](https://github.com/senddownrain/ibreviarybyapp/blob/develop/DEV_MOBILE_RUNBOOK.md).
- Из `develop` Web доставляется на [DEV Hosting](https://malitounik-dev.web.app/), iOS — во внутренний TestFlight. Android использует [Play alpha](https://play.google.com/apps/testing/by.mybrev.playtest2026) и APK в Actions. Доставка Android зависит от `DEV_ANDROID_DELIVERY_ENABLED` в environment `development`. Включите её только после подтверждения активации DEV upload key Google. Для отдельного повтора отправьте в мобильный `develop` пустой коммит `dev-ios` или `dev-android`. С результатом сверяйтесь в [DEV Actions](https://github.com/senddownrain/ibreviarybyapp/actions/workflows/dev-infra.yml).

## Production и срочный hotfix

Для обычного выпуска перенесите проверенные изменения в `main`. Для hotfix создайте ветку от `main`, проверьте и внесите только исправление, затем перенесите его в `develop`. Выберите только нужную платформу. Подписанный артефакт можно подготовить заранее, доставку в production выполняйте после одного явного согласия владельца. Проверки самих магазинов остаются частью их процесса.

| Платформа | Рабочий путь |
| --- | --- |
| **Android** | В [Android Production Cloud Build](https://github.com/senddownrain/ibreviarybyapp/actions/workflows/android-production-cloud.yml) выберите `main`, укажите его полный SHA, marketing version и свободный `versionCode` выше использованных в Play. Скачайте подписанный AAB и `release-evidence.json`. После согласия владельца загрузите AAB в существующее приложение `com.prayerbook.app` в Play Console и завершите выпуск выбранного трека. Web, iOS и DEV upload key в этом процессе не участвуют. |
| **Web** | В [Production Release V2](https://github.com/senddownrain/mybrev/actions/workflows/deploy-firebase-hosting.yml) на `main` включите только `web`, оставьте `content_patch` пустым. Для проверки оставьте `dry_run=true`. Для реального выпуска используйте `dry_run=false`, проверьте Summary и один раз подтвердите job `deliver` в `production`. Проверьте успешный readback Hosting. |
| **iOS** | В Codemagic запустите существующий `ios-production-build` для проверенного SHA с текущим Distribution certificate и production profile. Скачайте IPA и evidence, проверьте Bundle ID `com.prayerbook.app` и номер сборки. После согласия владельца загрузите IPA через Transporter на Mac в существующую запись App Store Connect и завершите выпуск там. [Параметры подписи и проверка IPA](https://github.com/senddownrain/ibreviarybyapp/blob/main/docs/release/MOBILE_PRODUCTION_RUNBOOK.md#ios-archive-и-ipa). |

Для Android номер проверяет владелец в Play Console. Сборка hotfix доступна сразу через PowerShell и не выполняет загрузку в магазин.

```powershell
$mobileRepo = 'senddownrain/ibreviarybyapp'
$approvedSha = gh api "repos/$mobileRepo/branches/main" --jq .commit.sha
gh workflow run android-production-cloud.yml -R $mobileRepo --ref main `
  -f "approved_sha=$approvedSha" -f "version_name=<версия>" -f "build_number=<свободный versionCode>"
```

После изменения release-файлов переносите согласованные правки между `main` и `develop` через PR. DEV остаётся на своих env и workflow. Для магазинов используйте указанные пути, пока сквозная доставка через Production Release V2 не пройдёт проверку с существующими credentials.
