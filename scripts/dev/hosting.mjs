import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { manifestPath } from '../../src/utils/contentRelease/format.mjs';
import { readPointer, verifyManifest } from '../../src/utils/contentRelease/verify.mjs';
import { devOrigin, devProject, readDevFirebaseConfig } from './web-config.mjs';

import { buildDevPackages, packagePointer, packagePrefix } from '../content/publisher/bible-packages.mjs';
import { publishedPlans } from '../content/publisher/bible-plans.mjs';
const root = '/content-release/v1/';
const plans = '/bible-plans/v1/';
const aliases = ['/public-prayers-v1.json', root + 'public-prayers-v1.json'];
const initRoot = '/__/firebase/';
const stage = 'outputs/dev-site';
const stagedPath = path => join(stage, path.slice(1));
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
const sha = process.env.GITHUB_SHA;
assert(/^[a-f0-9]{40}$/.test(sha), 'Expected the deploy commit SHA');

async function get(url, headers = {}) {
  const response = await fetch(url, { headers, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(30_000) });
  assert.equal(response.status, 200, new URL(url).pathname);
  return response;
}

async function hosting(path) {
  assert(process.env.HOSTING_ACCESS_TOKEN, 'Missing DEV WIF access token');
  const response = await get('https://firebasehosting.googleapis.com/v1beta1/' + path,
    { Authorization: 'Bearer ' + process.env.HOSTING_ACCESS_TOKEN });
  return response.json();
}

async function liveVersion() {
  const { release } = await hosting(`sites/${devProject}/channels/live`);
  const version = release?.version?.name;
  assert(/^sites\/malitounik-dev\/versions\/[a-z0-9]+$/.test(version), 'Expected a live DEV Hosting version');
  return version;
}

async function contentFiles(version) {
  const files = new Map();
  let token = '';
  do {
    const page = await hosting(version + '/files?' + new URLSearchParams({ pageSize: '1000', pageToken: token }));
    for (const { path, hash } of page.files ?? []) {
      if (!path.startsWith(root) && !path.startsWith(plans) && !path.startsWith('/'+packagePrefix) && path !== aliases[0] && !path.startsWith(initRoot)) continue;
      assert(/^\/[a-zA-Z0-9._/-]+$/.test(path) && path.slice(1).split('/').every(part => part && part !== '.' && part !== '..'), 'Invalid DEV CDN path');
      assert(/^[a-f0-9]{64}$/.test(hash), 'Invalid Hosting file hash');
      files.set(path, hash);
    }
    token = page.nextPageToken;
  } while (token);
  return files;
}

const live = (path, revision) => get(devOrigin + path + '?dev-deploy=' + revision);

