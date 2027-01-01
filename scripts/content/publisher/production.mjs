import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { canonical, digest, isSha, parseCanonical, PublisherError, requireCondition as check, same, sha256 } from './canonical.mjs';
import { buildTree } from './hosting-workflow.mjs';
import { activateLiveHosting, carryHostingContent, createHostingTransport, HostingError, planContentSite, planLiveHosting, prepareLiveHosting,
  verifyPreparedLiveHosting } from './hosting-live.mjs';
import { hostingDescriptors, verifyArchive, verifyRelease } from './hosting-version.mjs';
import { createHostingLease } from './hosting-lease.mjs';
import { createLivePublication, federatedFirestore, hostingCdn, liveProfile, LIVE_LIMITS, planLiveRelease, PRODUCTION_STATE,
  readLiveSource, rebuildLiveRelease } from './firestore-live.mjs';
import { v1Implementation } from './identity.mjs';
import { openLocalStore } from './local-store.mjs';
import { checkHostingAccess, credentials, inspectAuthority, principal } from './production-authority.mjs';
import { V1_HOSTING_PREFIX } from '../release-builder/format.mjs';

const env = process.env;
const target = { projectId: 'ibreviaryby', databaseId: '(default)' };
const writer = principal('publisher');
const pointer = V1_HOSTING_PREFIX + 'current.json';
const init = ['__/firebase/init.js', '__/firebase/init.json'];
const summary = text => appendFileSync(env.GITHUB_STEP_SUMMARY, text + '\n');

// Only local labels, numeric HTTP status and known codes may reach the Actions log.
export function productionTrace() {
  let stage = 'preflight', operation = 'validate', status;
  return {
    stage(name) { stage = name; operation = 'validate'; status = undefined; },
    request(name, httpStatus) { operation = name; status = httpStatus; },
    failure(error) {
      const http = Number.isInteger(status) && status >= 100 && status <= 599 ? status : null;
      let code = 'UNEXPECTED_ERROR';
      if (error instanceof HostingError && error.reason) code = error.reason;
      else if (http && (http < 200 || http >= 300)) code = 'HTTP_' + http;
      else if (error instanceof PublisherError && ['reconciliation-required', 'validation', 'budget', 'conflict'].includes(error.code)) {
        code = error.code;
      } else if (error instanceof SyntaxError) code = 'INVALID_JSON';
      else if (error?.name === 'TimeoutError') code = 'TIMEOUT';
      else if (!http && operation !== 'validate') code = 'REQUEST_FAILED';
      return 'stage=' + stage + ' operation=' + operation + ' http=' + (http ?? 'none') + ' code=' + code;
    },
  };
}

/** Public workflow input: a bounded Office patch, or only the ID of a publication prepared in the admin. */
export function contentTask(input) {
  if (!input) return null;
  const task = JSON.parse(input);
  const keys = Object.keys(task ?? {}).sort().join();
  check((keys === 'edits,schemaVersion' && task.edits?.length > 0 && task.edits.length <= LIVE_LIMITS.operations)
    || (keys === 'release,schemaVersion' && task.schemaVersion === 1 && /^[A-Za-z0-9_-]{8,64}$/u.test(task.release)), 'Content requires a bounded task');
  return task;
}

export function sitePlan(observed, baselineFiles, web, rollback, release) {
  check(init.every(path => baselineFiles[path]?.length) &&
    JSON.parse(baselineFiles[init[1]]).projectId === target.projectId, 'Invalid Firebase initialization');
  verifyRelease(baselineFiles, undefined, 'A');
  verifyArchive(baselineFiles, hostingDescriptors(baselineFiles), 'A');
  const mode = rollback ? 'app-rollback' : 'code-only';
  const site = web ? carryHostingContent(baselineFiles, web, { mode }) : baselineFiles;
  if (!release) {
    check(web, 'No Hosting change');
    return planLiveHosting({ observed, baselineFiles, candidateFiles: site, mode });
  }
  return planContentSite({ observed, baselineFiles, site, release, legacyAlias: release.candidate.legacyAlias,
    candidateFiles: Object.fromEntries(Object.entries(release.candidate.cdn.files).map(([path, text]) => [path, Buffer.from(text)])) });
}

export function validateSeal(seal, sha, context, now = Date.now()) {
  check(isSha(sha) && digest(seal) === sha && same(seal.context, context)
    && now >= seal.created && now - seal.created < 6 * 3600000, 'Expired or wrong release plan');
}

