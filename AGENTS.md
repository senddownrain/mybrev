# Data-work instructions

When investigating Firestore data, preparing audits, or designing migrations:

1. Check for `backups/firestore-snapshot/manifest.json` first.
2. Use the local snapshot through `scripts/lib/firestore-snapshot.mjs` or
   `npm run db:snapshot:query -- ...` before making any live Firestore reads.
3. Treat the snapshot as the analysis source and Firestore as the eventual migration target.
4. Do not refresh the snapshot or run a live audit automatically. A refresh consumes Firestore
   reads and requires explicit user approval when quota availability has not been confirmed.
5. New audit and migration scripts should accept a local snapshot source. Separate analysis and
   dry-run generation from the final `--apply` Firestore write phase.

The snapshot is private and ignored by Git. Never copy the complete backup into `public/`, commit
it, or expose admin/authentication collections.

## App content manifest

After any write to `days`, `readings`, `liturgicalTemplates`, `invitatoriums`, `completoriums`,
`prayers`, `prayerCategories`, `songs`, `compendium` or `compendiumMeta`, the change reaches the Flutter app only after an explicit
publication: `npm run content:manifest` (validation + diff report), then `-- --apply` for a SAFE
CONTENT PATCH. A mass rebuild or a schema change is refused: it ships as a new bundle with an app
release (`npm run content:app-release`). Never override without the owner. See
`docs/app-content-distribution.md`.

## DEV

Локальный Web DEV запускается через `npm run dev:dev`. Публикация идёт с push в `develop` через `.github/workflows/dev-infra.yml`. Сохранить путь workflow и environment `development`: к обоим привязан WIF. При публикации сохранять полный активный DEV CDN V1, оба алиаса молитв и endpoints инициализации Firebase. См. [DEV_WEB_RUNBOOK.md](DEV_WEB_RUNBOOK.md).

Для DEV использовать только `--project malitounik-dev --config firebase.dev.json`. Production publisher, live-экспорт, production secrets и default project исключены. Корпус DEV обновлять из проверенных публичных файлов через `scripts/dev/seed.mjs`. Облачную функцию `canonicalCatalog` развёртывает DEV-1.1.

## Разработка и релизы

Разработка идёт через `develop` и проект `malitounik-dev`. Сохраняйте DEV workflow и его WIF-привязки. Для production Web выбирайте только `web` в **Production Release V2** на `main`. Подтверждение владельца относится к выбранному выпуску. Android и iOS можно выпускать отдельно существующими build-only workflow и загрузкой в соответствующий магазин после согласия владельца.

Hotfix делайте от `main` и переносите обратно в `develop`. Синхронизируйте только относящиеся к выпуску файлы и правки. Сборку и доставку разделяйте согласно [краткой инструкции](RELEASE_QUICKSTART.md).
