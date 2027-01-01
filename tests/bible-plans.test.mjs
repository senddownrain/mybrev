import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { buildCorpusIndex } from '../shared/bible-plans/build-corpus.mjs';
import {
  attestCorpusIndex, BASELINE_CORPUS, BOOK_IDS_BY_VERSION, inspectCatalog,
  orderRecommendedPlans, prepareCatalogExport,
} from '../shared/bible-plans/index.mjs';
import { BOOKS_BY_VERSION, canonical, digest, LIMITS, utf8 } from '../shared/bible-plans/profile.mjs';
import { gapRanges } from '../shared/bible-plans/references.mjs';

const seeds = Object.fromEntries([
  ['bel', 'bible_seed_bel_mixed.json.gz'], ['ru', 'bible_seed_ru.json.gz'],
].map(([version, name]) => [version, readFileSync(new URL('../scripts/bible/' + name, import.meta.url))]));
const corpus = await buildCorpusIndex(seeds);
const bytes = (value) => utf8(canonical(value));
const ref = (book, chapter = 1, firstVerse, lastVerse) => ({
  book, chapter, ...(firstVerse === undefined ? {} : { firstVerse, lastVerse }),
});
const day = (id, readings, rest = {}) => ({ id, readings, ...rest });
const plan = (days, rest = {}) => ({
  id: 'demo', revision: 1, kind: 'thematic', title: 'Тэст', description: 'Праверка', days, ...rest,
});
const catalog = (plans, rest = {}) => ({
  schemaVersion: 2, locale: 'be', bookIdScheme: 'bel', bookIdsByVersion: structuredClone(BOOK_IDS_BY_VERSION),
  plans, ...rest,
});
const demo = (readings = [ref('jn', 1, 1, 2)]) => catalog([plan([day('day-1', readings)])]);
const inspect = (value, options) => inspectCatalog(bytes(value), { corpus, ...options });
const codes = (report) => report.issues.map(({ code }) => code);
const parts = (report, version, dayIndex = 0, readingIndex = 0) => (
  report.plans[0].days[dayIndex].readings[readingIndex][version]
);
const evidence = async (value, report) => ({
  planId: value.id, revision: value.revision, planSha256: await digest(bytes(value)),
  corpusSha256: corpus.corpusSha256, ...report,
});
const edit = (change) => {
  const value = demo();
  change(value, value.plans[0], value.plans[0].days[0], value.plans[0].days[0].readings[0]);
  return value;
};

test('01K seed and index fingerprints, all sixteen numbering gaps, and empty Russian Psalm 114:9', async () => {
  assert.equal(corpus.corpusSha256, BASELINE_CORPUS.corpusSha256);
  assert.equal(bytes(corpus.index).byteLength, 257_592);
  const gaps = [];
  const empty = [];
  for (const [version, edition] of Object.entries(corpus.index)) {
    assert.equal(edition.seedSha256, BASELINE_CORPUS[version]);
    assert.equal(Object.keys(edition.books).length, 73);
    for (const [book, chapters] of Object.entries(edition.books)) {
      chapters.forEach((chapter, index) => {
        for (const { firstVerse, lastVerse } of gapRanges(chapter.numbers)) {
          for (let verse = firstVerse; verse <= lastVerse; verse += 1) gaps.push([version, book, index + 1, verse]);
        }
        chapter.empty.forEach((verse) => empty.push([version, book, index + 1, verse]));
        assert.deepEqual(Object.keys(chapter), ['empty', 'numbers']);
      });
    }
  }
  assert.deepEqual(gaps.map((x) => x.join('/')), [
    'bel/acts/8/37', 'bel/acts/15/34', 'bel/acts/24/7', 'bel/acts/28/29', 'bel/jn/5/4',
    'bel/lk/17/36', 'bel/lk/23/17', 'bel/mk/7/16', 'bel/mk/9/44', 'bel/mk/9/46', 'bel/mk/11/26',
    'bel/mk/15/28', 'bel/mt/17/21', 'bel/mt/18/11', 'bel/mt/23/14', 'bel/rom/16/24',
  ]);
  assert.deepEqual(empty, [['ru', 'ps', 114, 9]]);
  await assert.rejects(() => buildCorpusIndex({ bel: seeds.ru, ru: seeds.ru }), /Seed fingerprint mismatch: bel/u);
  await assert.rejects(() => attestCorpusIndex(corpus.index, '0'.repeat(64)), /Corpus fingerprint mismatch/u);
  assert.equal(Object.isFrozen(corpus.index.bel.books.jn[0].numbers), true);
});