async function archive(auth, trace, name, bytes) {
  const bucket = env.PROD_BUCKET;
  check(/^[a-z0-9-]{3,63}$/u.test(bucket), 'Invalid release bucket');
  const object = 'v2/' + env.GITHUB_RUN_ID + '/' + name;
  const url = bytes ? 'https://storage.googleapis.com/upload/storage/v1/b/' + bucket
    + '/o?uploadType=media&ifGenerationMatch=0&name=' + encodeURIComponent(object)
    : 'https://storage.googleapis.com/storage/v1/b/' + bucket + '/o/' + encodeURIComponent(object) + '?alt=media';
  let response;
  try {
    response = await fetch(url, { method: bytes ? 'POST' : 'GET', body: bytes,
      headers: { Authorization: 'Bearer ' + await auth.getAccessToken(), 'Content-Type': 'application/octet-stream' },
      redirect: 'error', signal: globalThis.AbortSignal.timeout(120000) });
    check(response.ok, 'Immutable private release archive unavailable');
    if (!bytes) return parseCanonical(Buffer.from(await response.arrayBuffer()));
  } catch (error) {
    // A successful journal write in finally must preserve the original failure.
    trace.request(bytes ? 'objects.create' : 'objects.get', response?.status);
    throw error;
  }
}

async function smoke(files, trace) {
  trace.stage('smoke');
  for (const path of ['index.html', ...init, pointer, V1_HOSTING_PREFIX + 'public-prayers-v1.json']) {
    trace.request('cdn.read');
    const response = await fetch('https://malitounik.by/' + path, { redirect: 'error', cache: 'no-store',
      signal: globalThis.AbortSignal.timeout(20000) });
    trace.request('cdn.read', response.status);
    check(response.status === 200 && sha256(Buffer.from(await response.arrayBuffer())) === sha256(files[path]),
      'Public CDN smoke mismatch');
  }
}

