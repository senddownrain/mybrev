import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { applyPlan, planFieldPatch, valueHash } from '../scripts/liturgy/lib/field-patch.mjs';
import { CONTENT_SCHEMA_VERSION, collectionDigest, documentHash, storedDocument } from '../scripts/content/lib/app-content.mjs';
import { planPatchManifest } from '../scripts/content/publish-patch-manifest.mjs';

const change = (field, before, after) => ({
  collection: 'days', document: 'a', field, before, after,
  beforeSha256: valueHash(before), afterSha256: valueHash(after),
});
const patch = { changes: [change('x', 'old', 'new'), change('y', null, 'added')] };
const docs = (data) => new Map([['days/a', data]]);

test('field patch: updates only listed fields, is idempotent and reversible', () => {
  const state = docs({ x: 'old', keep: 1 });
  const plan = planFieldPatch(patch, state);
  assert.deepEqual(plan.summary, { documents: 1, fields: 2, noop: 0, create: 0, delete: 0 });
  applyPlan(plan, state);
  assert.deepEqual(state.get('days/a'), { x: 'new', y: 'added', keep: 1 });
  assert.equal(planFieldPatch(patch, state).summary.noop, 2);
  const rollback = { changes: [change('x', 'new', 'old'), change('y', 'added', null)] };
  applyPlan(planFieldPatch(rollback, state), state);
  assert.deepEqual(state.get('days/a'), { x: 'old', keep: 1 });
});

test('field patch: a changed or missing target blocks everything', () => {
  for (const state of [docs({ x: 'edited meanwhile' }), docs(undefined)]) {
    const plan = planFieldPatch(patch, state);
    assert.ok(plan.conflicts.length);
    assert.throws(() => applyPlan(plan, state), /nothing applied/);
  }
});

test('reviewed Advent manifest: calendar revision matches the bundled definitions', () => {
  const read = (file) => JSON.parse(fs.readFileSync(new URL(file, import.meta.url), 'utf8'));
  const manifest = read('../reports/liturgy/advent-christmas-2026/manifest.json');
  const revision = manifest.changes.find((item) => item.document === 'current' && item.field === 'revision');
  assert.equal(revision.afterSha256, valueHash(read('../src/data/ordo/calendar-definitions.json').revision));
});

test('targeted manifest: only patched documents change, and only after the patch is applied', () => {
  const live = { _periodType: 'advent', x: 'new' };
  const other = documentHash(storedDocument('b', { x: 'untouched' }));
  const hashes = { a: documentHash(storedDocument('a', { _periodType: 'advent', x: 'old' })), b: other };
  const digest = collectionDigest(hashes);
  const input = {
    patch: { changes: [change('x', 'old', 'new')] },
    documents: new Map([['days/a', live]]),
    current: { schemaVersion: CONTENT_SCHEMA_VERSION, contentVersion: 5, collections: { days: { digest, version: 1, count: 2, bytes: 10 } } },
    indexes: new Map([['days', { collection: 'days', hashes, sizes: { a: 5, b: 5 }, digest, version: 1 }]]),
    now: 100,
  };
  const plan = planPatchManifest(input);
  assert.equal(plan.nextIndexes.get('days').hashes.b, other);
  assert.notEqual(plan.nextIndexes.get('days').hashes.a, hashes.a);
  assert.equal(plan.nextCurrent.collections.days.version, 2);
  assert.equal(plan.nextCurrent.contentVersion, 100);
  assert.throws(() => planPatchManifest({ ...input, documents: new Map([['days/a', { x: 'old' }]]) }), /not applied/);
  const extra = { ...change('revision', 6, 7), collection: 'liturgicalCalendarMeta', document: 'current' };
  const held = planPatchManifest({
    ...input,
    patch: { changes: [...input.patch.changes, extra] },
    documents: new Map([...input.documents, ['liturgicalCalendarMeta/current', { revision: 7 }]]),
  });
  assert.deepEqual(held.heldBack, ['liturgicalCalendarMeta']);
  assert.equal(held.nextCurrent.collections.liturgicalCalendarMeta, undefined);
});
