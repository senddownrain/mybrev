import assert from 'node:assert/strict';
import test from 'node:test';
import { productionRuntime, PRODUCTION_STATE, PRODUCTION_WORKER } from '../scripts/content/publisher/firestore-live.mjs';

test('only the production job, project, bucket and attested account can publish', async (t) => {
  const saved = { ...process.env };
  t.after(() => { process.env = saved; });
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  delete process.env.FIRESTORE_EMULATOR_HOST;
  const target = { projectId: 'ibreviaryby', databaseId: '(default)' };
  const open = (params = target, principal = PRODUCTION_WORKER, email = principal) =>
    productionRuntime(params, principal, 'datastore', async () => ({ ok: true, text: async () => email }));
  Object.assign(process.env, { PUBLISHER_CLOUD: 'ibreviaryby', PUBLISHER_STATE_BUCKET: PRODUCTION_STATE,
    CLOUD_RUN_JOB: 'mybrev-publisher', CLOUD_RUN_EXECUTION: 'test' });
  await open();
  await assert.rejects(open(target, PRODUCTION_WORKER, 'other'));
  await assert.rejects(open({ ...target, projectId: 'malitounik-dev' }));
  await assert.rejects(open(target, 'prod-publisher@ibreviaryby.iam.gserviceaccount.com'));
  for (const key of ['PUBLISHER_CLOUD', 'PUBLISHER_STATE_BUCKET', 'CLOUD_RUN_JOB', 'GOOGLE_APPLICATION_CREDENTIALS', 'FIRESTORE_EMULATOR_HOST']) {
    const previous = process.env[key];
    process.env[key] = 'wrong';
    await assert.rejects(open());
    if (previous === undefined) delete process.env[key];
    else process.env[key] = previous;
  }
});
