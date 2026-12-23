import {
  BASELINE_CORPUS, BOOKS_BY_VERSION, canonical, isId, isObject, issue, OLD_TEXT_LOSSES, positive, VERSIONS,
} from './profile.mjs';
import { selectNumbers, verseKey } from './references.mjs';

const ANNUAL_PLAN = 'bible-365-malitounik';

export function inspectEditorial({ plan, path, planSha256, resolved, corpus, review, requireReview }) {
  const identity = { planId: plan.id, planSha256, revision: plan.revision, corpusSha256: corpus.corpusSha256 };
  const context = { planId: plan.id };
  const issues = [...resolved.issues];
  const oldCorpus = corpus.corpusSha256 === BASELINE_CORPUS.corpusSha256;
  if (oldCorpus && plan.id === ANNUAL_PLAN) issues.push(issue('EDITORIAL_HOLD', path, context));

  const matches = isObject(review) && Object.entries(identity).every(([key, value]) => review[key] === value);
  if (!matches && (requireReview || review !== undefined)) issues.push(issue('REVIEW_REQUIRED', path, context));
  const profile = matches ? review.profile : plan.kind === 'thematic' ? 'thematic' : undefined;
  if (matches && !['thematic', 'selected', 'full'].includes(profile)) {
    issues.push(issue('COVERAGE_PROFILE', path, context));
  }

  if (matches) {
    const approvals = approvalKeys(review.approvedGaps, validGap, gapKey, path, context, issues);
    for (const diagnostic of issues) {
      if (diagnostic.code === 'NUMBER_GAP' && approvals.has(gapKey(diagnostic))) diagnostic.severity = 'warning';
    }
  }

  const coverage = measureCoverage(resolved.days);
  const completeReferences = resolved.days.every(({ readings }) => readings.every((reading) => (
    VERSIONS.every((version) => reading[version].every(Boolean))
  )));
  if (profile === 'thematic' && matches) {
    for (const repeat of coverage.repeats) {
      const { dayIndex, ...location } = repeat;
      issues.push(issue('COVERAGE_REPEAT', path + '/days/' + dayIndex + '/readings/' + repeat.readingIndex,
        { ...context, ...location }, { severity: 'warning' }));
    }
  } else if (profile === 'selected') {
    const schedule = plan.days.map(({ id, readings }) => ({ id, readings }));
    if (!matchesSchedule(schedule, review.schedule)) {
      issues.push(issue('COVERAGE_SCHEDULE', path + '/days', context));
    }
    const approvals = approvalKeys(review.approvedRepeats, validRepeat, repeatKey, path, context, issues);
    for (const repeat of coverage.repeats) {
      if (!approvals.has(repeatKey(repeat))) {
        const { dayIndex, ...location } = repeat;
        issues.push(issue('COVERAGE_REPEAT', path + '/days/' + dayIndex + '/readings/' + repeat.readingIndex,
          { ...context, ...location }));
      }
    }
  } else if (profile === 'full') {
    if (!isObject(review.scope) || Object.keys(review.scope).some((key) => !VERSIONS.includes(key))) {
      issues.push(issue('COVERAGE_SCOPE', path, context));
    }
    for (const version of VERSIONS) {
      const expected = expectedKeys(review.scope?.[version], corpus.index[version].books);
      const location = { ...context, version };
      if (!expected) {
        issues.push(issue('COVERAGE_SCOPE', path, location));
        continue;
      }
      const actual = coverage.counts[version];
      if (completeReferences) {
        compareCoverage(expected, actual, path, location, issues);
      }

      if (oldCorpus && version === 'bel') {
        for (const loss of OLD_TEXT_LOSSES) {
          const prefix = loss + '/';
          const alreadyHeld = resolved.issues.some(({ code, bookId, chapter }) => (
            code === 'EDITORIAL_HOLD' && bookId + '/' + chapter === loss
          ));
          if (!alreadyHeld && (hasPrefix(expected, prefix) || hasPrefix(actual.keys(), prefix))) {
            const [bookId, chapter] = loss.split('/');
            issues.push(issue('EDITORIAL_HOLD', path, location, { bookId, chapter: Number(chapter) }));
          }
        }
      }
    }
  }

  return { issues, coverage: {
    profile: profile ?? null,
    distinctVerses: Object.fromEntries(VERSIONS.map((version) => [version, coverage.counts[version].size])),
    repeats: coverage.repeats.map(({ dayId, readingIndex, version }) => ({ dayId, readingIndex, version })),
  } };
}

const gapKey = ({ version, bookId, chapter, firstVerse, lastVerse }) => (
  JSON.stringify([version, bookId, chapter, firstVerse, lastVerse])
);
const repeatKey = ({ dayId, readingIndex, version }) => JSON.stringify([dayId, readingIndex, version]);

