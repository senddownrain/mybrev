import assert from 'node:assert/strict';
import test from 'node:test';
import { gunzipSync, gzipSync } from 'node:zlib';
import * as canonicalApi from '../scripts/content/publisher/canonical.mjs';
import { activateLiveHosting, carryHostingContent, createHostingTransport, planContentSite, planLiveHosting, prepareLiveHosting, verifyPreparedLiveHosting } from '../scripts/content/publisher/hosting-live.mjs';
import { documentPolicy } from '../scripts/content/publisher/v1-profile.mjs';
import { hostingDescriptors, verifyArchive } from '../scripts/content/publisher/hosting-version.mjs';
import { createReleaseBuilder } from '../scripts/content/release-builder/builder.mjs';
import { fixtureInput } from '../scripts/content/release-builder/fixture.mjs';
import { productionTrace, sitePlan, validateSeal } from '../scripts/content/publisher/production.mjs';
import { checkBucket, checkHostingAccess, checkIdentity, checkProductionEnvironment, condition, isolation, principal, provider, subjectMapping } from '../scripts/content/publisher/production-authority.mjs';
import { LEGACY_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../scripts/content/release-builder/format.mjs';

const { digest, sha256 } = canonicalApi;
const target = { siteId: 'demo-hosting', channel: 'live' };
const prefix = V1_HOSTING_PREFIX;
const builder = createReleaseBuilder({ canonicalApi, policy: documentPolicy, partitionProfile: 'A' });
const legacyAlias = Buffer.from(builder.buildArtifacts(fixtureInput()).alias);
const original = { 'index.html': Buffer.from('original'), [LEGACY_HOSTING_ALIAS]: legacyAlias };
const config = { cleanUrls: true };
const hashed = bytes => sha256(gzipSync(bytes, { level: 9 }));
const sorted = obj => Object.keys(obj).sort();

test('V2 seals the run, verifies the Web channel and keeps global exclusivity for content', async () => {
  const context = { sha: 'a'.repeat(40), run: '400' };
  const seal = { created: 1, context };
  validateSeal(seal, digest(seal), context, 2);
  assert.throws(() => validateSeal(seal, digest(seal), { ...context, run: '401' }, 2));
  assert.throws(() => validateSeal(seal, digest(seal), context, 86400000));
  assert.throws(() => validateSeal({ ...seal, created: 2 }, digest(seal), context, 3));
  const github = { name: provider, state: 'ACTIVE', oidc: { issuerUri: 'https://token.actions.githubusercontent.com' },
    attributeMapping: { 'google.subject': subjectMapping }, attributeCondition: condition };
  const account = { bindings: [{ role: 'roles/iam.workloadIdentityUser', members: ['principal://iam.googleapis.com/'
    + provider.split('/providers/')[0] + '/subject/repo:senddownrain/mybrev:environment:production'] }] };
  const grant = { role: 'publish', members: ['serviceAccount:' + principal('publisher')] };
  const proof = { providers: { workloadIdentityPoolProviders: [github] }, keys: {}, account, bindings: [grant],
    roles: { publish: ['firebasehosting.sites.update'] }, content: false };
  assert.match(await isolation(proof), /^[0-9a-f]{64}$/u);
  assert.throws(() => checkIdentity(proof, 'reader'));
  const reader = JSON.parse(JSON.stringify(account).replace('environment:production', 'ref:refs/heads/main'));
  checkIdentity({ keys: {}, account: reader }, 'reader');
  assert.throws(() => checkIdentity({ keys: {}, account: reader }, 'publisher'));
  for (const change of [{ providers: { workloadIdentityPoolProviders: [{ ...github, attributeCondition: "true" }] } },
    { keys: { keys: [{}] } }, { keys: { nextPageToken: 'more' } }, { content: true },
    { bindings: [grant, { ...grant, members: ['allUsers'] }] },
    { account: { bindings: [] } }, { providers: { workloadIdentityPoolProviders: [github, github] } },
    { providers: { ...proof.providers, nextPageToken: 'more' } },
    { providers: { workloadIdentityPoolProviders: [{ ...github, oidc: { ...github.oidc, allowedAudiences: ['other'] } }] } },
    { providers: { workloadIdentityPoolProviders: [{ ...github, attributeMapping: { 'google.subject': 'assertion.sub' } }] } },
    { bindings: [{ ...grant, condition: { expression: 'false' } }] }]) {
    await assert.rejects(() => isolation({ ...proof, ...change }));
  }
  const content = { ...proof, content: true, roles: { publish: [...proof.roles.publish,
    'datastore.entities.create', 'datastore.entities.update'], other: ['datastore.entities.delete'] } };
  assert.match(await isolation(content), /^[0-9a-f]{64}$/u);
  await assert.rejects(() => isolation({ ...content, bindings: [grant, { role: 'other', members: ['allUsers'] }] }));
  const withBinding = (role, permissions, member) => ({
    ...proof, bindings: [grant, { role, members: [member] }], roles: { ...proof.roles, [role]: permissions },
  });
  const unrelated = withBinding('legacy', proof.roles.publish, 'serviceAccount:old@project.iam.gserviceaccount.com');
  assert.equal(await isolation(unrelated), await isolation(proof));
  assert.equal(await isolation(withBinding('observability', ['logging.logEntries.list'], 'group:ops@example.com')),
    await isolation(proof));
  await assert.rejects(() => isolation({ ...content, bindings: unrelated.bindings, roles: { ...unrelated.roles, ...content.roles } }));
  const token = ['iam.serviceAccounts.getAccessToken'];
  assert.match(await isolation(withBinding('roles/cloudbuild.serviceAgent', token,
    'serviceAccount:service-344097781816@gcp-sa-cloudbuild.iam.gserviceaccount.com')), /^[0-9a-f]{64}$/u);
  for (const bad of [
    withBinding('roles/cloudbuild.serviceAgent', token, 'serviceAccount:outsider@example.com'),
    withBinding('roles/owner', ['iam.serviceAccounts.actAs'], 'user:outsider@example.com'),
    withBinding('custom', ['iam.serviceAccountKeys.create'], 'group:release@example.com'),
    withBinding('custom', ['iam.workloadIdentityPoolProviders.create'], 'serviceAccount:legacy@example.com'),
    withBinding('custom', ['iam.serviceAccounts.signJwt'], 'principalSet://iam.googleapis.com/other'),
    withBinding('custom', proof.roles.publish, 'serviceAccount:' + principal('reader')),
    withBinding('custom', ['datastore.entities.update'], grant.members[0]),
    withBinding('custom', ['firebasehosting.sites.delete'], grant.members[0]),
    withBinding('custom', token, grant.members[0]),
  ]) await assert.rejects(() => isolation(bad));
  const runtime = withBinding('runtime', ['iam.serviceAccountKeys.create', 'iam.serviceAccounts.actAs'],
    'serviceAccount:runtime@project.iam.gserviceaccount.com');
  const checked = [];
  const denied = accessTuple => ({ accessTuple, overallAccessState: 'CANNOT_ACCESS',
    denyPolicyExplanation: { denyAccessState: 'DENY_ACCESS_STATE_DENIED' } });
  assert.match(await isolation(runtime, tuple => { checked.push(tuple); return denied(tuple); }), /^[0-9a-f]{64}$/u);
  assert.equal(checked.length, 4);
  for (const role of ['reader', 'publisher']) {
    assert.deepEqual(checked.filter(t => t.fullResourceName === '//iam.googleapis.com/projects/ibreviaryby/serviceAccounts/'
      + principal(role)).map(t => t.permission).sort(), ['iam.serviceAccountKeys.create', 'iam.serviceAccounts.actAs']);
  }
  for (const change of [{ overallAccessState: 'CAN_ACCESS' }, { overallAccessState: 'UNKNOWN_INFO' },
    { denyPolicyExplanation: { denyAccessState: 'DENY_ACCESS_STATE_UNKNOWN_CONDITIONAL' } }, { accessTuple: {} }]) {
    await assert.rejects(() => isolation(runtime, tuple => ({ ...denied(tuple), ...change })));
  }
  await assert.rejects(() => isolation(runtime, tuple => tuple.fullResourceName.endsWith(principal('reader'))
    ? denied(tuple) : { overallAccessState: 'CAN_ACCESS' }));
  assert.throws(() => checkIdentity({ keys: { keys: [{}] }, account: reader }, 'reader'));
  assert.throws(() => checkIdentity({ keys: {}, account: { bindings: [...reader.bindings, ...account.bindings] } }, 'reader'));
});

test('Web environment requires exactly one review from either manager and main branch only', () => {
  const reviewers = [65718268, 8506065].map(id => ({ type: 'User', reviewer: { id } }));
  const review = { type: 'required_reviewers', prevent_self_review: false, reviewers };
  const env = { id: 24742952230, name: 'production', can_admins_bypass: false,
    deployment_branch_policy: { custom_branch_policies: true, protected_branches: false },
    protection_rules: [{ type: 'branch_policy' }, review] };
  const policies = { total_count: 1, branch_policies: [{ type: 'branch', name: 'main' }] };
  checkProductionEnvironment(env, policies);
  for (const change of [{ can_admins_bypass: true }, { deployment_branch_policy: null },
    ...[{ prevent_self_review: true }, { reviewers: reviewers.slice(1) },
      { reviewers: [...reviewers, { type: 'User', reviewer: { id: 12345 } }] }]
      .map(change => ({ protection_rules: [env.protection_rules[0], { ...review, ...change }] }))]) {
    assert.throws(() => checkProductionEnvironment({ ...env, ...change }, policies));
  }
  for (const change of [{ total_count: 2 }, { branch_policies: [{ type: 'tag', name: 'main' }] },
    { branch_policies: [{ type: 'branch', name: '*' }] }]) {
    assert.throws(() => checkProductionEnvironment(env, { ...policies, ...change }));
  }
});

test('effective Hosting update belongs to the post-approval identity', async () => {
  const get = 'firebasehosting.sites.get', update = 'firebasehosting.sites.update';
  const auth = permissions => ({ request: async request => {
    assert.match(request.url, /projects\/ibreviaryby:testIamPermissions$/u);
    assert.deepEqual(request.data.permissions, [get, update]);
    return { data: { permissions } };
  } });
  await checkHostingAccess(auth([get]), 'reader');
  await checkHostingAccess(auth([update, get]), 'publisher');
  await assert.rejects(() => checkHostingAccess(auth([get, update]), 'reader'));
  await assert.rejects(() => checkHostingAccess(auth([get]), 'publisher'));
});

test('private journal rejects wrong project, public access, object ACLs and missing retention', () => {
  const bucket = { name: 'release', projectNumber: '344097781816', retentionPolicy: { retentionPeriod: '86400' },
    iamConfiguration: { uniformBucketLevelAccess: { enabled: true }, publicAccessPrevention: 'enforced' } };
  checkBucket(bucket, 'release');
  for (const change of [{ name: 'other' }, { projectNumber: '123' }, { retentionPolicy: {} },
    { iamConfiguration: { ...bucket.iamConfiguration, publicAccessPrevention: 'inherited' } },
    { iamConfiguration: { ...bucket.iamConfiguration, uniformBucketLevelAccess: { enabled: false } } }]) {
    assert.throws(() => checkBucket({ ...bucket, ...change }, 'release'));
  }
});

test('V2 dry run seals Web, rollback, V1 and combined candidates and activates once on fake Hosting', async () => {
  const first = releaseCandidate(1, null);
  const second = releaseCandidate(2, { releaseSeq: 1, sha256: first.publication.artifacts.manifest.sha256 });
  const init = { '__/firebase/init.js': Buffer.from('init'), '__/firebase/init.json': Buffer.from('{"projectId":"ibreviaryby"}') };
  const { port, behavior } = fakeHosting({ ...original, ...init, ...first.files });
  const observed = await port.observe();
  const base = await port.readTree(observed);
  const web = { 'index.html': Buffer.from('new Web') };
  const release = { plan: second.publication, approvedSha: digest(second.publication), candidate: { cdn: { files: second.files } } };
  for (const rollback of [true, false]) {
    const app = sitePlan(observed, base, web, rollback);
    assert.deepEqual(app.files, { ...original, ...web, ...init, ...first.files });
  }
  assert.deepEqual(sitePlan(observed, base, null, false, release).files['index.html'], original['index.html']);
  assert.throws(() => sitePlan(observed, { ...base, '__/firebase/init.js': undefined }, web));
  assert.throws(() => sitePlan(observed, { ...base, [prefix + 'current.json']: Buffer.from('{}') }, web));
  const candidate = sitePlan(observed, base, web, false, release);
  const prepared = await prepareLiveHosting(port, candidate, candidate.approvedSha);
  const approval = { planSha: candidate.approvedSha, versionId: prepared.versionId,
    exclusivityEvidenceSha: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' };
  const activate = observeOnly => activateLiveHosting(port, candidate, prepared, approval, digest(approval),
    { markAttempt: () => true, observeOnly });
  behavior.omitLiveFileCount = true;
  await activate(false);
  await activate(true);
  assert.equal(behavior.posts, 1);
  await assert.rejects(port.observe(), /count is unavailable/u);
  behavior.omitLiveFileCount = false;
  await assert.rejects(prepareLiveHosting(port, candidate, candidate.approvedSha));
  const current = await port.readTree(await port.observe());
  assert.deepEqual(current, Object.assign(Object.create(null), original, init, first.files, second.files, web));
});

function fakeHosting(originalSite = original, trace) {
  const blob = new Map(Object.values(originalSite).map(bytes => [hashed(bytes), bytes]));
  const versions = new Map([['base', { name: 'sites/demo-hosting/versions/base', status: 'FINALIZED', config,
    files: Object.fromEntries(Object.entries(originalSite).map(([path, bytes]) => ['/' + path, hashed(bytes)])) }]]);
  let release = { name: 'sites/demo-hosting/channels/live/releases/base', version: { name: versions.get('base').name } };
  let next = 0;
  const behavior = { lose: false, incomplete: false, wrongTarget: false, requests: 0, posts: 0,
    omitPreparedFileCount: false, fileCountOffset: 0, wrongFileHash: false };
  const reply = (data, status = 200) => new globalThis.Response(data === undefined ? null
    : Buffer.isBuffer(data) ? data : JSON.stringify(data), { status });
  const port = createHostingTransport({ target, bearer: async () => 'token', trace,
    request: async (url, options) => {
      behavior.requests++;
      const { pathname, searchParams, hostname } = new URL(url);
      if (hostname === 'demo-hosting.web.app') {
        assert.equal(options.headers.Authorization, undefined);
        const id = release.version.name.split('/').at(-1);
        const hash = versions.get(id).files[pathname];
        return blob.has(hash) ? reply(blob.get(hash)) : reply(undefined, 404);
      }
      assert.equal(options.headers.Authorization, 'Bearer token');
      const path = pathname.replace(/^\/v1beta1\//u, '');
      if (path === 'sites/demo-hosting/channels/live') {
        return reply({ name: behavior.wrongTarget ? 'sites/other/channels/live' : path, url: 'https://demo-hosting.web.app', release });
      }
      if (path.endsWith('/releases')) {
        behavior.posts++;
        const name = searchParams.get('versionName');
        release = { name: path + '/r' + behavior.posts, version: { name }, message: JSON.parse(options.body).message };
        if (behavior.lose) throw new Error('lost acknowledgement');
        return reply(release);
      }
      if (path === 'sites/demo-hosting/versions') {
        const id = 'v' + (++next);
        const version = { name: path + '/' + id, status: 'CREATED', config: JSON.parse(options.body).config, files: {} };
        versions.set(id, version);
        return reply(version);
      }
      if (hostname === 'upload-firebasehosting.googleapis.com') {
        const hash = pathname.split('/').at(-1);
        assert.equal(sha256(options.body), hash);
        blob.set(hash, gunzipSync(options.body));
        return reply({});
      }
      const [, id, suffix] = /\/versions\/([^/:]+)(.*)$/u.exec(path);
      const version = versions.get(id);
      if (suffix === ':populateFiles') {
        Object.assign(version.files, JSON.parse(options.body).files);
        return reply({ uploadUrl: 'https://upload-firebasehosting.googleapis.com/upload/' + version.name + '/files',
          uploadRequiredHashes: [...new Set(Object.values(version.files))].filter(hash => !blob.has(hash)) });
      }
      if (suffix === '/files') {
        const paths = sorted(version.files);
        const start = Number(searchParams.get('pageToken'));
        const files = paths.slice(start, start + 4).map(path => ({
          path, hash: behavior.wrongFileHash && path === paths[0] ? '0'.repeat(64) : version.files[path], status: 'ACTIVE',
        }));
        return reply({ files, ...(start + files.length < paths.length && !behavior.incomplete && { nextPageToken: String(start + files.length) }) });
      }
      if (options.method === 'PATCH') version.status = 'FINALIZED';
      const live = release.version.name === version.name;
      const omit = live ? behavior.omitLiveFileCount : behavior.omitPreparedFileCount;
      const count = Object.keys(version.files).length + behavior.fileCountOffset;
      return reply({ ...version, ...(!omit && { fileCount: live && behavior.liveCount !== undefined ? behavior.liveCount : String(count) }) });
    } });
  return { port, behavior };
}

test('Web releases seal both Firebase init files from Hosting and reject build overrides', async () => {
  const init = { '__/firebase/init.js': Buffer.from('init()'), '__/firebase/init.json': Buffer.from('{}') };
  const { port } = fakeHosting({ ...original, ...init, 'obsolete.js': Buffer.from('old') });
  const observed = await port.observe();
  const baselineFiles = await port.readTree(observed);
  const build = { 'index.html': Buffer.from('new') };
  for (const mode of ['code-only', 'app-rollback']) {
    const candidateFiles = carryHostingContent(baselineFiles, build, { mode });
    assert.deepEqual(candidateFiles, { ...build, ...init, [LEGACY_HOSTING_ALIAS]: legacyAlias });
    const candidate = planLiveHosting({ observed, baselineFiles, candidateFiles, mode });
    const prepared = await prepareLiveHosting(port, candidate, candidate.approvedSha);
    await verifyPreparedLiveHosting(port, candidate, prepared);
    for (const path of Object.keys(init)) {
      assert.throws(() => carryHostingContent(baselineFiles, { ...build, [path]: Buffer.from('changed') }, { mode }),
        /replace Firebase Hosting configuration/u);
    }
  }
});

test('Hosting errors identify the failed request without logging credentials or remote text', async () => {
  const trace = productionTrace();
  trace.stage('baseline');
  let status = 'PERMISSION_DENIED';
  const request = async () => new globalThis.Response(JSON.stringify({ error: { status, message: 'secret body' } }), { status: 403 });
  const port = createHostingTransport({ target, bearer: async () => 'secret-token', request, trace });
  await assert.rejects(port.observe(), error =>
    trace.failure(error) === 'stage=baseline operation=channels.get http=403 code=PERMISSION_DENIED');
  status = 'secret-code';
  await assert.rejects(port.observe(), error =>
    trace.failure(error) === 'stage=baseline operation=channels.get http=403 code=HTTP_403');
  const offline = createHostingTransport({ target, bearer: async () => 'secret-token', trace,
    request: async () => { throw Object.assign(new Error('secret URL'), { code: 'secret-code' }); } });
  await assert.rejects(offline.observe(), error =>
    trace.failure(error) === 'stage=baseline operation=channels.get http=none code=REQUEST_FAILED');
});

test('Web readback tolerates absent live statistics only for the sealed release and never repeats the POST', async () => {
  const trace = productionTrace();
  const { port, behavior } = fakeHosting(original, trace);
  const observed = await port.observe();
  const baselineFiles = await port.readTree(observed);
  const candidate = planLiveHosting({ observed, baselineFiles, mode: 'code-only',
    candidateFiles: { ...baselineFiles, 'index.html': Buffer.from('new Web') } });
  const prepared = await prepareLiveHosting(port, candidate, candidate.approvedSha);
  const approval = { planSha: candidate.approvedSha, versionId: prepared.versionId,
    exclusivityEvidenceSha: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' };
  const activate = observeOnly => activateLiveHosting(port, candidate, prepared, approval, digest(approval),
    { markAttempt: () => true, observeOnly });
  behavior.omitLiveFileCount = true;
  const result = await activate(false);
  assert.equal(result.status, 'bytes-verified');
  const expected = { versionId: prepared.versionId, releaseName: result.head.releaseName, fileCount: candidate.plan.files.length };
  await assert.rejects(port.observe(), error =>
    trace.failure(error) === 'stage=readback operation=versions.get http=200 code=MISSING_FILE_COUNT');
  await assert.rejects(port.observe({ ...expected, releaseName: 'wrong' }), /superseded/u);
  await assert.rejects(port.observe({ ...expected, versionId: 'wrong' }), /superseded/u);
  assert.equal((await activate(true)).status, 'bytes-verified');
  behavior.omitLiveFileCount = false;
  behavior.liveCount = '999';
  await assert.rejects(port.observe(expected), error =>
    trace.failure(error) === 'stage=readback operation=versions.get http=200 code=FILE_COUNT_MISMATCH');
  behavior.liveCount = 'invalid';
  await assert.rejects(port.observe(expected), /Invalid Hosting version file count/u);
  assert.equal(behavior.posts, 1);
});

test('A resumed release recognizes its own activation under a new approval, and nobody else\'s', async () => {
  const { port, behavior } = fakeHosting(original);
  const observed = await port.observe();
  const baselineFiles = await port.readTree(observed);
  const candidate = planLiveHosting({ observed, baselineFiles, mode: 'code-only',
    candidateFiles: { ...baselineFiles, 'index.html': Buffer.from('new Web') } });
  const prepared = await prepareLiveHosting(port, candidate, candidate.approvedSha);
  const attempts = new Set();
  const markAttempt = sha => !attempts.has(sha) && Boolean(attempts.add(sha));
  const activate = (expiresAt, wasAttempted) => {
    const approval = { planSha: candidate.approvedSha, versionId: prepared.versionId, exclusivityEvidenceSha: 'a'.repeat(64), expiresAt };
    return activateLiveHosting(port, candidate, prepared, approval, digest(approval), { markAttempt, wasAttempted });
  };
  behavior.lose = true;
  await assert.rejects(activate('2099-01-01T00:00:00.000Z'), /lost acknowledgement/u);
  behavior.lose = false;
  const [firstSha] = attempts;
  await assert.rejects(activate('2099-01-02T00:00:00.000Z', () => false), /changed concurrently/u);
  const resumed = await activate('2099-01-03T00:00:00.000Z', sha => attempts.has(sha));
  assert.equal(resumed.status, 'bytes-verified');
  // The proof names the approval that activated, so every later replay seals the same evidence.
  assert.equal(resumed.activationSha, firstSha);
  assert.equal(behavior.posts, 1);
  await assert.rejects(activate('2020-01-01T00:00:00.000Z', () => true), /approval/u);
});

test('Broken reads are asked again, mutations are not, and an outage is not a difference', async () => {
  let calls = 0;
  let fail = () => null;
  const channel = { name: 'sites/demo-hosting/channels/live', url: 'https://demo-hosting.web.app',
    release: { name: 'sites/demo-hosting/releases/r1', version: { name: 'sites/demo-hosting/versions/v1' } } };
  const port = createHostingTransport({ target, bearer: async () => 'token', request: async () => {
    calls++;
    const failure = fail(calls);
    if (failure instanceof Error) throw failure;
    return new globalThis.Response(JSON.stringify(failure ? {} : channel), { status: failure ?? 200 });
  } });
  const head = { ...target, versionId: 'v1', releaseName: channel.release.name, origin: channel.url };
  fail = (n) => [new Error('ECONNRESET'), 503][n - 1];
  await port.assertHead(head);
  assert.equal(calls, 3);
  calls = 0;
  fail = () => 503;
  await assert.rejects(port.assertHead(head), { code: 'unconfirmed' });
  assert.equal(calls, 3);
  calls = 0;
  fail = () => 403;
  await assert.rejects(port.assertHead(head), { code: 'reconciliation-required' });
  assert.equal(calls, 1);
  calls = 0;
  fail = () => new Error('ECONNRESET');
  await assert.rejects(port.uploadVersion({}, { 'index.html': Buffer.from('x') }), /ECONNRESET/u);
  assert.equal(calls, 1);
});

test('Unreleased FINALIZED versions use the sealed count and still verify all pages and hashes', async () => {
  const { port, behavior } = fakeHosting();
  const observed = await port.observe();
  const baselineFiles = await port.readTree(observed);
  const siteBuild = Object.fromEntries([...Array(8).keys()].map(n => ['assets/' + n + '.js', Buffer.from(String(n))]));
  siteBuild['index.html'] = Buffer.from('updated site');
  const candidateFiles = carryHostingContent(baselineFiles, siteBuild, { mode: 'code-only' });
  const candidate = planLiveHosting({ observed, baselineFiles, candidateFiles, mode: 'code-only' });
  behavior.omitPreparedFileCount = true;
  const prepared = await prepareLiveHosting(port, candidate, candidate.approvedSha);
  await assert.rejects(port.inventory(prepared.versionId), /count is unavailable/u);
  assert.deepEqual((await verifyPreparedLiveHosting(port, candidate, prepared)).inventory,
    candidate.plan.files.map(({ path }) => ({ path, hash: hashed(candidate.files[path]) })));

  behavior.incomplete = true;
  await assert.rejects(verifyPreparedLiveHosting(port, candidate, prepared), /inventory is incomplete/u);
  await assert.rejects(prepareLiveHosting(port, candidate, candidate.approvedSha), /inventory is incomplete/u);
  behavior.incomplete = false;
  behavior.wrongFileHash = true;
  await assert.rejects(verifyPreparedLiveHosting(port, candidate, prepared), /approved bytes/u);
  behavior.wrongFileHash = false;
  behavior.omitPreparedFileCount = false;
  await verifyPreparedLiveHosting(port, candidate, prepared);
  behavior.fileCountOffset = 1;
  await assert.rejects(verifyPreparedLiveHosting(port, candidate, prepared), /count differs/u);
  assert.equal(behavior.posts, 0);
});

function releaseCandidate(seq, parent, restoresReleaseSeq) {
  const fixture = fixtureInput(seq, parent, restoresReleaseSeq);
  const bundle = builder.buildArtifacts(fixture);
  const publication = {
    release: fixture.release,
    artifacts: {
      partitionProfile: 'A',
      manifest: { ...bundle.descriptors.manifest, path: prefix + bundle.descriptors.manifest.path },
      pointer: { ...bundle.descriptors.pointer, path: prefix + bundle.descriptors.pointer.path },
      alias: { ...bundle.descriptors.alias, path: prefix + bundle.descriptors.alias.path },
      objects: bundle.descriptors.objects.map(entry => ({ ...entry, path: prefix + entry.path })),
    },
  };
  return { publication, files: Object.fromEntries([
    [prefix + 'current.json', bundle.pointer], [prefix + LEGACY_HOSTING_ALIAS, bundle.alias],
    [publication.artifacts.manifest.path, bundle.manifest],
    ...Object.entries(bundle.objects).map(([path, text]) => [prefix + path, text]),
  ].map(([path, text]) => [path, Buffer.from(text)])) };
}

test('Hosting HTTP contract preserves both aliases through bootstrap, successor, site rollback and compensation', async () => {
  const { port, behavior } = fakeHosting();
  const attempts = new Set();
  const markAttempt = (sha) => {
    if (attempts.has(sha)) return false;
    attempts.add(sha);
    return true;
  };
  const make = async (mode, build, seq, parent, restore, newAlias) => {
    const observed = await port.observe();
    const baselineFiles = await port.readTree(observed);
    const source = seq && releaseCandidate(seq, parent, restore);
    const approvedLegacySha = newAlias && sha256(newAlias);
    const candidateFiles = source ? source.files : carryHostingContent(baselineFiles, build, {
      mode, approvedLegacySha, legacyCatalog: newAlias,
    });
    const candidate = planLiveHosting({ observed, baselineFiles, candidateFiles, mode,
      approvedLegacySha, ...(source && { publisherPlan: source.publication, publisherSha: digest(source.publication) }),
    });
    const prepared = await prepareLiveHosting(port, candidate, candidate.approvedSha);
    const approval = { planSha: candidate.approvedSha, versionId: prepared.versionId,
      exclusivityEvidenceSha: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' };
    const activate = () => activateLiveHosting(port, candidate, prepared, approval, digest(approval), { markAttempt });
    return { candidate, activate, parent: source && { releaseSeq: seq, sha256: source.publication.artifacts.manifest.sha256 } };
  };
  await (await make('code-only', { 'index.html': Buffer.from('fresh build') })).activate();
  const first = await make('bootstrap', null, 1, null);
  const cacheControl = (candidate, path) => candidate.config.headers
    .filter(rule => rule.glob || new RegExp(rule.regex, 'u').test('/' + path))
    .at(-1).headers['Cache-Control'];
  const object = Object.keys(first.candidate.files).find(path => path.startsWith(prefix + 'objects/'));
  const unknown = prefix + 'objects/' + '0'.repeat(64) + '.json';
  assert.equal(first.candidate.config.cleanUrls, true);
  assert.equal(cacheControl(first.candidate, unknown), 'no-store');
  assert.equal(cacheControl(first.candidate, prefix + 'current.json'), 'no-cache, max-age=0, must-revalidate');
  assert.equal(cacheControl(first.candidate, object), 'public, max-age=31536000, immutable');
  const observedBefore = await port.observe();
  const baselineBefore = await port.readTree(observedBefore);
  assert.throws(() => planLiveHosting({ observed: observedBefore, baselineFiles: { 'index.html': baselineBefore['index.html'] },
    candidateFiles: first.candidate.files, mode: 'bootstrap' }), /inventory/u);
  behavior.lose = true;
  await assert.rejects(first.activate(), /lost acknowledgement/u);
  const posts = behavior.posts;
  behavior.lose = false;
  assert.equal((await first.activate()).status, 'bytes-verified');
  assert.equal(behavior.posts, posts);
  await assert.rejects(make('bootstrap', null, 1, null), /older|parent|sequence|baseline|head/iu);
  const second = await make('content', null, 2, first.parent);
  assert.equal(cacheControl(second.candidate, object), 'public, max-age=31536000, immutable');
  await second.activate();
  const current = await port.observe();
  const exact = await port.readTree(current);
  for (const alias of [LEGACY_HOSTING_ALIAS, prefix + LEGACY_HOSTING_ALIAS]) {
    assert.throws(() => planLiveHosting({ observed: current, baselineFiles: exact,
      candidateFiles: { ...exact, [alias]: Buffer.from('new bytes') }, mode: 'code-only' }), /guard/u);
  }
  const stale = await make('code-only', { 'index.html': Buffer.from('stale') });
  await (await make('code-only', { 'index.html': Buffer.from('new app') })).activate();
  await assert.rejects(stale.activate(), /concurrent/u);
  await (await make('app-rollback', { 'index.html': original['index.html'] })).activate();
  const newerCatalog = Buffer.concat([legacyAlias, Buffer.from('\n')]);
  await (await make('legacy-refresh', {}, undefined, undefined, undefined, newerCatalog)).activate();
  const compensated = await make('content', null, 3, second.parent, 1);
  await compensated.activate();
  const files = await port.readTree(await port.observe());
  assert.deepEqual(files[LEGACY_HOSTING_ALIAS], newerCatalog);
  assert.deepEqual(files['index.html'], original['index.html']);
  assert.ok(files[first.candidate.publication.manifest.candidate.find(entry => entry.path.includes('/releases/')).path]);
  assert.equal(JSON.parse(files[prefix + 'current.json']).releaseSeq, 3);
  behavior.incomplete = true;
  await assert.rejects(port.observe(), /incomplete/u);
  behavior.incomplete = false;
  behavior.wrongTarget = true;
  await assert.rejects(port.observe(), /identity/u);
});

test('a release without catalog edits moves the root alias with the V1 bytes only while the catalog is the same', async () => {
  const { port } = fakeHosting();
  const observed = await port.observe();
  const baselineFiles = await port.readTree(observed);
  const first = releaseCandidate(1, null);
  const bootstrap = planLiveHosting({ observed, baselineFiles, candidateFiles: first.files, mode: 'bootstrap',
    publisherPlan: first.publication, publisherSha: digest(first.publication) });
  const prepared = await prepareLiveHosting(port, bootstrap, bootstrap.approvedSha);
  const approval = { planSha: bootstrap.approvedSha, versionId: prepared.versionId,
    exclusivityEvidenceSha: 'a'.repeat(64), expiresAt: '2099-01-01T00:00:00.000Z' };
  await activateLiveHosting(port, bootstrap, prepared, approval, digest(approval), { markAttempt: () => true });
  const current = await port.observe();
  const files = await port.readTree(current);
  const second = releaseCandidate(2, { releaseSeq: 1, sha256: first.publication.artifacts.manifest.sha256 });
  const v1Alias = Buffer.from(second.files[prefix + LEGACY_HOSTING_ALIAS]);
  const root = JSON.parse(v1Alias.toString('utf8'));
  // The DEV state after a readings-only release: the same catalog, an older date.
  const dated = Buffer.from(canonicalApi.canonical({ ...root, publishedAt: '2026-01-01T00:00:00.000Z' }) + '\n');
  assert.ok(!dated.equals(v1Alias));
  let followCatalog = true;
  const plan = site => planContentSite({ observed: current, baselineFiles: files, site,
    release: { plan: second.publication, approvedSha: digest(second.publication) }, candidateFiles: second.files, followCatalog }).files;
  assert.deepEqual(plan({ ...files, [LEGACY_HOSTING_ALIAS]: dated })[LEGACY_HOSTING_ALIAS], v1Alias);
  const edited = { ...root, publishedAt: '2026-01-01T00:00:00.000Z',
    prayers: root.prayers.map((prayer, index) => (index ? prayer : { ...prayer, title: prayer.title + ' 2' })) };
  const other = Buffer.from(canonicalApi.canonical(edited) + '\n');
  assert.deepEqual(plan({ ...files, [LEGACY_HOSTING_ALIAS]: other })[LEGACY_HOSTING_ALIAS], other);
  assert.throws(() => plan({ ...files, [LEGACY_HOSTING_ALIAS]: Buffer.from('not json') }));
  // Production keeps its own separately approved root alias.
  followCatalog = false;
  assert.deepEqual(plan({ ...files, [LEGACY_HOSTING_ALIAS]: dated })[LEGACY_HOSTING_ALIAS], dated);
});

test('archived releases share decoded collections, but every byte of each release is still checked', () => {
  const release = (seq, parent) => {
    const input = fixtureInput();
    const bundle = builder.buildArtifacts({ ...input, release: { ...input.release, releaseSeq: seq, parent } });
    const { manifest } = JSON.parse(bundle.pointer);
    return { ref: { releaseSeq: seq, sha256: manifest.sha256 }, files: {
      [`${prefix}releases/${seq}-${manifest.sha256}.json`]: Buffer.from(bundle.manifest),
      ...Object.fromEntries(Object.entries(bundle.objects).map(([path, text]) => [prefix + path, Buffer.from(text)])) } };
  };
  const first = release(1, null);
  const second = release(2, first.ref);
  const files = { ...first.files, ...second.files };
  const checked = new Map();
  const collections = Object.keys(JSON.parse(files[Object.keys(files).find(path => path.includes('releases/1-'))]).collections);
  verifyArchive(files, hostingDescriptors(files), 'A', checked);
  assert.equal(checked.size, collections.length, 'equal collections are decoded once');

  const entries = hostingDescriptors(files);
  for (const path of Object.keys(files).filter(name => name.includes('objects/'))) {
    const broken = Buffer.from(files[path]);
    broken[broken.length - 2] ^= 1;
    assert.throws(() => verifyArchive({ ...files, [path]: broken }, entries, 'A', checked), /SHA-256 mismatch/u);
    assert.throws(() => verifyArchive({ ...files, [path]: undefined }, entries, 'A', checked), /byte length mismatch/u);
  }
});
