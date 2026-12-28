import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCloudState } from '../scripts/content/publisher/cloud-state.mjs';
import { devFederation, devImpersonation } from '../scripts/content/publisher/firestore-live.mjs';

/** One private bucket with generation preconditions. */
function storage() {
  const objects = new Map();
  const log = [];
  let generation = 100;
  const json = (status, body) => new globalThis.Response(JSON.stringify(body), { status });
  const request = async (address, { method = 'GET', body } = {}) => {
    const url = new URL(address);
    if (storage.down) throw new TypeError('synthetic network stop');
    if (method === 'POST') {
      const name = url.searchParams.get('name');
      const wanted = url.searchParams.get('ifGenerationMatch');
      if (String(objects.get(name)?.generation ?? 0) !== wanted) return json(412, {});
      objects.set(name, { generation: String(++generation), bytes: Buffer.from(body) });
      log.push(name);
      return json(200, { generation: String(generation) });
    }
    if (url.searchParams.get('alt') === 'media') {
      return new globalThis.Response(objects.get(decodeURIComponent(url.pathname.split('/').at(-1))).bytes);
    }
    return json(200, { items: [...objects].map(([name, o]) => ({ name, generation: o.generation, size: String(o.bytes.length) })) });
  };
  return { objects, log, request };
}
function runner(context, cloud) {
  const directory = mkdtempSync(join(tmpdir(), 'publisher-state-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const state = createCloudState({ bucket: 'synthetic-state', directory, bearer: async () => 't', request: cloud.request });
  return { state, put: (name, text) => writeFileSync(join(directory, name), text), get: (name) => readFileSync(join(directory, name), 'utf8') };
}

test('a new runner continues from the files of its release only', async (context) => {
  const cloud = storage();
  const first = runner(context, cloud);
  first.put('ed-aaaa.job.json', 'job');
  first.put('ed-aaaa-1.sealed.json', 'sealed');
  first.put('live-ed-aaaa-1.sqlite', 'journal');
  first.put('live-ed-aaaa-1.lock.sqlite', 'lock');
  first.put('ed-bbbb.job.json', 'other release');
  first.put('hosting-1.attempt', 'x');
  assert.equal(await first.state.flush(), 5);
  assert.equal(cloud.log.at(-1).endsWith('.job.json'), true);
  assert.equal(cloud.log.some((name) => name.includes('lock')), false);
  assert.equal(await first.state.flush(), 0);

  const second = runner(context, cloud);
  await second.state.restore('ed-aaaa');
  assert.deepEqual(['ed-aaaa.job.json', 'ed-aaaa-1.sealed.json', 'live-ed-aaaa-1.sqlite', 'hosting-1.attempt'].map(second.get), ['job', 'sealed', 'journal', 'x']);
  assert.throws(() => second.get('ed-bbbb.job.json'), /ENOENT/u);
  second.put('ed-aaaa.job.json', 'job, next step');
  assert.equal(await second.state.flush(), 1);

  // The stopped runner comes back with an older copy: it must not overwrite the newer one.
  first.put('ed-aaaa.job.json', 'an older run');
  await assert.rejects(first.state.flush(), { code: 'conflict' });
  assert.equal(cloud.objects.get('ed-aaaa.job.json').bytes.toString(), 'job, next step');
});

test('an unavailable bucket or an open journal stops the phase', async (context) => {
  const one = runner(context, storage());
  one.put('ed-aaaa.job.json', 'job');
  storage.down = true;
  try { await assert.rejects(one.state.flush(), { code: 'unconfirmed' }); } finally { storage.down = false; }
  one.put('live-ed-aaaa-1.sqlite-journal', 'open');
  await assert.rejects(one.state.flush(), /open transaction/u);
  assert.throws(() => createCloudState({ bucket: undefined, directory: '.', bearer: null }), /bucket/u);
});

test('the runner may act only as the federated DEV Publisher', async (context) => {
  const target = { projectId: 'malitounik-dev', databaseId: '(default)' };
  const principal = 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';
  const directory = mkdtempSync(join(tmpdir(), 'publisher-wif-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const file = (patch) => {
    const path = join(directory, 'credential.json');
    writeFileSync(path, JSON.stringify({ type: 'external_account',
      audience: '//iam.googleapis.com/projects/1014733316034/locations/global/workloadIdentityPools/github-dev/providers/publisher',
      subject_token_type: 'urn:ietf:params:oauth:token-type:jwt', token_url: 'https://sts.googleapis.com/v1/token',
      credential_source: { url: 'https://example.test/token' },
      service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${principal}:generateAccessToken`,
      ...patch }));
    return path;
  };
  assert.ok(await devFederation(target, principal, 'datastore', file({})));
  for (const [to, as, patch] of [
    [{ ...target, projectId: 'ibreviaryby' }, principal, {}],
    [target, 'prod-publisher@ibreviaryby.iam.gserviceaccount.com', {}],
    [target, principal, { type: 'service_account', private_key: 'synthetic' }],
    [target, principal, { audience: '//iam.googleapis.com/projects/344097781816/locations/global/workloadIdentityPools/prod-release/providers/github' }],
    [target, principal, { service_account_impersonation_url: 'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/other@malitounik-dev.iam.gserviceaccount.com:generateAccessToken' }],
  ]) assert.throws(() => devFederation(to, as, 'datastore', file(patch)), /federated DEV Publisher/u);
  // Without the cloud switch a credential file is still refused.
  process.env.GOOGLE_APPLICATION_CREDENTIALS = file({});
  try { await assert.rejects(devImpersonation(target, principal, 'datastore', async () => null), /no credential file/u); }
  finally { delete process.env.GOOGLE_APPLICATION_CREDENTIALS; }
});