async function preserveContent() {
  const version = await liveVersion();
  const files = await contentFiles(version);
  for (const path of [root + 'current.json', ...aliases]) assert(files.has(path), 'Missing live DEV asset: ' + path);
  const queue = [...files.keys()];
  await cp('dist', stage, { recursive: true, force: false, errorOnExist: true });
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const path = queue.pop();
      const bytes = Buffer.from(await (await live(path, version.split('/').at(-1))).arrayBuffer());
      const immutableHash = path.match(/\/(?:[1-9]\d*-)?([a-f0-9]{64})\.json$/)?.[1];
      if (immutableHash) assert.equal(digest(bytes), immutableHash, path);
      const dest = stagedPath(path);
      await mkdir(dirname(dest), { recursive: true });
      await writeFile(dest, bytes, { flag: 'wx' });
    }
  }));
  // Only previously published plans and complete DEV schedules enter v2.
  // Never publish the combined draft index from docs.
  const v1 = {};
  for (const path of files.keys()) if (path.startsWith(plans)) {
    v1[path.slice(1)] = await readFile(stagedPath(path));
  }
  const catalog = publishedPlans(v1).catalog ??
    JSON.parse(await readFile('shared/bible-plans/bundled-catalog.json','utf8'));
  const drafts = JSON.parse(await readFile('docs/bible-plans/08/dev-plans.json','utf8'));
  const selected = JSON.parse(await readFile('docs/bible-plans/08/dev-release.json','utf8'));
  const legacy = selected.map(({id,sha256}) => {
    const plan = drafts.find(p=>p.id===id);
    assert(plan && digest(Buffer.from(JSON.stringify(plan)))===sha256,'DEV release content changed');
    return plan;
  });
  const pointerPath = '/'+packagePointer;
  const previous = files.has(pointerPath) ? await readFile(stagedPath(pointerPath)) : null;
  const packages = await buildDevPackages({project:devProject,catalog,legacy,previous});
  for (const [key,bytes] of Object.entries(packages)) {
    const path='/'+key;
    await mkdir(dirname(stagedPath(path)),{recursive:true});
    if (files.has(path) && path!==pointerPath) {
      assert(bytes.equals(await readFile(stagedPath(path))),'Immutable v2 conflict');
      continue;
    }
    await writeFile(stagedPath(path),bytes);
    // Always smoke-test additions and the mutable pointer against staged bytes.
    files.set(path,null);
  }
  const pointer = readPointer(await readFile(stagedPath(root + 'current.json')));
  const manifestUrl = root + manifestPath(pointer.releaseSeq, pointer.manifest.sha256);
  const { manifest } = await verifyManifest(await readFile(stagedPath(manifestUrl)), pointer);
  for (const { sha256 } of [manifest.lookup, ...Object.values(manifest.collections).flatMap(c => c.objects)]) {
    assert(files.has(root + 'objects/' + sha256 + '.json'), 'Missing current DEV CDN object');
  }
  const [first, second] = await Promise.all(aliases.map(path => readFile(stagedPath(path))));
  assert(first.equals(second), 'DEV prayer aliases differ');
  JSON.parse(first.toString());
  await writeFile(join(stage, 'dev-build.json'), JSON.stringify({ sha }) + '\n');
  await writeFile('outputs/dev-hosting-baseline.json', JSON.stringify({ version, files: [...files].sort() }));
  console.log(`Prepared Web and preserved ${files.size} CDN and Firebase init files (V1 seq ${pointer.releaseSeq})`);
}

async function checkInit() {
  await readDevFirebaseConfig();
  const response = await live('/__/firebase/init.js', sha);
  assert.match(response.headers.get('content-type'), /javascript/i);
  assert.match(await response.text(), /malitounik-dev/);
}

const baseline = () => readFile('outputs/dev-hosting-baseline.json', 'utf8').then(JSON.parse);
switch (process.argv[2]) {
  case 'prepare':
    await checkInit();
    await preserveContent();
    break;
  case 'check-version':
    assert.equal(await liveVersion(), (await baseline()).version, 'Live Hosting changed while staging. Retry with the new inventory.');
    break;
  case 'smoke': {
    await checkInit();
    // A successful deploy can briefly serve the previous commit at an edge.
    let liveSha;
    for (let attempt = 0; attempt < 12; attempt++) {
      if (attempt) await delay(5_000);
      const marker = await live('/dev-build.json', sha + '-' + attempt);
      liveSha = (await marker.json()).sha;
      if (liveSha === sha) break;
    }
    assert.equal(liveSha, sha, 'DEV Hosting did not serve this push within the verification window');
    const files = await contentFiles(await liveVersion());
    const previous = new Map((await baseline()).files);
    assert.deepEqual([...files.keys()].sort(), [...previous.keys()].sort(), 'DEV CDN Hosting inventory changed');
    // Hosting hashes refer to compressed uploads and may vary across CLI runtimes.
    const changed = [...files.keys()].filter(path => files.get(path) !== previous.get(path));
    for (const path of new Set([root + 'current.json', ...aliases, ...changed])) {
      const response = await live(path, sha);
      if (path.endsWith('.json')) assert.match(response.headers.get('content-type'), /application\/json/i);
      assert(Buffer.from(await response.arrayBuffer()).equals(await readFile(stagedPath(path))), path);
    }
    console.log(`Live Web ${sha}; ${files.size} unchanged CDN and Firebase init files verified`);
    break;
  }
  default:
    throw new Error('Expected prepare, check-version or smoke');
}
