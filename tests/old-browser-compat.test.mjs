// Text handling that used regular-expression lookbehind or String#isWellFormed
// (Safari 16.4+). These cases pin the behaviour of the replacements.
import test from 'node:test';
import assert from 'node:assert/strict';
import { suggestCategoryIconKey } from '../src/constants/prayerCategoryIcons.js';
import { normalizeSearchText } from '../src/utils/compendiumSearch.js';
import { formatResponsorialPsalmHtml } from '../src/utils/responsorialPsalmHtml.js';
import { formatOfficeReadingPresentation } from '../src/utils/officeReadingPresentation.js';
import { removeTrailingParserStub } from '../src/utils/parsedReadingsIdentity.js';
import { prayerTextRoleRanges } from '../src/utils/prayerMarkdown.js';
import { canonical } from '../src/utils/contentRelease/jcs.mjs';
import { isId } from '../src/utils/contentRelease/format.mjs';

test('category keywords match only at the start of a Cyrillic word', () => {
  assert.equal(suggestCategoryIconKey({ name: 'Мір' }), 'peace');
  assert.equal(suggestCategoryIconKey({ name: 'Малітвы за мір' }), 'peace');
  assert.notEqual(suggestCategoryIconKey({ id: 'x', name: 'Кашмір' }), 'peace');
  assert.equal(suggestCategoryIconKey({ name: 'Крыж' }), 'cross');
});

test('Latin lookalikes are folded only next to Cyrillic letters', () => {
  assert.equal(normalizeSearchText('cвет'), 'свет'); // Latin c before Cyrillic
  assert.equal(normalizeSearchText('бoг'), 'бог'); // between
  assert.equal(normalizeSearchText('отeц'), 'отец');
  assert.equal(normalizeSearchText('pax vobiscum'), 'pax vobиscum');
});

test('psalm verses still break before the number, after text or punctuation', () => {
  const mark = '<span class="psalm-marker">*</span><br>';
  assert.equal(formatResponsorialPsalmHtml('радасць. 2. Бо добры'), 'радасць.<br>2. Бо добры');
  assert.equal(formatResponsorialPsalmHtml('радасць.2. Бо'), 'радасць.<br>2. Бо');
  assert.equal(formatResponsorialPsalmHtml('радасць&nbsp;&nbsp; 3. Бо'), 'радасць<br>3. Бо');
  assert.equal(formatResponsorialPsalmHtml('&nbsp; 3. Бо'), '&nbsp;<br>3. Бо');
  assert.equal(formatResponsorialPsalmHtml('<p>2. Бо *</p>'), `<p>2. Бо ${mark}</p>`);
});

test('responsory replies written on one line are still split by speaker', () => {
  const html = formatOfficeReadingPresentation('<p>К. Госпадзе, пачуй. Н. І заклік мой. К. Амэн.</p>');
  assert.equal(html.match(/data-office-response/g)?.length, 3);
  assert.match(html, /data-office-speaker[^>]*>К\.<\/span> Госпадзе, пачуй\./);
  assert.match(html, /data-office-speaker[^>]*>Н\.<\/span> І заклік мой\./);
  // Not a speaker label: no separator before the letter.
  assert.doesNotMatch(formatOfficeReadingPresentation('<p>К. Слова пра ДНК.</p>'), /<\/p>\s*<p/);
});

test('a trailing parser stub keeps the punctuation before it', () => {
  assert.equal(removeTrailingParserStub('Гэта слова Пана. а'), 'Гэта слова Пана.');
  assert.equal(removeTrailingParserStub('Гэта слова Пана.\n\n a'), 'Гэта слова Пана.');
  assert.equal(removeTrailingParserStub('радок\nа'), 'радок\nа');
  assert.equal(removeTrailingParserStub('радок\n\n а'), 'радок');
  assert.equal(removeTrailingParserStub('ты а'), 'ты а');
});

test('the N. name slot is marked at the same position and not inside words', () => {
  const slots = (text) => prayerTextRoleRanges(text)
    .filter(({ role }) => role === 'prayer-name-slot').map(({ from, to }) => text.slice(from, to));
  assert.deepEqual(slots('Памяні слугу Твайго N. у небе.'), ['N.']);
  assert.deepEqual(slots('слугу Твайго AN. і слугу Твайго 1N. і слугу Твайго .N.'), []);
  assert.deepEqual(slots('N. (імя) маліся за нас.'), ['N.']);
});

test('lone surrogates are rejected and paired ones accepted', () => {
  for (const bad of ['\uD800', 'a\uDFFF', '\uDC00\uD800']) {
    assert.equal(isId(bad), false);
    assert.throws(() => canonical(bad), /Lone surrogate/);
  }
  assert.equal(isId('day-\u{1F54A}'), true);
  assert.equal(canonical('\u{1F54A}'), '"\u{1F54A}"');
});

test('release validation does not depend on String.prototype.isWellFormed', () => {
  const native = String.prototype.isWellFormed;
  delete String.prototype.isWellFormed;
  try {
    assert.equal(canonical({ a: 'б' }), '{"a":"б"}');
    assert.equal(isId('a'), true);
  } finally {
    if (native) Object.defineProperty(String.prototype, 'isWellFormed', { value: native, writable: true, configurable: true });
  }
});