test('pinned new seeds require their own index fingerprint and strict numbering', async () => {
  const syntheticBook = (id) => ({ id, chapters: [['Synthetic', { num: 3, text: '\u00a0' }]] });
  const value = { books: BOOKS_BY_VERSION.bel.map(syntheticBook) };
  const bel = gzipSync(utf8(JSON.stringify(value)));
  const belSha = await digest(bel);
  const index = structuredClone(corpus.index);
  index.bel = {
    seedSha256: belSha,
    books: Object.fromEntries(BOOKS_BY_VERSION.bel.map((book) => [book, [{ numbers: [1, 3], empty: [3] }]])),
  };
  await assert.rejects(
    () => buildCorpusIndex({ bel, ru: seeds.ru }, { ...BASELINE_CORPUS, bel: belSha }),
    /Corpus fingerprint mismatch/u,
  );
  const newCorpus = await buildCorpusIndex({ bel, ru: seeds.ru }, {
    ...BASELINE_CORPUS, bel: belSha, corpusSha256: await digest(bytes(index)),
  });
  assert.deepEqual(newCorpus.index, index);

  for (const mutate of [
    (source) => source.books.push(source.books[0]),
    (source) => { source.books[0].chapters[0] = []; },
    (source) => { delete source.books[0].chapters[0][1].num; },
    (source) => { source.books[0].chapters[0][1].num = 1; },
  ]) {
    const bad = structuredClone(value);
    mutate(bad);
    const gzip = gzipSync(utf8(JSON.stringify(bad)));
    const sha = await digest(gzip);
    await assert.rejects(
      () => buildCorpusIndex({ bel: gzip, ru: seeds.ru }, { ...BASELINE_CORPUS, bel: sha }),
      /Invalid|Empty/u,
    );
  }
});

test('C01–C03 JCS asset and one-pass maps include colliding aliases', async () => {
  const result = await inspect(demo(), { requireCanonical: true });
  assert.equal(result.ok, true);
  assert.equal(result.byteLength, 510);
  assert.equal(result.sha256, 'c018169aa8e3c152d56cea2d8fc13ec885e442a5933c2322e1be2fe71ee8ae36');
  assert.deepEqual(parts(result, 'bel').map((part) => [part.bookId, part.numbers]), [['jn', [1, 2]]]);
  assert.deepEqual(parts(result, 'ru').map((part) => [part.bookId, part.numbers]), [['jo', [1, 2]]]);
  const ids = ['jon', 'jn', 'jdg', 'jud', '1jn', '2jn', '3jn'];
  const mapped = await inspect(demo(ids.map((book) => ref(book))));
  assert.equal(mapped.ok, true);
  const aliases = mapped.plans[0].days[0].readings.map((reading) => reading.ru[0].bookId);
  assert.deepEqual(aliases, ['jn', 'jo', 'jud', 'jd', '1jo', '2jo', '3jo']);
  const reversed = Object.fromEntries(BOOKS_BY_VERSION.ru.map((book, index) => [book, BOOKS_BY_VERSION.bel[index]]));
  assert.deepEqual(aliases.map((book) => reversed[book]), ids);
});

