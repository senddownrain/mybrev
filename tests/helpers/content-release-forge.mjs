// Builds one complete V1 release (profile A) from records: the app-level and rejection
// cases around retired records that the shared G1 `positive-v1` release does not cover. LOCAL ONLY, SYNTHETIC, never published.
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodeShard } from '../../src/utils/contentRelease/codec.mjs';
import { LOOKUP_COLLECTIONS, PROFILE_A } from '../../src/utils/contentRelease/format.mjs';
import { partitionOf } from '../../src/utils/contentRelease/hash.mjs';
import { canonical } from '../../src/utils/contentRelease/jcs.mjs';
import { recordSelectors } from '../../src/utils/contentRelease/selectors.mjs';
import { collectionDigest, contentVersionOf } from '../../src/utils/contentRelease/verify.mjs';

export const COVERAGE = fileURLToPath(new URL('../fixtures/content-release-v1/coverage-v1/profile-a/', import.meta.url));
export const coverageRecords = () => JSON.parse(readFileSync(path.join(COVERAGE, 'expected/1.records.json')));
const p = (text) => `<p>${text}</p>`;

/** Coverage release 1 plus the shapes only the #370 builder publishes. Window 08.12-16.12.2026. */
export const RETIRED_TEXT = 'САСТАРЭЛЫ ТЭКСТ';
export const FROM_DAY_FIELD = 'laudesHymn';
export function recordsWithRetired() {
  const records = coverageRecords();
  const add = (collection, row) => { records[collection][row.id] = row; };
  const old = { laudesAnt1: p(RETIRED_TEXT), laudesHymn: p(RETIRED_TEXT), vesper1Ant1: p(RETIRED_TEXT) };
  add('days', { id: '08-12-retired', _kind: 'fixed', _date: '08.12', _obsolete: true, ...old });
  add('days', { id: '03-12-retired', _kind: 'fixed', _date: '03.12', _obsolete: true, ...old });
  add('days', { id: 'retired-christking', _feast: 'christking', _obsolete: true, ...old });
  add('days', { id: 'advent-w2-d4-retired', _kind: 'period', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 4,
    _obsolete: true, ...old });
  add('days', { id: 'advent-w2-d5-retired', _kind: 'period', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 5,
    _obsolete: true, ...old });
  add('liturgicalProperTexts', { id: 'proper-08-12-retired', _schema: 2, _celebrationId: 'immaculate-conception',
    _date: '08.12', _obsolete: true, ...old });
  // Nothing replaces this one, so a reader that ignored the mark would offer it.
  add('days', { id: 'advent-w2-d6-retired', _kind: 'period', _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 6,
    _obsolete: true, ...old });
  // The weekday of 08.12: without it the Hours page has no option for that date.
  add('days', { ...records.days['advent-w2-d4'], id: 'advent-w2-d3', _dayOfWeek: 3 });
  // A current fixed day whose hymn is an explicit reference to the weekday.
  add('days', { id: '09-12-from-day', _kind: 'fixed', _date: '09.12', _obsolete: false, _fromDayFields: [FROM_DAY_FIELD],
    laudesAnt1: p('Уласны антыфон 09.12') });
  // Reading without a week: found by date only; nullable section captions.
  add('readings', { id: 'dated-no-week', _date: '11.12', _periodType: 'advent', _dayOfWeek: 6, _obsolete: false,
    gospel: { kind: 'gospel', title: null, bible: null, comment: null, text: p('Евангелле без тыдня') } });
  return records;
}

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');

/** Returns `{ pointer, manifest, manifestSha, objects }`; `editLookup` forges a wrong lookup. */
export async function buildRelease(records, { releaseSeq = 1, parent = null, editLookup } = {}) {
  const objects = new Map();
  const store = (value) => {
    const bytes = Buffer.from(canonical(value));
    objects.set(sha(bytes), bytes);
    return { sha256: sha(bytes), bytes: bytes.length };
  };
  const collections = {};
  const entries = new Map();
  for (const collection of Object.keys(PROFILE_A)) {
    const rows = records[collection];
    const partitions = new Map();
    for (const [id, row] of Object.entries(rows)) {
      const partition = await partitionOf(id, PROFILE_A[collection]);
      partitions.set(partition, [...partitions.get(partition) ?? [], [id, row]]);
      if (!LOOKUP_COLLECTIONS.includes(collection)) continue;
      for (const selector of recordSelectors(collection, row)) {
        const key = canonical(selector);
        entries.set(key, [selector, [...entries.get(key)?.[1] ?? [], id].sort()]);
      }
    }
    collections[collection] = {
      count: Object.keys(rows).length, digest: await collectionDigest(rows),
      objects: [...partitions].sort(([a], [b]) => (a < b ? -1 : 1)).map(([partition, list]) => ({
        ...store(encodeShard(collection, partition, list)), partition, count: list.length,
      })),
    };
  }
  editLookup?.(entries);
  const lookup = store({ codecVersion: 1, kind: 'lookup', entries: [...entries.keys()].sort().map((key) => entries.get(key)) });
  const manifest = Buffer.from(canonical({
    schemaVersion: 1, releaseSeq, parent, publishedAt: '2026-12-10T00:00:01.000Z', catalogTagRevision: 1,
    requires: { minReaderVersion: 1, codecVersions: [1], liturgyDataVersion: 1 }, collections, lookup,
    contentVersion: await contentVersionOf(collections, 1),
  }));
  const manifestSha = sha(manifest);
  const pointer = Buffer.from(canonical({ schemaVersion: 1, releaseSeq, manifest: { sha256: manifestSha, bytes: manifest.length } }));
  return { pointer, manifest, manifestSha, objects };
}

/** Writes the release as a fixture directory (`startFixtureServer({ fixture })`); the caller removes it. */
export function writeRelease(release) {
  const directory = mkdtempSync(path.join(tmpdir(), 'content-release-forged-'));
  const root = path.join(directory, 'hosting/content-release/v1');
  const state = path.join(directory, 'states/1');
  for (const folder of [path.join(root, 'releases'), path.join(root, 'objects'), path.join(state, 'content-release/v1')]) {
    mkdirSync(folder, { recursive: true });
  }
  for (const [hash, bytes] of release.objects) writeFileSync(path.join(root, `objects/${hash}.json`), bytes);
  writeFileSync(path.join(root, `releases/1-${release.manifestSha}.json`), release.manifest);
  writeFileSync(path.join(state, 'content-release/v1/current.json'), release.pointer);
  copyFileSync(path.join(COVERAGE, 'states/1/content-release/v1/public-prayers-v1.json'), path.join(state, 'content-release/v1/public-prayers-v1.json'));
  return directory;
}
