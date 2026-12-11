# B4 · CI/IAM

База `e224dc4de4bd512ad9db952f3e13333a2a023fc7`, ветка `audit/release-ci-iam`. [План WIF и инвентаризация](../../firebase-release-wif.md). Новый офлайн-тест release guard добавлен в основной CI рядом с другими Firebase проверками. Проверки Firestore Read Safety из B2 сохранены.

Целевые проверки запускаются командой `node --test tests/firebase-release-workflow.test.mjs tests/firebase-web-config.test.mjs tests/public-prayer-catalog.test.mjs tests/firestore-client-read-guard.test.mjs tests/completorium-firestore-reads.test.mjs tests/access-sets-v2-catalog.test.mjs`. CI запускается открытием Draft PR. Production и staging облачные действия в рамках B4 не запускались.

После ревью владелец настраивает защиты и WIF, подтверждает staging-проверку и отдельно согласует merge и первый production workflow dispatch. До этого статус merge — blocked. Legacy Firebase credential остаётся нужен целевым workflow до их миграции или вывода из эксплуатации.
