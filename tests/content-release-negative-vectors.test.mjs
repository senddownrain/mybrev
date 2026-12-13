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
  aliasCodes, assertOutcome, caseOf, expectedIn, isAlias, NEGATIVE, statesOf, VECTORS,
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

async function run(item, start) {
  const spec = caseOf(item);
  const storage = createMemoryStorage();
  let online = true;
  // Every call is a new page load: nothing decoded in memory is reused.
  const make = () => createContentReleaseClient({
    transport: createTransport({ origin: server.origin }), storage, locks: null, channel: null,
    now: () => new Date(2026, 11, 10, 12), isOnline: () => online,
  });
  let previous = null;
  if (start !== 'empty') {
    server.setSeq(spec.head.releaseSeq);
    assert.equal((await make().update()).status, 'activated');
    previous = await snapshot(make(), storage);
    assert.equal(previous.active.manifestSha, spec.head.sha256);
  }
  if (start === 'cleared') await storage.deleteMany((await storage.keys()).filter((key) => key.startsWith('object:')));
  await server.setOverlay(path.join(NEGATIVE, item.id));
  const mark = server.requests.length;
  let outcome;
  try { outcome = (await make().update()).status; } catch (error) { outcome = error.code; }
  const objects = server.requests.slice(mark).map((request) => request.path).filter((item) => item.includes('/objects/'));
  return { outcome, objects, objectGets: objects.length, previous, storage, make, goOffline: () => { online = false; } };
}

test('index has the 54 shared vectors', () => assert.equal(VECTORS.length, 54));

for (const vector of VECTORS) {
  for (const start of statesOf(vector)) {
    const item = expectedIn(vector, start);
    test(`${item.id}, ${start}: ${item.client} (${item.reason})`, async () => {
      const result = await run(item, start);
      assertOutcome(item, result);
      const active = await result.make().active();
      if (isAlias(item)) {
        const bytes = new Uint8Array(await (await fetch(`${server.origin}/content-release/v1/public-prayers-v1.json`)).arrayBuffer());
        await assert.rejects(verifyAliasBytes(bytes, await result.make().open()),
          (error) => aliasCodes(item).includes(error.code));
      } else if (item.client === 'accept') {
        assert.equal(active.releaseSeq, 2);
        if (item.byStoredObjects) {
          const removed = caseOf(item).removed.map((file) => `/${file}`);
          assert.ok(!result.objects.some((file) => removed.includes(file)), 'the stored lookup is not requested');
        }
        result.goOffline();
        await snapshot(result.make(), result.storage);
      } else if (start === 'installed') {
        result.goOffline();
        assert.deepEqual(await snapshot(result.make(), result.storage), result.previous,
          'the previous generation is unchanged and fully readable offline');
      } else {
        assert.deepEqual(active, result.previous?.active ?? null, 'nothing new is activated');
      }
    });
  }
}

test('valid alias bytes of each release verify against its generation', async () => {
  for (const seq of [1, 2, 3]) {
    server.setSeq(seq);
    const storage = createMemoryStorage();
    const client = createContentReleaseClient({ transport: createTransport({ origin: server.origin }), storage,
      locks: null, channel: null, now: () => new Date(2026, 11, 10, 12) });
    await client.update();
    const bytes = new Uint8Array(await (await fetch(`${server.origin}/content-release/v1/public-prayers-v1.json`)).arrayBuffer());
    await verifyAliasBytes(bytes, await client.open());
  }
});
