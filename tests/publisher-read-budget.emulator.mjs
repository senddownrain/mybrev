/** Firestore document reads of typical publications, counted per phase on a corpus of production size. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { openEditorialEmulator } from './helpers/editorial-release.mjs';
import { meterReads } from './helpers/read-meter.mjs';

const DAYS = 3300;
const PRAYERS = 430;
const markdown = { textFormat: 'mybrev-markdown', textFormatVersion: 1 };

test('a publication reads the whole catalog twice, whatever the number of edits', async (t) => {
  const documents = Object.fromEntries([
    ...Array.from({ length: DAYS }, (_, i) => [`days/load-${i}`, { _date: '03.12', _kind: 'fixed', _place: 'pinsk', _templates: ['common-pastors'], _defaultTemplate: 'common-pastors', laudesAnt1: '<p>Тэкст</p>' }]),
    ...Array.from({ length: PRAYERS }, (_, i) => [`prayers/load-${i}`, { title: `Малітва ${i}`, text: 'Тэкст', ...markdown, tags: ['Агульны'] }]),
  ]);
  const release = await openEditorialEmulator({ documents });
  t.after(() => release.close());
  await release.publish();
  const meter = meterReads(release.db);
  const measure = async (id, changes) => {
    await release.submit(id, changes);
    meter.take();
    const planned = await release.plan({ release: id });
    const phases = { plan: meter.take() };
    await planned.reserve();
    phases.reserve = meter.take();
    await planned.apply({ beforeCommit: async (step) => { phases[step] = meter.take(); } });
    phases.finish = meter.take();
    const total = Object.values(phases).reduce((sum, count) => sum + count, 0);
    t.diagnostic(JSON.stringify({ id, total, phases }));
    // Two passes over the catalog: the plan and the comparison after direct writes are closed.
    assert.ok(phases.plan > DAYS && phases.reserve > DAYS);
    assert.ok(phases.manifest + phases.head + phases.receipt + phases.finish < 400, 'later checks are targeted');
    assert.ok(total < 2.5 * (DAYS + PRAYERS), `${total} reads`);
  };
  const day = async (n) => {
    const source = await release.source(`days/load-${n}`);
    return documentChange('days', `load-${n}`, source, { ...source, laudesAnt1: `<p>Праўка ${n}</p>` });
  };
  await measure('one-prayer', [catalogChange('prayers', 'p-existing', 'update', await release.source('prayers/p-existing'), { title: 'Выпраўленая малітва' })]);
  await measure('one-urgent-day', [await day(0)]);
  await measure('batch-of-thirty', await Promise.all(Array.from({ length: 30 }, (_, n) => day(n + 1))));
  assert.equal((await release.source('prayers/p-existing')).title, 'Выпраўленая малітва');
});
