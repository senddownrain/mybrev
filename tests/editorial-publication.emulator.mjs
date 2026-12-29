/** Create → publish → read back → update → delete for the three editors, through the live Publisher profile. */
import { canonical } from '../scripts/content/publisher/canonical.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogChange, documentChange, inverseChange } from '../src/utils/editorial/changes.mjs';
import { CLOSED_TEXT, openEditorialEmulator } from './helpers/editorial-release.mjs';

const code = (expected) => (error) => { assert.equal(error.code, expected, error.message); return true; };
async function start(t) {
  const release = await openEditorialEmulator();
  t.after(() => release.close());
  await release.publish();
  return release;
}
const manifestOf = async (release, name) => (await release.source(`contentManifest/${name}`)).hashes;

test('Office: Proper is created, corrected, loses an own text and is deleted', { concurrency: true }, async (t) => {
  const r = await start(t);
  const path = 'liturgicalProperTexts/19-03-test';
  const created = { _schema: 2, _celebrationId: 'joseph', _date: '19.03', _place: 'grodno', laudesHymn: '<p>Новы гімн</p>', laudesPr: '<p>Малітва</p>' };
  const meta = await r.source('liturgicalCalendarMeta/current');
  await r.submit('office-create', [documentChange('liturgicalProperTexts', '19-03-test', null, created)]);
  assert.equal((await r.publish('office-create')).receipt.release.releaseSeq, 2);
  assert.deepEqual(await r.source(path), { ...created, id: '19-03-test' });
  assert.equal(r.rows('liturgicalProperTexts')['19-03-test'].laudesHymn, created.laudesHymn);
  assert.ok((await manifestOf(r, 'liturgicalProperTexts'))['19-03-test']);
  assert.equal((await r.source('liturgicalCalendarMeta/current')).properTextsRevision, meta.properTextsRevision + 1);
  const published = await r.source('editorialReleases/office-create');
  assert.equal(published.status, 'published');
  assert.equal(published.releaseSeq, 2);
  assert.equal(await r.source('editorialChanges/liturgicalProperTexts~19-03-test'), null);

  const { laudesPr: _removed, ...rest } = created;
  await r.submit('office-update', [documentChange('liturgicalProperTexts', '19-03-test', await r.source(path), { ...rest, laudesHymn: '<p>Выпраўлены гімн</p>' })]);
  await r.publish('office-update');
  const updated = r.rows('liturgicalProperTexts')['19-03-test'];
  assert.equal(updated.laudesHymn, '<p>Выпраўлены гімн</p>');
  assert.equal('laudesPr' in updated, false, 'the inherited text returns');
  assert.equal((await r.source(path))._place, 'grodno');

  await r.submit('office-delete', [documentChange('liturgicalProperTexts', '19-03-test', await r.source(path), null)]);
  assert.equal((await r.publish('office-delete')).receipt.release.releaseSeq, 4);
  assert.equal(await r.source(path), null);
  assert.equal('19-03-test' in r.rows('liturgicalProperTexts'), false);
  assert.equal('19-03-test' in await manifestOf(r, 'liturgicalProperTexts'), false);
});

test('Readings: a set and its linked projection move in one release; a used set cannot be deleted', { concurrency: true }, async (t) => {
  const r = await start(t);
  const gospel = { kind: 'gospel', bible: 'Ян 1', text: '<p>На пачатку было Слова</p>' };
  const main = { _date: '20.11', title: 'Тэставы дзень', massReadings: { schema: 1, flatSet: 'day', sets: [{ id: 'day', label: 'Дзень', sections: [gospel] }] } };
  const linked = { _date: '20.11', _variant: 'evening', title: 'Тэставы вечар', gospel, _massReadingsRef: { doc: 'r-test', set: 'day', projected: true } };
  await r.submit('read-create', [documentChange('readings', 'r-test', null, main), documentChange('readings', 'r-test-evening', null, linked)]);
  await r.publish('read-create');
  assert.equal(r.rows('readings')['r-test'].massReadings.sets[0].sections[0].text, gospel.text);
  assert.equal(r.rows('readings')['r-test-evening']._massReadingsRef.doc, 'r-test');

  const text = '<p>І Слова было ў Бога</p>';
  const nextMain = structuredClone(main); nextMain.massReadings.sets[0].sections[0].text = text;
  await r.submit('read-update', [
    documentChange('readings', 'r-test', await r.source('readings/r-test'), nextMain),
    documentChange('readings', 'r-test-evening', await r.source('readings/r-test-evening'), { ...linked, gospel: { ...gospel, text } }),
  ]);
  await r.publish('read-update');
  assert.equal(r.rows('readings')['r-test-evening'].gospel.text, text);

  await r.submit('read-dangling', [documentChange('readings', 'r-test', await r.source('readings/r-test'), null)]);
  await assert.rejects(r.publish('read-dangling'), /dependency|reading/iu);
  assert.ok(await r.source('readings/r-test'), 'the source is untouched');
  assert.equal((await r.source('contentReleaseControl/writers')).directWritesFrozen, false);

  await r.submit('read-delete', [documentChange('readings', 'r-test', await r.source('readings/r-test'), null),
    documentChange('readings', 'r-test-evening', await r.source('readings/r-test-evening'), null)]);
  await r.publish('read-delete');
  assert.equal('r-test' in r.rows('readings') || 'r-test-evening' in r.rows('readings'), false);
});

