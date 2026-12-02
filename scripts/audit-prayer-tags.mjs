import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { CATALOG_PATHS } from './lib/access-sets-v2-storage-plan.mjs';
import { openFirestoreSnapshot } from './lib/firestore-snapshot.mjs';
import { decodeCollection } from './content/lib/app-content.mjs';
import { prayerTagNameKey } from '../src/utils/prayerTags.mjs';

const [source, directory, ...extra] = process.argv.slice(2);
if (!['--snapshot', '--bundle'].includes(source) || !directory || extra.length) {
  throw new Error('Use --snapshot PRIVATE_DIRECTORY or --bundle ASSETS_CONTENT_DIRECTORY');
}
const snapshot = source === '--snapshot' ? await openFirestoreSnapshot(directory) : null;
const available = [];
const missingCollections = [];
const tags = new Map();
const prayers = new Map();
const categories = new Map();

for (const [kind, paths] of Object.entries(CATALOG_PATHS)) {
  for (const [index, path] of paths.entries()) {
    if (!snapshot && index !== 0) continue;
    const entries = snapshot ? await snapshot.collectionEntries(path)
      : Object.entries(decodeCollection(JSON.parse(gunzipSync(await readFile(join(directory, path + '.json.gz'))))))
        .map(([id, data]) => ({ id, data }));
    if (!entries) {
      missingCollections.push(path);
      continue;
    }
    available.push(path);
    for (const { id, data } of entries) {
      const byId = kind === 'prayers' ? prayers : categories;
      byId.set(id, new Set([...(byId.get(id) ?? []), ...(data.tags ?? [])]));
      for (const name of new Set(data.tags ?? [])) {
        const key = prayerTagNameKey(name);
        if (!key) continue;
        if (!tags.has(key)) tags.set(key, new Map());
        const variants = tags.get(key);
        if (!variants.has(name)) variants.set(name, { public: false, paths: new Set(), rows: new Set() });
        const variant = variants.get(name);
        variant.public ||= index === 0;
        variant.paths.add(path);
        variant.rows.add(path + '/' + id);
      }
    }
  }
}

const variants = [...tags.values()];
const distinct = variants.flatMap((group) => [...group]);
const usedByPrayers = new Set([...prayers.values()].flatMap((set) => [...set]));
const usedByCategories = new Set([...categories.values()].flatMap((set) => [...set]));
const conflicts = variants.filter((group) => group.size > 1);
const result = {
  source: snapshot ? 'local Firestore snapshot' : 'bundled public catalog',
  collections: available, missingCollections,
  prayers: prayers.size, categories: categories.size,
  exactTags: distinct.length, normalizedNames: variants.length,
  normalizedConflicts: conflicts.length,
  publicConflictSpellings: conflicts.map((group) => [...group].filter(([, value]) => value.public).map(([name]) => name))
    .filter((names) => names.length > 1),
  categoryOnlyTags: [...usedByCategories].filter((name) => !usedByPrayers.has(name)).length,
  categoriesWithOneTag: [...categories.values()].filter((set) => set.size === 1).length,
  largestTagRowCount: Math.max(0, ...distinct.map(([, tag]) => tag.rows.size)),
  firestoreReads: 0, firestoreWrites: 0,
};
console.log(JSON.stringify(result, null, 2));
