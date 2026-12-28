import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { Impersonated, JWT, UserRefreshClient } from 'google-auth-library';
import { devFirestore, devImpersonation, devRuntime } from '../scripts/content/publisher/firestore-live.mjs';

const target = { projectId: 'malitounik-dev', databaseId: '(default)' };
const principal = 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';
const user = async () => new UserRefreshClient('synthetic-id', 'synthetic-secret', 'synthetic-refresh');
const withEnv = async (name, value, run) => {
  const before = process.env[name];
  process.env[name] = value;
  try { await run(); }
  finally {
    if (before === undefined) delete process.env[name];
    else process.env[name] = before;
  }
};

delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
delete process.env.FIRESTORE_EMULATOR_HOST;

test('DEV impersonation is limited to the DEV project, a DEV principal and an operator login', async () => {
  const operator = await user();
  operator.quotaProjectId = 'ibreviaryby';
  const client = await devImpersonation(target, principal, 'datastore', async () => operator);
  assert.ok(client instanceof Impersonated);
  assert.equal(operator.quotaProjectId, target.projectId);
  const refused = [
    [{ ...target, projectId: 'ibreviaryby' }, principal],
    [{ ...target, databaseId: 'other' }, principal],
    [target, 'prod-publisher@ibreviaryby.iam.gserviceaccount.com'],
    [target, 'person@example.test'],
  ];
  for (const [to, as] of refused) await assert.rejects(devImpersonation(to, as, 'datastore', user), /DEV target/u);
  await assert.rejects(devImpersonation(target, principal, 'datastore', async () => new JWT()), /operator ADC/u);
  await withEnv('GOOGLE_APPLICATION_CREDENTIALS', '/nonexistent.json',
    () => assert.rejects(devImpersonation(target, principal, 'datastore', user), /no credential file/u));
  await withEnv('FIRESTORE_EMULATOR_HOST', '127.0.0.1:8080',
    () => assert.rejects(devImpersonation(target, principal, 'datastore', user), /DEV target/u));
});

test('the DEV Firestore client authenticates only through the impersonated principal', async (context) => {
  const asked = [];
  context.mock.method(Impersonated.prototype, 'getRequestHeaders', async function () {
    asked.push(this.targetPrincipal);
    throw new Error('synthetic-stop-before-network');
  });
  const db = await devFirestore(target, principal, user);
  try {
    await assert.rejects(db.doc('synthetic/one').get(), /synthetic-stop-before-network/u);
    assert.deepEqual([...new Set(asked)], [principal]);
  } finally { await db.terminate(); }
});

test('DEV Hosting workflow rejects other operations and identities before reading credentials', () => {
  const cli = fileURLToPath(new URL('../scripts/content/publisher/hosting-workflow.mjs', import.meta.url));
  const env = {
    ...process.env,
    HOSTING_PHASE: 'plan',
    HOSTING_MODE: 'legacy-refresh',
    HOSTING_BASELINE_VERSION: 'synthetic-version',
    HOSTING_BASELINE_RELEASE: 'synthetic-release',
    HOSTING_PRINCIPAL: principal,
    // The test file is not a directory. A missing child fails at the private directory check.
    RUNNER_TEMP: fileURLToPath(new URL('./publisher-dev-impersonation.test.mjs/missing', import.meta.url)),
  };
  for (const [overrides, error] of [
    [{ HOSTING_MODE: 'code-only' }, /^validation\r?\n$/u],
    [{ HOSTING_PRINCIPAL: 'prod-publisher@ibreviaryby.iam.gserviceaccount.com' }, /^validation\r?\n$/u],
    [{}, /^(?:ENOENT|ENOTDIR)\r?\n$/u],
  ]) {
    const result = spawnSync(process.execPath, [cli, '--dev-legacy-refresh'], {
      env: { ...env, ...overrides }, encoding: 'utf8', timeout: 5000,
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1);
    assert.match(result.stderr, error);
  }
});

test('the Cloud Run job confirms its account once, and a refusal is asked again', async () => {
  const target = { projectId: 'malitounik-dev', databaseId: '(default)' };
  const principal = 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';
  const saved = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  try {
    let calls = 0;
    let email = 'other@malitounik-dev.iam.gserviceaccount.com';
    const request = async () => { calls++; return new globalThis.Response(email); };
    await assert.rejects(devRuntime(target, principal, 'datastore', request), /another account/u);
    email = principal;
    await devRuntime(target, principal, 'datastore', request);
    await devRuntime(target, principal, 'firebase.hosting', request);
    assert.equal(calls, 2);
  } finally { if (saved !== undefined) process.env.GOOGLE_APPLICATION_CREDENTIALS = saved; }
});
