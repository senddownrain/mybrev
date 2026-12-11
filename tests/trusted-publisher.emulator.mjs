import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { Timestamp } from '@google-cloud/firestore';
import { describeDocuments, storedDocument } from '../scripts/content/lib/app-content.mjs';
import { parseCanonical, sha256 } from '../scripts/content/publisher/canonical.mjs';
import {
  builderSnapshot, CONTROL_PATHS, C12B_PROFILE, emulatorBuilder, openPublisherEmulator,
  PROFILE_PATH, readPublisherSnapshot, sameFrozenSource,
} from '../scripts/content/publisher/emulator-snapshot.mjs';
import {
  advanceReleaseBarrier, assertReleaseOwner, BARRIER_PATH, checkReleaseBarrier, readReleaseBarrier, refenceBarrier, reserveBarrier,
} from '../scripts/content/publisher/release-barrier.mjs';

const root = new URL('../outputs/c12b/', import.meta.url);
const fixtureSha = '3ee95d09719476de901c817d7df6556abcb811f9bc132a852f72e31ac04b71e1';
const fixtureBytes = readFileSync(new URL('source-synthetic-input-1.json', root));
assert.equal(sha256(fixtureBytes), fixtureSha);
assert.equal(fixtureBytes.at(-1), 10);
const fixture = parseCanonical(fixtureBytes.subarray(0, -1));
const initialBarrier = Object.freeze({ schemaVersion: 1, revision: 1, fence: 0, directWritesFrozen: false, owner: null });
const owner = Object.freeze({ approvedSha: 'a'.repeat(64), releaseSeq: 2 });
const dayPath = 'days/advent-w2-d4';
const paths = ['days', 'liturgicalCalendarMeta'];
const failure = (code) => (error) => error.code === code;

function seedValue(value) {
  if (Array.isArray(value)) return value.map(seedValue);
  if (value?.__firestoreType === 'timestamp') return new Timestamp(value.seconds, value.nanoseconds);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, seedValue(v)]));
  return value;
}

async function seed(t) {
  const db = openPublisherEmulator('demo-c12b-' + randomBytes(5).toString('hex'));
  t.after(() => db.terminate());
  const batch = db.batch();
  for (const [path, { data }] of Object.entries(fixture.documents)) batch.create(db.doc(path), seedValue(data));
  const guardInventory = {};
  for (const [collection, rows] of Object.entries(fixture.snapshot.guards.exclusions)) {
    guardInventory[collection] = rows.length;
    for (const { id, ...data } of rows) batch.create(db.doc(collection + '/' + id), data);
  }
  const { access, accessMode, publicTags, legacyTags } = CONTROL_PATHS;
  batch.create(db.doc(access), { version: 1, lockUid: '' });
  batch.create(db.doc(accessMode), { mode: 'canonical' });
  batch.create(db.doc(publicTags), { revision: 1 });
  batch.create(db.doc(legacyTags), { revision: 1 });
  batch.create(db.doc(BARRIER_PATH), initialBarrier);
  batch.create(db.doc(PROFILE_PATH), { profile: C12B_PROFILE, fixtureSha, guardInventory });
  const legacy = {};
  for (const collection of paths) {
    const docs = Object.values(fixture.documents).map(({ data }) => data)
      .filter(({ id }) => Object.hasOwn(fixture.documents, collection + '/' + id))
      .map((data) => storedDocument(data.id, data));
    const { hashes, sizes, ...summary } = describeDocuments(docs);
    batch.create(db.doc('contentManifest/' + collection), { hashes, sizes, digest: summary.digest, version: 1 });
    legacy[collection] = { ...summary, version: 1 };
  }
  batch.create(db.doc('contentManifest/current'), { schemaVersion: 1, contentVersion: 1, collections: legacy });
  await batch.commit();
  return db;
}

test('Firestore proves one readTime for all 13 collections, controls and four exclusion projections', async (t) => {
  const db = await seed(t);
  const read = await readPublisherSnapshot(db, fixtureSha);
  assert.equal(read.method, 'firestore-read-only-transaction');
  assert.deepEqual(read.baseline.inventory, fixture.snapshot.inventory);
  assert.deepEqual(read.barrier, initialBarrier);
  assert.equal(Object.keys(read.baseline.guards).length, 4);
  const built = emulatorBuilder.buildArtifacts({ ...builderSnapshot(read), release: fixture.release });
  assert.equal(built.manifest, emulatorBuilder.buildArtifacts(fixture).manifest);
  await db.doc('protectedCategories/cat-protected').delete();
  await assert.rejects(readPublisherSnapshot(db, fixtureSha), /Incomplete synthetic exclusion source/u);
});

test('an atomic writer bumps once, and reserve fences both concurrent editors and an expired owner', async (t) => {
  const db = await seed(t);
  const change = () => db.runTransaction(async (tx) => {
    const ticket = await checkReleaseBarrier(tx, db);
    tx.update(db.doc(dayPath), { laudesAnt1: '<p>Fixture editor revision.</p>' });
    advanceReleaseBarrier(tx, ticket);
  });
  const before = await readPublisherSnapshot(db, fixtureSha);
  await assert.rejects(db.runTransaction(async (tx) => {
    const ticket = await checkReleaseBarrier(tx, db);
    advanceReleaseBarrier(tx, ticket);
    advanceReleaseBarrier(tx, ticket);
  }), /ticket/u);
  const afterAbort = await readPublisherSnapshot(db, fixtureSha);
  assert.equal(before.baselineSha, afterAbort.baselineSha);
  await change();
  await assert.rejects(db.runTransaction(async (tx) => {
    const { barrier } = await readReleaseBarrier(tx, db);
    reserveBarrier(barrier, before.barrier, owner);
  }), failure('conflict'));
  const fresh = await readPublisherSnapshot(db, fixtureSha);
  const reserved = await db.runTransaction(async (tx) => {
    const { barrier, ref } = await readReleaseBarrier(tx, db);
    const next = reserveBarrier(barrier, fresh.barrier, owner);
    tx.set(ref, next);
    return next;
  });
  await assert.rejects(change(), failure('conflict'));
  const frozen = await readPublisherSnapshot(db, fixtureSha);
  assert.ok(sameFrozenSource(fresh, frozen));
  const newer = await db.runTransaction(async (tx) => {
    const { barrier, ref } = await readReleaseBarrier(tx, db);
    const next = refenceBarrier(barrier, reserved);
    tx.set(ref, next);
    return next;
  });
  assert.throws(() => assertReleaseOwner(newer, reserved), failure('conflict'));
  // An isolated unguarded write is still possible via the Emulator Admin transport.
  await db.doc('days/emulator-out-of-band').set({ _date: '09.12' });
  assert.equal(sameFrozenSource(fresh, await readPublisherSnapshot(db, fixtureSha)), false);
});
