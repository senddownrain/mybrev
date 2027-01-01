import {
  BASELINE_CORPUS, BOOK_IDS_BY_VERSION, BOOKS_BY_VERSION, canonical, digest, isObject,
  isSha, MAP_SHA256, positive, utf8, VERSIONS,
} from './profile.mjs';

export { BASELINE_CORPUS, BOOK_IDS_BY_VERSION, MAP_SHA256 };
const attestations = new WeakSet();

export function isAttestedCorpus(corpus) {
  return attestations.has(corpus);
}

function exactKeys(value, keys) {
  return isObject(value) && Object.keys(value).length === keys.length
    && keys.every((key) => Object.hasOwn(value, key));
}

function ascending(numbers) {
  if (!Array.isArray(numbers)) return false;
  for (let index = 0; index < numbers.length; index += 1) {
    if (!positive(numbers[index]) || (index > 0 && numbers[index] <= numbers[index - 1])) return false;
  }
  return true;
}

/** expectedSha256 is supplied by the caller's trusted build or release configuration. */
export async function attestCorpusIndex(index, expectedSha256) {
  if (!isSha(expectedSha256)) throw new Error('Expected a pinned corpus SHA-256');
  if (!exactKeys(index, VERSIONS)) throw new Error('Invalid corpus editions');
  for (const version of VERSIONS) {
    const edition = index[version];
    const bookIds = BOOKS_BY_VERSION[version];
    if (!exactKeys(edition, ['seedSha256', 'books']) || !isSha(edition.seedSha256)
      || !exactKeys(edition.books, bookIds) || new Set(bookIds).size !== 73) {
      throw new Error('Invalid ' + version + ' corpus or book mapping');
    }
    for (const bookId of bookIds) {
      const chapters = edition.books[bookId];
      if (!Array.isArray(chapters) || chapters.length === 0) throw new Error('Missing chapters: ' + bookId);
      for (const chapter of chapters) {
        if (!exactKeys(chapter, ['numbers', 'empty']) || !ascending(chapter.numbers)
          || chapter.numbers.length === 0 || !ascending(chapter.empty)
          || chapter.empty.some((number) => !chapter.numbers.includes(number))) {
          throw new Error('Invalid numbering: ' + version + '/' + bookId);
        }
      }
    }
  }

  const source = canonical(index);
  const [corpusSha256, mapSha256] = await Promise.all([
    digest(utf8(source)), digest(utf8(canonical(BOOK_IDS_BY_VERSION))),
  ]);
  if (corpusSha256 !== expectedSha256 || mapSha256 !== MAP_SHA256) throw new Error('Corpus fingerprint mismatch');
  const corpus = Object.freeze({ index: freezeJson(JSON.parse(source)), corpusSha256 });
  attestations.add(corpus);
  return corpus;
}

function freezeJson(value) {
  if (value !== null && typeof value === 'object') {
    Object.values(value).forEach(freezeJson);
    Object.freeze(value);
  }
  return value;
}
