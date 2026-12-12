// Runs tests/c6/rules-c6.emulator.test.mjs against the active firestore.rules
// and the C6 candidate in two separate local Firestore Emulators, then prints
// a Markdown table of every case (and writes it with --out <file>).
// Needs Java 21 and firebase-tools; no network, demo- project only.
//
//   node scripts/c6/run-rules-matrix.mjs [--out docs/content-release-acceptance/RULES_RESULTS.md]

import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const outIndex = process.argv.indexOf('--out');
const out = outIndex > 0 ? process.argv[outIndex + 1] : null;
const firebase = process.env.FIREBASE_BIN || 'firebase';
const work = await mkdtemp(join(tmpdir(), 'c6-rules-'));

const check = spawnSync(process.execPath, ['scripts/c6/build-candidate-rules.mjs', '--check'], { cwd: root, stdio: 'inherit' });
if (check.status !== 0) process.exit(check.status ?? 1);

const reports = {};
for (const variant of ['active', 'candidate']) {
  const report = join(work, `${variant}.json`);
  const run = spawnSync(firebase, [
    'emulators:exec', '--config', `firebase.c6-${variant}.json`, '--only', 'firestore', '--project', 'demo-c6-rules',
    'node --test tests/c6/rules-c6.emulator.test.mjs',
  ], { cwd: root, stdio: 'inherit', env: { ...process.env, C6_RULES_VARIANT: variant, C6_RULES_REPORT: report } });
  if (run.status !== 0) {
    console.error(`C6 rules matrix failed on ${variant}`);
    process.exit(run.status ?? 1);
  }
  reports[variant] = JSON.parse(await readFile(report, 'utf8')).cases;
}

const a = reports.active;
const c = reports.candidate;
if (a.length !== c.length || a.some((row, i) => row.name !== c[i].name)) throw new Error('Variant case lists differ');
const mark = (v) => (v ? 'allow' : 'deny');
const lines = [
  '| # | Group | Case | Active | Candidate | Δ |',
  '| --- | --- | --- | --- | --- | --- |',
  ...a.map((row, i) => `| ${i + 1} | ${row.group} | ${row.name} | ${mark(row.observed)} | ${mark(c[i].observed)} | ${row.observed === c[i].observed ? '' : '**changed**'} |`),
];
const changed = a.filter((row, i) => row.observed !== c[i].observed).length;
const table = `${lines.join('\n')}\n\n${a.length} cases per variant, ${changed} differ (all expected). Firestore Emulator, project demo-c6-rules, synthetic data.\n`;
console.log(table);
if (out) await writeFile(join(root, out), table);
