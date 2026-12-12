// C6 adapter slots filled with the real deliveries of G1, G2, G4 and G5.
// Each group skips when its upstream files are not on the branch (#366 alone
// carries only #362); the integration RC runs all of them. Synthetic bytes,
// Node only: no browser, Service Worker, device or real Hosting is proved here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { ALIAS, ROOT, canonicalApi, deployTree, runSyntheticChain } from '../../scripts/c6/e2e/chain.mjs';
import { startHostingPort } from '../../scripts/c6/e2e/hosting-port.mjs';
import { createReferenceClient } from '../../scripts/c6/e2e/reference-client.mjs';

const repo = new URL('../../', import.meta.url);
const has = (path) => existsSync(new URL(path, repo));
const load = (path) => import(new URL(path, repo).href);
const need = (pr, ...paths) => (paths.every(has) ? false : `${pr} files are not on this branch`);
const COVERAGE = 'tests/fixtures/content-release-v1/coverage-v1/profile-a/';
const WEB = 'src/utils/contentRelease/client.mjs';

// The G1 hosting/ directory is already the retention union of all its states.
function coverageTree(seq) {
  const tree = {};
  for (const kind of ['releases', 'objects']) {
    const dir = `${COVERAGE}hosting/${ROOT}${kind}/`;
    for (const name of readdirSync(new URL(dir, repo))) tree[`${ROOT}${kind}/${name}`] = readFileSync(new URL(dir + name, repo));
  }
  for (const path of [ROOT + 'current.json', ALIAS]) tree[path] = readFileSync(new URL(`${COVERAGE}states/${seq}/${path}`, repo));
  return tree;
}

async function webClient(host, options = {}) {
  const { createContentReleaseClient } = await load(WEB);
  const { createTransport } = await load('src/utils/contentRelease/transport.mjs');
  const { createMemoryStorage } = await load('tests/helpers/content-release-memory-storage.mjs');
  const state = { online: true };
  const client = createContentReleaseClient({
    transport: createTransport({ origin: host.base }), storage: createMemoryStorage(), channel: null,
    locks: { request: (_name, _options, run) => run({}) },
    isOnline: () => state.online, now: () => new Date(2026, 11, 10, 12), ...options,
  });
  return { client, state };
}
const objectReads = (host, from) => host.log.slice(from).filter((path) => path.startsWith(ROOT + 'objects/')).length;

test('G1 coverage chain (13 collections, synthetic): reference reader N → N+1 edit+delete → N+2', { skip: need('#367', COVERAGE) }, async (t) => {
  const host = await startHostingPort(coverageTree(1));
  t.after(() => host.close());
  const reader = createReferenceClient(host.base);
  const contentVersions = [];
  const deleted = [];
  for (const seq of [1, 2, 3]) {
    host.deploy(coverageTree(seq));
    assert.deepEqual(await reader.sync(), { outcome: 'activated', seq });
    assert.equal(Object.keys(reader.active.manifest.collections).length, 13);
    contentVersions.push(reader.active.manifest.contentVersion);
    deleted.push(!reader.active.records.readings.has('r-delete-me'));
  }
  assert.deepEqual(deleted, [false, true, false], 'delete is visible in N+1 and compensated in N+2');
  assert.equal(contentVersions[2], contentVersions[0]);
  assert.notEqual(contentVersions[1], contentVersions[0]);
});