test('C04–C06 overrides split in order and groups count source readings', async () => {
  const split = { ...ref('ps', 147), byVersion: { ru: [ref('ps', 146), ref('ps', 147)] } };
  const value = catalog([plan([day('day-1', [split], { groups: [{ kind: 'wisdom', count: 1 }] })])]);
  const result = await inspect(value);
  assert.equal(result.ok, true);
  assert.equal(result.plans[0].days[0].readings.length, 1);
  assert.deepEqual(parts(result, 'ru').map((part) => part.chapter), [146, 147]);
  value.plans[0].days[0].groups[0].count = 2;
  assert(codes(await inspect(value)).includes('GROUP_COUNT'));

  const twoDays = catalog([plan([
    day('day-1', [{ ...ref('ps', 9), byVersion: { ru: [ref('ps', 9, 1, 21)] } }]),
    day('day-2', [{ ...ref('ps', 10), byVersion: { ru: [ref('ps', 9, 22, 39)] } }]),
  ])]);
  const combined = await inspect(twoDays);
  assert.equal(combined.ok, true);
  assert.deepEqual([0, 1].flatMap((i) => parts(combined, 'ru', i)[0].numbers),
    Array.from({ length: 39 }, (_, i) => i + 1));
  assert.equal(combined.plans[0].coverage.distinctVerses.ru, 39);

  const override = await inspect(demo([{ ...ref('jn'), byVersion: { ru: [ref('jon')] } }]));
  assert.equal(parts(override, 'ru')[0].bookId, 'jn');
  const absentBase = await inspect(demo([{ ...ref('jn', 999), byVersion: { bel: [ref('jn')], ru: [ref('jn')] } }]));
  assert.deepEqual(codes(absentBase), ['CHAPTER']);
  assert.equal(absentBase.issues[0].version, 'bel');
});

test('C07–C10 report real gaps, empty text, missing boundaries and inclusive verses', async () => {
  const result = await inspect(demo([ref('jn', 5, 1, 5)]));
  assert.equal(result.ok, true);
  assert.deepEqual(result.issues, [{
    code: 'NUMBER_GAP', severity: 'warning', path: '/plans/0/days/0/readings/0',
    planId: 'demo', dayId: 'day-1', readingIndex: 0, partIndex: 0, version: 'bel',
    bookId: 'jn', chapter: 5, firstVerse: 4, lastVerse: 4,
  }]);
  assert.deepEqual(parts(result, 'bel')[0].numbers, [1, 2, 3, 5]);
  assert.deepEqual(codes(await inspect(demo([ref('jn', 5, 4, 5)]))), ['MISSING_BOUNDARY']);
  const empty = await inspect(demo([{ ...ref('ps', 116), byVersion: { ru: [ref('ps', 114), ref('ps', 115)] } }]));
  assert.equal(parts(empty, 'ru').length, 2);
  assert.deepEqual(empty.issues, [{
    code: 'EMPTY_VERSE', severity: 'blocker', path: '/plans/0/days/0/readings/0/byVersion/ru/0',
    planId: 'demo', dayId: 'day-1', readingIndex: 0, version: 'ru', partIndex: 0,
    bookId: 'ps', chapter: 114, firstVerse: 9, lastVerse: 9,
  }]);
  for (const [address, code] of [
    [ref('2kgs', 36), 'CHAPTER'], [ref('not-a-book'), 'BOOK'],
    [{ ...ref('jn'), firstVerse: 1 }, 'VERSE_PAIR'], [ref('jn', 1, 7, 5), 'VERSE_ORDER'],
  ]) assert(codes(await inspect(demo([address]))).includes(code));
  const combined = await inspect(demo([
    ref('2kgs', 36), ref('unknown'), { ...ref('jn'), firstVerse: 1 }, ref('jn', 1, 7, 5),
  ]));
  assert.deepEqual(codes(combined), ['CHAPTER', 'CHAPTER', 'BOOK', 'VERSE_PAIR', 'VERSE_ORDER']);
  assert.deepEqual(combined.issues.map(({ readingIndex }) => readingIndex), [0, 0, 1, 2, 3]);
  const single = await inspect(demo([ref('rev', 12, 17, 17)]));
  assert.deepEqual(parts(single, 'ru').map((part) => [part.bookId, part.numbers]), [['re', [17]]]);
});

