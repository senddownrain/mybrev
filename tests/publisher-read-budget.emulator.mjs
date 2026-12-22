/** Firestore document reads of one typical publication, counted per phase on a corpus of production size. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogChange } from '../src/utils/editorial/changes.mjs';
import { openEditorialEmulator } from './helpers/editorial-release.mjs';
import { meterReads } from './helpers/read-meter.mjs';

const DAYS = 3300;
const PRAYERS = 430;
const markdown = { textFormat: 'mybrev-markdown', textFormatVersion: 1 };

test('reads of one corrected prayer', async (t) => {
  const documents = Object.fromEntries([
    ...Array.from({ length: DAYS }, (_, i) => [`days/load-${i}`, { _date: '03.12', _kind: 'fixed', _place: 'pinsk', _templates: ['common-pastors'], _defaultTemplate: 'common-pastors', laudesAnt1: '<p>Тэкст</p>' }]),
    ...Array.from({ length: PRAYERS }, (_, i) => [`prayers/load-${i}`, { title: `Малітва ${i}`, text: 'Тэкст', ...markdown, tags: ['Агульны'] }]),
  ]);
  const release = await openEditorialEmulator({ documents });
  t.after(() => release.close());
  await release.publish();
  const source = await release.source('prayers/p-existing');
  await release.submit('read-budget', [catalogChange('prayers', 'p-existing', 'update', source, { title: 'Выпраўленая малітва' })]);
  const meter = meterReads(release.db);
  const planned = await release.plan({ release: 'read-budget' });
  const phases = { plan: meter.take() };
  await planned.reserve();
  phases.reserve = meter.take();
  await planned.apply({ beforeCommit: async (step) => { phases[step] = meter.take(); } });
  phases.finish = meter.take();
  const total = Object.values(phases).reduce((sum, count) => sum + count, 0);
  t.diagnostic(JSON.stringify({ total, phases }));
  assert.equal((await release.source('prayers/p-existing')).title, 'Выпраўленая малітва');
});
