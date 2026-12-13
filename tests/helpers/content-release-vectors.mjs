// Shared G1 negative vectors (negative/INDEX.json, CLIENT_CONTRACT.md): one rule set
// for the Node state machine test and the Chrome IndexedDB run.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const NEGATIVE = fileURLToPath(new URL('../fixtures/content-release-v1/negative/', import.meta.url));
export const VECTORS = JSON.parse(readFileSync(path.join(NEGATIVE, 'INDEX.json')));
export const caseOf = (item) => JSON.parse(readFileSync(path.join(NEGATIVE, item.id, 'case.json')));

// G1 reason -> Web reader code(s). Some G1 reasons share one reader check, e.g. a
// duplicate key fails the JCS round trip. A new reason must be mapped here explicitly.
const REASONS = {
  'stale-seq': ['stale-ignored'], 'seq-conflict': ['seq-conflict'], 'byte-length': ['byte-length'],
  sha256: ['sha256'], 'missing-object': ['missing'], utf8: ['utf8'], jcs: ['jcs'], 'duplicate-key': ['jcs'],
  'unknown-schema': ['unsupported-version'], 'unknown-codec': ['unsupported-version', 'codec'],
  'min-reader': ['unsupported-version'], 'liturgy-data-version': ['unsupported-version'],
  'string-table': ['codec'], 'id-mismatch': ['codec'], partition: ['partition'], count: ['count'],
  digest: ['digest'], 'content-version': ['digest'], 'duplicate-id': ['count', 'partition', 'duplicate-id'],
  'non-public-field': ['non-public-field'], 'unknown-field': ['non-public-field'], lookup: ['lookup', 'dangling-ref'],
  'collection-inventory': ['schema'], schema: ['schema'], oversized: ['oversize'],
  'alias-bytes': ['alias', 'jcs'], 'alias-projection': ['alias'],
  'period-day-conflict': ['period-day-conflict'], 'period-day-canonical-mismatch': ['period-day-canonical-mismatch'],
  'period-day-retired-canonical': ['period-day-retired-canonical'],
  'audit-only': ['activated'], 'compatible-metadata': ['activated'], 'stored-objects': ['activated'],
};

export const isAlias = (item) => item.id.startsWith('alias-');
/**
 * Starting states of a vector. `installed` = release N with its objects. A vector with
 * `byStoredObjects` (lookup-missing) depends on the stored objects, not on the active
 * release: `empty` device, N active but its objects `cleared`, and `installed`.
 */
export const statesOf = (item) => (item.byStoredObjects ? ['empty', 'cleared', 'installed'] : ['installed']);
/** The vector with the expectation of one starting state. */
export function expectedIn(item, state) {
  if (!item.byStoredObjects) return item;
  const client = item.byStoredObjects[state === 'installed' ? 'release-1' : 'none'];
  return { ...item, client, reason: client === 'accept' ? 'stored-objects' : item.reason };
}

/** `outcome` is the update status or the error code; `objectGets` counts requests under objects/. */
export function assertOutcome(item, { outcome, objectGets }) {
  const codes = REASONS[item.reason];
  assert.ok(codes, `unmapped reason ${item.reason}`);
  // The V1 reader never reads the alias; verifyAliasBytes is asserted separately.
  if (isAlias(item)) { assert.equal(outcome, 'activated'); return; }
  assert.ok(codes.includes(outcome), `${item.id}: got ${outcome}, expected ${codes}`);
  // The caller must tell "needs a newer reader" from damage.
  assert.equal(outcome === 'unsupported-version', item.client === 'keep-previous', `${item.id}: ${item.client}`);
  assert.equal(outcome === 'activated', item.client === 'accept', `${item.id}: ${item.client}`);
  assert.equal(outcome === 'stale-ignored', item.client === 'ignore', `${item.id}: ${item.client}`);
  if (item.fetchObjects === false) assert.equal(objectGets, 0, `${item.id}: objects requested before the decision`);
}
export const aliasCodes = (item) => REASONS[item.reason];