test('C11–C13 reject private fields, historical shapes, spoofed maps and malformed input', async () => {
  for (const [change, code] of [
    [(_c, _p, d) => { d.readings = []; }, 'READINGS'],
    [(_c, _p, _d, r) => { r.byVersion = { ru: [] }; }, 'PARTS'],
    [(_c, _p, _d, r) => { r.byVersion = { ru: [{ ...ref('jn'), byVersion: {} }] }; }, 'FIELD'],
    [(_c, p, d) => { p.days.push(d); }, 'DUPLICATE_ID'],
    [(c, p) => { c.plans.push(p); }, 'DUPLICATE_ID'],
    [(c) => { c.schemaVersion = 1; }, 'SCHEMA_VERSION'],
    [(c) => { c.bookIdsByVersion.ru.jon = 'jo'; }, 'MAP'],
    [(c) => { delete c.bookIdsByVersion.ru['3jn']; }, 'MAP'],
    [(_c, p) => { p.id = 'constructor'; }, 'ID'],
    [(_c, p) => { p.description = '<img src="test">'; }, 'TEXT'],
    [(_c, _p, d) => { d.readings = Array(33).fill(ref('jn')); }, 'LIMIT'],
    [(_c, _p, d) => { d.question = 'ы'.repeat(1024) + '!'; }, 'LIMIT'],
    [(_c, _p, d) => { d.after = null; }, 'TEXT'],
  ]) assert(codes(await inspect(edit(change))).includes(code), code);

  for (const field of ['note', 'progress', 'uid', 'reminder', 'legacy', 'editorial']) {
    const payload = bytes(edit((_c, _p, d) => { d[field] = 'synthetic'; }));
    const rejected = await prepareCatalogExport(payload, { corpus, history: [] });
    assert(codes(rejected).includes('FIELD'));
    assert.equal(rejected.bytes, undefined);
  }

  for (const [data, code] of [
    [utf8('{"x":1,"\\u0078":2}'), 'DUPLICATE_KEY'],
    [utf8('{"x":[1,,2]}'), 'JSON'],
    [utf8('{"x":0.99999999999999999}'), 'NUMBER'],
    [utf8('{"x":9e1000}'), 'NUMBER'],
    [utf8('{"x":"\\ud800"}'), 'UNICODE'],
    [utf8('\uFEFF{}'), 'UTF8'],
    [Uint8Array.of(0xff), 'UTF8'],
    [utf8(' '.repeat(LIMITS.catalogBytes + 1)), 'LIMIT'],
    [utf8('['.repeat(17) + '1' + ']'.repeat(17)), 'LIMIT'],
  ]) assert.deepEqual(codes(await inspectCatalog(data, { corpus })), [code]);
  const demoText = canonical(demo());
  const exact = utf8(demoText + ' '.repeat(LIMITS.catalogBytes - utf8(demoText).byteLength));
  assert.equal((await inspectCatalog(exact, { corpus })).ok, true);
  assert.deepEqual(codes(await inspectCatalog(exact, { corpus, requireCanonical: true })), ['JCS']);
  const hugeString = utf8('{"x":"' + 'x'.repeat(LIMITS.catalogBytes - 8) + '"}');
  assert(codes(await inspectCatalog(hugeString, { corpus })).includes('FIELD'));
});

