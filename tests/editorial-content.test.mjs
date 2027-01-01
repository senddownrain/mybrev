import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { catalogScope, overlayCatalog } from '../src/utils/editorial/catalogScope.mjs';
import { overlayReader, pendingRows, withRow } from '../src/utils/editorial/overlayReader.mjs';
import { readingBinding } from '../src/utils/editorial/readingBinding.mjs';
import { planReadings, resolveRuntimeDay, selectReadingDocuments } from '../src/utils/ordo/runtime.js';
import { applyReadingIdentity, createParsedReadingDraft } from '../src/utils/parsedReadingEditor.js';

const code = (expected) => (error) => error.code === expected;

test('public and closed catalog edits never mix or change sides', () => {
  const content = { prayers: [{ id: 'open', title: 'А', accessSets: [] }, { id: 'closed', title: 'З', accessSets: ['priest'] }], categories: [] };
  const edit = (id, patch, action = 'update') => ({ kind: 'prayers', id, action, patch });
  assert.equal(catalogScope(content, [edit('open', { title: 'Б' })]), 'public');
  assert.equal(catalogScope(content, [edit('closed', { title: 'Б' })]), 'closed');
  assert.throws(() => catalogScope(content, [edit('open', { accessSets: ['priest'] })]), code('access-change'));
  assert.throws(() => catalogScope(content, [edit('closed', { accessSets: [] })]), code('access-change'));
  assert.throws(() => catalogScope(content, [edit('open', { title: 'Б' }), edit('closed', { title: 'Б' })]), code('mixed-scope'));
  const shown = overlayCatalog({ ...content, categories: [{ id: 'c', prayerIds: ['open'] }] }, [catalogChange('prayers', 'open', 'delete', content.prayers[0])]);
  assert.deepEqual([shown.prayers.map(({ id }) => id), shown.categories[0].prayerIds], [['closed'], []]);
});

test('the preview reads prepared and unsaved rows over the published corpus', async () => {
  const published = { id: 'r', _date: '28.10', title: 'Старая' };
  const base = { get: async (_name, id) => (id === 'r' ? published : null), periodDay: async () => null,
    query: async () => [published], all: async () => [published] };
  const changes = [documentChange('readings', 'r', published, { ...published, title: 'Новая' })];
  const rows = withRow(await pendingRows(base, changes), 'readings', 'n', { _date: '28.10', title: 'Незахаваная' });
  const found = await overlayReader(base, rows).query([['readings', 'date', '28.10']]);
  assert.deepEqual(found.map(({ title }) => title), ['Незахаваная', 'Новая']);
  assert.equal(published.title, 'Старая');
});

test('new readings opened from any day are bound the way the reader looks them up', () => {
  assert.equal(readingBinding('2026-02-20', '').periodWeekNumber, null, 'the days after Ash Wednesday have no week');
  assert.deepEqual(readingBinding('2026-05-14', '', 'feast-ascension').feast, 'feast-ascension');
  for (let time = Date.UTC(2026, 0, 1); time < Date.UTC(2027, 0, 1); time += 864e5) {
    const date = new Date(time).toISOString().slice(0, 10);
    const resolved = resolveRuntimeDay(date, { diocese: 'minsk-mohilev' });
    for (const dayId of new Set(['', ...[resolved.primary, ...resolved.alternatives].flatMap((option) => option.daysRef?.dayIds || [])])) {
      const seed = readingBinding(date, 'minsk-mohilev', dayId);
      const row = { ...applyReadingIdentity({}, { ...createParsedReadingDraft({}, seed), sourceType: seed.type, variant: seed.variant }), id: 'new' };
      const plan = planReadings(resolved, { dayId });
      assert.ok(plan.options.some((option) => option.lookup.some((entry) => selectReadingDocuments(entry, option, [row]).length)), `${date} ${dayId}`);
    }
  }
});
