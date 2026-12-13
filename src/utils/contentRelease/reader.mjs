const copy = (value) => (value === null ? null : globalThis.structuredClone(value));

/**
 * The read interface services use in V1 mode: one pinned, verified generation.
 * Rows are copies, because Office assembly and Vue may extend them while the
 * generation memoises its decoded shards.
 */
export function releaseReader(generation) {
  return Object.freeze({
    releaseSeq: generation.releaseSeq,
    manifestSha: generation.manifestSha,
    contentVersion: generation.contentVersion,
    get: async (collection, id) => copy(await generation.get(collection, id)),
    periodDay: async (type, week, day) => copy(await generation.periodDay(type, week, day)),
    /** One selector = one former Firestore query: selector order, then ID order, no duplicates. */
    async query(selectors) {
      const lists = await Promise.all(selectors.map((selector) => generation.query([selector])));
      return [...new Map(lists.flat().map((row) => [row.id, row])).values()].map(copy);
    },
    all: async (collection) => (await generation.all(collection)).map(copy),
  });
}

const revisionsOf = (meta) => ({ revision: Number(meta.revision || 0), notesRevision: Number(meta.notesRevision || 0) });

/**
 * Calendar records in the shape of the two legacy calendar cache entries, so the
 * existing bundled/newer-revision and cancelled-override rules decide as before.
 */
export async function releaseCalendar(reader) {
  const [meta, celebrations, dioceseOverrides, items] = await Promise.all([
    reader.get('liturgicalCalendarMeta', 'current'), reader.all('liturgicalCelebrations'),
    reader.all('liturgicalDioceseOverrides'), reader.all('liturgicalYearOverrides'),
  ]);
  return {
    calendar: meta ? {
      schemaVersion: Number(meta.schemaVersion || 1), ...revisionsOf(meta), publishedAt: meta.publishedAt || null,
      meta: revisionsOf(meta), celebrations, dioceseOverrides,
    } : null,
    overrides: { items },
  };
}

