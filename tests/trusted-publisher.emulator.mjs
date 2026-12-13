import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { parseCanonical, sha256 } from '../scripts/content/publisher/canonical.mjs';
import { seedPublisherEmulator } from '../scripts/content/publisher/emulator-fixture.mjs';
import {
  builderSnapshot, C12B_PROFILE, emulatorBuilder, openPublisherEmulator, readPublisherSnapshot, sameFrozenSource,
} from '../scripts/content/publisher/emulator-snapshot.mjs';
import { emulatorProfile } from '../scripts/content/publisher/emulator-profile.mjs';
import { applyEmulatorRelease, planEmulatorRelease } from '../scripts/content/publisher/emulator-publication.mjs';
import { openLocalStore, readSnapshot } from '../scripts/content/publisher/local-store.mjs';
import {
  advanceReleaseBarrier, assertReleaseOwner, BARRIER_PATH, checkReleaseBarrier, finalizeBarrier,
  readReleaseBarrier, refenceBarrier, reserveBarrier,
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
const failure = (code) => (error) => error.code === code;

test('Firestore SDK retries the same transaction wrapper with a fresh barrier ticket', async (t) => {
  const db = await seed(t);
  const day = db.doc(dayPath);
  let firstTx;
  let interruptedTicket;
  let attempts = 0;
  await db.runTransaction(async (tx) => {
    attempts++;
    const ticket = await checkReleaseBarrier(tx, db);
    if (attempts === 1) {
      firstTx = tx;
      interruptedTicket = ticket;
      tx.update(day, { laudesPs1: 'aborted attempt' });
      throw Object.assign(new Error('synthetic SDK ABORTED'), { code: 10 });
    }
    assert.equal(tx, firstTx);
    assert.throws(() => advanceReleaseBarrier(tx, interruptedTicket), /ticket/u);
    tx.update(day, { laudesAnt1: '<p>Committed retry.</p>' });
    advanceReleaseBarrier(tx, ticket);
  }, { maxAttempts: 2 });
  assert.equal(attempts, 2);
  const after = await readPublisherSnapshot(db, fixtureSha);
  assert.equal(after.barrier.revision, initialBarrier.revision + 1);
  assert.equal(after.baseline.documents[dayPath].data.laudesAnt1, '<p>Committed retry.</p>');
  assert.equal(after.baseline.documents[dayPath].data.laudesPs1, fixture.documents[dayPath].data.laudesPs1);
});

test('pinned G4 writer and C1 Publisher interoperate on the same global and grouped revisions', async (t) => {
  const bytes = readFileSync(new URL('g4-release-barrier.mjs', root));
  assert.equal(sha256(bytes), 'bbcaa53abefd3f956f3f05f0a5a77f5607f5efdde00a4f9f6512e1f8d3a8949a');
  // Resolve the original G4 dependency from this checkout; exercise the
  // verified G4 module without installing a duplicate production writer.
  const policyPath = new URL('../src/utils/accessSetsV2Policy.mjs', import.meta.url).href;
  const moduleSource = bytes.toString('utf8').replace('../../src/utils/accessSetsV2Policy.mjs', policyPath);
  const g4 = await import('data:text/javascript;base64,' + Buffer.from(moduleSource).toString('base64'));
  assert.equal(g4.RELEASE_BARRIER_PATH, BARRIER_PATH);
  const db = await seed(t);
  const group = db.doc('priestContentControl/publicPrayerTags');
  const edit = () => g4.writeWithReleaseBarrier(db, async (tx) => {
    const revision = (await tx.get(group)).get('revision');
    tx.update(group, { revision: revision + 1n });
  });
  const baseline = (await readPublisherSnapshot(db, fixtureSha)).barrier;
  await edit();
  const freeze = (expected) => db.runTransaction(async (tx) => {
    const { barrier, ref } = await readReleaseBarrier(tx, db);
    const reserved = reserveBarrier(barrier, expected, owner);
    tx.set(ref, reserved);
    return reserved;
  });
  await assert.rejects(freeze(baseline), failure('conflict'));
  const written = await readPublisherSnapshot(db, fixtureSha);
  const reserved = await freeze(written.barrier);
  await assert.rejects(edit(), failure('release-writes-frozen'));
  assert.equal((await group.get()).get('revision'), 2n);
  assert.equal((await readPublisherSnapshot(db, fixtureSha)).barrier.revision, baseline.revision + 1);
  await db.runTransaction(async (tx) => {
    const { barrier, ref } = await readReleaseBarrier(tx, db);
    tx.set(ref, finalizeBarrier(barrier, reserved));
  });
  await edit();
  assert.equal((await group.get()).get('revision'), 3n);
  assert.equal((await readPublisherSnapshot(db, fixtureSha)).barrier.revision, baseline.revision + 2);
});

async function seed(t) {
  const db = openPublisherEmulator('demo-c12b-' + randomBytes(5).toString('hex'));
  t.after(() => db.terminate());
  await seedPublisherEmulator(db, fixtureBytes);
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
  assert.equal(sha256(built.manifest), '95923422c8aff53ec8b30ab92dbbbfc6ef26a8cccf58b93c07ea4f2be7ef4708');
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
  await assert.rejects(db.runTransaction(async (tx) => {
    const obsolete = await checkReleaseBarrier(tx, db);
    await checkReleaseBarrier(tx, db);
    advanceReleaseBarrier(tx, obsolete);
  }), /ticket/u);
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

test('one Publisher commits a SAFE CONTENT PATCH, resumes a lost acknowledgement and compensates', async (t) => {
  const db = await seed(t);
  const profile = emulatorProfile(fixture);
  const dir = mkdtempSync(join(tmpdir(), 'publisher-c12b-'));
  const path = join(dir, 'state.sqlite');
  const open = () => openLocalStore(path, 'emu-release', { create: true, profile });
  let store = open();
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const implementation = 'b'.repeat(64);
  const task = { schemaVersion: 1, edits: [
    { path: dayPath, kind: 'set', field: 'laudesAnt1', value: '<p>Fixture antiphon revision.</p>' },
    { path: 'liturgicalCalendarMeta/current', kind: 'set', field: 'notesRevision', value: 1 },
  ] };
  const begin = await readPublisherSnapshot(db, fixtureSha);
  const sealed = await planEmulatorRelease(db, store, fixture, implementation, { task });
  assert.equal((await readPublisherSnapshot(db, fixtureSha)).baselineSha, begin.baselineSha);
  const apply = ({ plan, approvedSha }, options) =>
    applyEmulatorRelease(db, store, fixture, plan, approvedSha, { apply: true, implementation, ...options });
  await assert.rejects(apply(sealed, { beforeCommit: (step) => {
    if (step === 'op-0') throw new Error('test disconnect after Firestore commit');
  } }), failure('unconfirmed'));
  const half = await readPublisherSnapshot(db, fixtureSha);
  const mutation = half.baseline.documents[dayPath].updateTime;
  assert.equal(half.barrier.revision, begin.barrier.revision + 1);
  assert.equal(store.read((tx) => readSnapshot(tx, store.stateId, profile).cdn.release.releaseSeq), 1);
  store.close();
  store = open();
  await assert.rejects(apply(sealed, { resume: true, beforeCommit: (step) => {
    if (step === 'head') throw new Error('test disconnect before CDN activation');
  } }), failure('unconfirmed'));
  assert.equal(store.read((tx) => readSnapshot(tx, store.stateId, profile).cdn.release.releaseSeq), 1);
  store.close();
  store = open();
  await assert.rejects(apply(sealed, { resume: true, afterCommit: (step) => {
    if (step === 'head') throw new Error('test disconnect after CDN activation');
  } }), failure('unconfirmed'));
  assert.equal(store.read((tx) => readSnapshot(tx, store.stateId, profile).cdn.release.releaseSeq), 2);
  store.close();
  store = open();
  const receipt = await apply(sealed, { resume: true });
  const second = await readPublisherSnapshot(db, fixtureSha);
  assert.equal(receipt.release.releaseSeq, 2);
  assert.deepEqual(second.baseline.documents[dayPath].updateTime, mutation);
  assert.equal(second.barrier.revision, begin.barrier.revision + 3);
  assert.equal(second.barrier.owner, null);
  assert.equal(second.baseline.controls['contentManifest/days'].data.version, 2);
  assert.equal(second.baseline.controls['contentManifest/liturgicalCalendarMeta'].data.version, 2);
  const inverse = await planEmulatorRelease(db, store, fixture, implementation, { receiptSha: receipt.approvedSha });
  const compensated = await apply(inverse);
  assert.equal(compensated.release.releaseSeq, 3);
  assert.equal(compensated.release.restoresReleaseSeq, 1);
  assert.equal(compensated.artifacts.contentVersion, 'e9858340c894952a65af6fc21d8ac0af4e37becb4c7e9017898eaf6d005776a9');
  const restored = await readPublisherSnapshot(db, fixtureSha);
  assert.equal(restored.baseline.controls['contentManifest/days'].data.version, 3);
  assert.deepEqual(restored.baseline.documents[dayPath].data, begin.baseline.documents[dayPath].data);
  assert.deepEqual(await apply(sealed), receipt);
  assert.equal((await readPublisherSnapshot(db, fixtureSha)).baselineSha, restored.baselineSha);
  const { inspectEmulatorRetention } = await import('../scripts/content/publisher/emulator-retention.mjs');
  const retention = inspectEmulatorRetention(store, { pins: [1] });
  assert.deepEqual(retention.retained, [1, 2, 3]);
  assert.deepEqual(retention.gcDryRun, []);
});

test('a direct change between plan and freeze blocks the first Firestore edit', async (t) => {
  const db = await seed(t);
  const store = openLocalStore(':memory:', 'emu-stale', { create: true, profile: emulatorProfile(fixture) });
  t.after(() => store.close());
  const implementation = 'b'.repeat(64);
  const task = { schemaVersion: 1, edits: [{ path: dayPath, kind: 'set', field: 'laudesAnt1', value: '<p>Fixture antiphon.</p>' }] };
  const sealed = await planEmulatorRelease(db, store, fixture, implementation, { task });
  const before = await readPublisherSnapshot(db, fixtureSha);
  await db.doc('days/emulator-stale').set({ _date: '09.12' });
  await assert.rejects(applyEmulatorRelease(db, store, fixture, sealed.plan, sealed.approvedSha, { apply: true, implementation }),
    failure('reconciliation-required'));
  const after = await readPublisherSnapshot(db, fixtureSha);
  assert.deepEqual(after.baseline.documents[dayPath], before.baseline.documents[dayPath]);
  assert.equal(after.barrier.revision, before.barrier.revision);
  assert.equal(after.barrier.directWritesFrozen, true);
});

test('live Firestore profile proves bootstrap, resumes the same owner and compensates with a new sequence', async (t) => {
  const db = await seed(t);
  const { authorizeFirestore, createLivePublication, liveProfile, LIVE_HEAD, LIVE_LIMITS, planLiveRelease, readLiveSource } =
    await import('../scripts/content/publisher/firestore-live.mjs');
  const { digest: approvalDigest } = await import('../scripts/content/publisher/canonical.mjs');
  const binding = { target: { projectId: db.projectId, databaseId: '(default)' }, principal: 'isolated-test-principal' };
  const implementation = 'b'.repeat(64);
  const read = () => readLiveSource(db, binding);
  const dir = mkdtempSync(join(tmpdir(), 'c12c-live-'));
  const path = join(dir, 'publisher.sqlite');
  const baseline = { sha: 'a'.repeat(64) };
  const first = await read();
  const open = async (previous, fields) => openLocalStore(path, 'live-contract', {
    create: true, profile: liveProfile(await read(), previous, fields, baseline),
  });
  let store = await open({ release: null, files: {} }, []);
  t.after(() => {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  let hosting;
  const evaluate = (sealed) => {
    const approval = phase => ({ phase, ...binding, planSha: sealed.approvedSha, implementation,
      expiresAt: '2099-01-01T00:00:00.000Z', limits: LIVE_LIMITS });
    const reserveApproval = approval('reserve');
    const reserveSha = approvalDigest(reserveApproval);
    const live = createLivePublication(db, store, sealed.plan, sealed.approvedSha, {
      binding, implementation, checkPreparedHosting: async () => {},
      verifyHosting: async (activate) => {
        if (activate) hosting = sealed.approvedSha;
        assert.equal(hosting, sealed.approvedSha);
        return { status: 'bytes-verified', hosting };
      },
    });
    return {
      live, reserveApproval, reserveSha,
      apply: (resume = false, beforeCommit) => {
        const applyApproval = approval(resume ? 'resume' : 'apply');
        return live.apply({ reserveApproval, reserveSha, applyApproval, applySha: approvalDigest(applyApproval), resume, beforeCommit });
      },
    };
  };
  const bootstrap = planLiveRelease(store, { schemaVersion: 1, edits: [] }, implementation);
  assert.equal(bootstrap.plan.release.releaseSeq, 1);
  assert.equal(bootstrap.plan.release.parent, null);
  assert.deepEqual(bootstrap.plan.operations, []);
  const initial = evaluate(bootstrap);
  const scope = { ...binding, phase: 'reserve', planSha: bootstrap.approvedSha, implementation };
  assert.throws(() => authorizeFirestore(initial.reserveApproval, initial.reserveSha, {
    ...scope, target: { ...binding.target, databaseId: 'other' },
  }), /target/u);
  const wrongBudget = { ...initial.reserveApproval, limits: { ...LIVE_LIMITS, writes: LIVE_LIMITS.writes + 1 } };
  assert.throws(() => authorizeFirestore(wrongBudget, approvalDigest(wrongBudget), scope), /budget/u);
  await assert.rejects(initial.apply(), /reserved Firestore window/u);
  await assert.rejects(initial.live.reserve(initial.reserveApproval, 'f'.repeat(64)), /approval/u);
  await initial.live.reserve(initial.reserveApproval, initial.reserveSha);
  await assert.rejects(initial.apply(false, (step) => { if (step === 'head') throw Error('lost response'); }), /unconfirmed/u);
  assert.equal((await read()).barrier.directWritesFrozen, true);
  const firstReceipt = await initial.apply(true);
  assert.equal(firstReceipt.release.releaseSeq, 1);
  const after = await read();
  assert.deepEqual(after.baseline.documents, first.baseline.documents);
  assert.deepEqual(after.baseline.controls['contentManifest/current'], first.baseline.controls['contentManifest/current']);
  assert.equal(after.baseline.controls[LIVE_HEAD].data.releaseSeq, 1);
  assert.equal(after.barrier.directWritesFrozen, false);

  const fields = [{ path: dayPath, field: 'laudesAnt1' }];
  const task = { schemaVersion: 1, edits: [{ ...fields[0], kind: 'set', value: '<p>Reviewed test antiphon</p>' }] };
  store.close();
  store = await open(bootstrap.candidate.cdn, fields);
  const second = planLiveRelease(store, task, implementation);
  const successor = evaluate(second);
  await successor.live.reserve(successor.reserveApproval, successor.reserveSha);
  const secondReceipt = await successor.apply();
  assert.equal(secondReceipt.release.releaseSeq, 2);
  assert.equal((await db.doc(dayPath).get()).get('laudesAnt1'), task.edits[0].value);

  store.close();
  store = await open(second.candidate.cdn, fields);
  const third = planLiveRelease(store, undefined, implementation, secondReceipt.approvedSha);
  const inverse = evaluate(third);
  await inverse.live.reserve(inverse.reserveApproval, inverse.reserveSha);
  const thirdReceipt = await inverse.apply();
  assert.equal(thirdReceipt.release.releaseSeq, 3);
  assert.equal(thirdReceipt.release.restoresReleaseSeq, 1);
  assert.equal(thirdReceipt.artifacts.contentVersion, firstReceipt.artifacts.contentVersion);
  assert.deepEqual((await read()).baseline.documents[dayPath].data, first.baseline.documents[dayPath].data);
});

test('CLI validates independent approval, applies the one-shard edit, and rejects production target IDs', async (t) => {
  const db = await seed(t);
  const id = 'emu-cli-' + randomBytes(5).toString('hex');
  const dir = fileURLToPath(new URL('../outputs/content-publisher/' + C12B_PROFILE + '/' + id, import.meta.url));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cli = fileURLToPath(new URL('../scripts/content/publisher/cli.mjs', import.meta.url));
  const command = (mode, project, ...args) => spawnSync(process.execPath, [
    cli, mode, '--profile', C12B_PROFILE, '--state', id, '--project', project, ...args,
  ], { encoding: 'utf8', timeout: 60000 });
  const ok = (result) => {
    assert.equal(result.status, 0, result.stderr || String(result.error ?? ''));
    return JSON.parse(result.stdout);
  };
  assert.equal(command('plan', 'ibreviaryby', '--task', 'emulator-antiphon', '--plan', 'forward').status, 1);
  const plan = ok(command('plan', db.projectId, '--task', 'emulator-antiphon', '--plan', 'forward'));
  assert.equal(existsSync(join(dir, 'state.sqlite')), false);
  assert.equal(plan.diff.newObjects.length, 1);
  assert.equal(command('apply', db.projectId, '--plan', 'forward', '--approved-sha', 'f'.repeat(64), '--apply').status, 1);
  assert.equal(existsSync(join(dir, 'state.sqlite')), false);
  const result = command('apply', db.projectId, '--plan', 'forward', '--approved-sha', plan.planSha256, '--apply');
  assert.equal(ok(result).release.releaseSeq, 2);
  const replayed = command('apply', db.projectId, '--plan', 'forward', '--approved-sha', plan.planSha256, '--apply');
  assert.equal(replayed.status, 0, replayed.stderr);
  assert.equal(sha256(replayed.stdout), sha256(result.stdout));
});