test('C4 Web client (#368) over the C6 Hosting port', { skip: need('#368', WEB) }, async (t) => {
  const { releases } = runSyntheticChain();
  const host = await startHostingPort(deployTree(releases, 0, [0]));
  t.after(() => host.close());
  const { client, state } = await webClient(host);

  await t.test('N → N+1 → N+2 and no downgrade on a pointer rollback', async () => {
    assert.equal((await client.update()).status, 'activated');
    host.deploy(deployTree(releases, 1, [0, 1]));
    let from = host.log.length;
    assert.equal((await client.update()).releaseSeq, 2);
    assert.equal(objectReads(host, from), 1, 'one changed shard');
    host.deploy(deployTree(releases, 2));
    from = host.log.length;
    assert.equal((await client.update()).releaseSeq, 3);
    assert.equal(objectReads(host, from), 0, 'compensation re-uses installed objects');
    host.deploy(deployTree(releases, 1));
    assert.equal((await client.update()).status, 'stale-ignored');
    assert.equal((await client.active()).releaseSeq, 3);
  });

  await t.test('installed generation reads offline with no request', async () => {
    state.online = false;
    const from = host.log.length;
    const generation = await client.open();
    assert.ok((await generation.all('prayers')).length > 0);
    assert.ok(await generation.get('days', 'fixture-day'));
    assert.equal(host.log.length, from);
    state.online = true;
  });

  for (const [kind, code] of [['corrupt', /./u], ['missing', /./u]]) {
    await t.test(`${kind} new object keeps the previous generation`, async () => {
      host.deploy(deployTree(releases, 0, [0]));
      const { client: fresh } = await webClient(host);
      await fresh.update();
      host.deploy(deployTree(releases, 1, [0, 1]));
      const added = Object.keys(releases[1].files).find((p) => p.startsWith(ROOT + 'objects/') && !releases[0].files[p]);
      host.fault(added, kind);
      await assert.rejects(fresh.update(), (error) => code.test(error.code));
      assert.equal((await fresh.active()).releaseSeq, 1);
    });
  }

  await t.test('never requests anything outside /content-release/v1/ (no silent fallback)', () => {
    assert.deepEqual(host.log.filter((path) => !path.startsWith(ROOT)), []);
  });
});

test('C4 Web client and the reference reader decode identical G1 coverage records', {
  skip: need('#367/#368', WEB, COVERAGE),
}, async (t) => {
  const host = await startHostingPort(coverageTree(1));
  t.after(() => host.close());
  const { client } = await webClient(host);
  const reader = createReferenceClient(host.base);
  for (const seq of [1, 2, 3]) {
    host.deploy(coverageTree(seq));
    assert.equal((await client.update()).releaseSeq, seq);
    await reader.sync();
    const generation = await client.open();
    for (const [name, records] of Object.entries(reader.active.records)) {
      const expected = [...records.keys()].sort().map((id) => canonicalApi.canonical(records.get(id)));
      assert.deepEqual((await generation.all(name)).map((row) => canonicalApi.canonical(row)), expected, `${seq} ${name}`);
    }
  }
});

test('G5 retention gate (#369) on the C6 chain: code-only deploy passes, pruned deploy fails', {
  skip: need('#369', 'scripts/backup-recovery/hosting-retention.mjs'),
}, async () => {
  const { retainedSet, verifyDeployPreserves } = await load('scripts/backup-recovery/hosting-retention.mjs');
  const { releases } = runSyntheticChain();
  const inventory = releases.map(({ files }) => {
    const pointer = canonicalApi.parseCanonical(files[ROOT + 'current.json']);
    const manifest = canonicalApi.parseCanonical(files[`${ROOT}releases/${pointer.releaseSeq}-${pointer.manifest.sha256}.json`]);
    return { seq: pointer.releaseSeq, sha256: pointer.manifest.sha256, publishedAt: manifest.publishedAt,
      objects: Object.keys(files).filter((p) => p.startsWith(ROOT + 'objects/')).map((p) => p.slice(-69, -5)) };
  });
  const retained = retainedSet({ releases: inventory, currentSeq: 3, now: new Date(inventory[2].publishedAt) });
  assert.deepEqual(retained.seqs, [1, 2, 3]);
  const previous = deployTree(releases);
  const gate = (candidate) => verifyDeployPreserves({ previous, candidate, retained, releases: inventory });
  assert.deepEqual(gate(deployTree(releases)), []);
  assert.ok(gate(deployTree(releases, 2, [2])).some((line) => line.startsWith('missing retained')));
  assert.ok(gate(deployTree(releases, 1)).some((line) => line.startsWith('pointer seq regressed')));
  const noAlias = deployTree(releases);
  delete noAlias[ALIAS];
  assert.ok(gate(noAlias).some((line) => line.includes('alias')));
});

// Tripwire, not a pass: turns red when G4 connects the C1.2b barrier, so the
// real frozen-window proof has to replace it.
test('KNOWN GAP: Admin SDK writers (#363) do not check any release barrier yet', {
  skip: need('#363', 'scripts/lib/trusted-admin-write.mjs'),
}, async () => {
  const { checkReleaseBarrier } = await load('scripts/lib/trusted-admin-write.mjs');
  assert.match(JSON.stringify(checkReleaseBarrier()), /NOT INTEGRATED/u);
});
