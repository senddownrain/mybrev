import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import * as canonicalApi from '../scripts/content/publisher/canonical.mjs';
import { openLocalStore, readSnapshot } from '../scripts/content/publisher/local-store.mjs';
import { buildPlan } from '../scripts/content/publisher/plan.mjs';
import { assertFence, buildRollback, publish, publisherStatus } from '../scripts/content/publisher/publisher.mjs';
import { V1 } from '../scripts/content/publisher/v1-profile.mjs';
import { createReleaseBuilder } from '../scripts/content/release-builder/builder.mjs';
import { CANARY, fixtureInput } from '../scripts/content/release-builder/fixture.mjs';
import { verifyCandidateSync } from '../scripts/content/release-builder/verify.mjs';
import * as policy from '../src/utils/contentPolicy/node.mjs';
import { publisherDay, rejectedPublisherField } from './fixtures/trusted-publisher-content.mjs';

const { canonical, digest, parseCanonical, sha256 } = canonicalApi;
const stateId = 'v1-integration';
const implementation = 'a'.repeat(64);
const root = 'content-release/v1/';
const dayPath = 'days/fixture-day';
const calendarPath = 'liturgicalCalendarMeta/current';
const task = parseCanonical(readFileSync(new URL('../scripts/content/publisher/fixtures/v1-antiphon.json', import.meta.url)));
const baseline = V1.bootstrap(stateId);
const planAt = (snapshot = baseline, input = task) => buildPlan(snapshot, input, implementation, undefined, null, V1);
const execute = (store, sealed, options = {}) =>
  publish(store, sealed.plan, sealed.approvedSha, { apply: true, implementation, ...options });
const get = (store, key) => store.read((tx) => tx.get(key));
const put = (store, key, value) => store.update((tx) => tx.set(key, value));
const read = (store) => store.read((tx) => readSnapshot(tx, stateId, V1));
const failure = (code) => (error) => error.code === code;
const syntheticTask = (value) => ({ ...task, edits: [{ ...task.edits[0], value }] });

