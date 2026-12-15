import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { startFixtureServer, DEFAULT_FIXTURE } from '../scripts/content-release/fixture-server.mjs';
import { createContentCacheStorage } from '../src/utils/contentCacheStorage.js';
import { createContentReleaseClient, objectKey, ACTIVE_KEY } from '../src/utils/contentRelease/client.mjs';
import { decodeShard, encodeShard } from '../src/utils/contentRelease/codec.mjs';
import { ERR } from '../src/utils/contentRelease/format.mjs';
import { canonical, parseCanonicalBytes } from '../src/utils/contentRelease/jcs.mjs';
import {
  daysByDate, daysByFeast, daysByPeriod, properTextsByDate, readingsBySpec, windowDates,
} from '../src/utils/contentRelease/selectors.mjs';
import { createTransport } from '../src/utils/contentRelease/transport.mjs';
import { prayerCatalogFromGeneration, verifyAliasBytes } from '../src/utils/contentRelease/prayerCatalog.mjs';
import { resolveContentReleaseMode } from '../src/utils/contentRelease/mode.mjs';
import { readPointer, verifyManifest } from '../src/utils/contentRelease/verify.mjs';
import { createMemoryStorage } from './helpers/content-release-memory-storage.mjs';

const FIXTURE = DEFAULT_FIXTURE;
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const read = (relative) => readFileSync(path.join(FIXTURE, relative));
const wire = (relative) => read(`hosting/content-release/v1/${relative}`);
const pointerBytesOf = (seq) => read(`states/${seq}/content-release/v1/current.json`);
const pointerOf = (seq) => JSON.parse(pointerBytesOf(seq));
const manifestOf = (seq) => {
  const pointer = pointerOf(seq);
  return JSON.parse(wire(`releases/${seq}-${pointer.manifest.sha256}.json`));
};
const expectedOf = (seq) => JSON.parse(read(`expected/${seq}.json`));
const recordsOf = (seq) => JSON.parse(read(`expected/${seq}.records.json`));
// Pinned G1 final fixture import (see G1 HANDOFF.md).
const G1_COMMIT = '163fc9b470af1ca09628929c8559aaf4fc199351';
const G1_SHA256SUMS = '485b13c2008668f66fbdd7d570cdd5cc2d694349706fc1cfc4b0069970f1e5fd';
// Window 09.12–17.12.2026 covers the fixture date 09.12.
const NOW = () => new Date(2026, 11, 10, 12);

function memoryLocks() {
  let held = false;
  return {
    async request(name, options, callback) {
      if (held) return callback(null);
      held = true;
      try { return await callback({ name }); } finally { held = false; }
    },
  };
}

let server;
let storage;
let online;
const objectGets = () => server.requests.filter((item) => item.path.includes('/objects/')).length;
const pathsSince = (start) => server.requests.slice(start).map((item) => item.path.replace('/content-release/v1/', ''));

function makeClient(overrides = {}) {
  return createContentReleaseClient({
    transport: createTransport({ origin: server.origin }),
    storage,
    locks: memoryLocks(),
    channel: null,
    isOnline: () => online,
    now: NOW,
    ...overrides,
  });
}

async function rejectsCode(promise, code) {
  await assert.rejects(promise, (error) => {
    assert.equal(error.code, code, `${error.code}: ${error.message}`);
    return true;
  });
}

/** Forge a release whose manifest is mutated and re-hashed (negative fixtures, never published). */
function forge(seq, mutate, extraObjects = {}) {
  const manifest = manifestOf(seq);
  mutate(manifest);
  const bytes = Buffer.from(canonical(manifest));
  const manifestSha = sha(bytes);
  const pointer = Buffer.from(canonical({ schemaVersion: 1, releaseSeq: manifest.releaseSeq,
    manifest: { sha256: manifestSha, bytes: bytes.length } }));
  server.setPointerBytes(pointer);
  server.fault(`releases/${manifest.releaseSeq}-${manifestSha}.json`, { type: 'bytes', bytes });
  for (const [hash, objectBytes] of Object.entries(extraObjects)) server.fault(`objects/${hash}.json`, { type: 'bytes', bytes: objectBytes });
  return { manifestSha, pointer };
}

