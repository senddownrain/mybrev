// C6 end-to-end acceptance harness on the pinned synthetic #362 chain.
// Publisher (SQLite) → exact CDN bytes → local Hosting port → reference reader.
// Delivered upstream adapters run in adapters.test.mjs; open slots are listed
// below as NOT TESTED.

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { ALIAS, CLOSED_MARKERS, LEGACY_ALIAS, ROOT, SOURCE, canonicalApi, deployTree, runSyntheticChain } from '../../scripts/c6/e2e/chain.mjs';
import { HEADERS, startHostingPort } from '../../scripts/c6/e2e/hosting-port.mjs';
import { createReferenceClient } from '../../scripts/c6/e2e/reference-client.mjs';

const chain = runSyntheticChain();
const { releases } = chain;
const pointerOf = (i) => canonicalApi.parseCanonical(releases[i].files[ROOT + 'current.json']);
const objectsOf = (i) => Object.keys(releases[i].files).filter((p) => p.startsWith(ROOT + 'objects/')).sort();

test('synthetic publisher chain N → N+1 → N+2 matches the pinned fixture', () => {
  assert.equal(SOURCE.sha, '222a6663c4e65cbfc6fb47f16df8299971fa7570');
  assert.deepEqual(releases.map((_, i) => pointerOf(i).releaseSeq), [1, 2, 3]);
  assert.deepEqual(releases.map((r) => r.legacyRevision), [1, 2, 3]);
  const states = new URL('../fixtures/content-release-v1/synthetic-c12a/states/', import.meta.url);
  if (existsSync(states)) {
    for (const [i, { files }] of releases.entries()) {
      const path = `${i + 1}/${ROOT}current.json`;
      assert.deepEqual(files[ROOT + 'current.json'], readFileSync(new URL(path, states)), path);
    }
  } else {
    // The standalone G7 branch starts at C1.2a, before the G1 fixture import.
    assert.deepEqual(releases.map((_, i) => pointerOf(i).manifest.sha256), [
      'e9c096210c617eccc8410c199ca55592304488bab18f5429e69def69c2cf6386',
      '8b6bf186fa3521307d3f07e33f108c712772f0a0c5dabc01909ec25ebcfe6f18',
      '7249c008726f52f1ce5abcab460617ca94c4cba3c495e1b23a01156ec647aa6b',
    ]);
  }
  assert.equal(releases[2].receipt.release.restoresReleaseSeq, 1);
  assert.deepEqual(objectsOf(2), objectsOf(0), 'compensation restores every object SHA of N');
  assert.notDeepEqual(objectsOf(1), objectsOf(0));
  assert.ok(chain.replayIdentical, 'replay of the first approved SHA is idempotent after compensation');
});

test('no closed canary reaches any served byte of any release', () => {
  const pattern = new RegExp(CLOSED_MARKERS.join('|'), 'u');
  for (const release of releases) {
    for (const [path, bytes] of Object.entries(release.files)) assert.doesNotMatch(bytes.toString('utf8'), pattern, path);
  }
});

test('the legacy alias retains baseline bytes and the V1 alias follows the release', () => {
  const aliases = releases.map((r) => r.files[ALIAS]);
  for (const bytes of aliases) assert.equal(bytes.at(-1), 0x0a);
  for (const { files } of releases) assert.deepEqual(files[LEGACY_ALIAS], releases[0].files[LEGACY_ALIAS]);
  const strip = (b) => { const { publishedAt: _publishedAt, ...rest } = canonicalApi.parseCanonical(b.subarray(0, -1)); return rest; };
  assert.deepEqual(strip(aliases[2]), strip(aliases[0]));
});

