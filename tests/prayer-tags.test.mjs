import assert from 'node:assert/strict';
import test from 'node:test';
import { catalogContentHash } from '../scripts/lib/access-sets-v2-content-values.mjs';
import { planCanonicalCatalog, planPrayerTagRestore } from '../scripts/lib/access-sets-v2-storage-plan.mjs';
import { prayerCategoryMatch } from '../src/utils/prayerCategoryMembership.mjs';
import { buildPublicPrayerCatalog, validatePublicPrayerCatalog } from '../src/utils/publicPrayerCatalog.mjs';
import {
  applyPublicPrayerTagProjection, filterablePrayerTags, prayerTagEntries, PRAYER_TAG_REGISTRY, PUBLIC_PRAYER_TAG_REVISION,
  protectedPrayerTagRevision, reconcilePrayerTagSelection,
} from '../src/utils/prayerTags.mjs';

const prayer = (tags) => ({ title: 'Сінтэтычная малітва', text: 'Тэкст.', tags });
const category = (tags) => ({ name: 'Штодня', tags, prayerIds: [] });

function fixture(mode = 'legacy') {
  const documents = new Map([
    ['prayers/one', prayer(['Ружанец', 'Іншы'])],
    ['prayers/two', prayer(['Ружанец'])],
    ['prayerCategories/general', category(['Ружанец', 'Іншы'])],
    ['prayerCategories/required', category(['Абавязковы'])],
  ]);
  const sets = new Map();
  if (mode === 'canonical') {
    for (const [set, tag] of [['priest', 'Закрыты'], ['marian', 'Службовы']]) {
      sets.set(set, { status: 'active' });
      const row = { ...prayer([tag]), ...(set === 'priest' && { priestOnly: true }) };
      const protectedRow = { ...row, accessSchemaVersion: 2, accessSets: [set], effectiveAccessSets: [set] };
      documents.set(`protectedPrayers/${set}`, { ...protectedRow, contentHash: catalogContentHash(protectedRow) });
      documents.set(`accessSetsV2/${set}/prayers/${set}`, {});
      if (set === 'priest') documents.set('priestProtectedPrayers/priest', row);
    }
  }
  return { mode, documents, sets, version: 1 };
}

function advance(snapshot, plan) {
  const documents = new Map(snapshot.documents);
  for (const { path, after } of plan.operations) {
    if (after) documents.set(path, after);
    else documents.delete(path);
  }
  return { ...snapshot, documents, version: snapshot.version + Number(Boolean(plan.operations.length)) };
}

function change(snapshot, tagChange, preview = false) {
  return planCanonicalCatalog(snapshot, undefined, undefined, { tagChange, preview });
}

