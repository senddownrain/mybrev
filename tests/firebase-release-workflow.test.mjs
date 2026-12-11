import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const guard = fileURLToPath(new URL('../.github/scripts/verify-firebase-release.sh', import.meta.url));
const sha = 'a'.repeat(40);
const dispatch = {
  GITHUB_EVENT_NAME: 'workflow_dispatch',
  GITHUB_REPOSITORY: 'senddownrain/mybrev',
  GITHUB_REF: 'refs/heads/main',
  GITHUB_SHA: sha,
  APPROVED_SHA: sha,
  RELEASE_TARGET: 'hosting',
};
const wif = {
  FIREBASE_RELEASE_PROJECT_ID: 'ibreviaryby',
  FIREBASE_RELEASE_WIF_PROVIDER: 'projects/123/locations/global/workloadIdentityPools/mybrev-github-release/providers/github',
};

function check(mode, env, error) {
  const result = spawnSync('bash', [guard, mode], { env: { PATH: process.env.PATH, ...env }, encoding: 'utf8' });
  assert.ifError(result.error);
  assert.equal(result.status, error ? 1 : 0, result.stderr);
  if (error) assert.match(result.stderr, error);
}

test('manual dispatch accepts only the approved full SHA on Web main', () => {
  check('dispatch', dispatch);
  check('dispatch', { ...dispatch, APPROVED_SHA: '' }, /approved_sha/);
  check('dispatch', { ...dispatch, APPROVED_SHA: 'b'.repeat(40) }, /approved_sha/);
  check('dispatch', { ...dispatch, APPROVED_SHA: sha.slice(0, 7) }, /approved_sha/);
  check('dispatch', { ...dispatch, GITHUB_EVENT_NAME: 'push' }, /Dispatch the release/);
  check('dispatch', { ...dispatch, GITHUB_REF: 'refs/tags/main' }, /Dispatch the release/);
  check('dispatch', { ...dispatch, GITHUB_REPOSITORY: 'other/mybrev' }, /Dispatch the release/);
});

test('Hosting reuse requires an exact SHA-256 and Rules accepts no catalog input', () => {
  const hash = 'b'.repeat(64);
  check('dispatch', { ...dispatch, PUBLISHED_CATALOG_SHA256: hash });
  check('dispatch', { ...dispatch, PUBLISHED_CATALOG_SHA256: 'latest' }, /SHA-256/);
  check('dispatch', { ...dispatch, RELEASE_TARGET: 'firestore-rules' });
  check('dispatch', { ...dispatch, RELEASE_TARGET: 'firestore-rules', PUBLISHED_CATALOG_SHA256: hash }, /Hosting only/);
  check('dispatch', { ...dispatch, RELEASE_TARGET: 'firestore' }, /Select hosting/);
});

test('WIF and the Hosting build reject missing or mismatched project configuration', () => {
  check('wif', wif);
  check('wif', { ...wif, FIREBASE_RELEASE_PROJECT_ID: 'demo-rules' }, /FIREBASE_RELEASE_PROJECT_ID/);
  check('wif', { ...wif, FIREBASE_RELEASE_WIF_PROVIDER: '' }, /workload identity provider/);
  check('wif', { ...wif, FIREBASE_RELEASE_WIF_PROVIDER: wif.FIREBASE_RELEASE_WIF_PROVIDER.replace('/github', '/preview') }, /workload identity provider/);
  check('hosting-build', { VITE_FIREBASE_PROJECT_ID: 'ibreviaryby' });
  check('hosting-build', { VITE_FIREBASE_PROJECT_ID: 'demo-rules' }, /VITE_FIREBASE_PROJECT_ID/);
  check('hosting-build', {}, /VITE_FIREBASE_PROJECT_ID/);
});
