// Drives the pinned C1.2a Publisher (#362, local SQLite) through
// N (bootstrap) → N+1 (one antiphon edit) → N+2 (compensation, new seq) and
// returns the exact CDN trees each step activates. Synthetic data only.
//
// This is NOT the C1.2b trusted cloud Publisher: SQLite here simulates the
// separate legacy and CDN commits. A real Firestore/Hosting adapter replaces
// `runSyntheticChain` once C1.2b lands (see docs/content-release-acceptance).

import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as canonicalApi from '../../content/publisher/canonical.mjs';
import { openLocalStore, readSnapshot } from '../../content/publisher/local-store.mjs';
import { buildPlan } from '../../content/publisher/plan.mjs';
import { buildRollback, publish } from '../../content/publisher/publisher.mjs';
import { V1 } from '../../content/publisher/v1-profile.mjs';
import { CANARY } from '../../content/release-builder/fixture.mjs';

export const ROOT = 'content-release/v1/';
export const LEGACY_ALIAS = 'public-prayers-v1.json';
export const ALIAS = ROOT + LEGACY_ALIAS;
export const CLOSED_MARKERS = [CANARY, 'fixture-canonical', 'fixture-legacy', 'fixture-protected',
  'fixture-closed-child', 'fixture-closed-tag', 'fixture-draft', 'restricted-tag'];
export const SOURCE = { pr: 362, sha: '222a6663c4e65cbfc6fb47f16df8299971fa7570', profile: V1.name };

const implementation = 'c6'.padEnd(64, '0');
const task = canonicalApi.parseCanonical(readFileSync(new URL('../../content/publisher/fixtures/v1-antiphon.json', import.meta.url)));

function releaseFiles(files, legacyAlias) {
  const tree = Object.fromEntries(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));
  // The G7 base still runs the original C1.2a fixture with a single root alias.
  tree[ALIAS] ??= tree[LEGACY_ALIAS];
  tree[LEGACY_ALIAS] = legacyAlias;
  return tree;
}

export function runSyntheticChain() {
  const dir = mkdtempSync(join(tmpdir(), 'c6-e2e-'));
  const stateId = 'v1-c6-e2e';
  const store = openLocalStore(join(dir, 'state.sqlite'), stateId, { create: true, profile: V1 });
  try {
    const baseline = V1.bootstrap(stateId);
    const read = () => store.read((tx) => readSnapshot(tx, stateId, V1));
    const legacyAlias = Buffer.from(baseline.cdn.files[LEGACY_ALIAS] ?? baseline.cdn.files[ALIAS]);
    const releases = [{ step: 'N', files: releaseFiles(baseline.cdn.files, legacyAlias), legacyRevision: baseline.legacy.revision }];
    const forward = buildPlan(baseline, task, implementation, undefined, null, V1);
    const receipt = publish(store, forward.plan, forward.approvedSha, { apply: true, implementation });
    const afterForward = read();
    releases.push({ step: 'N+1', files: releaseFiles(afterForward.cdn.files, legacyAlias), legacyRevision: afterForward.legacy.revision, receipt });
    const undo = buildRollback(store, receipt.approvedSha, implementation);
    const restored = publish(store, undo.plan, undo.approvedSha, { apply: true, implementation });
    const afterUndo = read();
    releases.push({ step: 'N+2', files: releaseFiles(afterUndo.cdn.files, legacyAlias), legacyRevision: afterUndo.legacy.revision, receipt: restored });
    // Replaying the first approved SHA after compensation must be a no-op.
    const replay = publish(store, forward.plan, forward.approvedSha, { apply: true, implementation });
    return { releases, replayIdentical: canonicalApi.canonical(replay) === canonicalApi.canonical(receipt) };
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

// Hosting deploy tree = retention union of every activated release + current
// pointer and V1 alias of the head, plus the legacy baseline.
export function deployTree(releases, headIndex = releases.length - 1, retained = releases.map((_, i) => i)) {
  const tree = {};
  for (const index of retained) {
    for (const [path, bytes] of Object.entries(releases[index].files)) {
      if (path.startsWith(ROOT + 'releases/') || path.startsWith(ROOT + 'objects/')) tree[path] = bytes;
    }
  }
  const head = releases[headIndex].files;
  tree[ROOT + 'current.json'] = head[ROOT + 'current.json'];
  tree[ALIAS] = head[ALIAS];
  tree[LEGACY_ALIAS] = head[LEGACY_ALIAS];
  return tree;
}

export { canonicalApi };

const repo = new URL('../../../', import.meta.url);
export const COVERAGE = 'tests/fixtures/content-release-v1/coverage-v1/profile-a/';

export const POSITIVE = 'tests/fixtures/content-release-v1/positive-v1/';

/** A G1 fixture release (#367). Its hosting/ directory is already the retention union of all states. */
export function fixtureTree(base, seq) {
  const tree = {};
  for (const kind of ['releases', 'objects']) {
    const dir = `${base}hosting/${ROOT}${kind}/`;
    for (const name of readdirSync(new URL(dir, repo))) tree[`${ROOT}${kind}/${name}`] = readFileSync(new URL(dir + name, repo));
  }
  for (const path of [ROOT + 'current.json', ALIAS]) tree[path] = readFileSync(new URL(`${base}states/${seq}/${path}`, repo));
  const legacy = new URL(`${base}states/${seq}/${LEGACY_ALIAS}`, repo);
  if (existsSync(legacy)) tree[LEGACY_ALIAS] = readFileSync(legacy);
  return tree;
}

/** G1 coverage chain, all 13 collections. */
export const coverageTree = (seq) => fixtureTree(COVERAGE, seq);
