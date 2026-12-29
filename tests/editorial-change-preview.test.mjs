import assert from 'node:assert/strict';
import test from 'node:test';
import { describeSource, inheritedFields, publishedTogether } from '../src/utils/editorial/changePreview.mjs';
import { documentChange, inverseChange } from '../src/utils/editorial/changes.mjs';
import { partSource, PROPER } from '../src/utils/editorial/officeEditor.mjs';

const row = { id: '28-12-x', _schema: 2, _celebrationId: 'x', _date: '28.12', _fieldRules: { vesperHymn: { source: 'current-day' } } };
const change = (next, source = row) => documentChange(PROPER, row.id, source, next);

test('a part that loses its own text is inherited; a corrected one and other collections are not', () => {
  const back = inverseChange(change({ ...row, vesperHymn: '<p>Новы</p>', laudesPr: '<p>Малітва</p>' }));
  assert.deepEqual(inheritedFields(back).sort(), ['laudesPr', 'vesperHymn']);
  assert.deepEqual(inheritedFields(change({ ...row, vesperHymn: '<p>Новы</p>' })), []);
  assert.deepEqual(inheritedFields(change({ ...row, laudesHymn: '' })), ['laudesHymn'], 'an emptied part');
  assert.deepEqual(inheritedFields(change({ ...row, _fieldRules: { vesperHymn: { source: 'common' } } })), ['vesperHymn'], 'another source');
  assert.deepEqual(inheritedFields(documentChange('readings', 'r', { title: 'а', gospel: { text: 'x' } }, { title: 'а' })), []);
});

test('the review names the source: this day, a shared text, an omitted and a missing part', () => {
  const day = { id: 'christmas-28-12', _date: '28.12', _periodType: 'christmas', vesperHymn: '<p>Гімн</p>' };
  const context = { document: { collection: PROPER, row }, resolved: { vesperHymn: day.vesperHymn }, provenance: { vesperHymn: 'current-day' }, temporal: [day] };
  const source = partSource('vesperHymn', context);
  assert.equal(source.value, day.vesperHymn);
  assert.match(describeSource(source, 'current-day'), /^Будзе выкарыстаны тэкст з бягучага дня: /u);
  const omitted = { ...row, _fieldRules: { vesperHymn: { omit: true } } };
  assert.match(describeSource(partSource('vesperHymn', { ...context, document: { collection: PROPER, row: omitted } })), /наўмысна/u);
  assert.match(describeSource(partSource('vesperHymn', { ...context, resolved: { vesperHymn: '' } })), /не знойдзены/u);
});

test('the preview uses exactly what is published together', () => {
  const rows = [{ id: 'a', group: 'g' }, { id: 'b', group: 'g' }, { id: 'c' }, { id: 'd' }, { id: 'e', releaseId: 'r' }];
  const ids = (id, selected) => publishedTogether(rows.find((item) => item.id === id), rows, selected).map((item) => item.id);
  assert.deepEqual([ids('a'), ids('c'), ids('c', ['c', 'd']), ids('e', ['c'])], [['a', 'b'], ['c'], ['c', 'd'], ['e']]);
});
