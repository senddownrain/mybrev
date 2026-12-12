import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { digest } from '../scripts/content/publisher/canonical.mjs';
import { checkPrivateDirectory, cloudDiscoveryProposal, validateCloudApproval } from '../scripts/content/publisher/corpus-cloud.mjs';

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
