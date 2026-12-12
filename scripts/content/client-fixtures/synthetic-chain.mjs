// G1 · C3.1. Runs the unchanged C1.2a Publisher (V1 profile, SQLite) for the
// synthetic chain N → N+1 (one edit) → N+2 (compensation) and returns the
// exact public bytes of every state. It reads only modules of #361/#362.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, parseCanonical } from '../publisher/canonical.mjs';
import { openLocalStore, readSnapshot } from '../publisher/local-store.mjs';
import { buildPlan } from '../publisher/plan.mjs';
import { buildRollback, publish } from '../publisher/publisher.mjs';
import { V1 } from '../publisher/v1-profile.mjs';

export const CDN_PREFIX = 'content-release/v1/';
export const ALIAS_PATH = 'public-prayers-v1.json';
// The implementation identity is sealed into plans/receipts only. It does not
// reach public bytes; a fixed value keeps the chain reproducible across Node versions.
const IMPLEMENTATION = 'a'.repeat(64);
const STATE = 'v1-g1-fixtures';
export const EDIT_TASK = Object.freeze({
  schemaVersion: 1,
  edits: [{ kind: 'set', path: 'days/fixture-day', field: 'laudesAnt1', value: '<p>Сінтэтычны антыфон. Другая версія.</p>' }],
});

export function runSyntheticChain() {
  const dir = mkdtempSync(join(tmpdir(), 'mybrev-g1-fixtures-'));
  const store = openLocalStore(join(dir, 'state.sqlite'), STATE, { create: true, profile: V1 });
  try {
    const snapshot = () => store.read((tx) => readSnapshot(tx, STATE, V1));
    const states = [snapshot()];
    const forward = buildPlan(states[0], structuredClone(EDIT_TASK), IMPLEMENTATION, undefined, null, V1);
    const receipt = publish(store, forward.plan, forward.approvedSha, { apply: true, implementation: IMPLEMENTATION });
    states.push(snapshot());
    const undo = buildRollback(store, receipt.approvedSha, IMPLEMENTATION);
    publish(store, undo.plan, undo.approvedSha, { apply: true, implementation: IMPLEMENTATION });
    states.push(snapshot());
    return states.map(({ cdn, legacy }) => ({ release: cdn.release, files: cdn.files, legacy }));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export { canonical, parseCanonical };
