// C2.3 writer inventory gate: every code path that writes V1 content collections or
// their guards must be classified in docs/security/direct-writer-hardening/writers.json.
// Static analysis only; no Firestore access.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createApprovedRest } from '../scripts/ordo/lib/approved-calendar-rest.mjs';
import { loadRegistry, MATRIX_PATH, renderMatrix } from '../scripts/direct-writer-matrix.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const registry = loadRegistry();
const byPath = new Map(registry.writers.map((item) => [item.path, item]));
const read = (path) => readFileSync(join(root, path), 'utf8');

// Classified ahead of the branch that adds the file, so each branch and their merge
// both pass. Exact path and PR only; once the file is present every check applies to it.
const ARRIVES_WITH = { 'scripts/backup-recovery/restore-drill.mjs': 369 };
const absent = (item) => ARRIVES_WITH[item.path] === item.arrivesWith && !existsSync(join(root, item.path));
const present = registry.writers.filter((item) => !absent(item));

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
  const required = ['disposition', 'reason', 'path', 'kind', 'collections', 'ops', 'role', 'revision', 'guard', 'test', 'compat', 'trusted', 'status', 'window', 'gate', 'c6'];
  assert.equal(byPath.size, registry.writers.length, 'duplicate registry paths');
  for (const item of registry.writers) {
    for (const key of required) assert.ok(Object.hasOwn(item, key), `${item.path}: missing ${key}`);
    assert.equal(item.arrivesWith, ARRIVES_WITH[item.path], `${item.path}: arrivesWith is an exact exception`);
    if (absent(item)) assert.equal(item.status, 'emulator-only', `${item.path}: only an emulator tool may be classified in advance`);
    else assert.ok(existsSync(join(root, item.path)), `${item.path}: file does not exist`);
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
    if (wf.length && item.status !== 'local-planner') assert.equal(item.window, 'iam:production-environment', `${item.path}: workflow writers use the production environment`);
  }
});

test('emulator-only and candidate claims are backed by code', () => {
  const directIndex = read('functions-catalog/direct-index.mjs');
  const regularIndex = read('functions-catalog/index.mjs');
  for (const item of present) {
    const text = read(item.path);
    if (item.status === 'emulator-only') {
      assert.match(text, /demo-[a-z0-9-]+/u, `${item.path}: demo project`);
      assert.match(text, /EMULATOR_HOST/u, `${item.path}: emulator host`);
      if (item.arrivesWith) assert.match(text, /^ {2}assertIsolatedTarget\(\{ env, source: SOURCE, target: RESTORE \}\);$/mu, `${item.path}: isolation guard`);
    }
    if (item.status === 'candidate') {
      const module = `./${basename(item.path)}`;
      assert.ok(directIndex.includes(module), `${item.path}: candidate must be bound in direct-index.mjs`);
      assert.ok(!regularIndex.includes(module), `${item.path}: candidate must stay out of the regular package`);
      assert.match(text, /assertDocumentContent|POLICY_VERSION/u, `${item.path}: policy`);
    }
    if (item.status === 'closed') assert.match(text, /no-go|apply-closed|copy-production-write-closed|refuseClosedApply\(import\.meta\.url\)/iu, `${item.path}: fail-closed apply`);
    if (item.status === 'barrier') assert.ok(/CONTENT_CONTROL|priestContentControl|prayerContentWriter|access-sets-v2-writer|prayerDraftActions|writer\.mutate/u.test(text), `${item.path}: barrier`);
  }
});