test('canonical day and plan limits apply in addition to the per-field limits', async () => {
  const address = ref('jn', 1, 1, 2);
  const maxParts = Array(8).fill(address);
  const reading = { ...address, byVersion: { bel: maxParts, ru: maxParts } };
  const oversizedDay = day('day-1', Array(32).fill(reading), {
    before: 'a'.repeat(8192), after: 'b'.repeat(8192), prayer: 'c'.repeat(8192),
  });
  const dayResult = await inspect(catalog([plan([oversizedDay])]));
  assert.deepEqual(dayResult.issues.map(({ code, path }) => [code, path]), [['LIMIT', '/plans/0/days/0']]);

  const days = Array.from({ length: 65 }, (_, i) => day('day-' + i, [address], { before: 'a'.repeat(8192) }));
  const planResult = await inspect(catalog([plan(days)]));
  assert.deepEqual(planResult.issues.map(({ code, path }) => [code, path]), [['LIMIT', '/plans/0']]);
});

test('C14 and C16 coverage profiles, missing/extra verses and the old text-loss hold', async () => {
  const repeated = [day('day-1', [ref('lk', 1, 46, 49)]), day('day-2', [ref('lk', 1, 46, 49)])];
  const thematic = await inspect(catalog([plan(repeated)]));
  assert.equal(thematic.ok, true);
  assert.equal(thematic.plans[0].coverage.repeats.length, 2);
  const thematicReview = await evidence(plan(repeated), { profile: 'thematic' });
  const thematicResult = await inspect(catalog([plan(repeated)]), { reviews: { demo: thematicReview } });
  assert(thematicResult.issues.length > 0);
  assert(thematicResult.issues.every(({ code, severity }) => code === 'COVERAGE_REPEAT' && severity === 'warning'));
  const sequential = plan(repeated, { kind: 'sequential' });
  const schedule = repeated.map(({ id, readings }) => ({ id, readings }));
  const selected = await evidence(sequential, { profile: 'selected', schedule });
  assert.deepEqual(codes(await inspect(catalog([sequential]), { reviews: { demo: selected } })),
    ['COVERAGE_REPEAT', 'COVERAGE_REPEAT']);
  selected.approvedRepeats = thematic.plans[0].coverage.repeats;
  assert.equal((await inspect(catalog([sequential]), { reviews: { demo: selected } })).ok, true);
  selected.schedule = schedule.slice(0, 1);
  assert.deepEqual(codes(await inspect(catalog([sequential]), { reviews: { demo: selected } })), ['COVERAGE_SCHEDULE']);

  const scope = Object.fromEntries(['bel', 'ru'].map((version) => [version, {
    include: [{ bookId: 'lk', chapter: 1, firstVerse: 45, lastVerse: 48 }],
  }]));
  const full = await evidence(sequential, { profile: 'full', scope });
  assert.deepEqual(codes(await inspect(catalog([sequential]), { reviews: { demo: full } })), [
    'COVERAGE_MISSING', 'COVERAGE_OUTSIDE', 'COVERAGE_REPEAT',
    'COVERAGE_MISSING', 'COVERAGE_OUTSIDE', 'COVERAGE_REPEAT',
  ]);
  const covered = plan([day('day-1', [ref('lk', 1, 46, 49)])], { kind: 'sequential' });
  const exact = Object.fromEntries(['bel', 'ru'].map((version) => [version, {
    include: [{ bookId: 'lk', chapter: 1, firstVerse: 46, lastVerse: 49 }],
  }]));
  const coveredReview = await evidence(covered, { profile: 'full', scope: exact });
  assert.equal((await prepareCatalogExport(bytes(catalog([covered])), {
    corpus, history: [], reviews: { demo: coveredReview },
  })).ok, true);

  for (const [book, chapter] of [['ps', 119], ['dn', 3]]) {
    const affected = plan([day('day-1', [ref(book, chapter)])], { kind: 'sequential' });
    const exactScope = Object.fromEntries(['bel', 'ru'].map((version) => [version, {
      include: [{ bookId: book, chapter }],
    }]));
    const review = await evidence(affected, { profile: 'full', scope: exactScope });
    assert.deepEqual(codes(await inspect(catalog([affected]), { reviews: { demo: review } })), ['EDITORIAL_HOLD']);
  }
  const annual = plan([day('day-1', [ref('jn')])], { id: 'bible-365-malitounik' });
  const review = await evidence(annual, { profile: 'thematic' });
  const published = await prepareCatalogExport(bytes(catalog([annual])), {
    corpus, history: [], reviews: { [annual.id]: review },
  });
  assert.deepEqual(codes(published), ['EDITORIAL_HOLD']);
  assert.equal(published.bytes, undefined);
});