test('Prayers: create, update and delete reach V1, the root alias and the app manifest; closed text never does', { concurrency: true }, async (t) => {
  const r = await start(t);
  const patch = { title: 'Новая малітва', text: 'Першы тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1, source: 'Рэдакцыя', tags: ['Агульны'], categoryIds: ['cat-main'] };
  await r.submit('pray-create', [catalogChange('prayers', 'p-new', 'create', null, patch)]);
  await r.publish('pray-create');
  assert.equal(r.rows('prayers')['p-new'].title, patch.title);
  assert.equal(r.rootAlias().prayers.length, 2);
  // The DEV deploy requires both aliases to have the same bytes; planContentSite writes this form.
  assert.equal(canonical(r.rootAlias()) + '\n', r.files()['content-release/v1/public-prayers-v1.json']);

  await r.submit('pray-update', [catalogChange('prayers', 'p-new', 'update', await r.source('prayers/p-new'), { title: 'Выпраўленая малітва', tags: [] })]);
  await r.publish('pray-update');
  assert.equal(r.rows('prayers')['p-new'].title, 'Выпраўленая малітва');
  assert.equal(r.rows('prayers')['p-new'].text, patch.text);
  assert.equal(r.rootAlias().prayers.find(({ id }) => id === 'p-new').title, 'Выпраўленая малітва');

  // A renamed tag also touches a closed prayer: it is updated, but neither sealed nor published.
  await r.submit('tag-rename', [{ schemaVersion: 1, type: 'tag', collection: 'prayerTags', documentId: 'tag-shared', tagChange: { type: 'rename', id: 'tag-shared', name: 'Новы тэг' } }]);
  const tag = await r.publish('tag-rename');
  assert.deepEqual(r.rows('prayers')['p-existing'].tags, ['Новы тэг']);
  assert.deepEqual((await r.source('protectedPrayers/p-closed')).tags, ['Новы тэг']);
  assert.equal(JSON.stringify(tag.sealed.plan).includes(CLOSED_TEXT), false);

  // The Publisher never exports an empty public catalog.
  const remove = async (id) => catalogChange('prayers', id, 'delete', await r.source(`prayers/${id}`));
  await r.submit('delete-all', [await remove('p-new'), await remove('p-existing')]);
  await assert.rejects(r.publish('delete-all'), /empty public prayer catalog/u);
  assert.ok(await r.source('prayers/p-new'), 'the source is untouched');

  await r.submit('pray-delete', [await remove('p-new')]);
  await r.publish('pray-delete');
  assert.deepEqual(Object.keys(r.rows('prayers')), ['p-existing']);
  assert.equal(await r.source('prayers/p-new'), null);
  assert.deepEqual((await r.source('prayerCategories/cat-main')).prayerIds, ['p-existing']);
  assert.deepEqual(Object.keys(await manifestOf(r, 'prayers')), ['p-existing']);
  assert.deepEqual(r.rootAlias().prayers.map(({ id }) => id), ['p-existing']);
  assert.equal(JSON.stringify([r.files(), r.rootAlias()]).includes(CLOSED_TEXT), false);
});

test('A draft becomes a prayer and is closed in the same final step', { concurrency: true }, async (t) => {
  const r = await start(t);
  await r.db.doc('prayerDrafts/d-1').set({ status: 'draft', version: 3, title: 'З чарнавіка', text: 'Тэкст' });
  const change = catalogChange('prayers', 'd_d-1', 'create', null, { title: 'З чарнавіка', text: 'Тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1, source: 'Крыніца' }, { draft: { id: 'd-1', version: 3 } });
  await r.submit('draft-one', [change]);
  await r.publish('draft-one');
  assert.equal((await r.source('prayers/d_d-1')).sourceDraftId, 'd-1');
  const draft = await r.source('prayerDrafts/d-1');
  assert.deepEqual([draft.status, draft.version, draft.targetPrayerId], ['published', 4, 'd_d-1']);
});

test('Refusals: conflict, rights, closed content, withdrawn publication, repeated publication', { concurrency: true }, async (t) => {
  const r = await start(t);
  const path = 'days/advent-w2-d4';
  const day = await r.source(path);
  const edit = (value, base = day) => documentChange('days', 'advent-w2-d4', base, { ...base, laudesHymn: value });
  await r.submit('stale-edit', [edit('<p>A</p>', { ...day, laudesHymn: '<p>Старое</p>' })]);
  await assert.rejects(r.publish('stale-edit'), code('conflict'));
  await r.submit('by-editor-1', [edit('<p>A</p>')], 'editor');
  await assert.rejects(r.publish('by-editor-1'), /release manager/u);
  await assert.rejects(r.publish('missing-one'), code('conflict'));

  const closed = { schemaVersion: 1, type: 'catalog', collection: 'prayers', documentId: 'p-closed', action: 'update', before: {}, patch: { title: 'Адкрыта' } };
  await r.submit('closed-one', [closed]);
  await assert.rejects(r.publish('closed-one'), code('conflict'));
  await r.submit('closed-two', [{ ...closed, patch: { accessSets: [] }, action: 'create', before: null }]);
  await assert.rejects(r.publish('closed-two'));
  await r.submit('closed-new', [{ ...closed, documentId: 'p-x', action: 'create', before: null, patch: { title: 'x', text: 'x', accessSets: ['closed'] } }]);
  await assert.rejects(r.publish('closed-new'), code('validation'));
  assert.equal((await r.source('protectedPrayers/p-closed')).title, 'Закрытая');

  // Unregistered data never reaches the source.
  await r.submit('bad-shape', [documentChange('days', 'advent-w2-d4', day, { ...day, unknownField: 'x' })]);
  await assert.rejects(r.publish('bad-shape'));

  // Withdrawn between approval and the first effect: nothing is written.
  await r.submit('withdrawn1', [edit('<p>B</p>')]);
  const planned = await r.plan({ release: 'withdrawn1' });
  await planned.reserve();
  await r.db.doc('editorialReleases/withdrawn1').update({ status: 'cancelled' });
  await assert.rejects(planned.apply(), code('conflict'));
  assert.deepEqual(await r.source(path), day);
});

test('A lost response after the first effect resumes to one publication', { concurrency: true }, async (t) => {
  const r = await start(t);
  const path = 'days/advent-w2-d4';
  const day = await r.source(path);
  await r.submit('lost-reply1', [documentChange('days', 'advent-w2-d4', day, { ...day, laudesHymn: '<p>Адноўлены</p>' }),
    catalogChange('prayers', 'p-existing', 'update', await r.source('prayers/p-existing'), { title: 'Пасля збою' })]);
  const planned = await r.plan({ release: 'lost-reply1' });
  await planned.reserve();
  await assert.rejects(planned.apply({ beforeCommit: (step) => { if (step === 'op-0') throw Error('lost'); } }), /unconfirmed/u);
  assert.equal((await r.source('editorialReleases/lost-reply1')).status, 'publishing');
  assert.ok(await r.source('editorialChanges/days~advent-w2-d4'), 'an unfinished release is not marked as published');
  const receipt = await planned.apply({ resume: true });
  assert.equal(receipt.release.releaseSeq, 2);
  assert.equal((await r.source('editorialReleases/lost-reply1')).status, 'published');
  assert.equal(r.rows('days')['advent-w2-d4'].laudesHymn, '<p>Адноўлены</p>');
  assert.equal(r.rows('prayers')['p-existing'].title, 'Пасля збою');
  await assert.rejects(r.publish('lost-reply1'), code('conflict'));
});

test('Return: a field that did not exist before the edit disappears again, also from a batch queued with its old null', { concurrency: true }, async (t) => {
  const r = await start(t);
  await r.submit('return-make1', [catalogChange('prayers', 'p-bare', 'create', null, { title: 'Без крыніцы', text: 'Тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1 })]);
  await r.publish('return-make1');
  const original = await r.source('prayers/p-bare');
  const edit = catalogChange('prayers', 'p-bare', 'update', original, { text: 'Тэкст з памылкай', sourceManual: false, verified: true, categoryIds: ['cat-main'] });
  await r.submit('return-edit1', [edit]);
  await r.publish('return-edit1');
  assert.equal(r.rows('prayers')['p-bare'].sourceManual, false);
  await r.submit('return-back1', [inverseChange(edit)]);
  await r.publish('return-back1');
  const { categoryIds, ...back } = await r.source('prayers/p-bare');
  assert.deepEqual([back, categoryIds], [original, []]);
  assert.equal('sourceManual' in r.rows('prayers')['p-bare'], false);
});