before(async () => { server = await startFixtureServer({ seq: 1 }); });
after(async () => { await server.close(); });
beforeEach(() => {
  storage = createMemoryStorage();
  online = true;
  server.setSeq(1);
  server.clearFaults();
  server.setGzip(false);
  server.requests.length = 0;
});

describe('G1 positive-v1: every shape the #370 builder adds', () => {
  test('activates, keeps each record by ID and answers each lookup query, also offline', async () => {
    const root = path.join(FIXTURE, '..', 'positive-v1');
    const own = await startFixtureServer({ fixture: root, seq: 1 });
    try {
      const make = () => makeClient({ transport: createTransport({ origin: own.origin }) });
      const expected = JSON.parse(readFileSync(path.join(root, 'expected/1.json')));
      const records = JSON.parse(readFileSync(path.join(root, 'expected/1.records.json')));
      assert.equal((await make().update()).status, 'activated');
      const generation = await make().open();
      for (const [collection, rows] of Object.entries(records)) {
        assert.deepEqual(Object.fromEntries((await generation.all(collection)).map((row) => [row.id, row])), rows, collection);
      }
      online = false;
      const offline = await make().open();
      const offered = new Set();
      for (const { selector, ids } of expected.lookupQueries) {
        assert.deepEqual((await offline.query([selector])).map((row) => row.id), ids, canonical(selector));
      }
      for (const [selector, ids] of expected.lookupEntries) for (const id of ids) offered.add(`${selector[0]}/${id}`);
      assert.ok(expected.retired.length >= 5);
      for (const item of expected.retired) {
        const [collection, id] = item.split('/');
        assert.equal((await offline.get(collection, id))._obsolete, true, item);
        assert.ok(!offered.has(item), item);
      }
      for (const item of expected.absent) assert.equal(await offline.get(...item.split('/')), null, item);
    } finally { await own.close(); }
  });
});

describe('pinned G1 fixture', () => {
  test(`bytes are the G1 import ${G1_COMMIT.slice(0, 8)} (SHA256SUMS), imported, not re-derived`, () => {
    const sums = readFileSync(path.join(FIXTURE, '..', 'SHA256SUMS'));
    assert.equal(sha(sums), G1_SHA256SUMS);
    const fixture = JSON.parse(readFileSync(path.join(FIXTURE, '..', 'FIXTURE.json')));
    assert.equal(fixture.base.sha, '9c7174b73eb9b75c6535eb9766376b035ff31390');
    const lines = sums.toString('utf8').trim().split('\n');
    assert.equal(lines.length, 371);
    assert.equal(fixture.policyVersion, 'c2.1-4');
    for (const line of lines) {
      const [hash, file] = line.split(/\s+/u);
      assert.equal(sha(readFileSync(path.join(FIXTURE, '..', file))), hash, file);
    }
  });

  test('objects are content-addressed by the SHA of their exact bytes', () => {
    for (const name of readdirSync(path.join(FIXTURE, 'hosting/content-release/v1/objects'))) {
      assert.equal(`${sha(wire(`objects/${name}`))}.json`, name);
    }
  });

  for (const seq of [1, 2, 3]) {
    test(`golden parity for release ${seq}: records, record hashes, digests and lookup answers`, async () => {
      server.setSeq(seq);
      assert.equal((await makeClient().update()).status, 'activated');
      const generation = await makeClient().open();
      const expected = expectedOf(seq);
      const records = recordsOf(seq);
      assert.equal(generation.manifestSha, expected.manifest.sha256);
      assert.equal(generation.contentVersion, expected.contentVersion);
      for (const [collection, rows] of Object.entries(records)) {
        const actual = await generation.all(collection);
        assert.deepEqual(Object.fromEntries(actual.map((row) => [row.id, row])), rows, collection);
        for (const row of actual) {
          assert.equal(sha(canonical(row)), expected.recordHashes[collection][row.id], `${collection}/${row.id}`);
        }
      }
      for (const { selector, ids } of expected.lookupQueries) {
        assert.deepEqual(await generation.ids([selector]), ids, JSON.stringify(selector));
      }
    });
  }
});

