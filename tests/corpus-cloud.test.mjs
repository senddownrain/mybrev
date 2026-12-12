import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { digest } from '../scripts/content/publisher/canonical.mjs';
import {
  checkPrivateDirectory, cloudDiscoveryProposal, cloudEstimatedMaxUsdMicros, validateCloudApproval,
} from '../scripts/content/publisher/corpus-cloud.mjs';
import { collectCorpusReadOnly, firestoreReadTransport } from '../scripts/content/publisher/corpus-discovery.mjs';
import { planCorpusReadOnly } from '../scripts/content/publisher/corpus-read-plan.mjs';
import { BARRIER_PATH } from '../scripts/content/publisher/release-barrier.mjs';

const implementation = 'a'.repeat(64);
const evidence = 'b'.repeat(64);
const { plan, planSha256 } = cloudDiscoveryProposal(implementation);
const now = Date.parse('2026-01-01T10:00:00.000Z');
const approved = {
  schemaVersion: 1, plan, planSha256, targetEvidenceSha256: evidence,
  principal: { serviceAccount: 'discovery-reader@example-project.iam.gserviceaccount.com', permissionEvidenceSha256: evidence },
  quota: { availableReadUnits: 7000, observedAt: '2026-01-01T09:55:00.000Z', validUntil: '2026-01-01T10:10:00.000Z', evidenceSha256: evidence },
  privateDirectory: resolve('fictional-private-output'),
};

test('cloud discovery requires an explicit exact SHA binding principal, quota, plan and output', () => {
  const approvalSha = digest(approved);
  assert.equal(validateCloudApproval(approved, approvalSha, { implementation, now }), approved);
  for (const change of [
    { principal: { ...approved.principal, serviceAccount: 'different-reader@example-project.iam.gserviceaccount.com' } },
    { quota: { ...approved.quota, availableReadUnits: 7500 } },
    { privateDirectory: resolve('different-private-output') },
  ]) assert.throws(() => validateCloudApproval({ ...approved, ...change }, approvalSha, { implementation, now }), /separately approved/u);
  assert.throws(() => validateCloudApproval(approved, planSha256, { implementation, now }), /separately approved/u);
});

test('approval cannot override the bound cloud target, code, budget or quota freshness', () => {
  const validate = (envelope, identity = implementation) => validateCloudApproval(envelope, digest(envelope), { implementation: identity, now });
  for (const change of [
    { target: { ...plan.target, databaseId: 'other-db' } },
    { limits: { ...plan.limits, maxReadUnits: 7001 } },
  ]) {
    const changedPlan = { ...plan, ...change };
    assert.throws(() => validate({ ...approved, plan: changedPlan, planSha256: digest(changedPlan) }), /target, budget or implementation/u);
  }
  assert.throws(() => validate(approved, evidence), /implementation/u);
  for (const change of [
    { availableReadUnits: 6999 },
    { observedAt: '2026-01-01T09:40:00.000Z' },
    { validUntil: '2026-01-01T10:00:00.000Z' },
  ]) assert.throws(() => validate({ ...approved, quota: { ...approved.quota, ...change } }), /quota/u);
});

test('cloud discovery rejects private artifact output in the worktree', () => {
  assert.throws(() => checkPrivateDirectory(process.cwd()), /outside the repository/u);
});

test('active Blaze billing covers an exhausted free tier within the approved cost ceiling', () => {
  const paid = { ...approved, principal: { ...approved.principal, expiresAt: '2026-01-01T10:30:00.000Z' }, quota: {
    ...approved.quota, mode: 'blaze-paid', billingEnabled: true, billingEvidenceSha256: evidence, freeReadUnitsRemaining: 0,
    maxSpendUsdMicros: 1_000_000, estimatedMaxUsdMicros: cloudEstimatedMaxUsdMicros,
  } };
  const validate = (envelope) => validateCloudApproval(envelope, digest(envelope), { implementation, now });
  assert.equal(cloudEstimatedMaxUsdMicros, 722950);
  assert.equal(validate(paid), paid);
  for (const change of [
    { billingEnabled: false }, { billingEvidenceSha256: null }, { availableReadUnits: 7001 },
    { estimatedMaxUsdMicros: 0 }, { maxSpendUsdMicros: 722949 }, { maxSpendUsdMicros: 1_000_001 },
  ]) assert.throws(() => validate({ ...paid, quota: { ...paid.quota, ...change } }), /quota|billing/u);
  assert.throws(() => validate({ ...paid, principal: { ...paid.principal, expiresAt: '2026-01-01T10:29:59.999Z' } }),
    /whole approved pass/u);
});

test('Firestore transport caps cumulative response bytes across requests', async () => {
  const target = { projectId: 'demo-c12b-test', databaseId: '(default)' };
  const readTime = '2026-01-01T10:00:00.000Z';
  const path = 'contentReleaseControl/writers';
  const body = JSON.stringify([{ readTime, missing: 'projects/demo-c12b-test/databases/(default)/documents/' + path }]);
  let requests = 0;
  const port = firestoreReadTransport({ target, origin: 'http://127.0.0.1:8894', maxResponseBytes: Buffer.byteLength(body) * 2 - 1,
    request: async () => { requests++; return new globalThis.Response(body); } });
  const budget = { timeoutMs: 1000, maxBytes: Buffer.byteLength(body) };
  assert.equal((await port.readControls([path], null, budget)).readTime, readTime);
  await assert.rejects(port.readControls([path], readTime, budget), { code: 'budget' });
  await assert.rejects(port.readControls([path], readTime, budget), { code: 'budget' });
  assert.equal(requests, 2);
});

test('discovery rejects unproven controls before scanning any source collection', async () => {
  const { plan: syntheticPlan, planSha256: syntheticSha } = planCorpusReadOnly({ ...plan,
    target: { projectId: 'demo-c12b-controls', databaseId: '(default)' } });
  const readTime = '2026-01-01T10:00:00.000000Z';
  const requiredPath = 'priestContentControl/legacyPrayerTags';
  for (const [invalidPath, code, invalidRow] of [
    ['contentManifest/current', 'control-inventory', { exists: true, updateTime: readTime, data: {} }],
    [requiredPath, 'control-missing', { exists: false }],
    [BARRIER_PATH, 'barrier-proof', { exists: true, updateTime: readTime, data: {} }],
  ]) {
    const observed = {
      target: syntheticPlan.target,
      async readControls(paths) {
        return { readTime, controls: paths.map((path) => {
          if (path === invalidPath) return { path, ...invalidRow };
          if (path === BARRIER_PATH) return { path, exists: false };
          return { path, exists: true, updateTime: readTime, data: path === 'contentManifest/current' ? { collections: {} } : {} };
        }) };
      },
      async readPage() { assert.fail('control verification must precede source scans'); },
    };
    await assert.rejects(collectCorpusReadOnly(syntheticPlan, syntheticSha, observed), (error) => {
      assert.equal(error.code, code);
      assert.equal(error.evidence.phase, 'controls');
      assert.equal(error.evidence.pages, 0);
      assert.equal(error.evidence.charged, syntheticPlan.controls.length);
      assert.doesNotMatch(JSON.stringify(error.evidence), /priestContentControl|contentManifest/u);
      return true;
    });
  }
});
