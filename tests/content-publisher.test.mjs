import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { canonical, digest, parseCanonical } from '../scripts/content/publisher/canonical.mjs';
import { CALENDAR, DAY, fixtureSnapshot, projection } from '../scripts/content/publisher/fixture.mjs';
import { openLocalStore, readSnapshot, withLocalWriter } from '../scripts/content/publisher/local-store.mjs';
import { afterOperation, buildPlan, INTEGRATIONS, LIMITS } from '../scripts/content/publisher/plan.mjs';
import { assertFence, buildRollback, publish, publisherStatus } from '../scripts/content/publisher/publisher.mjs';

const stateId = 'fixture-test';
const implementation = 'a'.repeat(64);
const options = { apply: true, implementation };
const task = parseCanonical(readFileSync(new URL('../scripts/content/publisher/fixtures/update.json', import.meta.url)));
const baseline = () => fixtureSnapshot(stateId);
const planAt = (snapshot = baseline(), input = task, services) => buildPlan(snapshot, input, implementation, services);
const execute = (store, sealed, overrides = {}) =>
  publish(store, sealed.plan, sealed.approvedSha, { ...options, ...overrides });
const status = (store, sealed) => publisherStatus(store, sealed.approvedSha);
const snapshot = (store) => store.read((tx) => readSnapshot(tx, stateId));
const failure = (code) => (error) => error.code === code;
const disconnect = () => { throw new Error('test disconnect'); };