describe('public prayer catalogue and mode', () => {
  test('first visit reads the verified catalogue when local writes fail, without activating', async () => {
    server.setSeq(1);
    storage.faults.setMany = new Error('quota exceeded');
    const client = makeClient();
    const generation = await client.openPublished();
    const catalog = await prayerCatalogFromGeneration(generation);
    assert.equal(catalog.prayers.length, manifestOf(1).collections.prayers.count);
    assert.equal(await client.active(), null);
    const requests = objectGets();
    await prayerCatalogFromGeneration(generation);
    assert.equal(objectGets(), requests);
  });

  for (const seq of [1, 2, 3]) {
    test(`catalogue from generation ${seq} equals the same release's /content-release/v1/public-prayers-v1.json alias`, async () => {
      server.setSeq(seq);
      await makeClient().update();
      const catalog = await prayerCatalogFromGeneration(await makeClient().open());
      const aliasBytes = read(`states/${seq}/content-release/v1/public-prayers-v1.json`);
      await verifyAliasBytes(aliasBytes, await makeClient().open(), expectedOf(seq).alias);
      const legacy = await fetch(new URL('/public-prayers-v1.json', server.origin));
      const legacyBytes = Buffer.from(await legacy.arrayBuffer());
      assert.equal(legacyBytes.length, expectedOf(seq).legacyAlias.bytes);
      assert.equal(sha(legacyBytes), expectedOf(seq).legacyAlias.sha256);
      const v1Ids = new Set(catalog.prayers.map((prayer) => prayer.id));
      assert.equal(JSON.parse(legacyBytes).prayers.filter((prayer) => !v1Ids.has(prayer.id)).length, 3);
      assert.equal(aliasBytes.at(-1), 10);
      const { releaseSeq, contentVersion, ...legacyShape } = catalog;
      assert.equal(releaseSeq, seq);
      assert.equal(contentVersion, manifestOf(seq).contentVersion);
      assert.equal(canonical(legacyShape), aliasBytes.subarray(0, -1).toString('utf8'));
      assert.ok(!JSON.stringify(catalog).includes('restricted-canary'));
    });
  }

  test('mode defaults to legacy; v1 only by explicit build mode or allowed opt-in', () => {
    assert.equal(resolveContentReleaseMode({}), 'legacy');
    assert.equal(resolveContentReleaseMode({ buildMode: 'bogus' }), 'legacy');
    assert.equal(resolveContentReleaseMode({ buildMode: 'v1' }), 'v1');
    assert.equal(resolveContentReleaseMode({ readOptIn: () => 'v1' }), 'legacy', 'opt-in ignored unless the build allows it');
    assert.equal(resolveContentReleaseMode({ allowOptIn: true, readOptIn: () => 'v1' }), 'v1');
    assert.equal(resolveContentReleaseMode({ buildMode: 'v1', allowOptIn: true, readOptIn: () => 'legacy' }), 'legacy');
    assert.equal(resolveContentReleaseMode({ allowOptIn: true, readOptIn: () => { throw new Error('blocked'); } }), 'legacy');
  });
});

describe('codec and strict JCS', () => {
  test('rejects invalid UTF-8, BOM, whitespace, duplicate keys and final LF', () => {
    for (const bytes of [Buffer.from([0x7b, 0xff, 0x7d]), Buffer.from('﻿{}'), Buffer.from('{ }'),
      Buffer.from('{"a":1,"a":1}'), Buffer.from('{"a":1}\n'), Buffer.from('{"b":1,"a":2}'), Buffer.from('{"a":1.0}')]) {
      assert.throws(() => parseCanonicalBytes(new Uint8Array(bytes)), (error) => [ERR.utf8, ERR.jcs].includes(error.code));
    }
  });

  test('round trips a shard and rejects a malformed string table', () => {
    const long = 'x'.repeat(40);
    const packet = encodeShard('days', '00', [['b', { id: 'b', t: long }], ['a', { id: 'a', t: long, s: 'short' }]]);
    assert.deepEqual(packet.strings, [long]);
    assert.deepEqual(decodeShard(packet, { collection: 'days', partition: '00' }).b, { id: 'b', t: long });
    const bad = (mutate) => {
      const copy = structuredClone(packet);
      mutate(copy);
      assert.throws(() => decodeShard(copy, { collection: 'days', partition: '00' }), (error) => error.code === ERR.codec);
    };
    bad((copy) => copy.strings.push('y'.repeat(40))); // unused entry
    bad((copy) => { copy.docs.a.t = '\u00017'; }); // out of range
    bad((copy) => { copy.docs.a.t = '\u000100'; }); // leading zero
    bad((copy) => { copy.docs.a.t = long; }); // long literal
    bad((copy) => { copy.docs.a.id = 'z'; }); // ID differs from key
    bad((copy) => { copy.strings[0] = 'short'; });
    assert.throws(() => decodeShard({ ...packet, codecVersion: 2 }, { collection: 'days', partition: '00' }),
      (error) => error.code === ERR.codec);
  });

  test('N+2 compensation restores N content version, N+1 differs', () => {
    assert.equal(manifestOf(3).contentVersion, manifestOf(1).contentVersion);
    assert.notEqual(manifestOf(2).contentVersion, manifestOf(1).contentVersion);
  });
});