async function main(phase, trace, lease) {
  const publish = phase === 'publish';
  check((publish || phase === 'plan') && env.GITHUB_REPOSITORY === 'senddownrain/mybrev'
    && env.GITHUB_REF === 'refs/heads/main' && env.GITHUB_EVENT_NAME === 'workflow_dispatch'
    && ['8506065', '65718268'].includes(env.GITHUB_ACTOR_ID) && env.GITHUB_TRIGGERING_ACTOR === env.GITHUB_ACTOR
    && env.GITHUB_RUN_ATTEMPT === '1' && /^\d+$/u.test(env.GITHUB_RUN_ID), 'Wrong release event');
  const role = publish ? 'publisher' : 'reader';
  const auth = credentials(role);
  const transport = createHostingTransport({ target: { siteId: target.projectId, channel: 'live' }, trace,
    bearer: () => auth.getAccessToken() });
  const task = contentTask(env.CONTENT_PATCH);
  check(!task || env.CONTENT_ENABLED === 'true', 'Content requires a configured read budget');
  const context = { sha: env.GITHUB_SHA, run: env.GITHUB_RUN_ID, web: env.WEB, rollback: env.ROLLBACK,
    task: digest(task), app: env.APP_SHA, version: env.VERSION, number: env.NUMBER };
  const privateFile = 'plan.json';
  if (!task) await checkHostingAccess(auth, role);
  const seal = publish ? await archive(auth, trace, privateFile) : null;
  if (publish) validateSeal(seal, env.PLAN_SHA, context);
  const authority = () => {
    trace.stage('I1');
    return inspectAuthority(auth, Boolean(task));
  };
  const i1 = await authority();
  if (publish) check(seal.i1 === i1, 'IAM changed during review');
  trace.stage('baseline');
  const observed = await transport.observe();
  if (seal) check(same(observed.head, seal.plan.baseline), 'Hosting changed during approval');
  const baselineFiles = await transport.readTree(observed);
  trace.stage('plan');
  const web = env.WEB === 'true' ? buildTree('dist') : null;
  let db, store, release, implementation;
  try {
    if (task) {
      db = federatedFirestore(target, principal(role), env.GOOGLE_APPLICATION_CREDENTIALS);
      implementation = v1Implementation(process.cwd(), { emulator: true, discovery: true });
      // Bind the mutation to the publisher. The snapshot is read with separate read-only IAM.
      const source = seal?.content?.plan.firestore ?? { ...await readLiveSource(db, undefined, undefined,
        task.release ? { release: task.release } : undefined), principal: writer };
      const baseline = { head: observed.head, sha: digest({ observed, files: hostingDescriptors(baselineFiles) }) };
      const profile = liveProfile(source, hostingCdn(observed, baselineFiles, source), task.edits ?? [], baseline);
      store = openLocalStore(join(env.RUNNER_TEMP, 'publisher.sqlite'), 'live-' + context.run, { create: true, profile });
      release = seal ? { ...seal.content, candidate: rebuildLiveRelease(store, seal.content.plan,
        seal.content.approvedSha, implementation) } : planLiveRelease(store,
        task.release ? { schemaVersion: 1, edits: source.batch.changes } : task, implementation);
      check(release.plan?.release.parent && !release.noChange, 'Only V1 successor patches are supported');
    }
    const candidate = sitePlan(observed, baselineFiles, web, env.ROLLBACK, release);
    const { plan, approvedSha } = candidate;
    if (!publish) {
      const content = release ? { plan: release.plan, approvedSha: release.approvedSha } : null;
      const record = { context, plan, content, i1, created: Date.now() };
      await archive(auth, trace, privateFile, Buffer.from(canonical(record)));
      summary('I1 passed · private plan SHA-256 `' + digest(record) + '` · valid for 6 hours');
      summary('Hosting ' + plan.mode + ' · baseline ' + observed.head.versionId + ' · ' + plan.files.length
        + ' files · SHA-256 `' + approvedSha + '`');
      if (content) summary('SAFE CONTENT PATCH · SEQ ' + content.plan.release.releaseSeq + ' · '
        + (content.plan.budget.prayerEdits ?? content.plan.operations.length) + ' edits · SHA-256 `' + content.approvedSha + '`');
      appendFileSync(env.GITHUB_OUTPUT, 'sha=' + digest(record) + '\n');
      return;
    }
    check(approvedSha === digest(seal.plan), 'Reconstructed plan differs');
    check(i1 === await authority(), 'IAM changed before preparation');
    trace.stage('prepare');
    const prepared = await prepareLiveHosting(transport, candidate, approvedSha);
    const expiresAt = new Date(Date.now() + 30 * 60000).toISOString();
    const approval = { planSha: approvedSha, versionId: prepared.versionId, expiresAt,
      exclusivityEvidenceSha: digest({ i1, context, seal: env.PLAN_SHA }) };
    const activate = async allow => activateLiveHosting(transport, candidate, prepared, approval, digest(approval), {
      observeOnly: !allow,
      markAttempt: async sha => {
        check(i1 === await authority(), 'IAM changed before activation');
        lease.evidence();
        trace.stage('attempt');
        await archive(auth, trace, 'attempt.json', Buffer.from(canonical({ sha, approval })));
        return true;
      },
    });
    const checkPreparedHosting = async () => {
      check(i1 === await authority(), 'IAM changed before reserve');
      trace.stage('verify');
      await verifyPreparedLiveHosting(transport, candidate, prepared);
      await transport.assertHead(plan.baseline);
    };
    if (task) {
      const live = createLivePublication(db, store, release.plan, release.approvedSha,
        { implementation, checkPreparedHosting, verifyHosting: activate });
      const grant = phase => ({ phase, target, principal: writer, planSha: release.approvedSha,
        implementation, limits: LIVE_LIMITS, expiresAt });
      const reserveApproval = grant('reserve'), applyApproval = grant('apply');
      const reserveSha = digest(reserveApproval);
      await archive(auth, trace, 'reservation.json', Buffer.from(canonical({ approval, reserveApproval, applyApproval, prepared })));
      trace.stage('reserve');
      await live.reserve(reserveApproval, reserveSha);
      trace.stage('apply');
      await live.apply({ reserveApproval, reserveSha, applyApproval, applySha: digest(applyApproval) });
    } else await activate(true);
    summary('Hosting activated and read back · ' + prepared.versionId);
    await smoke(candidate.files, trace);
    summary('malitounik.by · Web, Firebase init and V1 smoke passed');
  } finally {
    store?.close();
    await db?.terminate();
    if (store && publish) {
      await archive(auth, trace, 'publisher.sqlite', readFileSync(join(env.RUNNER_TEMP, 'publisher.sqlite')));
    }
  }
}

export async function runProduction(phase) {
  const trace = productionTrace();
  let lease, renewal;
  try {
    if (phase === 'publish') {
      const auth = credentials('publisher');
      lease = createHostingLease({ bucket: PRODUCTION_STATE, owner: 'web-' + env.GITHUB_RUN_ID,
        bearer: () => auth.getAccessToken(), ttl: 25 * 60_000 });
      await lease.acquire({ wait: 5 * 60_000 });
      renewal = setInterval(() => lease.renew().catch(() => {}), 120_000);
    }
    await main(phase, trace, lease);
  }
  catch (error) {
    console.error('Production ' + (phase === 'publish' ? 'publish' : 'plan') + ' stopped · ' + trace.failure(error));
    process.exitCode = 1;
  } finally {
    clearInterval(renewal);
    await lease?.release().catch(() => console.warn('Hosting lease will expire automatically'));
  }
}

if (process.argv[1] === import.meta.filename) await runProduction(process.argv[2]);
