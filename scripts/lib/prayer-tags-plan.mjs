import { createHash } from 'node:crypto';
import { catalogError } from '../../src/utils/accessSetsV2Policy.mjs';
import { normalizePrayerTagName, prayerTagNameKey } from '../../src/utils/prayerTags.mjs';
import { prayerCategoryMatch } from '../../src/utils/prayerCategoryMembership.mjs';

const fail = (code) => { throw catalogError(code); };
const technicalNames = new Set(['Навэнна', 'Марыя', 'Літанія']);
const tagId = (name) => 'tag_' + createHash('sha256').update(name).digest('hex').slice(0, 32);
const tagsOf = (row) => Array.isArray(row?.tags) ? row.tags : [];
const tagName = (value) => {
  const name = normalizePrayerTagName(value);
  if (!name || name.length > 120 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name)) fail('invalid-prayer-tag-name');
  return name;
};

export function inventoryPrayerTags(content, registry) {
  const tags = new Map((registry?.tags ?? []).map((tag) => [tag.id, tag]));
  const byName = new Map([...tags.values()].map((tag) => [tag.name, tag]));
  for (const row of [...content.prayers, ...content.categories]) {
    for (const name of tagsOf(row)) {
      if (typeof name !== 'string' || !name.trim() || byName.has(name)) continue;
      const tag = { id: tagId(name), name, visibleInFilters: true, reservedNames: [], publicAliases: [], technical: technicalNames.has(name) };
      tags.set(tag.id, tag);
      byName.set(name, tag);
    }
  }
  return tags;
}

// Only normalized uniqueness is new. Exact legacy spellings remain distinct
// until an administrator resolves the collision.
function assertNewName(tags, name, ownId) {
  const key = prayerTagNameKey(name);
  if ([...tags.values()].some((tag) => tag.id !== ownId
    && [tag.name, ...tag.reservedNames].some((value) => prayerTagNameKey(value) === key))) fail('duplicate-prayer-tag');
}

export function preparePrayerTagChange(content, registry, change, documents) {
  if (!change || !['create', 'rename', 'visibility', 'delete'].includes(change.type)) fail('invalid-prayer-tag-action');
  const tags = inventoryPrayerTags(content, registry);
  const old = change.type === 'create' ? undefined : tags.get(change.id) ??
    [...tags.values()].find((tag) => tag.name === change.legacyName && !registry?.tags?.some((entry) => entry.id === tag.id));
  if (change.type !== 'create' && (!old || old.deleted)) fail('unknown-prayer-tag');
  const name = ['create', 'rename'].includes(change.type) ? tagName(change.name) : old.name;
  if (['create', 'rename'].includes(change.type)) assertNewName(tags, name, old?.id);
  if (change.type === 'visibility' && typeof change.visibleInFilters !== 'boolean') fail('invalid-prayer-tag-action');
  const previousScopes = new Set();
  for (const [path, row] of documents) {
    if (!old || name === old.name || !tagsOf(row).includes(old.name)) continue;
    const collection = path.split('/')[0];
    if (['prayers', 'prayerCategories'].includes(collection)) previousScopes.add('public');
    if (['priestProtectedPrayers', 'priestProtectedCategories'].includes(collection)) previousScopes.add('priest');
    if (['protectedPrayers', 'protectedCategories'].includes(collection)) {
      for (const set of row.effectiveAccessSets ?? []) previousScopes.add(set);
    }
  }
  const publicBefore = previousScopes.delete('public');
  const protectedAliases = new Map((old?.protectedAliases ?? []).map(({ name: value, sets }) => [value, sets]));
  if (previousScopes.size && !publicBefore) {
    protectedAliases.set(old.name, [...new Set([...(protectedAliases.get(old.name) ?? []), ...previousScopes])].sort());
  }
  const tag = old ? {
    ...old,
    name,
    visibleInFilters: change.type === 'visibility' ? change.visibleInFilters : old.visibleInFilters,
    deleted: change.type === 'delete',
    reservedNames: name === old.name ? old.reservedNames : [...new Set([...old.reservedNames, old.name])],
    publicAliases: name === old.name || !publicBefore ? old.publicAliases : [...new Set([...old.publicAliases, old.name])],
    ...(protectedAliases.size && { protectedAliases: [...protectedAliases].map(([value, sets]) => ({ name: value, sets })) }),
  } : { id: tagId(name), name, visibleInFilters: true, reservedNames: [], publicAliases: [], technical: technicalNames.has(name) };
  // Persist explicit changes. Legacy tags remain readable without rewriting the
  // whole catalog at activation. A managed tag with zero references stays assignable.
  const next = new Map((registry?.tags ?? []).map((entry) => [entry.id, entry]));
  next.set(tag.id, tag);
  const edits = [];
  const categories = [];
  let prayerCount = 0;
  if (old) {
    for (const kind of ['prayers', 'categories']) {
      for (const row of content[kind]) {
        if (!tagsOf(row).includes(old.name)) continue;
        const assigned = [...new Set(row.tags.flatMap((value) =>
          value !== old.name ? [value] : tag.deleted ? [] : [tag.name]))];
        if (kind === 'categories') categories.push({
          id: row.id, name: row.name,
          losesSelector: tag.deleted && !assigned.length,
        });
        else prayerCount++;
        edits.push({ kind, id: row.id, action: 'update', patch: { tags: assigned } });
      }
    }
  }
  const impact = {
    id: tag.id, name, oldName: old?.name ?? null, prayerCount, categories,
    technical: tag.technical,
    blocked: tag.deleted && (tag.technical || categories.some((row) => row.losesSelector)),
  };
  return { edits, registry: { schemaVersion: 1, tags: [...next.values()] }, impact, old, tag };
}

