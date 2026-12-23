/** The parallel scan returns every document exactly once, whatever the published index knows about it. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { openEditorialEmulator } from './helpers/editorial-release.mjs';

test('ranges cover documents before, between and after the indexed IDs', async (t) => {
  const day = (i) => ({ _date: '03.12', _kind: 'fixed', laudesAnt1: `<p>Тэкст ${i}</p>` });
  const r = await openEditorialEmulator({ documents: Object.fromEntries(Array.from({ length: 230 }, (_, i) => [`days/load-${i}`, day(i)])) });
  t.after(() => r.close());
  // The index does not know these, and it still lists one that is gone.
  const extra = ['!first', 'load-100-a', 'load-9z', 'ż-last', '😀-astral', '\uFFFD-bmp'];
  await Promise.all(extra.map((id) => r.db.doc(`days/${id}`).set(day(id))));
  await r.db.doc('days/load-120').delete();
  const stored = (await r.db.collection('days').get()).docs.map(({ id }) => id).sort();
  const { baseline } = await r.scan();
  const read = Object.keys(baseline.documents).filter((path) => path.startsWith('days/')).map((path) => path.slice(5)).sort();
  assert.deepEqual(read, stored);
  assert.equal(baseline.inventory.days, stored.length);
});
