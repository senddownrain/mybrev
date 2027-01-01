// Releases to malitounik-dev what editors confirmed with «Апублікаваць». It drives the trusted Publisher
// phase by phase as dev-publisher and never writes content itself. On the operator's computer it uses their
// impersonation. In the cloud (PUBLISHER_CLOUD) it is a Cloud Run job that «Апублікаваць» starts, or a manual
// GitHub run: private state in a bucket, a lock shared with site deploys, and the whole queue in one run.
//   node scripts/dev/editorial-worker.mjs [--watch]
import { execFile } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { canonical, digest, PublisherError } from '../content/publisher/canonical.mjs';
import { createCloudState } from '../content/publisher/cloud-state.mjs';
import { checkPrivateDirectory } from '../content/publisher/corpus-private.mjs';
import { createPlanJob } from '../content/publisher/bible-plans-job.mjs';
import { createNovenaJob } from '../content/publisher/novenas-job.mjs';
import { allowRestart, noteStep, runNextJob } from '../content/publisher/editorial-worker.mjs';
import { devCloudClient, devFirestore, devImpersonation, LIVE_LIMITS, productionRuntime,
  productionFirestore, PRODUCTION_WORKER } from '../content/publisher/firestore-live.mjs';
import { createHostingLease } from '../content/publisher/hosting-lease.mjs';
import { createHostingTransport } from '../content/publisher/hosting-live.mjs';
import { v1Implementation } from '../content/publisher/identity.mjs';
import { createReleaseJob, releaseFilePrefix } from '../content/publisher/release-job.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
// Production has no local mode. Its job must attest the dedicated identity before any access.
const production = process.argv[2] === '--production';
const target = { projectId: production ? 'ibreviaryby' : 'malitounik-dev', databaseId: '(default)' };
const site = { siteId: target.projectId, channel: 'live' };
const principal = production ? PRODUCTION_WORKER : 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';
if (production) await productionRuntime(target, principal, 'datastore');
const runtime = production ? productionRuntime : devCloudClient;
const cloud = process.env.PUBLISHER_CLOUD !== undefined;
const dir = checkPrivateDirectory(cloud ? join(process.env.RUNNER_TEMP, 'publisher') : join(homedir(), '.malitounik-dev/publisher'));
let storage;
const bearer = async () => (await (storage ??= await runtime(target, principal, 'devstorage.read_write')).getAccessToken()).token;
const bucket = process.env.PUBLISHER_STATE_BUCKET;
const state = cloud ? createCloudState({ bucket, directory: dir, bearer }) : null;
const runId = process.env.CLOUD_RUN_EXECUTION ? `${process.env.CLOUD_RUN_EXECUTION}-${process.env.CLOUD_RUN_TASK_ATTEMPT}` : process.env.GITHUB_RUN_ID;
const lease = cloud ? createHostingLease({ bucket, bearer, owner: 'publisher-' + runId }) : null;
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

