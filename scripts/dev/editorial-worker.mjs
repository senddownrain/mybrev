// Releases to malitounik-dev what editors confirmed with «Апублікаваць». It drives the trusted Publisher
// phase by phase as dev-publisher and never writes content itself. On the operator's computer it uses their
// impersonation; in GitHub Actions (PUBLISHER_CLOUD) a federated token and private state in a bucket.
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
import { runNextJob } from '../content/publisher/editorial-worker.mjs';
import { devFederation, devFirestore, devImpersonation, LIVE_LIMITS } from '../content/publisher/firestore-live.mjs';
import { createHostingTransport } from '../content/publisher/hosting-live.mjs';
import { v1Implementation } from '../content/publisher/identity.mjs';
import { createReleaseJob, releaseFilePrefix } from '../content/publisher/release-job.mjs';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const target = { projectId: 'malitounik-dev', databaseId: '(default)' };
const site = { siteId: 'malitounik-dev', channel: 'live' };
const principal = 'dev-publisher@malitounik-dev.iam.gserviceaccount.com';
const cloud = process.env.PUBLISHER_CLOUD !== undefined;
const dir = checkPrivateDirectory(cloud ? join(process.env.RUNNER_TEMP, 'publisher') : join(homedir(), '.malitounik-dev/publisher'));
let storage;
const state = cloud ? createCloudState({ bucket: process.env.PUBLISHER_STATE_BUCKET, directory: dir,
  bearer: async () => (await (storage ??= await devFederation(target, principal, 'devstorage.read_write')).getAccessToken()).token }) : null;
const log = (...parts) => console.log(new Date().toISOString(), ...parts);

function savePrivate(name, value) {
  const file = join(dir, name);
  writeFileSync(file + '.tmp', canonical(value), { mode: 0o600 });
  renameSync(file + '.tmp', file);
}
const loadPrivate = (name) => existsSync(join(dir, name)) ? JSON.parse(readFileSync(join(dir, name), 'utf8')) : null;

/** A deploy of DEV Hosting and a release must not overlap. */
async function idleDeploys() {
  const { stdout } = await run('gh', ['run', 'list', '--workflow', 'dev-infra.yml', '--limit', '5', '--json', 'status,databaseId'], { cwd: root });
  const runs = JSON.parse(stdout);
  // In the cloud both workflows share one concurrency group: a deploy that has not started waits for this run.
  const active = cloud ? ({ status }) => status === 'in_progress' : ({ status }) => status !== 'completed';
  if (runs.some(active)) throw new Error('A DEV deploy is running');
  return digest(runs);
}

async function observeHosting() {
  const auth = await devImpersonation(target, principal, 'firebase.hosting');
  return (await createHostingTransport({ target: site, bearer: async () => (await auth.getAccessToken()).token }).observe()).head;
}

async function callPhase(name, phase, request) {
  const file = `${name}-${phase}`;
  savePrivate(file + '.request.json', request);
  await state?.flush();
  log(name, phase);
  try {
    const { stdout } = await run(process.execPath, [join(root, 'scripts/content/publisher/live-cli.mjs'), phase, dir, file, digest(request)],
      { cwd: root, maxBuffer: 64 * 1024 ** 2 });
    await state?.flush();
    return JSON.parse(stdout);
  } catch (error) {
    // The CLI prints only a code, never content.
    const code = String(error.stderr ?? '').trim().split('\n').at(-1);
    throw new PublisherError(/^[a-z-]{1,40}$/u.test(code) ? code : 'unconfirmed', `Publisher phase ${phase} stopped`);
  }
}

const releaseJob = createReleaseJob({
  target, principal, site, limits: LIVE_LIMITS, implementation: v1Implementation(root, { emulator: true, discovery: true }),
  load: loadPrivate, save: savePrivate, callPhase, observeHosting, idleDeploys,
});

async function publish(releaseId) {
  await state?.restore(releaseFilePrefix(releaseId));
  const result = await releaseJob(releaseId);
  await state?.flush();
  return result;
}

const db = await devFirestore(target, principal);
try {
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
  if (result.status === 'retry') process.exitCode = 1;
} finally { await db.terminate(); }
