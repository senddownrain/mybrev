// C6 acceptance of the two catalog Function packager outputs (decision 9):
// the standard deployable output must never contain or point at the
// Emulator-only direct-writer entrypoint, and the candidate output must be
// separate and refuse to run outside a demo- project on loopback Emulators.
// Skips on branches that do not carry #363 (direct-index.mjs absent).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const script = join(repo, 'scripts/stage-canonical-catalog-function.mjs');
const hasCandidate = existsSync(join(repo, 'functions-catalog/direct-index.mjs'));
const skip = hasCandidate ? false : '#363 direct-writer candidate not on this branch';

function stage(t, ...flags) {
  const out = mkdtempSync(join(tmpdir(), 'c6-stage-'));
  t.after(() => rmSync(out, { recursive: true, force: true }));
  const run = spawnSync(process.execPath, [script, ...flags, '--out', out], { encoding: 'utf8', cwd: repo });
  assert.equal(run.status, 0, run.stderr);
  return { out, pkg: JSON.parse(readFileSync(join(out, 'package.json'), 'utf8')) };
}

test('standard staging keeps the deployable entrypoint and excludes Emulator candidates', { skip }, (t) => {
  const { out, pkg } = stage(t);
  assert.equal(pkg.main, 'functions-catalog/index.mjs');
  for (const file of ['dev-index.mjs', 'direct-index.mjs', 'novena-publication.mjs', 'office-text-patch.mjs', 'reading-set-text-patch.mjs']) {
    assert.equal(existsSync(join(out, 'functions-catalog', file)), false, file);
  }
  assert.doesNotMatch(readFileSync(join(out, 'functions-catalog/index.mjs'), 'utf8'), /direct-index/u);
});

test('DEV staging contains only the DEV callable entrypoint', (t) => {
  const { out, pkg } = stage(t, '--dev');
  assert.equal(pkg.main, 'functions-catalog/dev-index.mjs');
  assert.ok(existsSync(join(out, pkg.main)));
  assert.equal(existsSync(join(out, 'functions-catalog/index.mjs')), false);
  assert.equal(existsSync(join(out, 'functions-catalog/direct-index.mjs')), false);
});

test('direct-writer staging is a separate output with its own entrypoint', { skip }, (t) => {
  const { out, pkg } = stage(t, '--direct-writer');
  assert.equal(pkg.main, 'functions-catalog/direct-index.mjs');
  assert.ok(existsSync(join(out, 'functions-catalog/direct-index.mjs')));
  const refused = spawnSync(process.execPath, [script, '--direct-writer', '--out', 'reports/access-sets-v2-s4/callable-source'],
    { encoding: 'utf8', cwd: repo });
  assert.notEqual(refused.status, 0, 'the candidate must not be staged over the deployable Function');
});

test('direct-writer entrypoint is gated to demo- projects on loopback Emulators', { skip }, () => {
  const source = readFileSync(join(repo, 'functions-catalog/direct-index.mjs'), 'utf8');
  assert.match(source, /\^demo-\[a-z0-9-\]\+\$/u);
  assert.match(source, /FIRESTORE_EMULATOR_HOST/u);
  assert.match(source, /FIREBASE_AUTH_EMULATOR_HOST/u);
  assert.match(source, /direct-writer-emulator-required/u);
});

test('no release workflow stages or deploys the direct-writer candidate', () => {
  const dir = join(repo, '.github/workflows');
  const files = readdirSync(dir).filter((f) => f.endsWith('.yml') && f !== 'ci.yml'); // ci.yml tests the candidate on Emulators
  for (const file of files) {
    const text = readFileSync(join(dir, file), 'utf8');
    assert.doesNotMatch(text, /--direct-writer|direct-index/u, file);
  }
});
