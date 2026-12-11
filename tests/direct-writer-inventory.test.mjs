// C2.3 writer inventory gate: every code path that writes V1 content collections or
// their guards must be classified in docs/security/direct-writer-hardening/writers.json.
// Static analysis only; no Firestore access.
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { loadRegistry, MATRIX_PATH, renderMatrix } from '../scripts/direct-writer-matrix.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const registry = loadRegistry();
const byPath = new Map(registry.writers.map((item) => [item.path, item]));
const read = (path) => readFileSync(join(root, path), 'utf8');

const ROOTS = ['src', 'scripts', 'functions-catalog'];
function sourceFiles() {
  const files = [];
  const walk = (dir) => {
    for (const name of readdirSync(join(root, dir))) {
      if (name === 'node_modules' || name.startsWith('.')) continue;
      const path = `${dir}/${name}`;
      if (statSync(join(root, path)).isDirectory()) walk(path);
      else if (/\.(?:m?js|vue|ts)$/u.test(name)) files.push(path);
    }
  };
  ROOTS.forEach(walk);
  return files;
}

const firestoreAccess = /firebase-admin|from ['"]firebase\/firestore|firestore\.googleapis\.com|getFirestore|createReleaseCommit/u;
const writeCall = /\b(?:setDoc|updateDoc|deleteDoc|addDoc|writeBatch|runTransaction|bulkWriter|batchWrite)\b|\.batch\(\)|:commit\b|\b(?:batch|transaction|tx|txn|writer)\.(?:set|update|delete|create)\(|\.doc\([^()]*\)\.(?:set|update|delete|create)\(|method:\s*['"](?:PATCH|DELETE|POST)['"]/u;
const injectedWrite = /\btransaction\.(?:set|update|delete|create)\(/u;
export const GUARDED_COLLECTIONS = ['days', 'readings', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums',
  'liturgicalCalendarMeta', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides', 'liturgicalOrdoNotes',
  'prayers', 'prayerCategories', 'priestContentControl', 'priestProtectedPrayers', 'priestProtectedCategories', 'protectedPrayers',
  'protectedCategories', 'accessSetsV2', 'prayerDrafts', 'novenaDefinitions', 'novenaDrafts', 'contentManifest'];
const collectionRef = new RegExp(`['"\`](?:${GUARDED_COLLECTIONS.join('|')})\\b|LITURGICAL_[A-Z_]*COLLECTION|INVITATORIUM_COLLECTION|COMPLETORIUM_COLLECTION|CALENDAR_COLLECTIONS|PRAYER_STORAGE|CONTENT_CONTROL`, 'u');

function detectedWriters(files) {
  const found = new Set();
  for (const path of files) {
    const text = read(path);
    if (!writeCall.test(text) || !collectionRef.test(text)) continue;
    if (firestoreAccess.test(text) || injectedWrite.test(text) || path.startsWith('functions-catalog/')) found.add(path);
  }
  // Any module importing a registered write library is itself a writer.
  const libraries = registry.writers.filter((item) => item.kind === 'library').map((item) => basename(item.path).replace(/\.m?js$/u, ''));
  for (const path of files) {
    const text = read(path);
    if (libraries.some((name) => new RegExp(`from ['"][^'"]*/${name}(?:\\.m?js)?['"]`, 'u').test(text))) found.add(path);
  }
  return found;
}

test('every detected Firestore writer of V1 content or guards is classified', () => {
  const missing = [...detectedWriters(sourceFiles())].filter((path) => !byPath.has(path)).sort();
  assert.deepEqual(missing, [], `Classify these writers in ${'docs/security/direct-writer-hardening/writers.json'}`);
});

test('registry entries are complete and refer to existing files', () => {
  const required = ['path', 'kind', 'collections', 'ops', 'role', 'revision', 'guard', 'test', 'compat', 'trusted', 'status', 'window', 'gate', 'c6'];
  assert.equal(byPath.size, registry.writers.length, 'duplicate registry paths');
  for (const item of registry.writers) {
    for (const key of required) assert.ok(Object.hasOwn(item, key), `${item.path}: missing ${key}`);
    assert.ok(existsSync(join(root, item.path)), `${item.path}: file does not exist`);
    assert.ok(Object.hasOwn(registry.statuses, item.status), `${item.path}: unknown status ${item.status}`);
    assert.ok(Object.hasOwn(registry.windowValues, item.window), `${item.path}: unknown window ${item.window}`);
    assert.match(item.gate, /^(?:OK|NO-GO)\b/u, `${item.path}: gate`);
    assert.ok(Array.isArray(item.collections) && item.collections.every((name) => typeof name === 'string'));
    // A path without a verified closure cannot be reported as OK.
    if (['unguarded', 'guarded'].includes(item.status) && !['emulator', 'n/a'].includes(item.window)) {
      assert.match(item.gate, /^NO-GO/u, `${item.path}: ${item.status} live writer must stay NO-GO until the C1.2b barrier`);
    }
  }
});

test('declared npm and workflow wiring matches the repository', () => {
  const scripts = JSON.parse(read('package.json')).scripts;
  const workflows = readdirSync(join(root, '.github/workflows')).map((name) => [name, read(`.github/workflows/${name}`)]);
  for (const item of registry.writers.filter((entry) => ['admin-sdk', 'rest'].includes(entry.kind))) {
    const npm = Object.entries(scripts).filter(([, command]) => command.includes(item.path)).map(([name]) => `npm:${name}`);
    const wf = workflows.filter(([, text]) => text.includes(item.path) || text.includes(basename(item.path))).map(([name]) => `workflow:${name}`);
    assert.deepEqual([...(item.invokedBy ?? [])].sort(), [...npm, ...wf].sort(), `${item.path}: invokedBy`);
    if (wf.length) assert.equal(item.window, 'iam:production-environment', `${item.path}: workflow writers use the production environment`);
  }
});

test('emulator-only and candidate claims are backed by code', () => {
  const directIndex = read('functions-catalog/direct-index.mjs');
  const regularIndex = read('functions-catalog/index.mjs');
  for (const item of registry.writers) {
    const text = read(item.path);
    if (item.status === 'emulator-only') {
      assert.match(text, /demo-[a-z0-9-]+/u, `${item.path}: demo project`);
      assert.match(text, /EMULATOR_HOST/u, `${item.path}: emulator host`);
    }
    if (item.status === 'candidate') {
      const module = `./${basename(item.path)}`;
      assert.ok(directIndex.includes(module), `${item.path}: candidate must be bound in direct-index.mjs`);
      assert.ok(!regularIndex.includes(module), `${item.path}: candidate must stay out of the regular package`);
      assert.match(text, /assertDocumentContent|POLICY_VERSION/u, `${item.path}: policy`);
    }
    if (item.status === 'closed') assert.match(text, /no-go/iu, `${item.path}: fail-closed apply`);
    if (item.status === 'barrier') assert.ok(/CONTENT_CONTROL|priestContentControl|prayerContentWriter|access-sets-v2-writer|prayerDraftActions|writer\.mutate/u.test(text), `${item.path}: barrier`);
  }
});

test('the generated writer matrix is current', () => {
  assert.equal(read(MATRIX_PATH), renderMatrix(registry), 'run node scripts/direct-writer-matrix.mjs');
});
