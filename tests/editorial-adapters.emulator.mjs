/** Novenas and year overrides reach readers only through the queue of the shared Publisher. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { createEditorialContent } from '../functions-catalog/editorial-content.mjs';
import { documentChange, inverseChange } from '../src/utils/editorial/changes.mjs';
import { publicationDocument } from '../src/utils/novena/drafts.mjs';
import { openEditorialEmulator } from './helpers/editorial-release.mjs';

const NOVENA = 'novenaDefinitions';
const definition = (patch = {}) => ({ schemaVersion: 1, novenaId: 'p-existing', sourcePrayerId: 'p-existing', title: 'Навэнна', contentVersion: 1,
  durationDays: 1, status: 'published', trackerEnabled: true, schedule: { enabled: false, extraDates: [], type: 'manual' },
  template: [{ type: 'prayer', prayerId: 'p-existing' }], days: [{ number: 1, blocks: [] }], ...patch });

async function start(t) {
  const r = await openEditorialEmulator();
  t.after(() => r.close());
  await r.publish();
  const handle = createEditorialContent({ db: r.db, authorize: async () => {} });
  return { r, async release(id, changes) {
    await r.submit(id, changes, 'editor');
    const { ok } = await handle({ auth: { uid: 'publisher' }, data: { schemaVersion: 1, method: 'publish', params: { releaseId: id } } });
    assert.ok(ok);
    return r.work();
  } };
}

test('a novena is published, corrected, returned and withdrawn with a growing version', async (t) => {
  const { r, release } = await start(t);
  await r.db.doc('novenaDrafts/p-existing').set({ ...definition({ status: 'draft' }), blockers: [] });
  const live = async () => { const row = await r.source(`${NOVENA}/p-existing`); if (row) delete row.id; return row; };
  const { status, problem } = await release('novena-1', [documentChange(NOVENA, 'p-existing', null, definition())]);
  assert.deepEqual([status, problem], ['published', undefined]);
  assert.deepEqual(await live(), definition());
  assert.equal(await r.source('editorialChanges/novenaDefinitions~p-existing'), null);
  assert.equal((await r.source('novenaDrafts/p-existing')).everPublished, true);

  const change = documentChange(NOVENA, 'p-existing', await live(), publicationDocument(definition({ title: 'Новая назва' }), await live()));
  assert.equal((await release('novena-2', [change])).status, 'published');
  assert.deepEqual([(await live()).contentVersion, (await live()).title], [2, 'Новая назва']);
  assert.equal((await release('novena-3', [inverseChange(change)])).status, 'published');
  assert.deepEqual([(await live()).contentVersion, (await live()).title], [3, 'Навэнна'], 'the old text comes back under a new number');

  assert.equal((await release('novena-4', [documentChange(NOVENA, 'p-existing', await live(), null)])).status, 'published');
  assert.equal(await live(), null);
  assert.equal((await release('novena-5', [documentChange(NOVENA, 'p-existing', null, definition())])).status, 'published');
  assert.equal((await live()).contentVersion, 4, 'progress of readers never meets a reused number');
});

test('a novena with a closed or missing prayer, or a moved source, returns to the editor', async (t) => {
  const { r, release } = await start(t);
  for (const [id, prayerId] of [['novena-closed', 'p-closed'], ['novena-lost', 'p-nowhere']]) {
    const broken = definition({ template: [{ type: 'prayer', prayerId }] });
    assert.deepEqual(await release(id, [documentChange(NOVENA, 'p-existing', null, broken)]), { releaseId: id, status: 'failed', problem: 'invalid' });
  }
  await r.db.doc(`${NOVENA}/p-existing`).set(definition({ title: 'Іншая' }));
  assert.equal((await release('novena-stale', [documentChange(NOVENA, 'p-existing', definition(), definition({ title: 'Мая' }))])).problem, 'staleSource');
  assert.equal((await r.source(`${NOVENA}/p-existing`)).title, 'Іншая');
});

test('a year override is a part of the ordinary content release', async (t) => {
  const { r, release } = await start(t);
  const row = { year: 2026, scope: 'diocese', dioceseId: 'pinsk', action: 'move', targetCelebrationId: 'francis-xavier',
    originalDate: '2026-12-10', effectiveDate: '2026-12-12', from: '2026-12-10', to: '2026-12-12', status: 'confirmed', source: 'manual', reason: 'Рашэнне', enabled: true };
  const create = documentChange('liturgicalYearOverrides', 'new-one', null, row);
  const done = await release('override-1', [create]);
  assert.deepEqual([done.status, done.releaseSeq], ['published', 2]);
  assert.equal(r.rows('liturgicalYearOverrides')['new-one'].effectiveDate, '2026-12-12');
  const bad = documentChange('liturgicalYearOverrides', 'new-two', null, { ...row, year: 2025 });
  assert.equal((await release('override-2', [bad])).problem, 'invalid');
  const lost = documentChange('liturgicalYearOverrides', 'new-two', null, { ...row, targetCelebrationId: 'nowhere' });
  assert.equal((await release('override-lost', [lost])).problem, 'invalid', 'a broken link returns to the editor instead of stopping the queue');
  assert.equal((await release('override-3', [inverseChange(create)])).status, 'published');
  assert.equal('new-one' in r.rows('liturgicalYearOverrides'), false);
});
