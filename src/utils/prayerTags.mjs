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
    && typeof ref.visibleInFilters === 'boolean' && Array.isArray(ref.aliases)
    && ref.aliases.every((alias) => typeof alias === 'string'));
}

export function filterablePrayerTags(prayers) {
  const tags = new Map();
  for (const prayer of prayers) {
    for (const tag of prayerTagEntries(prayer)) {
      if (tag.visibleInFilters) tags.set(tag.id, tag);
    }
  }
  return [...tags.values()];
}

export function reconcilePrayerTagSelection(selected, tags) {
  const aliases = new Map(tags.flatMap((tag) => tag.aliases.map((alias) => [alias, tag.id])));
  const ids = new Set(tags.map((tag) => tag.id));
  return [...new Set(selected.map((id) => ids.has(id) ? id : aliases.get(id)).filter(Boolean))];
}