function local(t) {
  const directory = mkdtempSync(join(tmpdir(), 'mybrev-publisher-'));
  const db = join(directory, 'fixture.sqlite');
  const lock = join(directory, 'writer.sqlite');
  let store;
  const reopen = () => {
    store?.close();
    store = openLocalStore(db, stateId, { create: true });
    return store;
  };
  t.after(() => {
    store?.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { db, lock, store: reopen(), reopen };
}

function alter(store, key, change) {
  store.update(({ get, set }) => {
    const data = get(key);
    change(data);
    set(key, data);
  });
}

test('JCS preserves byte identity and rejects ambiguous or invalid JSON', () => {
  assert.equal(canonical({ 2: 2, 10: 10, '\uFB33': 3, '😀': 1 }), '{"10":10,"2":2,"😀":1,"דּ":3}');
  assert.equal(canonical([Number('333333333.33333329'), 1e-27, -0, 'e\u0301']), '[333333333.3333333,1e-27,0,"é"]');
  for (const input of ['{"a":1,"\\u0061":1}', '{"a":1,"a":2}', '9007199254740993', '1e1000', '"\\ud800"', '\uFEFF{}']) {
    assert.throws(() => parseCanonical(Buffer.from(input)), failure('validation'));
  }
  assert.throws(() => parseCanonical(Buffer.from([0x22, 0xff, 0x22])), failure('validation'));
});

test('sealed plan is reproducible and apply updates only the two masks before making a receipt', (t) => {
  const { store } = local(t);
  const initial = snapshot(store);
  const sealed = planAt(initial);
  assert.deepEqual(sealed, planAt(initial, { ...task, edits: [...task.edits].reverse() }));
  assert.deepEqual(snapshot(store), initial);
  const receipt = execute(store, sealed);
  const result = snapshot(store);
  assert.equal(receipt.release.releaseSeq, 2);
  assert.equal(receipt.confirmedOperations, 2);
  assert.equal(receipt.approvedSha, sealed.approvedSha);
  assert.deepEqual(receipt.artifacts, sealed.plan.artifacts);
  assert.deepEqual(result.legacy.documents, {
    [DAY]: { revision: 2, data: { ...initial.legacy.documents[DAY].data, laudesAnt1: task.edits[0].value } },
    [CALENDAR]: { revision: 2, data: { ...initial.legacy.documents[CALENDAR].data, notesRevision: 1 } },
  });
  assert.deepEqual(result.legacy.guards, initial.legacy.guards);
  const replay = execute(store, sealed, { afterCommit: () => assert.fail('Unexpected write during replay') });
  assert.deepEqual(replay, receipt);
  assert.deepEqual(snapshot(store), result);
  assert.equal(status(store, sealed).epoch, 1);
});

test('invalid approval, context, edit, policy, budget or artifact fails before reserving', (t) => {
  const { store } = local(t);
  const sealed = planAt();
  for (const approvedSha of [undefined, 'b'.repeat(64)]) {
    assert.throws(() => execute(store, { ...sealed, approvedSha }), failure('validation'));
  }
  assert.throws(() => execute(store, sealed, { apply: false }), failure('validation'));
  assert.throws(() => execute(store, sealed, { implementation: 'c'.repeat(64) }), failure('validation'));
  const alterations = [
    (plan) => { plan.stateId = 'fixture-other'; },
    (plan) => { plan.environment = 'staging'; },
    (plan) => { plan.operations[0].after = '<p>unknown</p>'; },
    (plan) => { plan.operations[0].fieldMask = ['laudesPs1']; },
    (plan) => { plan.operations[0].kind = 'delete'; },
    (plan) => { plan.policyVersion = 'unknown'; },
    (plan) => { plan.guardVersion = 'unknown'; },
    (plan) => { plan.snapshot.complete = false; },
    (plan) => { plan.artifacts.manifest.sha256 = 'f'.repeat(64); },
    (plan) => { plan.artifacts.contractVersion = 'unknown'; },
    (plan) => { plan.budget.limits.attemptsPerStep = 100; },
  ];
  for (const change of alterations) {
    const plan = structuredClone(sealed.plan);
    change(plan);
    assert.throws(() => execute(store, { ...sealed, plan }), failure('validation'));
    assert.throws(() => execute(store, { plan, approvedSha: digest(plan) }), failure('validation'));
  }
  for (const checkContent of [undefined, () => ({ ok: false }), () => ({ ok: true, policyVersion: 'unknown' })]) {
    assert.throws(() => execute(store, sealed, { services: { ...INTEGRATIONS, checkContent } }), failure('validation'));
  }
  const buildArtifacts = (input) => ({ ...INTEGRATIONS.buildArtifacts(input), contractVersion: 'unknown' });
  assert.throws(() => execute(store, sealed, { services: { ...INTEGRATIONS, buildArtifacts } }), failure('validation'));
  assert.throws(() => planAt(baseline(), { ...task, edits: [...task.edits, task.edits[0]] }), /budget/u);
  assert.throws(() => planAt(baseline(), { ...task, edits: [task.edits[0], task.edits[0]] }), /repeated/u);
  const incomplete = baseline();
  delete incomplete.legacy.guards.exclusions.protectedPrayers;
  assert.throws(() => planAt(incomplete), /exclusion guards/u);
  assert.deepEqual(snapshot(store), baseline());
  assert.deepEqual(status(store, sealed), { phase: 'planned' });
});

test('preflight detects stale revisions, changed inventory, tags and access policy', async (t) => {
  const changes = [
    (legacy) => { legacy.documents[DAY].revision++; },
    (legacy) => { legacy.documents[DAY].data.laudesAnt1 = task.edits[0].value; },
    (legacy) => { delete legacy.documents[CALENDAR]; },
    (legacy) => { legacy.documents['days/fixture-added'] = legacy.documents[DAY]; },
    (legacy) => { legacy.guards.tagRevision++; },
    (legacy) => { legacy.guards.accessRevision++; },
  ];
  for (const [index, change] of changes.entries()) {
    await t.test('stale variant ' + (index + 1), (subtest) => {
      const { store } = local(subtest);
      const sealed = planAt();
      alter(store, 'legacy', change);
      const stale = snapshot(store);
      assert.throws(() => execute(store, sealed), failure('conflict'));
      assert.deepEqual(snapshot(store), stale);
      assert.deepEqual(status(store, sealed), { phase: 'planned' });
    });
  }
});

test('one writer, one parent and a fence that expires on resume', (t) => {
  const { lock, store, reopen } = local(t);
  const sealed = planAt();
  const other = planAt(baseline(), { ...task, edits: [task.edits[0]] });
  withLocalWriter(lock, () => {
    assert.throws(() => withLocalWriter(lock, () => assert.fail('Second writer got the lock')), failure('busy'));
    assert.throws(() => execute(store, sealed, { beforeCommit: disconnect }), failure('unconfirmed'));
    assert.throws(() => execute(store, other), failure('conflict'));
  });
  const epoch = status(store, sealed).epoch;
  const reopened = reopen();
  withLocalWriter(lock, () => execute(reopened, sealed, {
    resume: true,
    beforeCommit: () => reopened.read(({ get }) => {
      assert.throws(() => assertFence(get('control'), sealed.approvedSha, epoch), failure('conflict'));
    }),
  }));
  assert.equal(status(reopened, sealed).epoch, epoch + 1);
  assert.throws(() => execute(reopened, other), failure('conflict'));
});

test('lost acknowledgements after a document and after the head survive process death', (t) => {
  const { db, lock, store, reopen } = local(t);
  const sealed = planAt();
  const moduleUrl = (name) => new URL('../scripts/content/publisher/' + name + '.mjs', import.meta.url).href;
  for (const step of ['op-0', 'head']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import { openLocalStore, withLocalWriter } from ${JSON.stringify(moduleUrl('local-store'))};
      import { publish } from ${JSON.stringify(moduleUrl('publisher'))};
      withLocalWriter(${JSON.stringify(lock)}, () => {
        const store = openLocalStore(${JSON.stringify(db)}, ${JSON.stringify(stateId)}, { create: true });
        publish(store, ${JSON.stringify(sealed.plan)}, ${JSON.stringify(sealed.approvedSha)}, {
          ...${JSON.stringify(options)}, resume: ${step === 'head'},
          afterCommit: (committed) => { if (committed === ${JSON.stringify(step)}) process.exit(91); },
        });
      });
    `], { encoding: 'utf8', timeout: 10000 });
    assert.equal(child.status, 91, child.stderr || String(child.error ?? ''));
    const observed = snapshot(store);
    assert.equal(observed.legacy.documents[DAY].revision, 2);
    assert.equal(observed.cdn.release.releaseSeq, step === 'head' ? 2 : 1);
    assert.notEqual(status(store, sealed).phase, 'completed');
  }
  const reopened = reopen();
  const commits = [];
  const receipt = withLocalWriter(lock, () => execute(reopened, sealed, {
    resume: true, afterCommit: (step) => commits.push(step),
  }));
  assert.deepEqual(commits, ['receipt']);
  assert.equal(receipt.release.releaseSeq, 2);
  assert.equal(snapshot(reopened).legacy.documents[DAY].revision, 2);
});

test('legacy can succeed while the old CDN head stays active and resume uses the same slot', (t) => {
  const { store, reopen } = local(t);
  const sealed = planAt();
  assert.throws(() => execute(store, sealed, {
    beforeCommit: (step) => { if (step === 'head') disconnect(); },
  }), failure('unconfirmed'));
  assert.equal(status(store, sealed).issue, 'unconfirmed');
  assert.equal(status(store, sealed).legacyConfirmed, true);
  assert.equal(status(store, sealed).confirmedOperations, 2);
  const interrupted = snapshot(store);
  assert.equal(interrupted.cdn.release.releaseSeq, 1);
  const reopened = reopen();
  const receipt = execute(reopened, sealed, { resume: true });
  assert.deepEqual(snapshot(reopened).legacy, interrupted.legacy);
  assert.equal(receipt.release.releaseSeq, sealed.plan.release.releaseSeq);
  assert.equal(receipt.approvedSha, sealed.approvedSha);
});

test('matching data without authorship, new access policy and foreign or damaged head block continuation', async (t) => {
  const interruptions = [
    ['op-0', (store, sealed) => alter(store, 'legacy', (legacy) => {
      legacy.documents[DAY] = afterOperation(legacy.documents[DAY], sealed.plan.operations[0]);
      legacy.revision++;
    })],
    ['head', (store) => alter(store, 'legacy', (legacy) => { legacy.guards.accessRevision++; })],
    ['head', (store) => alter(store, 'cdn', (cdn) => { cdn.release.releaseSeq++; })],
    ['receipt', (store) => alter(store, 'cdn', (cdn) => { cdn.bundle.manifest += ' '; })],
  ];
  for (const [step, mutate] of interruptions) {
    await t.test('foreign change at ' + step, (subtest) => {
      const { store } = local(subtest);
      const sealed = planAt();
      assert.throws(() => execute(store, sealed, {
        beforeCommit: (current) => { if (current === step) mutate(store, sealed); },
      }), failure('reconciliation-required'));
      assert.equal(status(store, sealed).phase, 'reconciliation-required');
      const affected = snapshot(store);
      assert.throws(() => execute(store, sealed, { resume: true }), failure('conflict'));
      assert.deepEqual(snapshot(store), affected);
    });
  }
});

test('a compensation has its own approval and never restores over newer state', (t) => {
  const { store } = local(t);
  const forward = planAt();
  const receipt = execute(store, forward);
  const beforeRollback = snapshot(store);
  const rollback = buildRollback(store, receipt.approvedSha, implementation);
  assert.notEqual(rollback.approvedSha, receipt.approvedSha);
  assert.deepEqual(snapshot(store), beforeRollback);
  assert.throws(() => execute(store, { ...rollback, approvedSha: receipt.approvedSha }), failure('validation'));
  const fake = buildPlan(beforeRollback, { ...task, edits: [{ ...task.edits[1], value: 2 }] },
    implementation, INTEGRATIONS, { approvedSha: receipt.approvedSha, restoresReleaseSeq: 1 });
  assert.throws(() => execute(store, fake), failure('validation'));
  const restored = execute(store, rollback);
  assert.equal(restored.release.releaseSeq, 3);
  assert.equal(restored.release.restoresReleaseSeq, 1);
  assert.equal(restored.release.parent.releaseSeq, 2);
  assert.deepEqual(projection(snapshot(store).legacy.documents), projection(baseline().legacy.documents));
  assert.equal(snapshot(store).legacy.documents[DAY].revision, 3);
  assert.throws(() => buildRollback(store, receipt.approvedSha, implementation), failure('conflict'));
  const staleRollback = buildRollback(store, restored.approvedSha, implementation);
  alter(store, 'legacy', (legacy) => { legacy.guards.accessRevision++; });
  assert.throws(() => execute(store, staleRollback), failure('conflict'));
  assert.throws(() => buildRollback(store, restored.approvedSha, implementation), failure('conflict'));
});

test('the per-step retry budget persists across reopens and stops before another mutation', (t) => {
  const { reopen } = local(t);
  const sealed = planAt();
  for (let attempt = 0; attempt < LIMITS.attemptsPerStep; attempt++) {
    assert.throws(() => execute(reopen(), sealed, { beforeCommit: disconnect }), failure('unconfirmed'));
  }
  const store = reopen();
  assert.throws(() => execute(store, sealed, { resume: true }), failure('budget'));
  assert.deepEqual(snapshot(store).legacy, baseline().legacy);
  assert.equal(snapshot(store).cdn.release.releaseSeq, 1);
});

test('CLI only writes the named fixture, and only applies with independent approval and the flag', (t) => {
  const cli = fileURLToPath(new URL('../scripts/content/publisher/cli.mjs', import.meta.url));
  const id = 'fixture-cli-' + randomBytes(6).toString('hex');
  const worktree = fileURLToPath(new URL('../', import.meta.url));
  const directory = join(worktree, 'outputs', 'content-publisher', id);
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const run = (...args) => spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8', timeout: 10000 });
  const planned = run('plan', '--state', id, '--task', 'update', '--plan', 'forward');
  assert.equal(planned.status, 0, planned.stderr);
  const result = JSON.parse(planned.stdout);
  assert.equal(dirname(result.plan), directory);
  assert.equal(digest(parseCanonical(readFileSync(result.plan))), result.planSha256);
  const applyArgs = ['apply', '--state', id, '--plan', 'forward'];
  assert.equal(run(...applyArgs, '--approved-sha', result.planSha256).status, 1);
  assert.equal(run(...applyArgs, '--apply').status, 1);
  assert.equal(run(...applyArgs, '--apply', '--approved-sha', 'f'.repeat(64)).status, 1);
  assert.equal(run('plan', '--state', '../escape', '--task', 'update', '--plan', 'forward').status, 1);
  assert.equal(run(...applyArgs, '--apply', '--approved-sha', result.planSha256, '--project', 'staging').status, 1);
  assert.equal(existsSync(join(directory, 'state.sqlite')), false);
  const applied = run(...applyArgs, '--apply', '--approved-sha', result.planSha256);
  assert.equal(applied.status, 0, applied.stderr);
  assert.equal(JSON.parse(applied.stdout).release.releaseSeq, 2);
  const queried = run('status', '--state', id, '--approved-sha', result.planSha256);
  assert.equal(JSON.parse(queried.stdout).phase, 'completed');
});