describe('cold, warm and offline', () => {
  test('cold install activates N and reads every B2 selector family from one generation', async () => {
    const result = await makeClient().update();
    assert.equal(result.status, 'activated');
    assert.equal(result.releaseSeq, 1);
    const generation = await makeClient().open();
    assert.equal(generation.releaseSeq, 1);
    const day = (await generation.query(daysByDate('09.12')))[0];
    assert.equal(day.id, 'fixture-day');
    assert.match(day.laudesAnt1, /Першая версія/u);
    assert.deepEqual((await generation.query(daysByPeriod('advent', 2, 3))).map((row) => row.id),
      ['fixture-numeric']);
    assert.equal((await generation.periodDay('advent', 2, 3)).id, 'fixture-numeric');
    assert.equal((await generation.periodDay('advent', '2', '4')).id, 'fixture-string');
    assert.deepEqual((await generation.query(daysByFeast('fixture'))).map((row) => row.id), ['fixture-feast']);
    assert.deepEqual((await generation.query(properTextsByDate('09.12'))).map((row) => row.id), ['fixture-proper']);
    assert.deepEqual((await generation.query(readingsBySpec({ field: '_dayIds', value: 'fixture-numeric' })))
      .map((row) => row.id), ['fixture-readings']);
    assert.deepEqual((await generation.query(readingsBySpec({ field: 'period',
      value: { _periodType: 'advent', _periodWeekNumber: null, _dayOfWeek: '3' } }))).map((row) => row.id), ['fixture-readings']);
    assert.deepEqual(await generation.query(daysByDate('31.02')), [], 'missing selector is an empty result');
    assert.equal((await generation.get('days', 'office-for-dead')).id, 'office-for-dead');
    assert.equal(await generation.get('days', 'no-such-day'), null);
    assert.equal((await generation.all('prayers')).length, 1, 'public catalogue only, no canaries');
    assert.ok(!JSON.stringify(await generation.all('prayerCategories')).includes('restricted-canary'));
  });

  test('warm start: same seq costs one pointer GET and zero object GETs', async () => {
    await makeClient().update();
    const start = server.requests.length;
    const result = await makeClient().update();
    assert.equal(result.status, 'current');
    assert.deepEqual(pathsSince(start), ['current.json']);
    const generation = await makeClient().open();
    await generation.query(daysByDate('09.12'));
    assert.deepEqual(pathsSince(start), ['current.json'], 'reads come from the installed generation');
  });

  test('offline: the installed nine-day window reads without network; uninstalled objects fail clearly', async () => {
    await makeClient().update();
    online = false;
    await server.close();
    try {
      const generation = await makeClient().open();
      assert.equal((await generation.query(daysByDate('09.12')))[0].id, 'fixture-day');
      assert.equal((await generation.all('liturgicalCelebrations'))[0].id, 'fixture-celebration');
      await rejectsCode(makeClient().update(), ERR.transport);
      assert.equal((await storage.getMany([ACTIVE_KEY]))[ACTIVE_KEY].releaseSeq, 1);
    } finally {
      server = await startFixtureServer({ seq: 1, log: server.requests });
    }
  });

  test('outside the installed window an offline read fails clearly (no partial or Firestore answer)', async () => {
    const june = () => new Date(2026, 5, 10, 12);
    await makeClient({ now: june }).update();
    const active = (await storage.getMany([ACTIVE_KEY]))[ACTIVE_KEY];
    const partition = (Number.parseInt(sha('fixture-day').slice(0, 2), 16) >> 2).toString(16).padStart(2, '0');
    const dayShard = manifestOf(1).collections.days.objects.find((ref) => ref.partition === partition).sha256;
    assert.ok(!active.objects.includes(dayShard), 'the 09.12 day shard is not in a June window');
    online = false;
    await rejectsCode((await makeClient({ now: june }).open()).query(daysByDate('09.12')), ERR.missing);
    online = true;
    assert.equal((await (await makeClient({ now: june }).open()).query(daysByDate('09.12')))[0].id, 'fixture-day',
      'online, the same pinned generation fetches the verified object on demand');
  });

  test('window is yesterday, today and seven days ahead', () => {
    const dates = windowDates(new Date(2026, 11, 31, 23, 59));
    assert.equal(dates.length, 9);
    assert.equal(dates[0].getDate(), 30);
    assert.equal(dates.at(-1).getMonth(), 0);
    assert.equal(dates.at(-1).getDate(), 7);
  });

  test('no verified generation and disabled mode are explicit errors with no network or Firestore fallback', async () => {
    await rejectsCode(makeClient().open(), ERR.noGeneration);
    const disabled = makeClient({ enabled: () => false });
    assert.deepEqual(await disabled.update(), { status: 'disabled' });
    await rejectsCode(disabled.open(), ERR.disabled);
    assert.equal(server.requests.length, 0);
  });
});

