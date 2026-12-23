import test from 'node:test';
import assert from 'node:assert/strict';
import { buildPrayerCategoryMenu, closedCollectionOrder } from '../src/utils/prayerCategoryMenu.js';

const globals = [
  { id: 'mary', name: 'Марыйныя', tags: ['Марыя'] },
  { id: 'litanies', name: 'Літаніі', tags: ['Літанія'] },
];

test('new users see global categories followed by their personal categories', () => {
  const menu = buildPrayerCategoryMenu(
    globals,
    [{ name: 'На раніцу', tags: ['Ранішняя'] }],
    [],
  );

  assert.deepEqual(menu.map(({ name, scope }) => ({ name, scope })), [
    { name: 'Марыйныя', scope: 'global' },
    { name: 'Літаніі', scope: 'global' },
    { name: 'На раніцу', scope: 'personal' },
  ]);
});

test('a global category can be hidden locally without changing the global list', () => {
  const menu = buildPrayerCategoryMenu(globals, [], ['mary']);

  assert.deepEqual(menu.map((category) => category.name), ['Літаніі']);
  assert.equal(globals.length, 2);
});

test('clearing local hidden ids restores the default global list', () => {
  const hiddenMenu = buildPrayerCategoryMenu(globals, [], ['mary', 'litanies']);
  const restoredMenu = buildPrayerCategoryMenu(globals, [], []);

  assert.deepEqual(hiddenMenu, []);
  assert.deepEqual(restoredMenu.map((category) => category.name), ['Марыйныя', 'Літаніі']);
});

test('a closed collection keeps its saved sequence at the top level and under a public category', () => {
  const closed = (id, extra) => ({ id, name: id, accessSchemaVersion: 2, effectiveAccessSets: ['synthetic'], prayerIds: ['c', 'a', 'b'], ...extra });
  const open = { id: 'open', name: 'Open', prayerIds: ['c', 'a', 'b'] };
  const root = closed('root');
  const underOpen = closed('under-open', { parentId: 'open' });
  const nested = closed('nested', { parentId: 'under-open' });
  const all = [open, root, underOpen, nested];
  const order = (category) => { const map = closedCollectionOrder(category, all); return map && [...map.keys()]; };

  assert.deepEqual(order(root), ['c', 'a', 'b']);
  assert.deepEqual(order(underOpen), ['c', 'a', 'b']);
  assert.equal(order(nested), null);
  assert.equal(order(open), null);
  assert.equal(order(closed('orphan', { parentId: 'missing' })), null);
  assert.equal(order(closed('empty', { prayerIds: [] })), null);
  assert.equal(order(undefined), null);
});
