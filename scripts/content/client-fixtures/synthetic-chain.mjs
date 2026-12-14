// Runs the C1.2a workflow with the pinned V1 profile in local SQLite:
// N → N+1 (one edit) → N+2 (compensation).
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { canonical, parseCanonical } from '../publisher/canonical.mjs';
import { openLocalStore, readSnapshot } from '../publisher/local-store.mjs';
import { buildPlan } from '../publisher/plan.mjs';
import { buildRollback, publish } from '../publisher/publisher.mjs';
import { V1 } from '../publisher/v1-profile.mjs';
import { LEGACY_HOSTING_ALIAS, V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../release-builder/format.mjs';

export const CDN_PREFIX = V1_HOSTING_PREFIX;
export const ALIAS_PATH = V1_HOSTING_ALIAS;
export const LEGACY_ONLY_PRAYER_IDS = Object.freeze([
  'catholicby-yearcycle-100107', 'catholicby-yearcycle-100108', 'catholicby-yearcycle-100109',
]);
// The implementation identity is sealed into plans/receipts only. It does not
// reach public bytes; a fixed value keeps the chain reproducible across Node versions.
const IMPLEMENTATION = 'a'.repeat(64);
const STATE = 'v1-g1-fixtures';
export const EDIT_TASK = Object.freeze({
  schemaVersion: 1,
  edits: [{ kind: 'set', path: 'days/fixture-day', field: 'laudesAnt1', value: '<p>Сінтэтычны антыфон. Другая версія.</p>' }],
});

function legacyBaseline(v1Alias) {
  const catalog = JSON.parse(v1Alias);
  const category = catalog.categories.find(({ id }) => id === 'fixture-category');
  for (const id of LEGACY_ONLY_PRAYER_IDS) {
    catalog.prayers.push({ id, title: 'Editorial fixture', text: 'Synthetic legacy prayer', categoryId: category.id });
    category.prayerIds.push(id);
  }
  // Deliberately keep the legacy exporter serialization so a rewrite is detectable.
  return JSON.stringify(catalog) + '\n';
}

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
    const baseline = legacyBaseline(states[0].cdn.files[ALIAS_PATH]);
    return states.map(({ cdn, legacy }, index) => ({
      release: cdn.release,
      files: { ...cdn.files, [LEGACY_HOSTING_ALIAS]: baseline },
      legacy,
      ...(index === 1 && { publisherApproval: { plan: forward.plan, approvedSha: forward.approvedSha } }),
    }));
  } finally {
    store.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

export { canonical, parseCanonical };
