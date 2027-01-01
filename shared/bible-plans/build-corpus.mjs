import { gunzipSync } from 'node:zlib';
import { attestCorpusIndex } from './corpus.mjs';
import { BASELINE_CORPUS, BOOKS_BY_VERSION, digest, isObject, isSha, positive, VERSIONS } from './profile.mjs';
import { parseJson } from './strict-json.mjs';

const SEED_JSON_BYTES = 16 * 1024 * 1024;

export async function buildCorpusIndex(seeds, fingerprints = BASELINE_CORPUS) {
  const editions = await Promise.all(VERSIONS.map(async (version) => {
    const seed = seeds[version];
    if (!(seed instanceof Uint8Array) || !isSha(fingerprints[version])) {
      throw new Error('Expected pinned gzip for ' + version);
    }
    const bytes = Uint8Array.from(seed);
    const seedSha256 = await digest(bytes);
    if (seedSha256 !== fingerprints[version]) throw new Error('Seed fingerprint mismatch: ' + version);
    const { value } = parseJson(gunzipSync(bytes, { maxOutputLength: SEED_JSON_BYTES }), {
      maxBytes: SEED_JSON_BYTES,
    });
    return [version, { seedSha256, books: buildBooks(value?.books, version) }];
  }));
  return attestCorpusIndex(Object.fromEntries(editions), fingerprints.corpusSha256);
}

function buildBooks(books, version) {
  if (!Array.isArray(books)) throw new Error('Missing seed books: ' + version);
  const ids = new Set();
  return Object.fromEntries(books.map((book) => {
    if (!isObject(book) || !BOOKS_BY_VERSION[version].includes(book.id)
      || ids.has(book.id) || !Array.isArray(book.chapters) || book.chapters.length === 0) {
      throw new Error('Invalid or duplicate seed book: ' + version);
    }
    ids.add(book.id);
    return [book.id, book.chapters.map((chapter, index) => {
      const path = version + '/' + book.id + '/' + (index + 1);
      if (!Array.isArray(chapter) || chapter.length === 0) throw new Error('Empty seed chapter: ' + path);
      const numbers = [];
      const empty = [];
      chapter.forEach((entry, verseIndex) => {
        const { num, text } = typeof entry === 'string' ? { num: verseIndex + 1, text: entry } : entry ?? {};
        if (!positive(num) || num <= numbers.at(-1) || typeof text !== 'string') {
          throw new Error('Invalid seed verse: ' + path + '/' + (verseIndex + 1));
        }
        numbers.push(num);
        // Match Dart String.trim for the empty-verse check.
        if (/^[\p{White_Space}\uFEFF]*$/u.test(text)) empty.push(num);
      });
      return { numbers, empty };
    })];
  }));
}