test('C15 seasons wrap at New Year without hiding other plans', async () => {
  const value = demo();
  value.plans.unshift(plan(value.plans[0].days, { id: 'other' }));
  value.recommendations = [{ planId: 'demo', from: '12-29', through: '01-07' }];
  const valid = await inspect(value);
  assert.equal(valid.ok, true);
  for (const date of ['12-29', '01-01', '01-07']) {
    assert.deepEqual(orderRecommendedPlans(valid.catalog, date).map(({ id }) => id), ['demo', 'other']);
  }
  for (const date of ['01-08', '02-29', '07-01']) {
    assert.deepEqual(orderRecommendedPlans(valid.catalog, date).map(({ id }) => id), ['other', 'demo']);
  }
  value.recommendations.push({ planId: 'demo', from: '02-30', through: '02-29' });
  assert.deepEqual(codes(await inspect(value)), ['DUPLICATE_ID', 'DATE', 'DATE']);
});

test('export binds reviews to bytes, requires revision history and reports stable day changes', async () => {
  const original = demo();
  const review = await evidence(original.plans[0], { profile: 'thematic', internalNote: 'Private synthetic value' });
  const history = [review];
  const publicResult = await prepareCatalogExport(utf8(JSON.stringify(original, null, 2)), {
    corpus, reviews: { demo: review }, history,
  });
  assert.equal(publicResult.ok, true);
  assert.deepEqual(publicResult.bytes, bytes(original));
  assert.deepEqual(codes(await prepareCatalogExport(bytes(original), { corpus, reviews: { demo: review } })),
    ['REVISION_HISTORY']);

  const current = structuredClone(original);
  current.plans[0].days[0].before = 'Сінтэтычны тэкст';
  current.plans[0].days.unshift(day('another', [ref('lk')]));
  const changed = await inspect(current, { history, previousCatalog: original, reviews: { demo: review } });
  assert.deepEqual(codes(changed), ['REVIEW_REQUIRED', 'REVISION_REUSE']);
  assert.deepEqual(changed.diff.plans[0].days, [
    { dayId: 'another', status: 'added', to: 0 },
    { dayId: 'day-1', status: 'retained', from: 0, to: 1, contentChanged: true },
  ]);
  current.plans[0].revision = 2;
  const newReview = await evidence(current.plans[0], { profile: 'thematic' });
  assert.equal((await prepareCatalogExport(bytes(current), {
    corpus, history, reviews: { demo: newReview },
  })).ok, true);

  const newer = { corpus, history: [...history, newReview], reviews: { demo: review } };
  assert.deepEqual(codes(await prepareCatalogExport(bytes(original), newer)), ['REVISION_REUSE']);
  assert.equal((await prepareCatalogExport(bytes(original), { ...newer, mode: 'restore' })).ok, true);
  assert.deepEqual(codes(await prepareCatalogExport(bytes(original), { ...newer, mode: 'rollback' })), ['ROLLBACK_CATALOG']);
  assert.equal((await prepareCatalogExport(bytes(original), {
    ...newer, mode: 'rollback', historicalCatalogSha256: publicResult.sha256,
  })).ok, true);
});

