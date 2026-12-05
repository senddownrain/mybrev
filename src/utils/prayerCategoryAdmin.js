export function buildPrayerTagStats(prayers = [], categories = [], registry) {
  const stats = new Map();
  const ensureTag = (name) => {
    const normalizedName = String(name || '').trim();
    if (!normalizedName) return null;
    if (!stats.has(normalizedName)) {
      stats.set(normalizedName, { name: normalizedName, prayerCount: 0, categoryCount: 0 });
    }
    return stats.get(normalizedName);
  };
  const normalizedTags = (tags) => [...new Set(
    (tags || []).map((tag) => String(tag || '').trim()).filter(Boolean),
  )];

  for (const tag of registry?.tags ?? []) {
    if (tag.deleted) continue;
    Object.assign(ensureTag(tag.name), { id: tag.id, visibleInFilters: tag.visibleInFilters, technical: tag.technical });
  }
  const countAssignments = (rows, field) => {
    const counted = new Map();
    for (const row of rows) {
      const key = row.id ?? row;
      for (const name of normalizedTags(row.tags)) {
        if (!counted.has(name)) counted.set(name, new Set());
        const ids = counted.get(name);
        if (ids.has(key)) continue;
        ids.add(key);
        ensureTag(name)[field] += 1;
      }
    }
  };
  countAssignments(prayers, 'prayerCount');
  countAssignments(categories, 'categoryCount');

  return [...stats.values()].sort((left, right) => (
    left.name.localeCompare(right.name, 'be', { sensitivity: 'base' })
  ));
}

export function buildPrayerTagRemovalPlan(tag, prayers = [], categories = []) {
  const normalizedTag = String(tag || '').trim();
  if (!normalizedTag) throw new Error('Тэг не пазначаны');
  const matchesTag = (value) => String(value || '').trim() === normalizedTag;

  const prayerUpdates = prayers
    .filter((prayer) => prayer.tags?.some(matchesTag))
    .map((prayer) => ({
      id: prayer.id,
      tags: prayer.tags.filter((item) => !matchesTag(item)),
    }));

  const categoryChanges = categories
    .filter((category) => category.tags?.some(matchesTag))
    .map((category) => {
      const tags = category.tags.filter((item) => !matchesTag(item));
      return { id: category.id, type: 'update', tags };
    });

  return {
    tag: normalizedTag,
    prayerUpdates,
    categoryChanges,
    deletedCategories: categoryChanges.filter((change) => change.type === 'delete').length,
  };
}