export function applyPrayerTagReferences(row, before, registry, allowed, { tagChange = false } = {}) {
  const assigned = row.tags ?? [];
  if (!Array.isArray(assigned) || assigned.some((name) => typeof name !== 'string' || !name.trim())) {
    fail('invalid-prayer-tag-assignment');
  }
  const active = new Map((registry?.tags ?? []).filter((entry) => !entry.deleted).map((tag) => [tag.name, tag]));
  const reserved = new Set((registry?.tags ?? []).flatMap((tag) => [...tag.reservedNames, ...(tag.deleted ? [tag.name] : [])]));
  const refs = assigned.map((name) => {
    const tag = active.get(name);
    if (!tag && reserved.has(name)) fail('unknown-prayer-tag');
    if (!tag && !tagChange && !allowed.has(name)) fail('unknown-prayer-tag');
    if (!tag) return { id: name, name, visibleInFilters: true, aliases: [] };
    return { id: tag.id, name: tag.name, visibleInFilters: tag.visibleInFilters,
      aliases: tag.publicAliases.filter((alias) => alias !== name) };
  });
  const managed = assigned.some((name) => active.has(name));
  if (managed || before?.prayerTagRefs !== undefined) row.prayerTagRefs = refs;
}

export function assertTagMembershipUnchanged(before, after, beforeAccess, afterAccess, type) {
  for (const kind of ['prayers', 'categories']) {
    for (const [id, sets] of beforeAccess[kind]) {
      if (JSON.stringify(sets) !== JSON.stringify(afterAccess[kind].get(id))) fail('prayer-tag-access-change');
    }
  }
  if (type !== 'rename') return;
  for (const [index, category] of before.categories.entries()) {
    for (const [prayerIndex, prayer] of before.prayers.entries()) {
      if (prayerCategoryMatch(prayer, category).matches
        !== prayerCategoryMatch(after.prayers[prayerIndex], after.categories[index]).matches) fail('prayer-tag-membership-change');
    }
  }
}

// A row can be read through any of its effective sets. Each affected alias
// must therefore have been visible to every set that can read this row.
export function projectPrayerTagAliases(row, registry, sets) {
  if (!row.prayerTagRefs || !registry) return;
  row.prayerTagRefs = row.prayerTagRefs.map((ref) => {
    const tag = registry.get(ref.id);
    if (!tag) return ref;
    const aliases = [...tag.publicAliases];
    for (const entry of tag.protectedAliases ?? []) {
      if (sets?.length && sets.every((set) => entry.sets.includes(set))) aliases.push(entry.name);
    }
    return { ...ref, aliases: [...new Set(aliases)].filter((alias) => alias !== ref.name) };
  });
}