test('an attested numbering gap may be accepted but empty text may never be waived', async () => {
  const value = demo([ref('jn', 5, 1, 5)]);
  const synthetic = structuredClone(corpus.index);
  synthetic.bel.seedSha256 = '1'.repeat(64);
  const updated = await attestCorpusIndex(synthetic, await digest(bytes(synthetic)));
  assert.deepEqual(codes(await inspect(value, { corpus: updated })), ['NUMBER_GAP']);
  assert.equal((await inspect(value, { corpus: updated })).ok, false);
  const review = await evidence(value.plans[0], { profile: 'thematic', approvedGaps: [
    { version: 'bel', bookId: 'jn', chapter: 5, firstVerse: 4, lastVerse: 4 },
  ], corpusSha256: updated.corpusSha256 });
  const accepted = await prepareCatalogExport(bytes(value), {
    corpus: updated, history: [], reviews: { demo: review },
  });
  assert.equal(accepted.ok, true);
  assert.equal(accepted.issues[0].severity, 'warning');
  const staleReview = { ...review, corpusSha256: '1'.repeat(64) };
  assert.deepEqual(codes(await prepareCatalogExport(bytes(value), {
    corpus: updated, history: [], reviews: { demo: staleReview },
  })), ['NUMBER_GAP', 'REVIEW_REQUIRED']);

  const empty = demo([{ ...ref('ps', 116), byVersion: { ru: [ref('ps', 114), ref('ps', 115)] } }]);
  const emptyReview = await evidence(empty.plans[0], { profile: 'thematic', approvedGaps: [
    { version: 'ru', bookId: 'ps', chapter: 114, firstVerse: 9, lastVerse: 9 },
  ] });
  assert.deepEqual(codes(await prepareCatalogExport(bytes(empty), {
    corpus, history: [], reviews: { demo: emptyReview },
  })), ['EMPTY_VERSE']);
});

test('empty publication requires approval bound to the exact corpus and canonical catalog', async () => {
  const value = catalog([]);
  assert.deepEqual(codes(await inspect(value)), ['EMPTY_CATALOG']);
  const archive = await inspect(value, { allowEmpty: true });
  assert.equal(archive.byteLength, 322);
  assert.equal(archive.sha256, '3fd04715b5a402eb60b06b98e67df744e5a7125bf933d3a66e2b42ea0a2837ff');
  assert.deepEqual(codes(await prepareCatalogExport(bytes(value), {
    corpus, history: [], archiveApproval: { sha256: archive.sha256, corpusSha256: '0'.repeat(64) },
  })), ['EMPTY_CATALOG']);
  assert.equal((await prepareCatalogExport(bytes(value), {
    corpus, history: [], archiveApproval: { sha256: archive.sha256, corpusSha256: corpus.corpusSha256 },
  })).ok, true);
});

test('V3 private offline smoke', { skip: !process.env.BIBLE_V3_DRAFT }, async () => {
  const raw = readFileSync(process.env.BIBLE_V3_DRAFT);
  assert.equal(raw.byteLength, 430_195);
  assert.equal(await digest(raw), '326959fe66c2a19aad7db182a064a7866c95da852c7f0a822091b1ec906987d5');
  const result = await inspectCatalog(raw, { corpus });
  assert.equal(result.sha256, '6aeed1789b52f1c866f449f30a3ff14662fb28a005493435e7a7d5216fd671d6');
  assert.equal(result.byteLength, 159_036);
  assert.equal(result.ok, false);
  assert(codes(result).includes('EDITORIAL_HOLD'));
  assert(codes(result).includes('EMPTY_VERSE'));
  const days = result.plans.flatMap((entry) => entry.days);
  const readings = days.flatMap((entry) => entry.readings);
  assert.deepEqual([result.plans.length, days.length, readings.length], [7, 856, 2106]);
  assert.equal(readings.flatMap((reading) => reading.bel).length, 2106);
  assert.equal(readings.flatMap((reading) => reading.ru).length, 2108);
  const starter = result.plans.find(({ planId }) => planId === 'legacy-beginners-52-weeks');
  assert.equal(starter.days[223].readings[0].bel[0].bookId, '2kgs');
  assert.equal(starter.days[223].readings[0].bel[0].chapter, 6);
});
