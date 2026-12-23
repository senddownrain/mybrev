/** Firestore reads, changed public bytes and time of typical publications on a corpus of production size. */
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import test from 'node:test';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { openEditorialEmulator } from './helpers/editorial-release.mjs';
import { meterReads } from './helpers/read-meter.mjs';

const DAYS = 3300;
const PRAYERS = 430;
const markdown = { textFormat: 'mybrev-markdown', textFormatVersion: 1 };

test('a small publication reads a bounded number of documents, whatever the size of the catalog', async (t) => {
  const documents = Object.fromEntries([
    ...Array.from({ length: DAYS }, (_, i) => [`days/load-${i}`, { _date: '03.12', _kind: 'fixed', _place: 'pinsk', _templates: ['common-pastors'], _defaultTemplate: 'common-pastors', laudesAnt1: '<p>Тэкст</p>' }]),
    ...Array.from({ length: PRAYERS }, (_, i) => [`prayers/load-${i}`, { title: `Малітва ${i}`, text: 'Тэкст', ...markdown, tags: ['Агульны'] }]),
  ]);
  const release = await openEditorialEmulator({ documents });
  t.after(() => release.close());
  await release.publish();
  const meter = meterReads(release.db);
  const measure = async (id, changes, limit) => {
    await release.submit(id, changes);
    const published = release.files();
    meter.take();
    const started = performance.now();
    const planned = await release.plan({ release: id });
    const phases = { plan: meter.take() };
    await planned.reserve();
    phases.reserve = meter.take();
    await planned.apply({ beforeCommit: async (step) => { phases[step] = meter.take(); } });
    phases.finish = meter.take();
    const total = Object.values(phases).reduce((sum, count) => sum + count, 0);
    const files = Object.entries(release.files());
    const upload = files.filter(([path, text]) => published[path] !== text);
    const bytes = (rows) => Math.round(rows.reduce((sum, [, text]) => sum + Buffer.byteLength(text), 0) / 1024);
    t.diagnostic(JSON.stringify({ id, total, phases, seconds: +((performance.now() - started) / 1000).toFixed(1),
      uploadFiles: upload.length, uploadKiB: bytes(upload), generationKiB: bytes(files) }));
    assert.ok(total < limit, `${id}: ${total} reads`);
    return { total, trusted: Boolean(planned.sealed.plan.firestore.base) };
  };
  const day = async (n, text = `Праўка ${n}`) => {
    const source = await release.source(`days/load-${n}`);
    return documentChange('days', `load-${n}`, source, { ...source, laudesAnt1: `<p>${text}</p>` });
  };
  const retitle = async (title) => [catalogChange('prayers', 'p-existing', 'update', await release.source('prayers/p-existing'), { title })];

  const full = await measure('full-path', await retitle('Поўны шлях'), 2.5 * (DAYS + PRAYERS));
  assert.equal(full.trusted, false);
  assert.ok(full.total > 2 * (DAYS + PRAYERS), 'the safe path still compares everything twice');

  await release.closeClients();
  assert.equal((await measure('first-copy', await retitle('Першая копія'), 2.5 * (DAYS + PRAYERS))).trusted, false);

  const small = [
    await measure('one-prayer', await retitle('Выпраўленая малітва'), 400),
    await measure('create-prayer', [catalogChange('prayers', 'p-new', 'create', null, { title: 'Новая', text: 'Тэкст', ...markdown, source: 'Крыніца', tags: [], categoryIds: [] })], 400),
    await measure('delete-prayer', [catalogChange('prayers', 'p-new', 'delete', await release.source('prayers/p-new'))], 400),
    await measure('one-antiphon', [await day(0)], 400),
    await measure('batch-of-ten', await Promise.all(Array.from({ length: 10 }, (_, n) => day(n + 1))), 700),
  ];
  assert.ok(small.every(({ trusted }) => trusted));
  assert.equal(release.rows('days')['load-10'].laudesAnt1, '<p>Праўка 10</p>');
  assert.equal(release.rows('prayers')['p-new'], undefined);
});
