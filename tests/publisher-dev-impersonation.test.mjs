import assert from 'node:assert/strict';
import test from 'node:test';
import { Impersonated, JWT, UserRefreshClient } from 'google-auth-library';
import { devFirestore, devImpersonation } from '../scripts/content/publisher/firestore-live.mjs';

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
  const client = await devImpersonation(target, principal, 'datastore', user);
  assert.ok(client instanceof Impersonated);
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