describe('release chain N → N+1 → N+2', () => {
  test('update reuses unchanged objects and compensation downloads nothing new', async () => {
    await makeClient().update();
    const pinned = await makeClient().open();
    const baseline = objectGets();
    server.setSeq(2);
    const second = await makeClient().update();
    assert.equal(second.status, 'activated');
    assert.equal(second.previousSeq, 1);
    assert.equal(objectGets() - baseline, 1, 'only the changed days shard is fetched');
    assert.deepEqual(server.requests.filter((item) => item.path.includes('/objects/')).slice(baseline)
      .map((item) => item.path.split('/').at(-1).replace('.json', '')), expectedOf(2).delta.newObjects);
    const updated = await makeClient().open();
    assert.match((await updated.query(daysByDate('09.12')))[0].laudesAnt1, /Другая версія/u);
    assert.match((await pinned.query(daysByDate('09.12')))[0].laudesAnt1, /Першая версія/u,
      'an operation pinned to N never sees N+1 records');

    server.setSeq(3);
    const before3 = objectGets();
    const third = await makeClient().update();
    assert.equal(third.status, 'activated');
    assert.equal(objectGets() - before3, 0, 'N+2 restores N content from retained objects');
    const restored = await makeClient().open();
    assert.equal(restored.contentVersion, manifestOf(1).contentVersion);
    assert.equal((await storage.getMany([ACTIVE_KEY]))[ACTIVE_KEY].restoresReleaseSeq, 1);
    assert.match((await restored.query(daysByDate('09.12')))[0].laudesAnt1, /Першая версія/u);
  });

  test('a client may skip from N to N+2 without the intermediate parent', async () => {
    await makeClient().update();
    server.setSeq(3);
    assert.equal((await makeClient().update()).status, 'activated');
    assert.equal((await makeClient().open()).releaseSeq, 3);
  });

  test('an older pointer is ignored after a newer activation', async () => {
    server.setSeq(2);
    await makeClient().update();
    server.setSeq(1);
    const result = await makeClient().update();
    assert.equal(result.status, 'stale-ignored');
    assert.equal((await makeClient().open()).releaseSeq, 2);
  });

  test('same seq with a different manifest SHA is a conflict and keeps the active generation', async () => {
    await makeClient().update();
    forge(1, (manifest) => { manifest.publishedAt = '2026-12-09T00:00:09.000Z'; });
    await rejectsCode(makeClient().update(), ERR.conflict);
    assert.equal((await makeClient().open()).manifestSha, pointerOf(1).manifest.sha256);
  });

  test('garbage collection keeps the active and previous manifests only', async () => {
    await makeClient().update();
    server.setSeq(2);
    await makeClient().update();
    server.setSeq(3);
    const third = await makeClient().update();
    const manifests = [...storage.data.keys()].filter((key) => key.startsWith('manifest:'));
    assert.equal(manifests.length, 2);
    assert.ok(third.removed >= 1);
  });
});