const validGap = (gap) => isObject(gap) && VERSIONS.includes(gap.version)
  && BOOKS_BY_VERSION[gap.version].includes(gap.bookId) && positive(gap.chapter) && positive(gap.firstVerse)
  && positive(gap.lastVerse) && gap.lastVerse >= gap.firstVerse;
const validRepeat = (repeat) => isObject(repeat) && isId(repeat.dayId) && VERSIONS.includes(repeat.version)
  && Number.isSafeInteger(repeat.readingIndex) && repeat.readingIndex >= 0;

function approvalKeys(values, valid, key, path, context, issues) {
  if (values === undefined) return new Set();
  if (Array.isArray(values) && Array.from(values).every(valid)) return new Set(values.map(key));
  issues.push(issue('REVIEW_FORMAT', path, context));
  return new Set();
}

function matchesSchedule(actual, expected) {
  if (!Array.isArray(expected)) return false;
  try {
    return canonical(actual) === canonical(expected);
  } catch {
    return false;
  }
}

function hasPrefix(keys, prefix) {
  for (const key of keys) if (key.startsWith(prefix)) return true;
  return false;
}

function measureCoverage(days) {
  const counts = { bel: new Map(), ru: new Map() };
  const repeats = [];
  days.forEach(({ id, readings }, dayIndex) => {
    readings.forEach((reading, readingIndex) => {
      for (const version of VERSIONS) {
        const seen = counts[version];
        let repeated = false;
        for (const part of reading[version]) {
          if (!part) continue;
          for (const number of part.numbers) {
            const key = verseKey(part.bookId, part.chapter, number);
            const count = seen.get(key) ?? 0;
            seen.set(key, count + 1);
            if (count > 0) repeated = true;
          }
        }
        if (repeated) repeats.push({ dayId: id, dayIndex, readingIndex, version });
      }
    });
  });
  return { counts, repeats };
}

function expectedKeys(scope, books) {
  if (!isObject(scope) || Object.keys(scope).some((key) => !['include', 'exclude'].includes(key))) return null;
  const include = scope.include === 'all' ? Object.keys(books).map((bookId) => ({ bookId })) : scope.include;
  const exclude = scope.exclude ?? [];
  if (!Array.isArray(include) || !include.length || !Array.isArray(exclude)) return null;
  const expected = new Set();
  for (const range of include) {
    const keys = scopeKeys(range, books);
    if (!keys || keys.some((key) => expected.has(key))) return null;
    keys.forEach((key) => expected.add(key));
  }
  for (const range of exclude) {
    const keys = scopeKeys(range, books);
    if (!keys || keys.some((key) => !expected.has(key))) return null;
    keys.forEach((key) => expected.delete(key));
  }
  return expected.size ? expected : null;
}

function scopeKeys(range, books) {
  if (!isObject(range) || Object.keys(range).some((key) => !['bookId', 'chapter', 'firstVerse', 'lastVerse'].includes(key))
    || typeof range.bookId !== 'string' || !Object.hasOwn(books, range.bookId)) return null;
  const chapters = books[range.bookId];
  const hasChapter = Object.hasOwn(range, 'chapter');
  if (hasChapter && (!positive(range.chapter) || range.chapter > chapters.length)) return null;
  const hasFirst = Object.hasOwn(range, 'firstVerse');
  const hasLast = Object.hasOwn(range, 'lastVerse');
  if (hasFirst !== hasLast || (hasFirst && (!hasChapter || !positive(range.firstVerse)
    || !positive(range.lastVerse) || range.firstVerse > range.lastVerse))) return null;
  if (!hasChapter) {
    return chapters.flatMap((chapter, index) => chapter.numbers.map((number) => verseKey(range.bookId, index + 1, number)));
  }
  const numbers = selectNumbers(chapters[range.chapter - 1], range);
  return numbers?.map((number) => verseKey(range.bookId, range.chapter, number));
}

function compareCoverage(expected, actual, path, context, issues) {
  const missing = { count: 0 };
  const outside = { count: 0 };
  const repeated = { count: 0 };
  const record = (summary, key) => {
    if (summary.count === 0) {
      const [bookId, chapter, verse] = key.split('/');
      Object.assign(summary, { bookId, chapter: Number(chapter), firstVerse: Number(verse), lastVerse: Number(verse) });
    }
    summary.count += 1;
  };

  for (const [key, count] of actual) {
    if (!expected.has(key)) record(outside, key);
    if (count > 1) record(repeated, key);
  }
  for (const key of expected) if (!actual.has(key)) record(missing, key);
  for (const [code, summary] of [
    ['COVERAGE_MISSING', missing], ['COVERAGE_OUTSIDE', outside], ['COVERAGE_REPEAT', repeated],
  ]) {
    if (summary.count) issues.push(issue(code, path, context, summary));
  }
}
