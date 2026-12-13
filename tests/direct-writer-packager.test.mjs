// Decision 9: the deployable canonicalCatalog source and the emulator-only C2.3
// candidate are separate staged products. Local files only.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const script = join(root, 'scripts/stage-canonical-catalog-function.mjs');
const stage = (...args) => spawnSync(process.execPath, [script, ...args], { cwd: root, encoding: 'utf8' });
const work = mkdtempSync(join(tmpdir(), 'direct-writer-package-'));
test.after(() => rmSync(work, { recursive: true, force: true }));
const regular = join(work, 'regular');
const candidate = join(work, 'candidate');
const candidateModules = ['direct-index', 'novena-draft', 'novena-publication', 'office-batch-save', 'office-text-patch',
  'parsed-reading-save', 'reading-set-text-patch', 'reading-sets-save', 'year-override-write'].map((name) => `functions-catalog/${name}.mjs`);

function filesOf(directory, prefix = '') {
  return readdirSync(join(directory, prefix), { withFileTypes: true }).flatMap((entry) =>
    entry.isDirectory() ? filesOf(directory, `${prefix}${entry.name}/`) : [`${prefix}${entry.name}`]);
}

// Every static and dynamic relative import must resolve inside the package.
function assertClosed(directory, entry) {
  const seen = new Set();
  const visit = (path) => {
    if (seen.has(path)) return;
    seen.add(path);
    assert.ok(path.startsWith(directory) && existsSync(path), `missing from package: ${path.slice(directory.length + 1)}`);
    if (path.endsWith('.json')) return;
    for (const [, , specifier] of readFileSync(path, 'utf8').matchAll(/(\bfrom\s+|\bimport\s*\(?\s*)['"](\.[^'"]+)['"]/gu)) {
      visit(resolve(dirname(path), specifier));
    }
  };
  visit(join(directory, entry));
  return seen;
}

test('both packages are closed and keep their own entrypoint', () => {
  assert.equal(stage('--out', regular).status, 0);
  assert.equal(stage('--direct-writer', '--out', candidate).status, 0);
  const metadata = (directory) => JSON.parse(readFileSync(join(directory, 'package.json'), 'utf8'));
  assert.equal(readFileSync(join(regular, 'package.json'), 'utf8'), readFileSync(join(root, 'functions-catalog/package.json'), 'utf8'));
  assert.equal(metadata(regular).main, 'functions-catalog/index.mjs');
  assert.equal(metadata(candidate).main, 'functions-catalog/direct-index.mjs');
  assert.match(metadata(candidate).name, /-emulator-candidate$/u);
  assertClosed(regular, metadata(regular).main);
  const reached = assertClosed(candidate, metadata(candidate).main);
  for (const name of candidateModules) assert.ok(reached.has(join(candidate, name)), name);
  const regularFiles = filesOf(regular);
  assert.deepEqual(regularFiles.filter((name) => candidateModules.includes(name)), []);
  assert.equal(filesOf(candidate).includes('functions-catalog/index.mjs'), false);
});

test('unexpected files and shared or nested outputs are refused', () => {
  writeFileSync(join(candidate, 'functions-catalog/extra.mjs'), 'export {};\n');
  const extra = stage('--direct-writer', '--out', candidate);
  assert.notEqual(extra.status, 0);
  assert.match(extra.stderr, /Unexpected file in staged Function source/u);
  rmSync(join(candidate, 'functions-catalog/extra.mjs'));
  // One product is never staged over the other.
  assert.match(stage('--direct-writer', '--out', regular).stderr, /Unexpected file/u);
  assert.match(stage('--out', candidate).stderr, /Unexpected file/u);
  const deployable = 'reports/access-sets-v2-s4/callable-source';
  for (const args of [['--direct-writer', '--out', deployable], ['--direct-writer', '--out', `${deployable}/nested`],
    ['--direct-writer', '--out', 'reports'], ['--out', 'reports/direct-writer/callable-source']]) {
    const result = stage(...args);
    assert.notEqual(result.status, 0, args.join(' '));
    assert.match(result.stderr, /separate output directories/u);
  }
});

test('the candidate configuration cannot deploy and the deploy configuration never names the candidate', () => {
  const config = JSON.parse(readFileSync(join(root, 'firebase.direct-writer.json'), 'utf8'));
  assert.equal(config.hosting, undefined);
  assert.equal(config.functions.length, 1);
  assert.equal(config.functions[0].source, 'reports/direct-writer/callable-source');
  for (const command of config.functions[0].predeploy) assert.notEqual(spawnSync(command, { shell: true }).status, 0);
  for (const name of ['firebase.json', 'firebase.s4-catalog.json']) {
    assert.doesNotMatch(readFileSync(join(root, name), 'utf8'), /direct-writer|direct-index/u, name);
  }
  for (const name of readdirSync(join(root, '.github/workflows'))) {
    const text = readFileSync(join(root, '.github/workflows', name), 'utf8');
    assert.doesNotMatch(text, /deploy[^\n]*firebase\.direct-writer\.json|firebase\.direct-writer\.json[^\n]*deploy/u, name);
  }
});

// Importing the real entrypoints needs the package's own dependencies.
const installed = join(root, 'reports/direct-writer/callable-source/node_modules/firebase-functions');
test('installed packages import, and the candidate refuses to run outside the local demo emulator', { skip: !existsSync(installed) }, () => {
  const modules = resolve(installed, '..');
  const run = (directory, code, env = {}) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], {
    cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, ...env } }).trim().split('\n').at(-1));
  const linkType = process.platform === 'win32' ? 'junction' : 'dir';
  symlinkSync(modules, join(regular, 'node_modules'), linkType);
  symlinkSync(modules, join(candidate, 'node_modules'), linkType);
  const names = 'console.log(JSON.stringify(Object.keys(await import("./functions-catalog/ENTRY.mjs")).sort()))';
  assert.deepEqual(run(regular, names.replace('ENTRY', 'index')), ['canonicalCatalog']);
  assert.deepEqual(run(candidate, names.replace('ENTRY', 'direct-index')), ['patchOfficeText', 'patchReadingSetText', 'publishNovena',
    'saveNovenaDraft', 'saveOfficeBatch', 'saveParsedReading', 'saveReadingSets', 'unpublishNovena', 'writeYearOverride']);
  const refusal = `const routes = await import('./functions-catalog/direct-index.mjs');
    const codes = [];
    for (const route of Object.values(routes)) await route.run({ data: { action: 'save' }, rawRequest: { get() {} } }).then(
      () => codes.push('ran'), (error) => codes.push(error.message));
    console.log(JSON.stringify([...new Set(codes)]));`;
  const emulator = { GCLOUD_PROJECT: 'demo-direct-writer', FIRESTORE_EMULATOR_HOST: '127.0.0.1:9', FIREBASE_AUTH_EMULATOR_HOST: '127.0.0.1:9' };
  for (const env of [{}, { ...emulator, GCLOUD_PROJECT: 'ibreviaryby' }, { ...emulator, FIRESTORE_EMULATOR_HOST: '' },
    { ...emulator, FIREBASE_AUTH_EMULATOR_HOST: 'example.com:443' }]) {
    // The shared binder reports any refusal of loadHandler under one public code.
    assert.deepEqual(run(candidate, refusal, env), ['catalog-writer-unavailable'], JSON.stringify(env));
  }
  // Control: with the local demo environment the same calls reach the token check instead.
  assert.deepEqual(run(candidate, refusal, emulator), ['editor-auth-required']);
});