describe('rejection keeps the previous complete generation', () => {
  const cases = [
    ['corrupt object bytes', ERR.length, () => {
      const target = manifestOf(2).collections.days.objects.find((ref) => !manifestOf(1).collections.days.objects
        .some((old) => old.sha256 === ref.sha256));
      server.fault(`objects/${target.sha256}.json`, { type: 'bytes', bytes: Buffer.from('{"tampered":true}') });
    }],
    ['same-length corrupt bytes', ERR.hash, () => {
      const target = manifestOf(2).collections.days.objects.find((ref) => !manifestOf(1).collections.days.objects
        .some((old) => old.sha256 === ref.sha256));
      const bytes = Buffer.from(wire(`objects/${target.sha256}.json`));
      bytes[bytes.length - 3] ^= 1;
      server.fault(`objects/${target.sha256}.json`, { type: 'bytes', bytes });
    }],
    ['SPA HTML instead of JSON', ERR.contentType, () => server.fault('*', { type: 'html' })],
    ['404 manifest', ERR.missing, () => server.fault(`releases/2-${pointerOf(2).manifest.sha256}.json`, { type: 'status', status: 404 })],
    ['HTTP 500', ERR.http, () => server.fault('current.json', { type: 'status', status: 500 })],
    ['redirect', ERR.transport, () => server.fault('current.json', { type: 'redirect', location: 'https://example.invalid/x' })],
    ['oversized pointer', ERR.oversize, () => server.fault('current.json', { type: 'bytes', bytes: Buffer.alloc(5000, 32) })],
    ['unknown codec', ERR.unsupported, () => forge(2, (manifest) => { manifest.requires.codecVersions = [1, 2]; })],
    ['newer reader required', ERR.unsupported, () => forge(2, (manifest) => { manifest.requires.minReaderVersion = 2; })],
    ['unknown liturgyDataVersion', ERR.unsupported, () => forge(2, (manifest) => { manifest.requires.liturgyDataVersion = 2; })],
    ['unknown field inside parent', ERR.schema, () => forge(2, (manifest) => { manifest.parent.signature = 'x'; })],
    ['collection outside the V1 allowlist', ERR.schema, () => forge(2, (manifest) => { manifest.collections.songs = manifest.collections.days; })],
    ['contentVersion mismatch', ERR.digest, () => forge(2, (manifest) => { manifest.contentVersion = '0'.repeat(64); })],
    ['collection digest mismatch', ERR.digest, () => forge(2, (manifest) => {
      manifest.collections.prayers.digest = '1'.repeat(64);
      // keep contentVersion consistent so only the digest check can fail
      const versions = Object.fromEntries(Object.entries(manifest.collections).map(([name, value]) => [name, value.digest]));
      manifest.contentVersion = sha(canonical({ collections: versions, catalogTagRevision: manifest.catalogTagRevision ?? null }));
    })],
    ['dangling lookup reference', ERR.dangling, () => {
      const lookup = JSON.parse(wire(`objects/${manifestOf(2).lookup.sha256}.json`));
      lookup.entries.unshift([['days', 'date', '00.00'], ['ghost-day-not-in-release']]);
      lookup.entries.sort((a, b) => (canonical(a[0]) < canonical(b[0]) ? -1 : 1));
      const bytes = Buffer.from(canonical(lookup));
      const hash = sha(bytes);
      forge(2, (manifest) => { manifest.lookup = { sha256: hash, bytes: bytes.length }; }, { [hash]: bytes });
    }],
    ['dangling lookup ID inside an existing partition', ERR.dangling, () => {
      const lookup = JSON.parse(wire(`objects/${manifestOf(2).lookup.sha256}.json`));
      const dayRef = manifestOf(2).collections.days.objects.find((ref) => ref.count >= 1);
      let ghost;
      for (let index = 0; !ghost; index += 1) {
        const candidate = `ghost-${index}`;
        const partition = (Number.parseInt(sha(candidate).slice(0, 2), 16) >> 2).toString(16).padStart(2, '0');
        if (partition === dayRef.partition) ghost = candidate;
      }
      const entry = lookup.entries.find(([selector]) => canonical(selector) === canonical(['days', 'date', '09.12']));
      entry[1] = [...entry[1], ghost].sort();
      const bytes = Buffer.from(canonical(lookup));
      const hash = sha(bytes);
      forge(2, (manifest) => { manifest.lookup = { sha256: hash, bytes: bytes.length }; }, { [hash]: bytes });
    }],
    ['unsorted lookup', ERR.lookup, () => {
      const lookup = JSON.parse(wire(`objects/${manifestOf(2).lookup.sha256}.json`));
      lookup.entries.reverse();
      const bytes = Buffer.from(canonical(lookup));
      const hash = sha(bytes);
      forge(2, (manifest) => { manifest.lookup = { sha256: hash, bytes: bytes.length }; }, { [hash]: bytes });
    }],
    ['non-JCS object with matching hash', ERR.jcs, () => {
      const ref = manifestOf(2).collections.invitatoriums.objects[0];
      const bytes = Buffer.from(`${wire(`objects/${ref.sha256}.json`)} `);
      const hash = sha(bytes);
      forge(2, (manifest) => {
        manifest.collections.invitatoriums.objects[0] = { ...ref, sha256: hash, bytes: bytes.length };
      }, { [hash]: bytes });
    }],
    ['invalid UTF-8 object with matching hash', ERR.utf8, () => {
      const ref = manifestOf(2).collections.invitatoriums.objects[0];
      const bytes = Buffer.concat([wire(`objects/${ref.sha256}.json`).subarray(0, 10), Buffer.from([0xc3, 0x28]),
        wire(`objects/${ref.sha256}.json`).subarray(10)]);
      const hash = sha(bytes);
      forge(2, (manifest) => {
        manifest.collections.invitatoriums.objects[0] = { ...ref, sha256: hash, bytes: bytes.length };
      }, { [hash]: bytes });
    }],
    ['object declared over 2 MiB', ERR.schema, () => forge(2, (manifest) => {
      manifest.collections.invitatoriums.objects[0].bytes = 2 * 1024 * 1024 + 1;
    })],
    ['wrong partition descriptor', ERR.schema, () => forge(2, (manifest) => {
      manifest.collections.invitatoriums.objects[0].partition = '01';
    })],
    ['count mismatch', ERR.count, () => forge(2, (manifest) => {
      manifest.collections.invitatoriums.count = 2;
    })],
  ];
  for (const [name, code, inject] of cases) {
    test(name, async () => {
      await makeClient().update();
      server.setSeq(2);
      inject();
      await rejectsCode(makeClient().update(), code);
      const generation = await makeClient().open();
      assert.equal(generation.releaseSeq, 1);
      assert.match((await generation.query(daysByDate('09.12')))[0].laudesAnt1, /Першая версія/u);
    });
  }
});

