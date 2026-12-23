import { BASELINE_CORPUS, issue, mapBook, OLD_TEXT_LOSSES, pathAt, VERSIONS } from './profile.mjs';

// Numbering omissions verified against ККББ (2017) in BIBLE-05Y for this exact corpus.
const BASELINE_GAPS = new Set([
  'acts/8/37', 'acts/15/34', 'acts/24/7', 'acts/28/29', 'jn/5/4', 'lk/17/36', 'lk/23/17',
  'mk/7/16', 'mk/9/44', 'mk/9/46', 'mk/11/26', 'mk/15/28', 'mt/17/21', 'mt/18/11', 'mt/23/14', 'rom/16/24',
]);

export const verseKey = (bookId, chapter, number) => [bookId, chapter, number].join('/');

export function gapRanges(numbers, start = 1) {
  const gaps = [];
  let previous = start - 1;
  for (const number of numbers) {
    if (number > previous + 1) gaps.push({ firstVerse: previous + 1, lastVerse: number - 1 });
    previous = number;
  }
  return gaps;
}

export function selectNumbers(chapter, reference) {
  const { numbers } = chapter;
  const { firstVerse, lastVerse } = reference;
  if (firstVerse === undefined) return numbers;
  const first = numbers.indexOf(firstVerse);
  const last = numbers.indexOf(lastVerse);
  return first >= 0 && last >= first ? numbers.slice(first, last + 1) : null;
}

function resolve(reference, edition, path, context, issues, oldBel) {
  const { version } = context;
  const bookId = mapBook(reference.book, version);
  const address = { bookId, chapter: reference.chapter };
  const book = edition.books[bookId];
  const chapter = book?.[reference.chapter - 1];
  if (!chapter) {
    issues.push(issue(book ? 'CHAPTER' : 'BOOK', path + (book ? '/chapter' : '/book'), context, address));
    return null;
  }
  const numbers = selectNumbers(chapter, reference);
  if (!numbers) {
    const missingFirst = !chapter.numbers.includes(reference.firstVerse);
    issues.push(issue('MISSING_BOUNDARY', path + (missingFirst ? '/firstVerse' : '/lastVerse'), context, {
      ...address, firstVerse: reference.firstVerse, lastVerse: reference.lastVerse,
    }));
    return null;
  }
  for (const range of gapRanges(numbers, numbers[0])) {
    const diagnostic = issue('NUMBER_GAP', path, context, { ...address, ...range });
    if (oldBel && range.firstVerse === range.lastVerse
      && BASELINE_GAPS.has(verseKey(bookId, address.chapter, range.firstVerse))) diagnostic.severity = 'warning';
    issues.push(diagnostic);
  }
  for (const number of chapter.empty) {
    if (numbers.includes(number)) {
      issues.push(issue('EMPTY_VERSE', path, context, { ...address, firstVerse: number, lastVerse: number }));
    }
  }
  if (context.partIndex !== undefined && oldBel && numbers.length === chapter.numbers.length
    && OLD_TEXT_LOSSES.includes(bookId + '/' + address.chapter)) {
    issues.push(issue('EDITORIAL_HOLD', path, context, address));
  }
  return { ...address, numbers, seedSha256: edition.seedSha256 };
}

export function resolvePlan(plan, corpus, path) {
  const issues = [];
  const days = plan.days.map((day, dayIndex) => ({
    id: day.id,
    readings: day.readings.map((reading, readingIndex) => {
      const location = pathAt(pathAt(path + '/days', dayIndex) + '/readings', readingIndex);
      const context = { planId: plan.id, dayId: day.id, readingIndex };
      return resolveReading(reading, corpus, location, context, issues);
    }),
  }));
  return { days, issues };
}

export function resolveReading(reading, corpus, location, context, issues) {
  return Object.fromEntries(VERSIONS.map((version) => {
    const edition = corpus.index[version];
    const oldBel = version === 'bel' && corpus.corpusSha256 === BASELINE_CORPUS.corpusSha256;
    const override = reading.byVersion?.[version];
    if (version === 'bel' && override) {
      resolve(reading, edition, location, { ...context, version }, issues, oldBel);
    }
    const parts = (override ?? [reading]).map((part, partIndex) => {
      const partPath = override ? pathAt(location + '/byVersion/' + version, partIndex) : location;
      return resolve(part, edition, partPath, { ...context, version, partIndex }, issues, oldBel);
    });
    return [version, parts];
  }));
}
