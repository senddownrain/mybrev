import assert from 'node:assert/strict';
import test from 'node:test';
import { createHostingLease } from '../scripts/content/publisher/hosting-lease.mjs';
import { devCloudClient, devRuntime } from '../scripts/content/publisher/firestore-live.mjs';

const MINUTE = 60_000;
/** The bucket object with generation preconditions, and a clock that moves only while somebody waits. */
function world() {
  const w = { now: 1_000_000, object: null, generation: 0, lose: null, down: false };
  const reply = (status, body = {}, headers = {}) => new globalThis.Response(JSON.stringify(body), { status, headers });
  w.request = async (address, { method = 'GET', body } = {}) => {
    if (w.down) throw new TypeError('synthetic network stop');
    const wanted = new URL(address).searchParams.get('ifGenerationMatch');
    if (method === 'GET') return w.object ? reply(200, w.object.body, { 'x-goog-generation': w.object.generation }) : reply(404);
    if (wanted !== (w.object?.generation ?? '0')) return reply(412);
    w.object = method === 'DELETE' ? null : { body: JSON.parse(body), generation: String(++w.generation) };
    if (w.lose === method) { w.lose = null; throw new TypeError('synthetic lost answer'); }
    return reply(200, w.object ?? {});
  };
  w.lease = (owner) => createHostingLease({ bucket: 'synthetic-state', owner, bearer: async () => 't', request: w.request,
    now: () => w.now, sleep: async (ms) => { w.now += ms; await w.onWait?.(); } });
  return w;
}
const conflict = { code: 'conflict' };

test('a release and a site deploy never hold the live site together', async () => {
  const w = world();
  const [release, deploy] = [w.lease('publisher-1'), w.lease('deploy-1')];
  await release.acquire();
  assert.match(release.evidence(), /^[a-f0-9]{64}$/u);
  await assert.rejects(deploy.acquire(), conflict);
  assert.throws(() => deploy.evidence(), conflict);
  w.onWait = () => release.release();
  await deploy.acquire({ wait: MINUTE });
  assert.throws(() => release.evidence(), conflict);
  await release.release();
  deploy.evidence();
});

test('a long release keeps the lock; the lock of a stopped one expires', async () => {
  const w = world();
  const [release, next] = [w.lease('publisher-1'), w.lease('publisher-2')];
  await release.acquire();
  const evidence = release.evidence();
  for (let i = 0; i < 10; i++) { w.now += 5 * MINUTE; await release.renew(); }
  assert.equal(release.evidence(), evidence);
  await assert.rejects(next.acquire(), conflict);
  w.now += 9.5 * MINUTE;
  assert.throws(() => release.evidence(), conflict, 'too close to the end to start a step');
  await next.acquire({ wait: MINUTE });
  await assert.rejects(release.renew(), conflict);
  assert.throws(() => release.evidence(), conflict);
  await release.release();
  next.evidence();
});

test('a lost answer and an unreachable storage do not lose or double the lock', async () => {
  const w = world();
  const release = w.lease('publisher-1');
  w.lose = 'POST';
  await release.acquire({ wait: MINUTE });
  const evidence = release.evidence();
  w.lose = 'POST';
  await assert.rejects(release.renew(), { code: 'unconfirmed' });
  await release.renew();
  assert.equal(release.evidence(), evidence);
  w.down = true;
  await assert.rejects(release.renew(), { code: 'unconfirmed' });
  release.evidence();
  await assert.rejects(w.lease('deploy-1').acquire({ wait: MINUTE }), { code: 'unconfirmed' });
});

test('the Cloud Run job works only as dev-publisher on DEV', async (context) => {
  const target = { projectId: 'malitounik-dev', databaseId: '(default)' };
  const principal = 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';
  const as = (email) => async () => new globalThis.Response(email);
  delete process.env.GOOGLE_APPLICATION_CREDENTIALS;
  assert.deepEqual((await devRuntime(target, principal, 'datastore', as(principal))).scopes, ['https://www.googleapis.com/auth/datastore']);
  await assert.rejects(devRuntime(target, principal, 'datastore', as('other@malitounik-dev.iam.gserviceaccount.com')), /another account/u);
  await assert.rejects(devRuntime({ ...target, projectId: 'ibreviaryby' }, principal, 'datastore', as(principal)), /DEV Publisher job/u);
  await assert.rejects(devRuntime(target, 'prod-publisher@ibreviaryby.iam.gserviceaccount.com', 'datastore', as(principal)), /DEV Publisher job/u);
  process.env.CLOUD_RUN_JOB = 'dev-publisher';
  context.after(() => { delete process.env.CLOUD_RUN_JOB; });
  await assert.rejects((async () => devCloudClient({ ...target, projectId: 'ibreviaryby' }, principal, 'datastore'))(), /DEV Publisher job/u);
});
