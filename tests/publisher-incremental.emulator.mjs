/** Releases planned from the trusted copy, compared with a complete scan and the full generator. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { FieldValue } from '@google-cloud/firestore';
import { catalogChange, documentChange } from '../src/utils/editorial/changes.mjs';
import { CLOSED_TEXT, openEditorialEmulator } from './helpers/editorial-release.mjs';

const markdown = { textFormat: 'mybrev-markdown', textFormatVersion: 1 };
const days = Object.fromEntries([1, 2].map((n) => [`days/window-${n}`, { _date: `0${n}.12`, _kind: 'fixed', _place: 'pinsk',
  _templates: ['common-pastors'], _defaultTemplate: 'common-pastors', laudesAnt1: '<p>Тэкст</p>' }]));

async function start(t) {
  const r = await openEditorialEmulator({ documents: days });
  t.after(() => r.close());
  await r.publish();
  await r.closeClients();
  await r.submit('first-copy', [await retitle(r, 'Першая')]);
  await r.publish('first-copy');
  return r;
}
const retitle = async (r, title) => catalogChange('prayers', 'p-existing', 'update', await r.source('prayers/p-existing'), { title });
const day = async (r, n, text) => {
  const source = await r.source(`days/window-${n}`);
  return documentChange('days', `window-${n}`, source, { ...source, laudesAnt1: `<p>${text}</p>` });
};
/** The copy equals a complete scan, and the full generator finds the published bytes in that scan. */
async function identical(r) {
  const [copy, scan] = [await r.read(), await r.scan()];
  assert.ok(copy.base, 'the copy is trusted');
  assert.equal(scan.base, undefined);
  assert.equal(copy.baselineSha, scan.baselineSha);
  assert.deepEqual(copy.legacyDrift, scan.legacyDrift);
  // An empty plan is refused only after the source projected exactly to the published generation.
  await assert.rejects(r.plan(), /Operation count/u);
}
const fallsBack = async (r) => assert.equal((await r.read()).base, undefined);

test('every kind of edit leaves the copy equal to a complete scan', { concurrency: true }, async (t) => {
  const r = await start(t);
  await identical(r);
  const template = await r.source('liturgicalTemplates/common-pastors');
  const releases = {
    'edit-prayer': [await retitle(r, 'Выпраўлена')],
    'create-both': [catalogChange('prayerCategories', 'cat-new', 'create', null, { name: 'Новая', order: 2, tags: [], prayerIds: [] }),
      catalogChange('prayers', 'p-new', 'create', null, { title: 'Новая', text: 'Тэкст', ...markdown, source: 'Крыніца', tags: ['Агульны'], categoryIds: ['cat-new'] })],
    'edit-office': [await day(r, 1, 'Праўка')],
    ...(template && { 'edit-template': [documentChange('liturgicalTemplates', 'common-pastors', template, { ...template, laudesAnt2: '<p>Агульны</p>' })] }),
    'delete-day': [documentChange('days', 'window-2', await r.source('days/window-2'), null)],
  };
  for (const [id, changes] of Object.entries(releases)) {
    await r.submit(id, changes);
    const planned = await r.publish(id);
    assert.ok(planned.sealed.plan.firestore.base, id);
    await identical(r);
  }
  await r.submit('delete-prayer', [catalogChange('prayers', 'p-new', 'delete', await r.source('prayers/p-new'))]);
  await r.publish('delete-prayer');
  await identical(r);
  assert.equal(r.rows('prayers')['p-new'], undefined);
  assert.equal(r.rows('days')['window-2'], undefined);
  const { parts } = await r.source('contentReleaseControl/base');
  assert.equal((await r.db.collection('contentReleaseControl/base/parts').get()).size, new Set(parts).size, 'replaced parts are removed');
  const { documents } = (await r.read()).baseline;
  assert.equal(JSON.stringify(documents).includes(CLOSED_TEXT), false, 'closed texts never enter the copy');
});

