import assert from 'node:assert/strict';
import test from 'node:test';
import { calendarEntries, hourParts, officeKindOf, PROPER, partSource, TEMPLATE, writePart } from '../src/utils/editorial/officeEditor.mjs';

test('Office editor: a part says where its text lives and an own text is removed without touching the shared one', () => {
  const row = { id: '28-10-x', _schema: 2, title: 'Свята', _date: '28.10', _celebrationId: 'x', _templates: ['apostles'] };
  assert.equal(officeKindOf(PROPER, row), 'proper');
  assert.ok(hourParts('laudes', PROPER, row).some(({ field }) => field === 'laudesPr'));
  const apostles = { id: 'apostles', title: 'Апосталы', laudesPr: 'Агульная' };
  const shared = { document: { collection: PROPER, row }, resolved: { laudesPr: 'Агульная' }, templates: [apostles] };
  const from = partSource('laudesPr', shared);
  assert.deepEqual([from.kind, from.collection, from.id], ['template', TEMPLATE, 'apostles']);
  const own = writePart(row, 'laudesPr', 'Уласная');
  assert.equal(partSource('laudesPr', { ...shared, document: { collection: PROPER, row: own }, resolved: { laudesPr: 'Уласная' } }).kind, 'own');
  assert.deepEqual(writePart(own, 'laudesPr', undefined), row);
  assert.equal(apostles.laudesPr, 'Агульная');
  assert.ok(calendarEntries('2026-10-28', 'minsk-mohilev').some(({ id }) => id === '28-10-sv-simon-jude-apostles'));
});
