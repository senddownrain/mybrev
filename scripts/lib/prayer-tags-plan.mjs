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

const spellings = (tag) => [tag.name, ...tag.reservedNames];
const scopeUnion = (left = [], right = []) => [...new Set([...left, ...right])].sort();

function findActiveTag(tags, registry, id, legacyName) {
  const tag = tags.get(id) ?? [...tags.values()].find((entry) => entry.name === legacyName
    && !registry?.tags?.some((stored) => stored.id === entry.id));
  if (!tag || tag.deleted) fail('unknown-prayer-tag');
  return tag;
}

function previousScopes(documents, name) {
  let scopes = [];
  for (const [path, row] of documents) {
    if (!tagsOf(row).includes(name)) continue;
    const collection = path.split('/')[0];
    if (['prayers', 'prayerCategories'].includes(collection)) return ['public'];
    if (['priestProtectedPrayers', 'priestProtectedCategories'].includes(collection)) scopes = scopeUnion(scopes, ['priest']);
    if (['protectedPrayers', 'protectedCategories'].includes(collection)) scopes = scopeUnion(scopes, row.effectiveAccessSets);
  }
  return scopes;
}

export function preparePrayerTagChange(content, registry, change, documents) {
  if (!change || !['create', 'rename', 'visibility', 'delete', 'merge'].includes(change.type)) fail('invalid-prayer-tag-action');
  const tags = inventoryPrayerTags(content, registry);
  const old = change.type === 'create' ? undefined : findActiveTag(tags, registry, change.id, change.legacyName);
  const target = change.type === 'merge' ? findActiveTag(tags, registry, change.targetId, change.targetLegacyName) : undefined;
  if (target && target.id === old.id) fail('invalid-prayer-tag-action');
  const name = ['create', 'rename'].includes(change.type) ? tagName(change.name) : (target ?? old).name;
  if (['create', 'rename'].includes(change.type)) {
    const key = prayerTagNameKey(name);
    if ([...tags.values()].some((tag) => tag.id !== old?.id && !tag.deleted
      && prayerTagNameKey(tag.name) === key)) fail('duplicate-prayer-tag');
    if (!old && (tags.has(tagId(name)) || [...tags.values()].some((tag) =>
      spellings(tag).some((value) => prayerTagNameKey(value) === key)))) fail('historical-prayer-tag-name');
  }
  if (change.type === 'visibility' && typeof change.visibleInFilters !== 'boolean') fail('invalid-prayer-tag-action');

  let tag;
  if (target) {
    tag = target;
  } else if (old) {
    const scopes = name !== old.name ? previousScopes(documents, old.name) : [];
    const publicAlias = scopes.includes('public');
    const protectedAliases = new Map((old.protectedAliases ?? []).map(({ name, sets }) => [name, sets]));
    if (scopes.length && !publicAlias) protectedAliases.set(old.name, scopeUnion(protectedAliases.get(old.name), scopes));
    tag = {
      ...old, name,
      visibleInFilters: change.type === 'visibility' ? change.visibleInFilters : old.visibleInFilters,
      deleted: change.type === 'delete',
      reservedNames: name === old.name ? old.reservedNames : [...new Set([...old.reservedNames, old.name])],
      publicAliases: publicAlias ? [...new Set([...old.publicAliases, old.name])] : old.publicAliases,
      ...(protectedAliases.size && { protectedAliases: [...protectedAliases].map(([name, sets]) => ({ name, sets })) }),
    };
  } else {
    tag = { id: tagId(name), name, visibleInFilters: true, reservedNames: [], publicAliases: [], technical: technicalNames.has(name) };
  }
  const next = new Map((registry?.tags ?? []).map((entry) => [entry.id, entry]));
  if (target) next.set(old.id, { ...old, deleted: true });
  next.set(tag.id, tag);
  const edits = [];
  const categories = [];
  let prayerCount = 0;
  let technicalConflict = Boolean(target && old.technical);
  if (old) {
    for (const kind of ['prayers', 'categories']) {
      for (const row of content[kind]) {
        const hadSource = tagsOf(row).includes(old.name);
        const hadTarget = target && tagsOf(row).includes(target.name);
        if (!hadSource && !hadTarget) continue;
        if (target?.technical && hadSource && !hadTarget) technicalConflict = true;
        const replacement = row.tags.flatMap((value) => value !== old.name ? [value] : tag.deleted ? [] : [tag.name]);
        const assigned = target ? [...new Set(replacement)] : replacement;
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
    id: tag.id, name: tag.name, oldName: old?.name ?? null, prayerCount, categories,
    visibleInFilters: tag.visibleInFilters, technical: tag.technical,
    ...(technicalConflict && { conflicts: ['technical-tag'] }),
    blocked: technicalConflict || Boolean(tag.deleted && tag.technical),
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

export function tagMembershipImpact(before, after, beforeAccess, afterAccess, compareMembership) {
  const accessChanged = !afterAccess || ['prayers', 'categories'].some((kind) =>
    [...beforeAccess[kind]].some(([id, sets]) => JSON.stringify(sets) !== JSON.stringify(afterAccess[kind].get(id))));
  const changedCategories = [];
  if (compareMembership) {
    for (const [index, category] of before.categories.entries()) {
      let added = 0;
      let removed = 0;
      for (const [prayerIndex, prayer] of before.prayers.entries()) {
        const was = prayerCategoryMatch(prayer, category).matches;
        const next = prayerCategoryMatch(after.prayers[prayerIndex], after.categories[index]).matches;
        if (was && !next) removed++;
        if (!was && next) added++;
      }
      if (added || removed) changedCategories.push({ id: category.id, name: category.name, added, removed });
    }
  }
  return { accessChanged, changedCategories };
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