for (const mode of ['legacy', 'canonical']) {
  test(`${mode}: rename, hide, show and delete keep identities and memberships consistent`, () => {
    const initial = fixture(mode);
    const rename = change(initial, { type: 'rename', legacyName: 'Ружанец', name: '  Святы   Ружанец  ' });
    assert.equal(rename.impact.prayerCount, 2);
    assert.deepEqual(rename.impact.categories.map(({ id }) => id), ['general']);
    const { id } = rename.impact;
    let snapshot = advance(initial, rename);
    let row = snapshot.documents.get('prayers/one');
    assert.equal(row.text, initial.documents.get('prayers/one').text);
    assert.deepEqual(row.tags, ['Святы Ружанец', 'Іншы']);
    assert.equal(prayerTagEntries(row)[0].id, id);
    assert.deepEqual(reconcilePrayerTagSelection(['Ружанец'], filterablePrayerTags([row])), [id]);
    assert.ok(prayerCategoryMatch(row, { tags: ['Ружанец'], scope: 'personal' }).matches);

    snapshot = advance(snapshot, change(snapshot, { type: 'visibility', id, visibleInFilters: false }));
    snapshot = advance(snapshot, change(snapshot, { type: 'rename', id, name: 'Новы Ружанец' }));
    row = snapshot.documents.get('prayers/one');
    assert.equal(prayerTagEntries(row)[0].visibleInFilters, false);
    assert.equal(prayerTagEntries(row)[0].id, id);
    assert.deepEqual(reconcilePrayerTagSelection([id], filterablePrayerTags([row])), []);
    assert.ok(prayerCategoryMatch(row, snapshot.documents.get('prayerCategories/general')).matches);

    snapshot = advance(snapshot, change(snapshot, { type: 'visibility', id, visibleInFilters: true }));
    assert.equal(filterablePrayerTags([snapshot.documents.get('prayers/two')])[0].id, id);
    const removal = change(snapshot, { type: 'delete', id });
    const removed = advance(snapshot, removal);
    assert.deepEqual(removed.documents.get('prayers/two').tags, []);
    assert.deepEqual(removed.documents.get('prayerCategories/general').tags, ['Іншы']);
    assert.equal(removed.documents.get(PRAYER_TAG_REGISTRY).tags[0].deleted, true);
    for (const stale of ['Ружанец', 'Святы Ружанец', 'Новы Ружанец', 'Невядомы']) {
      assert.throws(() => planCanonicalCatalog(removed, [{ kind: 'prayers', id: 'two', action: 'update', patch: { tags: [stale] } }]),
        { code: 'unknown-prayer-tag' });
    }
    const restore = planPrayerTagRestore(removed, {
      action: 'edit-prayer-tag', version: removed.version, afterDigest: removal.afterDigest,
      registryBefore: snapshot.documents.get(PRAYER_TAG_REGISTRY),
      preimage: removal.operations.filter(({ path }) => /^(prayers|prayerCategories)\//.test(path))
        .map(({ path, before }) => ({ path, tags: before.tags, refs: before.prayerTagRefs })),
    });
    const restored = advance(removed, restore);
    assert.deepEqual(restored.documents.get('prayers/two'), snapshot.documents.get('prayers/two'));
    assert.ok(restored.documents.get(PUBLIC_PRAYER_TAG_REVISION).revision > removed.documents.get(PUBLIC_PRAYER_TAG_REVISION).revision);
    assert.throws(() => planPrayerTagRestore({ ...removed, version: removed.version + 1 },
      { action: 'edit-prayer-tag', version: removed.version, afterDigest: removal.afterDigest }), { code: 'content-snapshot-drift' });
  });
}

test('existing spellings remain distinct, add is normalized and reserved names stay unique', () => {
  let snapshot = fixture();
  const created = change(snapshot, { type: 'create', name: '  Ўсход   Сонца  ' });
  snapshot = advance(snapshot, created);
  assert.equal(created.impact.name, 'Ўсход Сонца');
  assert.throws(() => change(snapshot, { type: 'create', name: 'у\u0306сход сонца' }), { code: 'duplicate-prayer-tag' });
  assert.throws(() => change(snapshot, { type: 'create', name: '  ' }), { code: 'invalid-prayer-tag-name' });
  snapshot.documents.set('prayers/ambiguous', prayer(['ружанец']));
  assert.throws(() => change(snapshot, { type: 'rename', legacyName: 'Ружанец', name: 'РУЖАНЕЦ' }), { code: 'duplicate-prayer-tag' });
  const added = advance(snapshot, planCanonicalCatalog(snapshot, [
    { kind: 'prayers', id: 'two', action: 'update', patch: { tags: ['Ўсход Сонца'] } },
  ]));
  assert.equal(prayerTagEntries(added.documents.get('prayers/two'))[0].id, created.impact.id);
});

test('preview blocks removal of the last selector, and access-changing removal fails closed', () => {
  const snapshot = fixture();
  const request = { type: 'delete', legacyName: 'Абавязковы' };
  const preview = change(snapshot, request, true);
  assert.equal(preview.impact.blocked, true);
  assert.equal(preview.impact.categories[0].losesSelector, true);
  assert.deepEqual(preview.operations, []);
  assert.throws(() => change(snapshot, request), { code: 'prayer-tag-dependency' });

  snapshot.documents.set('priestProtectedCategories/guard', { ...category(['Ружанец', 'Іншы']), priestOnly: true });
  assert.throws(() => change(snapshot, { type: 'delete', legacyName: 'Ружанец' }), { code: 'prayer-tag-access-change' });
});

test('closed tag edits refresh only the authorized set and never enter Hosting metadata', () => {
  const original = fixture('canonical');
  const plan = change(original, { type: 'rename', legacyName: 'Закрыты', name: 'Закрыты перайменаваны' });
  assert.ok(plan.operations.some(({ path }) => path === protectedPrayerTagRevision('priest')));
  assert.ok(!plan.operations.some(({ path }) => path === protectedPrayerTagRevision('marian') || path === PUBLIC_PRAYER_TAG_REVISION));
  const snapshot = advance(original, plan);
  const ownRows = (prefix) => [...snapshot.documents].filter(([path]) => path.startsWith(prefix + '/'))
    .map(([path, row]) => ({ id: path.split('/')[1], ...row }));
  const hosted = buildPublicPrayerCatalog({
    prayers: ownRows('prayers'), categories: ownRows('prayerCategories'),
    protectedPrayers: ownRows('protectedPrayers'),
  });
  assert.doesNotMatch(JSON.stringify(hosted), /Закрыты|Службовы|catalogRevision/);
  assert.equal(validatePublicPrayerCatalog(hosted).prayers.length, 2);
  const mirror = snapshot.documents.get('priestProtectedPrayers/priest');
  assert.deepEqual(mirror.tags, ['Закрыты перайменаваны']);
  assert.deepEqual(prayerTagEntries(mirror)[0].aliases, ['Закрыты']);
  const broadened = advance(snapshot, planCanonicalCatalog(snapshot, [
    { kind: 'prayers', id: 'priest', action: 'update', patch: { accessSets: ['priest', 'marian'] } },
  ]));
  assert.deepEqual(prayerTagEntries(broadened.documents.get('protectedPrayers/priest'))[0].aliases, []);
});

test('a new-format row with incomplete metadata exposes no unregistered tags', () => {
  assert.deepEqual(filterablePrayerTags([prayer(['Легітагі'])]).map(({ name }) => name), ['Легітагі']);
  assert.deepEqual(filterablePrayerTags([{ ...prayer(['невядомы']), prayerTagRefs: [] }]), []);
});

test('one public projection updates stale Hosting tag assignments and drops inaccessible rows', () => {
  const original = fixture('canonical');
  const plan = change(original, { type: 'visibility', legacyName: 'Ружанец', visibleInFilters: false });
  const snapshot = advance(original, plan);
  const marker = snapshot.documents.get(PUBLIC_PRAYER_TAG_REVISION);
  const publicContent = {
    prayers: [
      { id: 'one', ...original.documents.get('prayers/one') },
      { id: 'no-longer-public', ...prayer(['stale']) },
    ],
    categories: [{ id: 'general', ...category(['stale']) }],
  };
  const effective = applyPublicPrayerTagProjection(publicContent, marker);
  assert.deepEqual(effective.prayers.map(({ id }) => id), ['one']);
  assert.deepEqual(filterablePrayerTags(effective.prayers).map(({ name }) => name), ['Іншы']);
  assert.deepEqual(effective.categories[0].tags, ['Ружанец', 'Іншы']);
  assert.doesNotMatch(JSON.stringify(marker), /Закрыты|Службовы|Сінтэтычная малітва/);
});

test('case correction reuses the visible spelling without claiming a tombstoned selector', () => {
  let snapshot = fixture('canonical');
  snapshot.documents.set('prayers/lower', prayer(['пакліканні']));
  snapshot.documents.set('prayers/upper', prayer(['Пакліканні']));
  snapshot.documents.set('prayerCategories/vocations', category(['пакліканні']));
  const remove = change(snapshot, { type: 'delete', legacyName: 'Пакліканні' });
  snapshot = advance(snapshot, remove);
  const rename = change(snapshot, { type: 'rename', legacyName: 'пакліканні', name: 'Пакліканні' });
  assert.equal(rename.impact.retainedSelector, 'пакліканні');
  assert.notEqual(rename.impact.id, remove.impact.id);
  snapshot = advance(snapshot, rename);
  const row = snapshot.documents.get('prayers/lower');
  const [filter] = filterablePrayerTags([row]);
  assert.equal(filter.name, 'Пакліканні');
  assert.deepEqual(row.tags, ['пакліканні']);
  assert.deepEqual(snapshot.documents.get('prayers/upper').tags, []);
  assert.ok(prayerCategoryMatch(row, { tags: ['пакліканні'], scope: 'personal' }).matches);
  assert.equal(prayerCategoryMatch(row, { tags: ['Пакліканні'], scope: 'personal' }).matches, false);
  assert.deepEqual(reconcilePrayerTagSelection([remove.impact.id, 'Пакліканні', 'пакліканні'], [filter]), [filter.id]);
  assert.equal(snapshot.documents.get(PRAYER_TAG_REGISTRY).tags.find(({ id }) => id === remove.impact.id).deleted, true);
  const hidden = advance(snapshot, change(snapshot, { type: 'visibility', id: filter.id, visibleInFilters: false }));
  assert.deepEqual(hidden.documents.get('prayers/lower').tags, row.tags);
  assert.equal(hidden.documents.get('prayers/lower').prayerTagRefs[0].label, 'Пакліканні');
  assert.equal(hidden.documents.get('prayerCategories/vocations').prayerTagRefs[0].id, filter.id);
  const rows = [...snapshot.documents].filter(([path]) => path.startsWith('prayers/')).map(([path, data]) => ({ id: path.split('/')[1], ...data }));
  const hosted = validatePublicPrayerCatalog(buildPublicPrayerCatalog({ prayers: rows, categories: [{ id: 'vocations', ...category(['пакліканні']) }] }));
  assert.equal(hosted.prayers.find(({ id }) => id === 'lower').prayerTagRefs[0].label, 'Пакліканні');
  assert.throws(() => change(snapshot, { type: 'create', name: 'ПАКЛІКАННІ' }), { code: 'duplicate-prayer-tag' });

  const direct = change(fixture(), { type: 'rename', legacyName: 'Ружанец', name: 'ружанец' });
  assert.equal(direct.impact.retainedSelector, undefined);
  assert.deepEqual(advance(fixture(), direct).documents.get('prayers/one').tags, ['ружанец', 'Іншы']);
});

test('merge deduplicates assignments, preserves per-row aliases and does not redirect an old filter to extra rows', () => {
  let snapshot = fixture('canonical');
  snapshot.documents.set('prayers/target-only', prayer(['Іншы']));
  snapshot.documents.set('prayerCategories/general', category(['Ружанец', 'Іншы']));
  const initial = snapshot;
  const request = { type: 'merge', legacyName: 'Ружанец', targetLegacyName: 'Іншы' };
  const result = change(snapshot, request);
  assert.equal(result.impact.prayerCount, 3);
  assert.equal(result.impact.categories.length, 1);
  assert.equal(result.impact.name, 'Іншы');
  assert.equal(result.impact.visibleInFilters, true);
  snapshot = advance(snapshot, result);
  const source = snapshot.documents.get('prayers/one');
  const target = snapshot.documents.get('prayers/target-only');
  assert.deepEqual(source.tags, ['Іншы']);
  assert.deepEqual(target.tags, ['Іншы']);
  assert.equal(source.prayerTagRefs[0].id, target.prayerTagRefs[0].id);
  assert.deepEqual(source.prayerTagRefs[0].aliases, []);
  assert.deepEqual(source.prayerTagRefs[0].personalAliases, ['Ружанец']);
  assert.deepEqual(target.prayerTagRefs[0].aliases, []);
  assert.deepEqual(reconcilePrayerTagSelection(['Ружанец'], filterablePrayerTags([source, target])), []);
  assert.ok(prayerCategoryMatch(source, { tags: ['Ружанец'], scope: 'personal' }).matches);
  assert.equal(prayerCategoryMatch(target, { tags: ['Ружанец'], scope: 'personal' }).matches, false);
  assert.throws(() => change(snapshot, { type: 'create', name: 'ружанец' }), { code: 'historical-prayer-tag-name' });
  const restore = planPrayerTagRestore(snapshot, {
    action: 'edit-prayer-tag', version: snapshot.version, afterDigest: result.afterDigest, registryBefore: null,
    preimage: result.operations.filter(({ path }) => /^(prayers|prayerCategories)\//.test(path))
      .map(({ path, before }) => ({ path, tags: before.tags, refs: before.prayerTagRefs ?? null })),
  });
  assert.deepEqual(advance(snapshot, restore).documents.get('prayers/one'), initial.documents.get('prayers/one'));
});

test('merge previews and blocks new category members, access changes and technical sources', () => {
  const snapshot = fixture();
  snapshot.documents.set('prayers/extra', prayer(['Іншы']));
  snapshot.documents.set('prayerCategories/general', category(['Ружанец']));
  const request = { type: 'merge', legacyName: 'Ружанец', targetLegacyName: 'Іншы' };
  let preview = change(snapshot, request, true);
  assert.deepEqual(preview.impact.conflicts, ['membership']);
  assert.deepEqual(preview.impact.changedCategories, [{ id: 'general', name: 'Штодня', added: 1, removed: 0 }]);
  assert.deepEqual(preview.operations, []);
  assert.throws(() => change(snapshot, request), { code: 'prayer-tag-membership-change' });

  snapshot.documents.set('priestProtectedCategories/guard', { ...category(['Ружанец']), priestOnly: true });
  preview = change(snapshot, request, true);
  assert.ok(preview.impact.conflicts.includes('access'));
  snapshot.documents.set('prayers/technical', prayer(['Навэнна']));
  assert.deepEqual(change(snapshot, { ...request, legacyName: 'Навэнна' }, true).impact.conflicts, ['technical-tag']);
  const renamed = advance(snapshot, change(snapshot, { type: 'rename', legacyName: 'Навэнна', name: 'Навэнны' }));
  assert.deepEqual(renamed.documents.get('prayers/technical').tags, ['Навэнна']);
  assert.equal(renamed.documents.get(PRAYER_TAG_REGISTRY).tags[0].technical, true);
});

test('merged protected aliases stay in their scope when the target is public or gains a broader grant', () => {
  for (const [set, name] of [['priest', 'Закрыты'], ['marian', 'Службовы']]) {
    const snapshot = fixture('canonical');
    snapshot.documents.set('prayerCategories/general', category([]));
    const merged = advance(snapshot, change(snapshot, { type: 'merge', legacyName: name, targetLegacyName: 'Іншы' }));
    const path = 'protectedPrayers/' + set;
    assert.deepEqual(merged.documents.get(path).prayerTagRefs[0].personalAliases, [name]);
    assert.deepEqual(merged.documents.get('prayers/one').prayerTagRefs.find((ref) => ref.name === 'Іншы').aliases, []);
    const moved = advance(merged, planCanonicalCatalog(merged, [
      { kind: 'prayers', id: set, action: 'update', patch: { accessSets: ['priest', 'marian'] } },
    ]));
    assert.equal(moved.documents.get(path).prayerTagRefs[0].personalAliases, undefined);
    assert.doesNotMatch(JSON.stringify(merged.documents.get(PUBLIC_PRAYER_TAG_REVISION)), new RegExp(name));
  }
});