describe('activation, tabs and local integrity', () => {
  test('interrupted activation keeps N; the retry resumes without refetching verified objects', async () => {
    await makeClient().update();
    server.setSeq(2);
    storage.faults.commit = new Error('Tab closed during activation');
    await assert.rejects(makeClient().update(), /Tab closed/u);
    assert.equal((await makeClient().open()).releaseSeq, 1);
    storage.faults.commit = null;
    const before = objectGets();
    assert.equal((await makeClient().update()).status, 'activated');
    assert.equal(objectGets() - before, 0, 'staged content-addressed objects are reused');
    assert.equal((await makeClient().open()).releaseSeq, 2);
  });

  test('network failure during staging keeps N', async () => {
    await makeClient().update();
    server.setSeq(2);
    server.fault('*', { type: 'reset' });
    server.fault('current.json', null);
    const pointer = pointerOf(2);
    server.fault(`releases/2-${pointer.manifest.sha256}.json`, null);
    await rejectsCode(makeClient().update(), ERR.transport);
    assert.equal((await makeClient().open()).releaseSeq, 1);
  });

  test('two tabs: one activation, the other is busy or superseded, both read the same generation', async () => {
    const locks = memoryLocks();
    const [first, second] = await Promise.all([makeClient({ locks }).update(), makeClient({ locks }).update()]);
    assert.deepEqual([first.status, second.status].sort(), ['activated', 'busy']);
    const results = await Promise.all([makeClient().update(), makeClient().update()]);
    assert.ok(results.every((result) => ['current', 'busy'].includes(result.status)));
    const separateLocks = await Promise.all([
      (async () => { server.setSeq(2); return makeClient().update(); })(),
      makeClient().update(),
    ]);
    assert.ok(separateLocks.some((result) => result.status === 'activated'));
    assert.ok(separateLocks.every((result) => ['activated', 'superseded', 'current'].includes(result.status)));
    assert.equal((await makeClient().open()).releaseSeq, 2);
  });

  test('a corrupted local object is detected and repaired from the immutable URL', async () => {
    await makeClient().update();
    const ref = manifestOf(1).collections.invitatoriums.objects[0];
    storage.data.set(objectKey(ref.sha256), '{"codecVersion":1}');
    const before = objectGets();
    const rows = await (await makeClient().open()).all('invitatoriums');
    assert.equal(rows[0].id, 'fixture-invitatorium');
    assert.equal(objectGets() - before, 1);
  });

  test('gzip transfer: integrity is checked on decoded bytes', async () => {
    server.setGzip(true);
    assert.equal((await makeClient().update()).status, 'activated');
  });

  test('identical concurrent GETs are shared', async () => {
    const transport = createTransport({ origin: server.origin });
    const [a, b] = await Promise.all([
      transport.fetchBytes('current.json', { maxBytes: 4096, revalidate: true }),
      transport.fetchBytes('current.json', { maxBytes: 4096, revalidate: true }),
    ]);
    assert.equal(a, b);
    assert.equal(server.requests.length, 1);
  });

  test('transport refuses paths outside the trusted root and non-HTTPS origins', async () => {
    const transport = createTransport({ origin: server.origin });
    await rejectsCode(transport.fetchBytes('../public-prayers-v1.json', { maxBytes: 10 }), ERR.transport);
    assert.throws(() => createTransport({ origin: 'http://malitounik.example' }), (error) => error.code === ERR.transport);
  });

  test('pointer and manifest verification are independent of the network layer', async () => {
    const pointer = readPointer(new Uint8Array(pointerBytesOf(2)));
    const { manifest } = await verifyManifest(new Uint8Array(wire(`releases/2-${pointer.manifest.sha256}.json`)), pointer);
    assert.equal(manifest.parent.releaseSeq, 1);
  });
});

