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

const displayName = (tag) => tag.label ?? tag.name;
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
  const requested = ['create', 'rename'].includes(change.type) ? tagName(change.name) : displayName(target ?? old);
  const others = [...tags.values()].filter((tag) => tag.id !== old?.id);
  if (['create', 'rename'].includes(change.type) && others.some((tag) => !tag.deleted
    && prayerTagNameKey(displayName(tag)) === prayerTagNameKey(requested))) fail('duplicate-prayer-tag');
  const historical = ['create', 'rename'].includes(change.type)
    && others.some((tag) => spellings(tag).some((value) => prayerTagNameKey(value) === prayerTagNameKey(requested)));
  if (!old && (historical || tags.has(tagId(requested)))) fail('historical-prayer-tag-name');
  if (change.type === 'visibility' && typeof change.visibleInFilters !== 'boolean') fail('invalid-prayer-tag-action');

  // A display correction can reuse an old spelling while retaining the current
  // string selector. String-only personal categories cannot tell two owners apart.
  const name = !old || (change.type === 'rename' && !historical && !old.technical) ? requested : old.name;
  let tag;
  if (target) {
    const aliases = new Map((target.mergeAliases ?? []).map(({ name, sets }) => [name, sets]));
    const sourceAliases = [
      ...(old.mergeAliases ?? []), ...(old.protectedAliases ?? []),
      ...old.publicAliases.map((name) => ({ name, sets: ['public'] })),
      { name: old.name, sets: previousScopes(documents, old.name) },
    ];
    for (const { name, sets } of sourceAliases) aliases.set(name, scopeUnion(aliases.get(name), sets));
    tag = { ...target, mergeAliases: [...aliases].map(([name, sets]) => ({ name, sets })) };
  } else if (old) {
    const { label: _label, ...stored } = old;
    const scopes = name !== old.name ? previousScopes(documents, old.name) : [];
    const publicAlias = scopes.includes('public');
    const protectedAliases = new Map((old.protectedAliases ?? []).map(({ name, sets }) => [name, sets]));
    if (scopes.length && !publicAlias) protectedAliases.set(old.name, scopeUnion(protectedAliases.get(old.name), scopes));
    tag = {
      ...stored, name, ...(requested !== name && { label: requested }),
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
    id: tag.id, name: displayName(tag), oldName: old ? displayName(old) : null, prayerCount, categories,
    visibleInFilters: tag.visibleInFilters, technical: tag.technical, ...(historical && { retainedSelector: name }),
    ...(technicalConflict && { conflicts: ['technical-tag'] }),
    blocked: technicalConflict || tag.deleted && (tag.technical || categories.some((row) => row.losesSelector)),
  };
  return { edits, registry: { schemaVersion: 1, tags: [...next.values()] }, impact, old, target, tag };
}

export function applyPrayerTagReferences(row, before, registry, allowed, { tagChange = false, merge } = {}) {
  const assigned = row.tags ?? [];
  if (!Array.isArray(assigned) || assigned.some((name) => typeof name !== 'string' || !name.trim())) {
    fail('invalid-prayer-tag-assignment');
  }
  const active = new Map((registry?.tags ?? []).filter((entry) => !entry.deleted).map((tag) => [tag.name, tag]));
  const reserved = new Set((registry?.tags ?? []).flatMap((tag) => [...tag.reservedNames, ...(tag.deleted ? [tag.name] : [])]));
  const previous = new Map((before?.prayerTagRefs ?? []).map((ref) => [ref.id, ref]));
  const refs = assigned.map((name) => {
    const tag = active.get(name);
    if (!tag && reserved.has(name)) fail('unknown-prayer-tag');
    if (!tag && !tagChange && !allowed.has(name)) fail('unknown-prayer-tag');
    if (!tag) return { id: name, name, visibleInFilters: true, aliases: [] };
    const merged = merge?.tag.id === tag.id && tagsOf(before).includes(merge.old.name)
      ? [merge.old.name, ...(previous.get(merge.old.id)?.aliases ?? []), ...(previous.get(merge.old.id)?.personalAliases ?? [])] : [];
    const personalAliases = [...new Set([...(previous.get(tag.id)?.personalAliases ?? []), ...merged])];
    return { id: tag.id, name: tag.name, visibleInFilters: tag.visibleInFilters,
      aliases: tag.publicAliases.filter((alias) => alias !== name), ...(personalAliases.length && { personalAliases }) };
  });
  const managed = assigned.some((name) => active.has(name));
  if (managed || before?.prayerTagRefs !== undefined) row.prayerTagRefs = refs;
}

export function tagMembershipImpact(before, after, beforeAccess, afterAccess, compareMembership) {
  const accessChanged = ['prayers', 'categories'].some((kind) =>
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
    const personalAliases = (tag.mergeAliases ?? []).filter(({ name, sets: scopes }) =>
      name !== ref.name && ref.personalAliases?.includes(name)
      && (scopes.includes('public') || (sets?.length && sets.every((set) => scopes.includes(set))))).map(({ name }) => name);
    const { label: _label, personalAliases: _personal, ...stored } = ref;
    return { ...stored, ...(tag.label && { label: tag.label }), aliases: [...new Set(aliases)].filter((alias) => alias !== ref.name),
      ...(personalAliases.length && { personalAliases }) };
  });
}
