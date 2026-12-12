/** In-memory double of contentCacheStorage's batch API with fault injection. */
export function createMemoryStorage() {
  const data = new Map();
  const faults = { commit: null, setMany: null };
  const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
  return {
    data,
    faults,
    async getMany(keys) {
      return Object.fromEntries(keys.filter((key) => data.has(key)).map((key) => [key, clone(data.get(key))]));
    },
    async get(key) { return clone(data.get(key)); },
    async set(key, value) { data.set(key, clone(value)); },
    async setMany(entries) {
      if (faults.setMany) throw faults.setMany;
      for (const [key, value] of entries) data.set(key, clone(value));
    },
    async deleteMany(keys) { for (const key of keys) data.delete(key); },
    async commitIf(key, accept, entries) {
      if (faults.commit) throw faults.commit;
      if (!accept(clone(data.get(key)))) return false;
      for (const [entryKey, value] of entries) data.set(entryKey, clone(value));
      return true;
    },
    async keys() { return [...data.keys()]; },
  };
}
