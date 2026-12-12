// Shared G1 negative vectors through the whole Web client state machine (decision 7,
// the same bytes as G3). Real IndexedDB: scripts/content-release/chrome-vectors.mjs. LOCAL ONLY.
import assert from 'node:assert/strict';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { startFixtureServer } from '../scripts/content-release/fixture-server.mjs';
import { createContentReleaseClient } from '../src/utils/contentRelease/client.mjs';
import { prayerCatalogFromGeneration, verifyAliasBytes } from '../src/utils/contentRelease/prayerCatalog.mjs';
import { daysByDate } from '../src/utils/contentRelease/selectors.mjs';
import { createTransport } from '../src/utils/contentRelease/transport.mjs';
import { createMemoryStorage } from './helpers/content-release-memory-storage.mjs';
import {
  aliasCodes, assertOutcome, caseOf, isAlias, needsColdClient, NEGATIVE, VECTORS,
} from './helpers/content-release-vectors.mjs';

let server;
before(async () => { server = await startFixtureServer({ seq: 1 }); });
after(async () => { await server.close(); });

/** Everything a reader of the installed window can see, plus the stored state. */
async function snapshot(client, storage) {
  const generation = await client.open();
  return {
    active: (await storage.getMany(['active'])).active,
    days: await generation.query(daysByDate('09.12')),
    lookup: [...await generation.lookup()],
    catalog: await prayerCatalogFromGeneration(generation),
  };
}

async function run(item, { cold = false } = {}) {
  const spec = caseOf(item);
  const storage = createMemoryStorage();
  let online = true;
  // Every call is a new page load: nothing decoded in memory is reused.
  const make = () => createContentReleaseClient({
    transport: createTransport({ origin: server.origin }), storage, locks: null, channel: null,
    now: () => new Date(2026, 11, 10, 12), isOnline: () => online,
  });
  let previous = null;
  if (!cold) {
    server.setSeq(spec.head.releaseSeq);
    assert.equal((await make().update()).status, 'activated');
    previous = await snapshot(make(), storage);
    assert.equal(previous.active.manifestSha, spec.head.sha256);
  }
  await server.setOverlay(path.join(NEGATIVE, item.id));
  const mark = server.requests.length;
  let outcome;
  try { outcome = (await make().update()).status; } catch (error) { outcome = error.code; }
  const objectGets = server.requests.slice(mark).filter((request) => request.path.includes('/objects/')).length;
  return { outcome, objectGets, previous, storage, make, goOffline: () => { online = false; } };
}

test('index has the 51 shared vectors', () => assert.equal(VECTORS.length, 51));

for (const item of VECTORS) {
  test(`${item.id}: ${item.client} (${item.reason})`, async () => {
    const cold = needsColdClient(item);
    const result = await run(item, { cold });
    assertOutcome(item, result);
    if (isAlias(item)) {
      const bytes = new Uint8Array(await (await fetch(`${server.origin}/public-prayers-v1.json`)).arrayBuffer());
      await assert.rejects(verifyAliasBytes(bytes, await result.make().open()),
        (error) => aliasCodes(item).includes(error.code));
    } else if (item.client === 'accept') {
      assert.notEqual((await result.make().active()).manifestSha, result.previous.active.manifestSha);
      await snapshot(result.make(), result.storage);
    } else if (cold) {
      assert.equal(await result.make().active(), null, 'an empty device stays empty');
    } else {
      result.goOffline();
      assert.deepEqual(await snapshot(result.make(), result.storage), result.previous,
        'the previous generation is unchanged and fully readable offline');
    }
  });
}

test('lookup-missing with the same lookup SHA already stored: reused by address, not refetched', async () => {
  const result = await run(VECTORS.find(needsColdClient));
  assert.equal(result.outcome, 'activated');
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
