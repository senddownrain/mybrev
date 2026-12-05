export const LEGACY_PRAYER_TAG_REVISION = 'priestContentControl/legacyPrayerTags';
export const PRAYER_TAG_REGISTRY = 'priestContentControl/prayerTags';
export const protectedPrayerTagRevision = (set) => `accessSetsV2/${set}/catalogRevision/prayerTags`;
export const PUBLIC_PRAYER_TAG_REVISION = 'priestContentControl/publicPrayerTags';

export function normalizePrayerTagName(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim().replace(/\s+/gu, ' ') : '';
}

export function prayerTagNameKey(value) {
  return normalizePrayerTagName(value).toLocaleLowerCase('be');
}

// A row carries only the metadata for its own assignments. Older rows still
// use the string contract. The registry and its tombstones are private.
export function prayerTagEntries(row) {
  const tags = Array.isArray(row?.tags) ? row.tags : [];
  if (row?.prayerTagRefs === undefined) {
    return tags.filter((name) => typeof name === 'string' && name.trim())
      .map((name) => ({ id: name, name, visibleInFilters: true, aliases: [] }));
  }
  if (!Array.isArray(row.prayerTagRefs)) return [];
  return row.prayerTagRefs.filter((ref) => ref && typeof ref.id === 'string' && ref.id
    && typeof ref.name === 'string' && ref.name && tags.includes(ref.name)
    && (ref.label === undefined || (typeof ref.label === 'string' && Boolean(ref.label.trim())))
    && (ref.personalAliases === undefined || (Array.isArray(ref.personalAliases)
      && ref.personalAliases.every((alias) => typeof alias === 'string')))
    && typeof ref.visibleInFilters === 'boolean' && Array.isArray(ref.aliases)
    && ref.aliases.every((alias) => typeof alias === 'string'));
}

export function filterablePrayerTags(prayers) {
  const tags = new Map();
  for (const prayer of prayers) {
    for (const tag of prayerTagEntries(prayer)) {
      if (!tag.visibleInFilters) continue;
      const previous = tags.get(tag.id);
      const aliases = previous ? previous.aliases.filter((alias) => tag.aliases.includes(alias)) : tag.aliases;
      tags.set(tag.id, { ...tag, ...(tag.label && { name: tag.label, selector: tag.name }), aliases });
    }
  }
  return [...tags.values()];
}

export function reconcilePrayerTagSelection(selected, tags) {
  const aliases = new Map();
  for (const tag of tags) {
    for (const alias of new Set([tag.selector ?? tag.name, ...tag.aliases])) {
      aliases.set(alias, aliases.has(alias) ? null : tag.id);
    }
  }
  const ids = new Set(tags.map((tag) => tag.id));
  return [...new Set(selected.map((id) => ids.has(id) ? id : aliases.get(id)).filter(Boolean))];
}

// Overlay only tag fields on the published content. The projection lists the
// current public IDs, so a row moved out of public storage cannot survive the
// overlay. Newly published text continues to arrive through Hosting.
export function applyPublicPrayerTagProjection(content, projection) {
  const { revision, rows } = projection ?? {};
  if (!Number.isSafeInteger(revision) || revision < 1 || !rows) throw new Error('Invalid public prayer tag projection');
  const apply = (kind) => {
    const assignments = rows[kind];
    if (!assignments || typeof assignments !== 'object' || Array.isArray(assignments)) {
      throw new Error('Invalid public prayer tag assignments');
    }
    return content[kind].filter(({ id }) => Object.hasOwn(assignments, id)).map((row) => {
      const current = assignments[row.id];
      if (!current || !Array.isArray(current.tags) || current.tags.some((tag) => typeof tag !== 'string')) {
        throw new Error('Invalid public prayer tag assignment');
      }
      const { prayerTagRefs: _oldRefs, ...rest } = row;
      return { ...rest, tags: current.tags,
        ...(current.prayerTagRefs !== undefined && { prayerTagRefs: current.prayerTagRefs }) };
    });
  };
  return { prayers: apply('prayers'), categories: apply('categories'), tagRevision: revision };
}