test('reference reader over the local Hosting port: upgrade, compensation, downgrade, faults', async (t) => {
  const host = await startHostingPort(deployTree(releases, 0, [0]));
  t.after(() => host.close());

  await t.test('headers follow the A1 contract', async () => {
    const pointer = await fetch(host.base + ROOT + 'current.json');
    assert.equal(pointer.headers.get('cache-control'), HEADERS.pointer);
    assert.equal(pointer.headers.get('content-type'), HEADERS.json);
    const object = await fetch(host.base + objectsOf(0)[0]);
    assert.equal(object.headers.get('cache-control'), HEADERS.immutable);
    assert.equal((await fetch(host.base + ROOT + 'objects/' + '0'.repeat(64) + '.json')).status, 404);
  });

  const client = createReferenceClient(host.base);
  await t.test('cold start activates N with every object verified', async () => {
    assert.deepEqual(await client.sync(), { outcome: 'activated', seq: 1 });
    assert.equal(client.stats.networkObjectReads, objectsOf(0).length + 1); // + manifest
  });

  await t.test('N → N+1 fetches only the changed shard and the new manifest', async () => {
    host.deploy(deployTree(releases, 1, [0, 1]));
    const before = client.stats.networkObjectReads;
    assert.deepEqual(await client.sync(), { outcome: 'activated', seq: 2 });
    const added = objectsOf(1).filter((p) => !objectsOf(0).includes(p));
    assert.equal(added.length, 1);
    assert.equal(client.stats.networkObjectReads - before, added.length + 1);
  });

  await t.test('compensation N+2 (higher seq, old content) is accepted from cache', async () => {
    host.deploy(deployTree(releases, 2, [0, 1, 2]));
    const before = client.stats.networkObjectReads;
    assert.deepEqual(await client.sync(), { outcome: 'activated', seq: 3 });
    assert.equal(client.stats.networkObjectReads - before, 1, 'manifest only; objects already cached');
    assert.equal(client.active.manifest.contentVersion, canonicalApi.parseCanonical(
      releases[0].files[ROOT + 'releases/' + pointerOf(0).releaseSeq + '-' + pointerOf(0).manifest.sha256 + '.json']).contentVersion);
  });

  await t.test('Hosting rollback of the pointer to a lower seq does not downgrade the reader', async () => {
    host.deploy(deployTree(releases, 1, [0, 1, 2]));
    assert.deepEqual(await client.sync(), { outcome: 'ignored-older', seq: 3 });
  });

  const fresh = () => createReferenceClient(host.base);
  await t.test('corrupt object is rejected after one re-read; nothing activates', async () => {
    host.deploy(deployTree(releases, 1, [0, 1]));
    host.fault(objectsOf(1)[0], 'corrupt');
    const c = fresh();
    const result = await c.sync();
    assert.equal(result.outcome, 'rejected');
    assert.equal(c.active, null);
    assert.equal(c.stats.retries, 1);
    assert.equal(c.cache.size, 0, 'no partially verified bytes are kept');
  });

  await t.test('missing object (404) keeps the previous active release', async () => {
    host.deploy(deployTree(releases, 0, [0]));
    const c = fresh();
    assert.equal((await c.sync()).seq, 1);
    host.deploy(deployTree(releases, 1, [0, 1]));
    const added = objectsOf(1).find((p) => !objectsOf(0).includes(p));
    host.fault(added, 'missing');
    assert.deepEqual(await c.sync(), { outcome: 'rejected', reason: 'missing', seq: 1 });
    host.fault(added, null);
    assert.deepEqual(await c.sync(), { outcome: 'activated', seq: 2 });
  });

  await t.test('same seq with a different manifest SHA is a conflict', async () => {
    host.deploy(deployTree(releases, 1, [0, 1]));
    const c = fresh();
    await c.sync();
    const forged = { ...pointerOf(1), manifest: pointerOf(0).manifest };
    const tree = deployTree(releases, 1, [0, 1]);
    tree[ROOT + 'current.json'] = Buffer.from(canonicalApi.canonical(forged));
    host.deploy(tree);
    assert.equal((await c.sync()).outcome, 'conflict');
    assert.equal(c.active.pointer.releaseSeq, 2);
  });

  await t.test('SPA rewrite HTML instead of 404 is rejected', async () => {
    const spa = await startHostingPort(deployTree(releases, 1, [1]), { spaFallback: true });
    try {
      const c = createReferenceClient(spa.base);
      spa.fault(objectsOf(1)[0], 'missing');
      const result = await c.sync();
      assert.equal(result.outcome, 'rejected');
      assert.equal(result.reason, 'html');
    } finally {
      await spa.close();
    }
  });
});

test('retention: code-only redeploy keeps every immutable URL of N..N+2 byte-identical', () => {
  const live = deployTree(releases, 2);
  const codeOnly = deployTree(releases, 2); // a Web-only deploy must rebuild the same content tree
  for (const [path, bytes] of Object.entries(live)) assert.ok(codeOnly[path]?.equals(bytes), path);
  const pruned = deployTree(releases, 2, [2]); // a deploy that forgets retention
  const lost = Object.keys(live).filter((p) => !pruned[p]);
  assert.ok(lost.length > 0, 'retention gate must detect URLs a non-retaining deploy would drop');
  assert.ok(lost.every((p) => p.startsWith(ROOT + 'releases/') || p.startsWith(ROOT + 'objects/')));
});

// ---- Open slots ---------------------------------------------------------------
// G1 coverage, the C4 Web client and the G5 retention gate run in
// adapters.test.mjs when their PRs are present (integration RC). The C1.2b
// loader, CAS, SAFE PATCH and frozen window run on the Firestore Emulator:
// scripts/c6/run-release-window.mjs.
const slots = [
  ['Writers still `blocked` in writers.json inside the window', 'G4/owner decisions; see handoff/G4.md (#363)'],
  ['Publisher on the full corpus with real IAM and quotas', 'needs an approved live read'],
  ['C5 Flutter reader over this HTTP port', 'Flutter repository; run by serve-chain.mjs'],
  ['Real Firebase Hosting headers / 404 / retention', 'G5 release gate; no deploy from G7'],
];
for (const [name, reason] of slots) test(`NOT TESTED: ${name}`, { skip: reason }, () => {});
