#!/usr/bin/env node
// Generates docs/security/direct-writer-hardening/WRITER_MATRIX.md from writers.json.
// `--check` fails when the committed matrix is stale. Read-only otherwise: no Firestore access.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
export const REGISTRY_PATH = 'docs/security/direct-writer-hardening/writers.json';
export const MATRIX_PATH = 'docs/security/direct-writer-hardening/WRITER_MATRIX.md';

export function loadRegistry(base = root) {
  return JSON.parse(readFileSync(new URL(REGISTRY_PATH, base), 'utf8'));
}

const cell = (value) => String(Array.isArray(value) ? value.join(', ') : value ?? '').replaceAll('|', '\\|').replaceAll('\n', ' ') || '-';

export function renderMatrix(registry) {
  const writers = [...registry.writers].sort((a, b) => a.path.localeCompare(b.path));
  const blockers = writers.filter((item) => item.gate.startsWith('NO-GO'));
  const count = (key) => Object.entries(writers.reduce((acc, item) => ({ ...acc, [item[key]]: (acc[item[key]] ?? 0) + 1 }), {}))
    .sort(([a], [b]) => a.localeCompare(b)).map(([name, n]) => `${name} ${n}`).join(' · ');
  const link = (path) => `[\`${path}\`](../../../${path})`;
  return [
    '# C2.3 · Матрица writers (generated)',
    '',
    `Сгенерировано \`node scripts/direct-writer-matrix.mjs\` из [\`writers.json\`](writers.json). Не редактировать вручную; \`tests/direct-writer-inventory.test.mjs\` проверяет актуальность, полноту и заявленные привязки npm/workflow.`,
    '',
    `Всего ${writers.length}. По статусу: ${count('status')}. По окну: ${count('window')}.`,
    '',
    `**NO-GO для trusted Publisher apply: ${blockers.length} путей** — каждый должен войти в барьер C1.2b в той же транзакции либо быть проверяемо закрыт на окно preflight→readback.`,
    '',
    '## Решение по каждому пути',
    '',
    `Ровно одно на путь: ${count('disposition')}.`,
    '',
    ...Object.entries(registry.dispositions).map(([key, text]) => `- \`${key}\` — ${text}`),
    '',
    '| Path | Disposition | Reason |',
    '| --- | --- | --- |',
    ...[...writers].sort((a, b) => a.disposition.localeCompare(b.disposition)).map((item) => `| ${link(item.path)} | ${cell(item.disposition)} | ${cell(item.reason)} |`),
    '',
    '## Статусы',
    '',
    ...Object.entries(registry.statuses).map(([key, text]) => `- \`${key}\` — ${text}`),
    '',
    '## Окно публикации',
    '',
    ...Object.entries(registry.windowValues).map(([key, text]) => `- \`${key}\` — ${text}`),
    '',
    '## Матрица',
    '',
    '| Path | Kind | Collections | Invoked by | Role | Revision | Guard | Test | Compat | Trusted route | Status | Window | Gate | C6 |',
    '| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |',
    ...writers.map((item) => `| ${link(item.path)} | ${cell(item.kind)} | ${cell(item.collections)} | ${cell(item.invokedBy ?? [])} | ${cell(item.role)} | ${cell(item.revision)} | ${cell(item.guard)} | ${cell(item.test)} | ${cell(item.compat)} | ${cell(item.trusted)} | ${cell(item.status)} | ${cell(item.window)} | ${cell(item.gate)} | ${cell(item.c6)} |`),
    '',
  ].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const text = renderMatrix(loadRegistry());
  const target = new URL(MATRIX_PATH, root);
  if (process.argv.includes('--check')) {
    if (readFileSync(target, 'utf8') !== text) {
      console.error(`${MATRIX_PATH} is stale; run node scripts/direct-writer-matrix.mjs`);
      process.exit(1);
    }
  } else writeFileSync(target, text);
}