function savePrivate(name, value) {
  const file = join(dir, name);
  writeFileSync(file + '.tmp', canonical(value), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
const loadPrivate = (name) => existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : null;

/** A deploy of DEV Hosting and a release must not overlap. */
async function idleDeploys() {
  if (lease) return lease.evidence();
  const { stdout } = await run('gh', ['run', 'list', '--workflow', 'dev-infra.yml', '--limit', '5', '--json', 'status,databaseId'], { cwd: root });
  const runs = JSON.parse(stdout);
  if (runs.some(({ status }) => status !== 'completed')) throw new Error('A DEV deploy is running');
  return digest(runs);
}

async function openTransport() {
  const auth = await (production ? productionRuntime : devImpersonation)(target, principal, 'firebase.hosting');
  return createHostingTransport({ target: site, bearer: async () => (await auth.getAccessToken()).token });
}
const observeHosting = async () => (await (await openTransport()).observe()).head;

async function callPhase(name, phase, request) {
  lease?.evidence();
  const file = `${name}-${phase}`;
  savePrivate(file + '.request.json', request);
  await state?.flush();
  log(name, phase);
  const began = performance.now();
  const spent = () => Math.round((performance.now() - began) / 1000) + ' s';
  if (request.editorialRelease) await noteStep(db, request.editorialRelease, phase);
  try {
    const { stdout } = await run(process.execPath, [join(root, 'scripts/content/publisher/live-cli.mjs'), phase, dir, file, digest(request)],
      { cwd: root, maxBuffer: 64 * 1024 ** 2 });
    await state?.flush();
    log(name, phase, 'done in', spent());
    return JSON.parse(stdout);
  } catch (error) {
    // The CLI prints only a code, never content.
    const lines = String(error.stderr ?? '').trim().split('\n');
    const code = lines.at(-1);
    const detail = lines.findLast((line) => /^detail [\w .,:-]{1,200}$/u.test(line));
    log(name, phase, 'stopped after', spent(), detail ?? 'no detail', error.signal ?? '');
    const at = / at ([A-Za-z]+\.\w+)/u.exec(detail ?? '')?.[1];
    throw Object.assign(new PublisherError(/^[a-z-]{1,40}$/u.test(code) ? code : 'unconfirmed', `Publisher phase ${phase} stopped`), at && { at });
  }
}

const releaseJob = createReleaseJob({
  target, principal, site, limits: LIVE_LIMITS, implementation: v1Implementation(root, { emulator: true, discovery: true }),
  load: loadPrivate, save: savePrivate, callPhase, observeHosting, idleDeploys,
  undo: process.env.PUBLISHER_UNDO,
});

async function publish(releaseId, kind) {
  if (kind !== 'content') {
    const onStep = (step) => { log(releaseId, step); return noteStep(db, releaseId, step); };
    const job = kind === 'novenas' ? createNovenaJob({ db, onStep }) : createPlanJob({ db, openTransport, exclusive: idleDeploys, onStep });
    const result = await job(releaseId);
    // Codes only: a message of the plan check names the plan and the day, never a text.
    if (result.error) log(releaseId, result.error.code ?? result.error.name, result.error instanceof PublisherError ? result.error.message : '');
    return result;
  }
  await state?.restore(releaseFilePrefix(releaseId));
  const result = await releaseJob(releaseId);
  await state?.flush();
  return result;
}

/** Everything in the queue. Starting again in a new container is cheaper than waiting here for long. */
async function drain(db) {
  await lease.acquire({ wait: 40 * 60_000 });
  const renewal = setInterval(() => lease.renew().catch((error) => log('lock', error.code ?? 'unconfirmed')), 2 * 60_000);
  try {
    for (let failures = 0; failures < 4;) {
      let result;
      try { result = await runNextJob(db, publish); } catch (error) { result = { status: 'retry', problem: error.code ?? 'unexpected' }; }
      log(JSON.stringify(result ?? { status: 'idle' }));
      if (!result) return true;
      failures = result.status === 'retry' ? failures + 1 : 0;
      if (failures && failures < 4) await delay(60_000 * 2 ** (failures - 1));
    }
    await allowRestart(db).catch(() => {});
    return false;
  } finally {
    clearInterval(renewal);
    await lease.release().catch((error) => log('lock', error.code ?? 'unconfirmed'));
  }
}

/** On the operator's computer: one job, or every new one with --watch. */
async function local(db) {
  const watch = process.argv.includes('--watch');
  let result;
  let failures = 0;
  do {
    // Every attempt may read the whole catalog, so repeated failures wait longer: up to half an hour.
    if (result && result.status !== 'published') await delay(Math.min(60_000 * 2 ** failures, 30 * 60_000));
    try { result = await runNextJob(db, publish); } catch (error) { result = { status: 'retry', problem: error.code ?? error.message }; }
    if (result) log(JSON.stringify(result));
    result ??= { status: 'idle' };
    failures = result.status === 'retry' ? failures + 1 : 0;
  } while (watch);
  return result.status !== 'retry';
}

const db = await (production ? productionFirestore : devFirestore)(target, principal);
try {
  if (!await (cloud ? drain : local)(db)) process.exitCode = 1;
} finally { await db.terminate(); }
