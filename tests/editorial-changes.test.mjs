import assert from 'node:assert/strict';
import test from 'node:test';
import { applyDocumentChange, assertBatch, assertCatalogSource, assertChange, catalogChange, catalogEdits, documentChange, inverseChange,
  missingCompanions, sameValue } from '../src/utils/editorial/changes.mjs';
import { dependentsOf, overlayRows } from '../src/utils/editorial/dependencies.mjs';

const code = (expected) => (error) => error.code === expected;
const day = { id: 'd1', title: 'Дзень', laudesPr: 'а', unknown: { keep: true }, updatedAt: { seconds: 1, nanoseconds: 0 } };

test('a document change keeps only what the editor changed and applies to the exact source', () => {
  assert.equal(documentChange('days', 'd1', day, { ...day, updatedAt: { seconds: 9, nanoseconds: 0 } }), null, 'bookkeeping is not an edit');
  const { laudesPr: _removed, ...rest } = day;
  const change = documentChange('days', 'd1', day, { ...rest, title: 'Новы' });
  assert.deepEqual([change.set, change.remove, change.before], [{ title: 'Новы' }, ['laudesPr'], { title: 'Дзень', laudesPr: 'а' }]);
  const next = applyDocumentChange(day, change);
  assert.deepEqual([next.title, 'laudesPr' in next, next.unknown], ['Новы', false, { keep: true }]);
  assert.deepEqual(applyDocumentChange({ ...day, vesperPr: 'іншы рэдактар' }, change).vesperPr, 'іншы рэдактар', 'another field may move');
  assert.throws(() => applyDocumentChange({ ...day, title: 'іншы рэдактар' }, change), code('source-changed'));
  assert.throws(() => applyDocumentChange(null, change), code('source-changed'));
  assert.throws(() => applyDocumentChange(day, documentChange('days', 'd1', null, day)), code('already-exists'));
  assert.throws(() => applyDocumentChange({ ...day, extra: 1 }, documentChange('days', 'd1', day, null)), code('source-changed'), 'a delete needs the whole source');
});

test('every document change can be reverted', () => {
  for (const [before, after] of [[null, day], [day, null], [day, { ...day, title: 'Новы', laudesPr: undefined, vesperPr: 'в' }]]) {
    const change = documentChange('days', 'd1', before, after);
    const reverted = applyDocumentChange(applyDocumentChange(before, change), inverseChange(change));
    assert.equal(documentChange('days', 'd1', before, reverted), null);
  }
});

test('the contract refuses foreign collections, paths, service fields and closed texts', () => {
  const change = documentChange('days', 'd1', null, day);
  for (const patch of [{ collection: 'admins' }, { documentId: 'a/b' }, { documentId: '__x__' }, { set: { __proto: 1 } }, { set: { updatedAt: 1 } }, { schemaVersion: 2 }, { action: 'merge' }]) {
    assert.throws(() => assertChange({ ...change, ...patch }), code('invalid-change'), JSON.stringify(patch));
  }
  assert.throws(() => assertChange(catalogChange('prayers', 'p', 'create', null, { title: 'x', accessSets: ['priest'] })), code('protected-change'));
  assert.throws(() => assertBatch([change, change]), code('duplicate-change'));
  assert.throws(() => assertBatch(Array.from({ length: 41 }, (_, index) => ({ ...change, documentId: `d${index}` }))), code('batch-too-large'));
  assert.throws(() => assertBatch([]), code('empty-batch'));
  assert.equal(sameValue({ a: 1, b: { seconds: 1, nanoseconds: 2, extra: 'sdk' } }, { b: { nanoseconds: 2, seconds: 1 }, a: 1 }), true);
});

test('a catalog edit compares its source and travels with the new objects it uses', () => {
  const prayer = { id: 'p', title: 'А', text: 'Б', tags: [] };
  assert.equal(catalogChange('prayers', 'p', 'update', prayer, { title: 'А', source: '', tags: [] }), null);
  const change = catalogChange('prayers', 'p', 'update', prayer, { title: 'Новая', categoryId: 'c' });
  assertCatalogSource(prayer, change);
  assert.throws(() => assertCatalogSource({ ...prayer, title: 'іншая' }, change), code('source-changed'));
  const category = catalogChange('prayerCategories', 'c', 'create', null, { name: 'Новая' });
  assert.deepEqual(missingCompanions([change], [change, category]), [category]);
  assert.deepEqual(catalogEdits([change, category]).map(({ kind }) => kind), ['categories', 'prayers']);
});

test('deletion names every document that still uses the record', () => {
  const corpus = { readings: [{ id: 'r', title: 'Чытанні', _dayId: 'd1' }, { id: 'r2', _massReadingsRef: { doc: 'r' } }],
    liturgicalCelebrations: [{ id: 'c', daysRef: { dayIds: ['d1'] }, templates: ['pastors'] }],
    liturgicalProperTexts: [{ id: 'x', _fieldRules: { laudesHymn: { template: 'pastors' } } }] };
  assert.deepEqual(dependentsOf('days', 'd1', corpus).map(({ id }) => id), ['r', 'c']);
  assert.deepEqual(dependentsOf('days', 'd1', { ...corpus, liturgicalProperTexts: [{ id: 'd1' }] }), [], 'the same identity stays available');
  assert.deepEqual(dependentsOf('readings', 'r', corpus).map(({ id }) => id), ['r2']);
  assert.deepEqual(dependentsOf('liturgicalTemplates', 'pastors', corpus).map(({ id }) => id).sort(), ['c', 'x']);
  const removed = documentChange('readings', 'r', corpus.readings[0], null);
  assert.deepEqual(dependentsOf('days', 'd1', { readings: overlayRows('readings', corpus.readings, [removed]) }), [], 'a prepared deletion counts');
});