describe('poisoned immutable HTTP cache', () => {
  for (const [name, poison] of [
    ['404', () => new globalThis.Response('Not found', { status: 404 })],
    ['SPA HTML', () => new globalThis.Response('<!doctype html>', { status: 200, headers: { 'Content-Type': 'text/html' } })],
    ['truncated body', () => new globalThis.Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } })],
  ]) {
    test(`${name}: one cache-bypassing retry per immutable file, then activation`, async () => {
      server.setSeq(1);
      const modes = new Map();
      const fetchImpl = async (url, init) => {
        const list = modes.get(url) ?? modes.set(url, []).get(url);
        list.push(init.cache);
        return url.endsWith('current.json') || init.cache === 'reload' ? fetch(url) : poison();
      };
      const client = createContentReleaseClient({
        transport: createTransport({ origin: server.origin, fetchImpl }), storage: createMemoryStorage(),
        locks: null, channel: null, now: () => new Date(2026, 11, 10, 12),
      });
      assert.equal((await client.update()).status, 'activated');
      for (const [url, list] of modes) {
        assert.deepEqual(list, url.endsWith('current.json') ? ['no-cache'] : ['default', 'reload'], url);
      }
    });
  }

  test('a network error is not repeated with the cache bypassed', async () => {
    let calls = 0;
    const transport = createTransport({ origin: server.origin, fetchImpl: async () => { calls += 1; throw new TypeError('offline'); } });
    const client = createContentReleaseClient({ transport, storage: createMemoryStorage(), locks: null, channel: null });
    await assert.rejects(client.update(), { code: ERR.transport });
    assert.equal(calls, 1);
  });
});

test('release reads survive a slow IndexedDB open; an ordinary cache read still gives up early', async () => {
  const slowDatabase = {
    databases: async () => [],
    open() {
      const request = {};
      setTimeout(() => {
        const rows = new Map([['active', JSON.stringify({ releaseSeq: 7 })]]);
        request.result = {
          close() {},
          transaction() {
            const transaction = { abort() {}, objectStore: () => ({ get(key) {
              const get = {};
              setTimeout(() => { get.result = rows.get(key); get.onsuccess?.(); transaction.oncomplete?.(); });
              return get;
            } }) };
            return transaction;
          },
        };
        request.onsuccess();
      }, 900);
      return request;
    },
  };
  const client = createContentReleaseClient({
    transport: {}, storage: createContentCacheStorage('slow', slowDatabase), locks: null, channel: null,
  });
  assert.deepEqual(await client.active(), { releaseSeq: 7 });
  await assert.rejects(createContentCacheStorage('slow', slowDatabase).getMany(['active']), /open timed out/u);
});
