// C6 adapter slots filled with the real deliveries of G1, G2, G4 and G5.
// Each group skips when its upstream files are not on the branch (#366 alone
// carries only #362); the integration RC runs all of them. Synthetic bytes,
// Node only: no browser, Service Worker, device or real Hosting is proved here.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { ALIAS, COVERAGE, LEGACY_ALIAS, POSITIVE, ROOT, canonicalApi, coverageTree, deployTree, fixtureTree, runSyntheticChain } from '../../scripts/c6/e2e/chain.mjs';
import { startHostingPort } from '../../scripts/c6/e2e/hosting-port.mjs';
import { createReferenceClient } from '../../scripts/c6/e2e/reference-client.mjs';

const repo = new URL('../../', import.meta.url);
const has = (path) => existsSync(new URL(path, repo));
const load = (path) => import(new URL(path, repo).href);
const need = (pr, ...paths) => (paths.every(has) ? false : `${pr} files are not on this branch`);
const WEB = 'src/utils/contentRelease/client.mjs';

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

test('G1 positive-v1 over the port: both readers activate it and never select a retired record', {
  skip: need('#367/#368', WEB, POSITIVE),
}, async (t) => {
  const host = await startHostingPort(fixtureTree(POSITIVE, 1));
  t.after(() => host.close());
  const expected = JSON.parse(readFileSync(new URL(`${POSITIVE}expected/1.json`, repo), 'utf8'));
  const { client, state } = await webClient(host);
  assert.equal((await client.update()).status, 'activated');
  assert.deepEqual(host.log.filter((path) => !path.startsWith(ROOT)), [], 'no request outside the release');
  const reader = createReferenceClient(host.base);
  assert.deepEqual(await reader.sync(), { outcome: 'activated', seq: 1 });

  // The client installs a date window; reading every record online stores the other shards.
  let generation = await client.open();
  for (const [name, records] of Object.entries(reader.active.records)) {
    const rows = [...records.keys()].sort().map((id) => canonicalApi.canonical(records.get(id)));
    assert.deepEqual((await generation.all(name)).map((row) => canonicalApi.canonical(row)), rows, name);
  }
  state.online = false;
  generation = await client.open();
  const from = host.log.length;
  const selected = new Set();
  // Every selector of the release plus the queries with an empty expected answer.
  for (const [selector, ids] of [...expected.lookupEntries, ...expected.lookupQueries.map((q) => [q.selector, q.ids])]) {
    const rows = await generation.query([selector]);
    assert.deepEqual(rows.map((row) => row.id), ids, canonicalApi.canonical(selector));
    for (const row of rows) selected.add(`${selector[0]}/${row.id}`);
  }
  assert.ok(expected.retired.length > 0 && expected.absent.length > 0 && selected.size > 0);
  for (const path of expected.retired) {
    assert.equal((await generation.get(...path.split('/')))._obsolete, true, path);
    assert.ok(!selected.has(path), path);
  }
  for (const path of expected.absent) assert.equal(await generation.get(...path.split('/')), null, path);
  assert.equal(host.log.length, from, 'offline: no request');
});

const FORGE = 'tests/helpers/content-release-forge.mjs';
test('a disabled calendar definition in a public shard keeps the previous release in both readers', {
  skip: need('#367/#368/#370', WEB, COVERAGE, FORGE, 'scripts/content/publisher/corpus-local.mjs'),
}, async (t) => {
  const { buildRelease, coverageRecords } = await load(FORGE);
  const { buildPublicPrayerCatalog } = await load('src/utils/publicPrayerCatalog.mjs');
  const treeOf = (release, records) => {
    const { publishedAt, catalogTagRevision, releaseSeq } = JSON.parse(release.manifest);
    const list = (name) => Object.keys(records[name]).sort().map((id) => records[name][id]);
    const alias = buildPublicPrayerCatalog({ prayers: list('prayers'), categories: list('prayerCategories'),
      tagRevision: catalogTagRevision }, publishedAt);
    return Object.fromEntries([
      ...[...release.objects].map(([sha, bytes]) => [`${ROOT}objects/${sha}.json`, bytes]),
      [`${ROOT}releases/${releaseSeq}-${release.manifestSha}.json`, release.manifest],
      [ROOT + 'current.json', release.pointer], [ALIAS, Buffer.from(`${canonicalApi.canonical(alias)}\n`)],
    ]);
  };
  const base = coverageRecords();
  const first = await buildRelease(base);
  const parent = { releaseSeq: 1, sha256: first.manifestSha };
  for (const name of ['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides']) {
    // The releases are sealed and differ only in this flag, so the control proves what is rejected.
    for (const enabled of [true, false]) {
      await t.test(`${name} enabled: ${enabled}`, async (s) => {
        const records = structuredClone(base);
        const id = Object.keys(records[name]).sort()[0];
        records[name][id].enabled = enabled;
        const next = treeOf(await buildRelease(records, { releaseSeq: 2, parent }), records);
        const host = await startHostingPort(treeOf(first, base));
        s.after(() => host.close());
        const { client } = await webClient(host);
        const reader = createReferenceClient(host.base);
        assert.equal((await client.update()).releaseSeq, 1);
        assert.deepEqual(await reader.sync(), { outcome: 'activated', seq: 1 });
        host.deploy({ ...treeOf(first, base), ...next });
        if (enabled) {
          assert.equal((await client.update()).releaseSeq, 2);
          assert.deepEqual(await reader.sync(), { outcome: 'activated', seq: 2 });
          return;
        }
        await assert.rejects(client.update(), /Disabled calendar definition/u);
        assert.equal((await client.active()).releaseSeq, 1);
        const result = await reader.sync();
        assert.equal(result.outcome, 'rejected');
        assert.match(result.reason, /Disabled definition in public shard/u);
        assert.equal(result.seq, 1);
      });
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
  delete noAlias[LEGACY_ALIAS];
  assert.ok(gate(noAlias).some((line) => line.includes('alias')));
});