test('a tag shared with a closed prayer is hidden, shown and renamed from the copy', { concurrency: true }, async (t) => {
  const r = await start(t);
  const change = (tagChange) => ({ schemaVersion: 1, type: 'tag', collection: 'prayerTags', documentId: 'tag-shared', action: 'update', tagChange: { id: 'tag-shared', ...tagChange } });
  for (const [id, tagChange] of Object.entries({
    'tag-hide': { type: 'visibility', visibleInFilters: false },
    'tag-show': { type: 'visibility', visibleInFilters: true },
    'tag-rename': { type: 'rename', name: 'Новая назва' },
  })) {
    await r.submit(id, [change(tagChange)]);
    const planned = await r.publish(id);
    assert.ok(planned.sealed.plan.firestore.base, id);
    await identical(r);
    const [tag] = (await r.source('priestContentControl/prayerTags')).tags;
    assert.equal(tag.visibleInFilters, id !== 'tag-hide');
    // Hiding keeps the tag on the prayer and only turns the public filter off.
    const [ref] = r.rows('prayers')['p-existing'].prayerTagRefs;
    assert.deepEqual([ref.name, ref.visibleInFilters], [tag.name, tag.visibleInFilters], id);
  }
  assert.deepEqual(r.rows('prayers')['p-existing'].tags, ['Новая назва']);
  assert.equal((await r.source('protectedPrayers/p-closed')).text, CLOSED_TEXT);
  assert.equal(JSON.stringify(r.files()).includes(CLOSED_TEXT), false);
});

test('an answer lost after any step ends in the same release and a valid copy', { concurrency: true }, async (t) => {
  const r = await start(t);
  for (const lost of ['op-0', 'manifest', 'head', 'receipt']) {
    await r.submit(`lost-${lost}`, [await day(r, 1, lost)]);
    const planned = await r.plan({ release: `lost-${lost}` });
    assert.ok(planned.sealed.plan.firestore.base);
    await planned.reserve();
    await assert.rejects(planned.apply({ beforeCommit: async (step) => { if (step === lost) throw new Error('lost'); } }), /unconfirmed/u);
    await planned.apply({ resume: true });
    assert.equal(r.rows('days')['window-1'].laudesAnt1, `<p>${lost}</p>`);
    await identical(r);
  }
});

for (const [name, spoil] of Object.entries({
  'a trusted writer moved the revision': (db) => db.doc('contentReleaseControl/writers').update({ revision: FieldValue.increment(1) }),
  'direct writes were reopened': (db) => db.doc('contentReleaseControl/clients').delete(),
  'direct writes were reopened and closed again': async (db) => { await db.doc('contentReleaseControl/clients').delete(); await db.doc('contentReleaseControl/clients').set({ schemaVersion: 1 }); },
  'a part is missing': async (db) => { const [part] = (await db.collection('contentReleaseControl/base/parts').limit(1).get()).docs; await part.ref.delete(); },
  'a part is damaged': async (db) => { const [part] = (await db.collection('contentReleaseControl/base/parts').limit(1).get()).docs; await part.ref.set({ data: Buffer.from('x') }); },
  'the copy is too old': (db) => db.doc('contentReleaseControl/base').update({ fullAt: 1 }),
})) {
  test(`${name}: the whole catalog is read again`, { concurrency: true }, async (t) => {
    const r = await start(t);
    await spoil(r.db);
    await fallsBack(r);
  });
}

test('an edit around every rule in a document of the release is found by the plan', { concurrency: true }, async (t) => {
  const r = await start(t);
  const change = await day(r, 1, 'Праўка');
  await r.db.doc('days/window-1').update({ laudesAnt1: '<p>Абыход</p>' });
  await r.submit('bypass-01', [change]);
  await assert.rejects(r.plan({ release: 'bypass-01' }), { code: 'conflict' });
});

test('direct writes reopened after the plan bring back the whole comparison', { concurrency: true }, async (t) => {
  const r = await start(t);
  await r.submit('reopened', [await day(r, 1, 'Праўка')]);
  const planned = await r.plan({ release: 'reopened' });
  await r.db.doc('contentReleaseControl/clients').delete();
  await r.db.doc('days/window-2').update({ laudesAnt1: '<p>Іншая</p>' });
  await assert.rejects(planned.reserve(), { code: 'reconciliation-required' });
});