test('each path has exactly one disposition, with cloud activation separate from local evidence', () => {
  for (const item of present) {
    const text = read(item.path);
    assert.ok(Object.hasOwn(registry.dispositions, item.disposition), `${item.path}: disposition`);
    assert.ok(item.reason.length > 10, `${item.path}: reason`);
    const pending = ['blocked', 'rules-candidate'].includes(item.disposition) || item.status === 'transition';
    assert.equal(item.gate.startsWith('NO-GO'), pending, `${item.path}: gate and disposition differ`);
    if (item.disposition === 'rules-candidate') {
      assert.equal(item.window, 'rules:c6-candidate');
      assert.match(item.test, /c6-writer-compatibility\.test\.mjs/u);
    }
    if (item.disposition === 'transaction') {
      // The draft helper queues writes only for its one enclosing caller.
      const owner = item.path === 'scripts/lib/access-sets-v2-draft-publication.mjs'
        ? read('scripts/lib/access-sets-v2-writer.mjs') : text;
      if (owner !== text) {
        const callers = sourceFiles().filter((file) => read(file).includes('from \'./access-sets-v2-draft-publication.mjs\''));
        assert.deepEqual(callers, ['scripts/lib/access-sets-v2-writer.mjs']);
        assert.match(owner, /if \(publication\) writeDraftPublication\(db, transaction, publication, uid, digest\);/u);
      }
      assert.match(owner, /release-barrier\.mjs|trusted-admin-write\.mjs|apply-wave\.mjs|prayer-normalization-apply\.mjs|access-sets-v2-writer\.mjs/u, `${item.path}: no release barrier`);
      // Nothing may commit around the barrier.
      assert.doesNotMatch(text, /\b(?:db|firestore)\.batch\(|bulkWriter\(|:commit['"`]/u, `${item.path}: write outside the barrier transaction`);
    }
    if (item.status === 'local-planner') assert.doesNotMatch(text, /firebase-admin|fetch\(|runTransaction|\.batch\(|:commit/u, `${item.path}: local files only`);
    if (item.disposition === 'closed') assert.equal(item.status, 'closed', `${item.path}: closure`);
  }
});

test('completed S5 mutations are refused before snapshot or credential access', () => {
  for (const action of ['apply', 'restore']) {
    const result = spawnSync(process.execPath, ['scripts/migrate-access-sets-v2-copy.mjs', action,
      '--project', 'ibreviaryby', '--database', '(default)', '--snapshot', '/nonexistent',
      '--production-approval', '/nonexistent'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(result.status, 1, action);
    assert.match(result.stderr, /copy-production-write-closed/u, action);
  }
});

test('PR245 exact completed plan and the C6 execute switch refuse before sensitive inputs', () => {
  const plan = 'docs/audits/liturgical-common-texts-2026-11/v4/publication-plan.json.gz';
  const args = ['scripts/liturgy/future-publish-editorial-v3.mjs', '--mode', 'execute', '--plan', plan,
    '--authorization', '/nonexistent', '--service-account', '/nonexistent', '--receipt', '/nonexistent'];
  const proper = spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH } });
  assert.equal(proper.status, 1);
  assert.match(proper.stderr, /proper-only-apply-closed-after-readback/u);
  const strict = spawnSync(process.execPath, [...args, '--coordinated-release', '/nonexistent'],
    { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, CONTENT_RELEASE_BARRIER_REQUIRED: '1' } });
  assert.equal(strict.status, 1);
  assert.match(strict.stderr, /legacy-editorial-apply-closed-in-c6/u);
});

test('closed one-time migrations refuse --apply before credentials or input are read', () => {
  const migrations = present.filter((item) => item.status === 'closed' && /refuseClosedApply\(/u.test(read(item.path)));
  assert.equal(migrations.length, 21);
  for (const { path } of migrations) {
    const result = spawnSync(process.execPath, [path, '--apply', '--service-account', '/nonexistent'], { cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH } });
    assert.equal(result.status, 1, path);
    assert.match(result.stderr, /^closed-migration-apply/u, path);
  }
});

test('the sealed calendar transport cannot be opened for a commit', () => {
  assert.throws(() => createApprovedRest({ allowCommit: true }), /^Error: apply-closed/u);
});

test('the generated writer matrix is current', () => {
  assert.equal(read(MATRIX_PATH), renderMatrix(registry), 'run node scripts/direct-writer-matrix.mjs');
});
