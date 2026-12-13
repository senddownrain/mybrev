// B6 backup/recovery: offline unit tests (guard, digest, projection, compensation plan, Hosting retention).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { assertIsolatedTarget, emulatorDocumentsBase, GuardError } from '../scripts/backup-recovery/guard.mjs';
import { canonicalJson, digestDocuments, emulatorClient, toFields, verifySnapshot, SNAPSHOT_SCHEMA } from '../scripts/backup-recovery/snapshot.mjs';
import { CANARY_MARK, CONTROL_PATH, V1_COLLECTIONS, planCompensation, publicProjection, syntheticCorpus } from '../scripts/backup-recovery/drill-model.mjs';
import { retainedSet, verifyDeployPreserves, CDN_ROOT, ALIAS_PATH, V1_ALIAS_PATH } from '../scripts/backup-recovery/hosting-retention.mjs';

const ENV = { FIRESTORE_EMULATOR_HOST: '127.0.0.1:8089' };
const SRC = { projectId: 'demo-b6-source' };
const DST = { projectId: 'demo-b6-restore' };

test('guard refuses the live project, non-demo ids, same db, remote hosts and credentials', () => {
  assert.ok(assertIsolatedTarget({ env: ENV, source: SRC, target: DST }));
  for (const target of [{ projectId: 'ibreviaryby' }, { projectId: 'demo-ibreviaryby' }, { projectId: 'my-staging' }, SRC]) {
    assert.throws(() => assertIsolatedTarget({ env: ENV, source: SRC, target }), GuardError);
  }
  assert.throws(() => assertIsolatedTarget({ env: {}, target: DST }), /FIRESTORE_EMULATOR_HOST/);
  assert.throws(() => assertIsolatedTarget({ env: { FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' }, target: DST }), /loopback/);
  assert.throws(() => assertIsolatedTarget({ env: { ...ENV, GOOGLE_APPLICATION_CREDENTIALS: '/x.json' }, target: DST }), /credential/);
  assert.throws(() => assertIsolatedTarget({ env: { ...ENV, GCLOUD_PROJECT: 'ibreviaryby' }, target: DST }), /live/);
  assert.equal(emulatorDocumentsBase({ host: '127.0.0.1', port: 8089 }, DST), 'http://127.0.0.1:8089/v1/projects/demo-b6-restore/databases/(default)/documents');
});

test('emulator client never builds a non-emulator URL and refuses live ids', async () => {
  assert.throws(() => emulatorClient({ projectId: 'ibreviaryby' }, { env: ENV }), GuardError);
  const seen = [];
  const client = emulatorClient(DST, { env: ENV, fetchImpl: async (url, options) => {
    seen.push({ url, redirect: options.redirect });
    return { ok: true, status: 200, text: async () => '{}' };
  } });
  await client.getDoc('days/x');
  assert.deepEqual(seen, [{ url: `${client.base}/days/x`, redirect: 'error' }]);
  assert.ok(client.base.startsWith('http://127.0.0.1:8089/'));
});

test('canonical digest is order independent, type exact and tamper evident', () => {
  const docs = syntheticCorpus();
  const a = digestDocuments(docs);
  const b = digestDocuments([...docs].reverse());
  assert.equal(a.digest, b.digest);
  const intVsDouble = digestDocuments([{ path: 'x/1', fields: toFields({ n: 1 }) }]).digest;
  const dbl = digestDocuments([{ path: 'x/1', fields: { n: { doubleValue: 1 } } }]).digest;
  assert.notEqual(intVsDouble, dbl);
  assert.equal(canonicalJson({ b: 1, a: [true, null, 'ў'] }), '{"a":[true,null,"ў"],"b":1}');
  assert.throws(() => digestDocuments([docs[0], docs[0]]), /duplicate/);
  const snap = { schema: SNAPSHOT_SCHEMA, source: SRC, ...a, docs };
  assert.ok(verifySnapshot(snap));
  assert.throws(() => verifySnapshot({ ...snap, docs: docs.slice(1) }), /digest mismatch/);
});

test('synthetic corpus covers all 13 V1 collections, legacy manifests, controls and canaries', () => {
  const docs = syntheticCorpus();
  const tops = new Set(docs.map((d) => d.path.split('/')[0]));
  for (const c of V1_COLLECTIONS) assert.ok(tops.has(c), c);
  for (const c of ['contentManifest', 'priestContentControl', 'contentReleaseControl', 'canonicalCatalog']) assert.ok(tops.has(c), c);
  assert.ok(docs.some((d) => d.path.split('/').length === 4), 'nested subcollection present');
});

test('public projection excludes protected canaries, access-set collisions and non-V1 stores', () => {
  const projection = publicProjection(syntheticCorpus());
  const paths = projection.docs.map((d) => d.path);
  assert.ok(paths.includes('prayers/pater'));
  for (const p of ['prayers/canary-closed', 'prayers/canary-collision', 'prayerCategories/priest', 'canonicalCatalog/priest-book', 'contentManifest/current']) {
    assert.ok(!paths.includes(p), p);
  }
  const leak = syntheticCorpus().map((d) => (d.path === 'prayers/pater' ? { ...d, fields: toFields({ visibility: 'public', title: CANARY_MARK }) } : d));
  assert.throws(() => publicProjection(leak), /canary leaked/);
});

test('compensation plan: new seq, CAS everywhere, revoked docs never resurrected', () => {
  const baseline = syntheticCorpus();
  const t = '2026-12-11T00:00:00.000001Z';
  const current = baseline.filter((d) => d.path !== 'readings/nativity-night').map((d) => ({ ...d, updateTime: t }))
    .map((d) => (d.path === 'prayers/ave' ? { ...d, fields: toFields({ visibility: 'revoked' }) } : d));
  current.push({ path: 'prayers/stray', fields: toFields({ x: 1 }), updateTime: t });
  const control = { path: CONTROL_PATH, updateTime: t, fields: toFields({ releaseSeq: 5, revoked: ['prayers/ave'] }) };
  const plan = planCompensation({ baselineDocs: baseline, currentDocs: current, control, reason: 'unit' });
  assert.equal(plan.nextSeq, 6);
  assert.deepEqual(plan.skippedRevoked, ['prayers/ave']);
  assert.ok(plan.writes.every((w) => w.precondition && (w.precondition.updateTime || w.precondition.exists === false)));
  assert.ok(plan.writes.some((w) => w.path === 'readings/nativity-night' && w.precondition.exists === false));
  assert.ok(plan.writes.some((w) => w.path === 'prayers/stray' && w.delete));
  assert.ok(!plan.writes.some((w) => w.path === 'prayers/ave'));
  assert.match(plan.planSha256, /^[0-9a-f]{64}$/);
});

const sha = (b) => createHash('sha256').update(b).digest('hex');
function tree(seq, objects) {
  const t = {
    [ALIAS_PATH]: Buffer.from('{"prayers":[]}\n'),
    [V1_ALIAS_PATH]: Buffer.from(JSON.stringify({ prayers: [], releaseSeq: seq }) + '\n'),
  };
  const rel = Buffer.from(JSON.stringify({ seq, objects }));
  for (const o of objects) t[`${CDN_ROOT}/objects/${sha(o)}.json`] = o;
  t[`${CDN_ROOT}/releases/${seq}-${sha(rel)}.json`] = rel;
  t[`${CDN_ROOT}/current.json`] = Buffer.from(JSON.stringify({ releaseSeq: seq, manifest: { sha256: sha(rel), bytes: rel.length }, schemaVersion: 1 }));
  return { t, release: { seq, sha256: sha(rel), objects: objects.map(sha) } };
}

test('Hosting retention: last30 ∪ 90 days ∪ pins, GC is a dry-run list only', () => {
  const now = new Date('2026-12-21T00:00:00Z');
  const releases = Array.from({ length: 40 }, (_, i) => ({ seq: i + 1, sha256: 'r', publishedAt: new Date(now - (400 - i) * 86_400_000).toISOString(), objects: [`o${i + 1}`] }));
  const kept = retainedSet({ releases, pins: [2], currentSeq: 40, now });
  assert.equal(kept.seqs.length, 31);
  assert.ok(kept.seqs.includes(2) && kept.seqs.includes(11) && !kept.seqs.includes(10));
  assert.ok(kept.gcDryRun.includes('o1') && !kept.gcDryRun.includes('o2'));
  const recent = retainedSet({ releases: releases.map((r) => ({ ...r, publishedAt: now.toISOString() })), currentSeq: 40, now });
  assert.equal(recent.seqs.length, 40);
});

test('Hosting deploy must keep immutable bytes, a monotonic pointer and both prayer aliases', () => {
  const a = Buffer.from('{"a":1}');
  const b = Buffer.from('{"b":2}');
  const prev = tree(1, [a]);
  const next = tree(2, [b]);
  const candidate = { ...prev.t, ...next.t };
  const releases = [{ ...prev.release, publishedAt: '2026-12-01T00:00:00Z' }, { ...next.release, publishedAt: '2026-12-02T00:00:00Z' }];
  const retained = retainedSet({ releases, currentSeq: 2, now: new Date('2026-12-03T00:00:00Z') });
  assert.deepEqual(verifyDeployPreserves({ previous: prev.t, candidate, retained, releases }), []);
  const dropped = { ...candidate };
  delete dropped[`${CDN_ROOT}/objects/${sha(a)}.json`];
  delete dropped[ALIAS_PATH];
  const v = verifyDeployPreserves({ previous: prev.t, candidate: dropped, retained, releases });
  assert.ok(v.some((x) => x.includes('missing retained object')) && v.some((x) => x.includes('alias')));
  const regress = verifyDeployPreserves({ previous: candidate, candidate: { ...candidate, [`${CDN_ROOT}/current.json`]: prev.t[`${CDN_ROOT}/current.json`] }, retained, releases });
  assert.ok(regress.some((x) => x.includes('regressed')));
  const mutated = { ...candidate, [`${CDN_ROOT}/objects/${sha(a)}.json`]: Buffer.from('{"a":2}') };
  assert.ok(verifyDeployPreserves({ previous: prev.t, candidate: mutated, retained, releases }).some((x) => x.includes('bytes changed')));

  const check = (nextTree, previous = candidate) => verifyDeployPreserves({ previous, candidate: nextTree, retained, releases });
  assert.deepEqual(check(candidate), []);
  assert.deepEqual(verifyDeployPreserves({ previous: candidate, candidate, retained, releases, codeOnly: true }), []);
  assert.ok(verifyDeployPreserves({ previous: prev.t, candidate, retained, releases, codeOnly: true })
    .includes('code-only deploy must preserve the previous pointer sequence'));
  const withoutV1Alias = { ...candidate };
  delete withoutV1Alias[V1_ALIAS_PATH];
  assert.ok(check(withoutV1Alias).includes(`alias /${V1_ALIAS_PATH} missing`));
  assert.ok(check({ ...candidate, [V1_ALIAS_PATH]: prev.t[V1_ALIAS_PATH] }).includes(`alias /${V1_ALIAS_PATH} differs from published bytes`));
  assert.ok(check({ ...candidate, [ALIAS_PATH]: candidate[V1_ALIAS_PATH] }, prev.t).includes(`alias /${ALIAS_PATH} differs from published bytes`));

  const pointer = `${CDN_ROOT}/current.json`;
  const malformed = Buffer.from('{"releaseSeq":"2"}');
  assert.ok(check({ ...candidate, [pointer]: malformed }).includes('candidate current.json or its manifest is invalid'));
  assert.ok(check(candidate, { ...candidate, [pointer]: Buffer.from('{') }).includes('previous current.json or its manifest is invalid'));
  assert.ok(check({ ...candidate, ...tree(2, [a]).t }).includes('same seq 2 with different pointer bytes'));
});
