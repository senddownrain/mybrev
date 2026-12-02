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