function local(t) {
  const dir = mkdtempSync(join(tmpdir(), 'mybrev-v1-integration-'));
  const db = join(dir, 'state.sqlite');
  let store;
  const reopen = () => {
    store?.close();
    store = openLocalStore(db, stateId, { create: true, profile: V1 });
    return store;
  };
  t.after(() => {
    store?.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { db, store: reopen(), reopen };
}

function verify(snapshot) {
  const files = snapshot.cdn.files;
  return verifyCandidateSync({
    pointerBytes: Buffer.from(files[root + 'current.json']),
    aliasBytes: Buffer.from(files['content-release/v1/public-prayers-v1.json']),
    read: (path) => Buffer.from(files[root + path]),
    canonicalApi, partitionProfile: 'A',
  });
}

test('one Publisher CLI runs V1 plan, apply, replay and separately approved compensation', (t) => {
  const cli = fileURLToPath(new URL('../scripts/content/publisher/cli.mjs', import.meta.url));
  const repo = fileURLToPath(new URL('../', import.meta.url));
  const id = 'v1-cli-' + randomBytes(6).toString('hex');
  const dir = join(repo, 'outputs', 'content-publisher', V1.name, id);
  const db = join(dir, 'state.sqlite');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const args = ['--profile', V1.name, '--state', id];
  const run = (command, ...options) => spawnSync(process.execPath, [cli, command, ...args, ...options], {
    encoding: 'utf8', timeout: 20000,
  });
  const ok = (call) => {
    assert.equal(call.status, 0, call.stderr || String(call.error ?? ''));
    return JSON.parse(call.stdout);
  };
  const planned = ok(run('plan', '--task', 'v1-antiphon', '--plan', 'forward'));
  const plan = parseCanonical(readFileSync(planned.plan));
  assert.equal(plan.snapshot.documentCount, 25);
  assert.equal(Object.keys(plan.snapshot.inventory).length, 13);
  assert.deepEqual(planned.diff.changedCollections, ['days']);
  assert.equal(planned.diff.newObjects.length, 1);
  assert.equal(planned.diff.removedObjects.length, 1);
  assert.equal(existsSync(db), false);
  assert.deepEqual(ok(run('plan', '--task', 'v1-antiphon', '--plan', 'forward')), planned);
  assert.equal(run('apply', '--plan', 'forward', '--approved-sha', planned.planSha256).status, 1);
  assert.equal(run('apply', '--plan', 'forward', '--apply').status, 1);
  assert.equal(existsSync(db), false);
  const forwardArgs = ['--plan', 'forward', '--approved-sha', planned.planSha256, '--apply'];
  const applied = run('apply', ...forwardArgs);
  const receipt = ok(applied);
  const stateAfterForward = sha256(readFileSync(db));
  assert.deepEqual(ok(run('plan', '--task', 'v1-antiphon', '--plan', 'no-op')), { phase: 'no-change' });
  assert.equal(existsSync(join(dir, 'no-op.plan.json')), false);
  assert.equal(ok(run('status', '--approved-sha', planned.planSha256)).phase, 'completed');
  assert.equal(run('apply', ...forwardArgs).stdout, applied.stdout);
  assert.equal(sha256(readFileSync(db)), stateAfterForward);
  const rollback = ok(run('rollback-plan', '--receipt-sha', planned.planSha256, '--plan', 'undo'));
  assert.equal(sha256(readFileSync(db)), stateAfterForward);
  assert.equal(run('apply', '--plan', 'undo', '--approved-sha', planned.planSha256, '--apply').status, 1);
  const restored = ok(run('apply', '--plan', 'undo', '--approved-sha', rollback.planSha256, '--apply'));
  const finalBytes = sha256(readFileSync(db));
  assert.equal(run('apply', ...forwardArgs).stdout, applied.stdout);
  assert.equal(sha256(readFileSync(db)), finalBytes);
  assert.equal(receipt.release.releaseSeq, 2);
  assert.equal(restored.release.releaseSeq, 3);
  assert.equal(restored.release.parent.sha256, receipt.artifacts.manifest.sha256);
  assert.equal(restored.release.restoresReleaseSeq, 1);
  assert.equal(restored.legacy.revision, 3);
  const store = openLocalStore(db, id, { profile: V1 });
  try {
    const snapshot = store.read((tx) => readSnapshot(tx, id, V1));
    const initial = verify(baseline);
    const final = verify(snapshot);
    assert.equal(Object.keys(final.manifest.collections).length, 13);
    assert.deepEqual(final.objects, initial.objects);
    assert.equal(final.manifest.contentVersion, initial.manifest.contentVersion);
    assert.notEqual(final.manifest.contentVersion, receipt.artifacts.contentVersion);
    for (const [path, bytes] of Object.entries(baseline.cdn.files)) {
      if (path.includes('/objects/') || path.includes('/releases/')) {
        assert.equal(get(store, 'immutable/' + path), bytes);
      }
    }
    assert.equal(typeof get(store, 'immutable/' + receipt.artifacts.manifest.path), 'string');
    const alias = parseCanonical(final.aliasBytes.subarray(0, -1));
    const sourceAlias = parseCanonical(initial.aliasBytes.subarray(0, -1));
    assert.notEqual(alias.publishedAt, sourceAlias.publishedAt);
    assert.deepEqual({ ...alias, publishedAt: sourceAlias.publishedAt }, sourceAlias);
    for (const text of [...Object.values(snapshot.cdn.files), canonical([...final.records.prayers.values()]),
      canonical([...final.records.prayerCategories.values()]), canonical(receipt), canonical(restored)]) {
      assert.doesNotMatch(text, new RegExp([CANARY, 'fixture-canonical', 'fixture-legacy', 'fixture-protected',
        'fixture-closed-child', 'fixture-closed-tag', 'fixture-draft', 'restricted-tag'].join('|'), 'u'));
    }
  } finally {
    store.close();
  }
});

test('seal binds the entire plan and real C2 gates both supported profile stages', (t) => {
  const { store } = local(t);
  const sealed = planAt();
  assert.deepEqual(sealed, planAt());
  const changes = [
    (plan) => { plan.operations[0].fieldMask = ['laudesPs1']; },
    (plan) => { plan.operations[0].after = rejectedPublisherField; },
    (plan) => { plan.release.publishedAt = '2026-12-10T00:00:00.001Z'; },
    (plan) => { plan.artifacts.alias.bytes++; },
    (plan) => { plan.snapshot.provenance = 'other'; },
    (plan) => { plan.snapshot.inventory.days--; },
    (plan) => { plan.policyVersion = 'unknown'; },
    (plan) => { plan.rendererVersion++; },
    (plan) => { plan.partitionProfile = 'B'; },
    (plan) => { plan.implementation = 'b'.repeat(64); },
    (plan) => { plan.budget.limits.operations++; },
  ];
  for (const change of changes) {
    const plan = structuredClone(sealed.plan);
    change(plan);
    assert.throws(() => execute(store, { ...sealed, plan }), failure('validation'));
    assert.throws(() => execute(store, { plan, approvedSha: digest(plan) }), failure('validation'));
  }
  assert.throws(() => planAt(baseline, syntheticTask(rejectedPublisherField)), failure('validation'));
  const version = planAt(baseline, syntheticTask(publisherDay.laudesAnt1));
  assert.equal(version.plan.operations[0].after, publisherDay.laudesAnt1);
  assert.equal(get(store, 'control').epoch, 0);
  assert.deepEqual(read(store), baseline);
});

test('real C2 document gate runs on the full C3 projection and checks nested content', () => {
  const source = fixtureInput();
  delete source.documents[dayPath].data.laudesAnt1;
  delete source.documents[dayPath].data.laudesPs1;
  const standalone = createReleaseBuilder({ canonicalApi, policy, partitionProfile: 'A' });
  assert.equal(standalone.buildArtifacts(source).policyVersion, policy.POLICY_VERSION);
  const incomplete = structuredClone(baseline);
  incomplete.legacy.documents = source.documents;
  assert.throws(() => V1.build(incomplete.legacy, source.release), failure('validation'));

  const variants = [
    (legacy) => { legacy.documents['liturgicalTemplates/fixture-common'].data._mainSection.laudesPr = rejectedPublisherField; },
    (legacy) => { legacy.documents['prayers/fixture-prayer'].data.textVersions.be = '[Fixture](http://example.invalid/)'; },
    (legacy) => { legacy.documents['liturgicalOrdoNotes/fixture-note'].data.text = '[Fixture](http://example.invalid/)'; },
    (legacy) => { legacy.documents['prayers/fixture-prayer'].data.categoryId = 'missing-category'; },
    (legacy) => { legacy.documents['prayers/fixture-prayer'].data.prayerTagRefs[0].aliases = ['restricted-tag']; },
    (legacy) => { delete legacy.guards.exclusions.protectedPrayers; },
    (legacy) => { legacy.source.inventory.days--; },
    (legacy) => { legacy.documents[dayPath].data._unknown = 'synthetic'; },
  ];
  for (const mutate of variants) {
    const { legacy, cdn } = structuredClone(baseline);
    mutate(legacy);
    assert.throws(() => V1.build(legacy, cdn.release), failure('validation'));
  }
  const overlapping = structuredClone(baseline);
  overlapping.legacy.guards.exclusions.priestProtectedPrayers.push({ id: 'fixture-canonical' });
  assert.deepEqual(V1.build(overlapping.legacy, overlapping.cdn.release).cdn, baseline.cdn);
});

test('SQLite recovery resumes the same V1 slot at each commit boundary', async (t) => {
  for (const [stage, cut, expectedLegacy, expectedHead] of [
    ['beforeCommit', 'op-0', 1, 1],
    ['afterCommit', 'op-0', 2, 1],
    ['beforeCommit', 'head', 2, 1],
    ['afterCommit', 'head', 2, 2],
  ]) {
    await t.test(stage + ' ' + cut, (subtest) => {
      const { store, reopen } = local(subtest);
      const sealed = planAt();
      const competitor = planAt(baseline, { ...task, edits: [{ kind: 'set', path: calendarPath, field: 'notesRevision', value: 1 }] });
      assert.throws(() => execute(store, sealed, {
        [stage]: (step) => { if (step === cut) throw new Error('test disconnect'); },
      }), failure('unconfirmed'));
      assert.equal(read(store).legacy.revision, expectedLegacy);
      assert.equal(read(store).cdn.release.releaseSeq, expectedHead);
      assert.throws(() => execute(store, competitor), failure('conflict'));
      const priorEpoch = get(store, 'control').epoch;
      const reopened = reopen();
      assert.throws(() => execute(reopened, sealed, { resume: true, implementation: 'b'.repeat(64) }), failure('validation'));
      assert.equal(publisherStatus(reopened, sealed.approvedSha).implementation, implementation);
      const commits = [];
      const receipt = execute(reopened, sealed, {
        resume: true,
        beforeCommit: () => assert.throws(() => assertFence(get(reopened, 'control'), sealed.approvedSha, priorEpoch),
          failure('conflict')),
        afterCommit: (step) => commits.push(step),
      });
      assert.equal(commits.includes('op-0'), expectedLegacy === 1);
      assert.equal(commits.includes('head'), expectedHead === 1);
      assert.equal(receipt.release.releaseSeq, 2);
      assert.equal(read(reopened).legacy.documents[dayPath].revision, 2);
      assert.equal(get(reopened, 'control').lastReservedSeq, 2);
      assert.throws(() => execute(reopened, competitor), failure('conflict'));
    });
  }
});

test('preflight rejects changed source, access and tag revisions', async (t) => {
  for (const mutate of [
    (legacy) => { legacy.documents[dayPath].revision++; },
    (legacy) => { legacy.guards.accessRevision++; },
    (legacy) => { legacy.guards.tagRevision++; },
    (legacy) => { delete legacy.documents[dayPath]; },
  ]) {
    await t.test('stale fixture', (subtest) => {
      const { store } = local(subtest);
      const legacy = get(store, 'legacy');
      mutate(legacy);
      put(store, 'legacy', legacy);
      assert.throws(() => execute(store, planAt()), failure('conflict'));
      assert.equal(get(store, 'control').epoch, 0);
    });
  }
});

test('artifact corruption before activation or before receipt cannot report success', async (t) => {
  const scenarios = [
    ['candidate object', 'head', (store, plan) =>
      put(store, 'immutable/' + root + 'objects/' + plan.diff.newObjects[0] + '.json', '{}')],
    ['active immutable', 'head', (store) => {
      const path = get(store, 'cdn').paths[0];
      put(store, 'immutable/' + path, get(store, 'immutable/' + path).slice(1));
    }],
    ['pointer', 'receipt', (store) => put(store, 'cdn', { ...get(store, 'cdn'), pointer: '{}' })],
    ['alias', 'receipt', (store) => put(store, 'cdn', { ...get(store, 'cdn'), alias: '{}\n' })],
    ['unreferenced path', 'receipt', (store) => {
      const head = get(store, 'cdn');
      const extra = root + 'objects/' + sha256('{}') + '.json';
      put(store, 'immutable/' + extra, '{}');
      put(store, 'cdn', { ...head, paths: [...head.paths, extra] });
    }],
  ];
  for (const [name, cut, mutate] of scenarios) {
    await t.test(name, (subtest) => {
      const { store, reopen } = local(subtest);
      const sealed = planAt();
      assert.throws(() => execute(store, sealed, {
        beforeCommit: (step) => { if (step === cut) mutate(store, sealed.plan); },
      }), failure('reconciliation-required'));
      assert.equal(get(store, 'cdn').release.releaseSeq, cut === 'head' ? 1 : 2);
      assert.equal(get(store, 'journal/' + sealed.approvedSha).receipt, null);
      assert.throws(() => execute(reopen(), sealed, { resume: true }), failure('conflict'));
    });
  }
});

test('proofless matching state stops the Publisher', (t) => {
  const { store } = local(t);
  const sealed = planAt();
  assert.throws(() => execute(store, sealed, { beforeCommit: (step) => {
    if (step !== 'op-0') return;
    const legacy = get(store, 'legacy');
    legacy.documents[dayPath].data.laudesAnt1 = task.edits[0].value;
    legacy.documents[dayPath].revision++;
    V1.advance(legacy);
    put(store, 'legacy', legacy);
  } }), failure('reconciliation-required'));
  assert.equal(get(store, 'cdn').release.releaseSeq, 1);
  assert.equal(get(store, 'proof/' + sealed.approvedSha + '/op-0'), null);
});

test('compensation verifies the historical archive and current guards', (t) => {
  const { store, db } = local(t);
  const sealed = planAt();
  const receipt = execute(store, sealed);
  const rollback = buildRollback(store, receipt.approvedSha, implementation);
  assert.notEqual(rollback.approvedSha, receipt.approvedSha);
  const historical = sealed.plan.baseline.head.sha256;
  const path = 'immutable/' + root + 'releases/1-' + historical + '.json';
  const bytes = get(store, path);
  put(store, path, '{}');
  assert.throws(() => buildRollback(store, receipt.approvedSha, implementation), failure('conflict'));
  put(store, path, bytes);
  const legacy = get(store, 'legacy');
  legacy.guards.accessRevision++;
  put(store, 'legacy', legacy);
  assert.throws(() => execute(store, rollback), failure('conflict'));
  assert.throws(() => buildRollback(store, receipt.approvedSha, implementation), failure('conflict'));
  assert.throws(() => openLocalStore(db, 'fixture-old'), /identity/u);
});
