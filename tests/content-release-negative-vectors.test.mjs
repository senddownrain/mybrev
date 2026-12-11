// Shared G1 negative vectors (fixture 136eac8c, negative/INDEX.json) through the
// Web reader. Same vectors as G3 (decision 7). LOCAL ONLY.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { startFixtureServer } from '../scripts/content-release/fixture-server.mjs';
import { createContentReleaseClient } from '../src/utils/contentRelease/client.mjs';
import { verifyAliasBytes } from '../src/utils/contentRelease/prayerCatalog.mjs';
import { createTransport } from '../src/utils/contentRelease/transport.mjs';
import { createMemoryStorage } from './helpers/content-release-memory-storage.mjs';

const NEGATIVE = fileURLToPath(new URL('./fixtures/content-release-v1/negative/', import.meta.url));
const INDEX = JSON.parse(readFileSync(path.join(NEGATIVE, 'INDEX.json')));

// G1 reason → Web reader error code(s). Several G1 reasons share one reader
// check (e.g. the duplicate-key JCS round trip, or the min-reader/codec gate).
const REASONS = {
  'stale-seq': ['stale-ignored'], 'seq-conflict': ['seq-conflict'], 'byte-length': ['byte-length'],
  sha256: ['sha256'], 'missing-object': ['missing'], utf8: ['utf8'], jcs: ['jcs'], 'duplicate-key': ['jcs'],
  'unknown-schema': ['unsupported-version'], 'unknown-codec': ['unsupported-version'],
  'min-reader': ['unsupported-version'], 'liturgy-data-version': ['unsupported-version'],
  'string-table': ['codec'], 'id-mismatch': ['codec'], partition: ['partition'], count: ['count'],
  digest: ['digest'], 'content-version': ['digest'], 'duplicate-id': ['count', 'partition', 'duplicate-id'],
  'non-public-field': ['non-public-field'], lookup: ['lookup', 'dangling-ref'],
  'collection-inventory': ['schema'], oversized: ['oversize'],
  'alias-bytes': ['alias', 'jcs'], 'alias-projection': ['alias'], 'audit-only': ['activated'],
};

let server;
before(async () => { server = await startFixtureServer({ seq: 1 }); });
after(async () => { await server.close(); });

async function run(item, { cold = false } = {}) {
  const spec = JSON.parse(readFileSync(path.join(NEGATIVE, item.id, 'case.json')));
  const storage = createMemoryStorage();
  const make = () => createContentReleaseClient({
    transport: createTransport({ origin: server.origin }), storage, locks: null, channel: null,
    now: () => new Date(2026, 11, 10, 12),
  });
  if (!cold) {
    server.setSeq(spec.head.releaseSeq);
    assert.equal((await make().update()).status, 'activated');
  }
  await server.setOverlay(path.join(NEGATIVE, item.id));
  let outcome;
  try { outcome = (await make().update()).status; } catch (error) { outcome = error.code; }
  const active = (await storage.getMany(['active'])).active ?? null;
  return { spec, outcome, active, make };
}

test('index has the 38 shared vectors', () => assert.equal(INDEX.length, 38));

for (const item of INDEX) {
  test(`${item.id}: ${item.client} (${item.reason})`, async () => {
    const alias = item.reason.startsWith('alias');
    const warmReuse = item.id === 'lookup-missing';
    const { spec, outcome, active, make } = await run(item, { cold: warmReuse });
    const allowed = REASONS[item.reason];
    assert.ok(allowed, `unmapped reason ${item.reason}`);
    if (alias) {
      // The V1 generation is valid; only the legacy alias bytes are wrong.
      assert.equal(outcome, 'activated');
      const bytes = new Uint8Array(await (await fetch(`${server.origin}/public-prayers-v1.json`)).arrayBuffer());
      await assert.rejects(verifyAliasBytes(bytes, await make().open()), (error) => allowed.includes(error.code));
      return;
    }
    if (item.client === 'accept') {
      assert.equal(outcome, 'activated');
      return;
    }
    assert.ok(allowed.includes(outcome), `${item.id}: got ${outcome}, expected ${allowed}`);
    if (warmReuse) {
      assert.equal(active, null, 'cold client installs nothing');
    } else {
      assert.equal(active.manifestSha, spec.head.sha256, 'previous verified generation stays active');
    }
  });
}

test('lookup-missing with a warm head: identical lookup SHA is reused by address (A1), not refetched', async () => {
  const item = INDEX.find((entry) => entry.id === 'lookup-missing');
  const { outcome } = await run(item);
  assert.equal(outcome, 'activated');
});

test('valid alias bytes of each release verify against its generation', async () => {
  for (const seq of [1, 2, 3]) {
    server.setSeq(seq);
    const storage = createMemoryStorage();
    const client = createContentReleaseClient({ transport: createTransport({ origin: server.origin }), storage,
      locks: null, channel: null, now: () => new Date(2026, 11, 10, 12) });
    await client.update();
    const bytes = new Uint8Array(await (await fetch(`${server.origin}/public-prayers-v1.json`)).arrayBuffer());
    await verifyAliasBytes(bytes, await client.open());
  }
});
