import assert from 'node:assert/strict';
import test from 'node:test';
import {
  autoFixPrayerMarkdown,
  htmlToPrayerMarkdown,
  promotePrayerRubrics,
  prayerMarkdownToPlainText,
  renderPrayerMarkdown,
  validatePrayerMarkdown,
  prayerTextRoleRanges,
  PRAYER_TEXT_FORMAT,
} from '../src/utils/prayerMarkdown.js';
import { buildPrayerAutofixPlan } from '../scripts/autofix-prayer-markdown.mjs';

test('autofix repairs common Markdown and Word artifacts', () => {
  const result = autoFixPrayerMarkdown('#Загаловак\u00a0  \n\n• Першы пункт\n2)Другі пункт\n\n::: rubric\nУсе ўстаюць.');
  assert.equal(
    result.markdown,
    '# Загаловак\n\n- Першы пункт\n2. Другі пункт\n\n:::rubric\nУсе ўстаюць.\n:::',
  );
  assert.equal(result.changed, true);
  assert.deepEqual(validatePrayerMarkdown(result.markdown), []);
});

test('autofix removes orphan rubric closers and closes nested rubric blocks', () => {
  const result = autoFixPrayerMarkdown('::: \nТэкст\n\n:::rubric\nПершая\n:::rubric\nДругая\n:::');
  assert.equal(result.markdown, 'Тэкст\n\n:::rubric\nПершая\n:::\n:::rubric\nДругая\n:::');
  assert.deepEqual(validatePrayerMarkdown(result.markdown), []);
});

test('autofix attaches standalone strong markers to the enclosed text', () => {
  const result = autoFixPrayerMarkdown('Пачатак\n\n**\nВажная фраза\nна дзвюх радках\n**\n\nКанец');
  assert.equal(
    result.markdown,
    'Пачатак\n\n**Важная фраза\nна дзвюх радках**\n\nКанец',
  );
  assert.match(renderPrayerMarkdown(result.markdown), /<strong>Важная фраза<br>\nна дзвюх радках<\/strong>/);
});

test('autofix formats separate paragraphs between standalone strong markers', () => {
  const result = autoFixPrayerMarkdown('**\nПершы абзац\n\nДругі абзац\n**');
  assert.equal(result.markdown, '**Першы абзац**\n\n**Другі абзац**');
});

test('prayer autofix migration updates text fields without exposing untouched documents', () => {
  const plan = buildPrayerAutofixPlan([
    { id: 'changed', text: '**\nВажна\n**', textFormat: 'mybrev-markdown', textFormatVersion: 1 },
    { id: 'unchanged', text: 'Звычайны тэкст', textFormat: 'mybrev-markdown', textFormatVersion: 1 },
  ], { safeOnly: false });
  assert.equal(plan.length, 1);
  assert.equal(plan[0].id, 'changed');
  assert.deepEqual(plan[0].updates, [
    { field: 'text', before: '**\nВажна\n**', after: '**Важна**' },
  ]);
});

test('prayer autofix migration repairs legacy localized text and sets its Markdown format', () => {
  const plan = buildPrayerAutofixPlan([
    { id: 'legacy', textVersions: { be: '#Загаловак' } },
  ], { safeOnly: false });
  assert.deepEqual(plan[0].updates, [
    { field: 'textVersions', before: { be: '#Загаловак' }, after: { be: '# Загаловак' } },
    { field: 'textFormat', before: undefined, after: 'mybrev-markdown' },
    { field: 'textFormatVersion', before: undefined, after: 1 },
  ]);
});

test('promotes clear liturgical directions to rubric blocks', () => {
  const result = promotePrayerRubrics('Пасля кароткага маўчання цэлебрант кажа:\n\nБожа, пачуй нас.\n\nСвятар робіць знак крыжа.');
  assert.equal(
    result.markdown,
    ':::rubric\nПасля кароткага маўчання цэлебрант кажа:\n:::\n\nБожа, пачуй нас.\n\n:::rubric\nСвятар робіць знак крыжа.\n:::',
  );
  assert.equal(result.rubricsAdded, 2);
});

test('does not promote speaker labels, spoken lines, quotations, or litany responses', () => {
  const source = 'Святар:\n\nЦ.: Молімся: Божа, пачуй нас.\n\n_«Пан кажа: любіце адзін аднаго»_\n\n– _змілуйся над намі._';
  assert.deepEqual(promotePrayerRubrics(source), { markdown: source, changed: false, rubricsAdded: 0 });
});

test('prayer autofix migration can include action-direction rubric promotion', () => {
  const plan = buildPrayerAutofixPlan([
    { id: 'rubrics', text: 'Святар кажа:\n\nПамолімся.', textFormat: 'mybrev-markdown', textFormatVersion: 1 },
  ], { rubrics: true, safeOnly: false });
  assert.deepEqual(plan[0].updates, [
    { field: 'text', before: 'Святар кажа:\n\nПамолімся.', after: ':::rubric\nСвятар кажа:\n:::\n\nПамолімся.' },
  ]);
});

test('renders CommonMark and the MyBrev rubric block', () => {
  const html = renderPrayerMarkdown('**Памолімся.**\n\n:::rubric\nУсе ўстаюць.\n:::');
  assert.match(html, /<strong><span class="prayer-invitation">Памолімся\.<\/span><\/strong>/);
  assert.match(html, /<aside class="prayer-rubric">/);
  assert.match(html, /<p>Усе ўстаюць\.<\/p>/);
});

test('preserves intentional single line breaks in litanies', () => {
  const html = renderPrayerMarkdown('Кірые, элейсон,\n_Хрыстэ, элейсон._');
  assert.match(html, /Кірые, элейсон,<br>\n<em>Хрыстэ, элейсон\.<\/em>/);
});

test('preserves authored litany insets without changing Markdown structure', () => {
  const source = 'Кірые, элейсон,\n     _Хрыстэ, элейсон._\n\n'
    + 'Ойча з неба, Божа,\n\u00a0\u00a0_— змілуйся над намі._';
  const html = renderPrayerMarkdown(source, 'mybrev-markdown');
  assert.match(html, /<br>\n<span class="prayer-line-indent">(?:&nbsp;){5}<\/span><em>Хрыстэ/u);
  assert.match(html, /<br>\n<span class="prayer-line-indent">(?:&nbsp;){2}<\/span><em>— змілуйся/u);
  assert.equal((html.match(/<p>/gu) || []).length, 2);
  assert.match(renderPrayerMarkdown('    прыклад кода'), /<pre><code>/u);
  assert.doesNotMatch(renderPrayerMarkdown('- Радок\n  працяг'), /prayer-line-indent/u);
});

test('does not execute raw HTML from prayer source', () => {
  const html = renderPrayerMarkdown('<script>alert(1)</script>');
  assert.doesNotMatch(html, /<script>/);
  assert.equal(html, '');
});

test('converts legacy rich HTML while preserving ordinary emphasis', () => {
  const markdown = htmlToPrayerMarkdown('<h2>Раздзел</h2><p><em>Усе ўстаюць.</em></p><p><strong>Памолімся.</strong></p>');
  assert.equal(markdown, '## Раздзел\n\n_Усе ўстаюць._\n\n**Памолімся.**');
});

test('keeps emphasized list items inside the CommonMark list', () => {
  const markdown = htmlToPrayerMarkdown('<ol><li><p><em>Ойча наш…</em></p></li></ol>');
  assert.equal(markdown, '1.  _Ойча наш…_');
  assert.deepEqual(validatePrayerMarkdown(markdown), []);
});

test('can promote inline legacy emphasis to rubric blocks for Mass orders', () => {
  const markdown = htmlToPrayerMarkdown(
    '<p>Пан з вамі.<em>Народ адказвае:</em>І з духам тваім.</p>',
    { emphasisAsRubric: true },
  );
  assert.equal(markdown, 'Пан з вамі.\n\n:::rubric\nНарод адказвае:\n:::\n\nІ з духам тваім.');
  assert.deepEqual(validatePrayerMarkdown(markdown), []);
});

test('validates paired rubric markers', () => {
  assert.deepEqual(validatePrayerMarkdown(':::rubric\nУсе ўстаюць.\n:::'), []);
  assert.equal(validatePrayerMarkdown(':::rubric\nУсе ўстаюць.').length, 1);
});

test('drops empty legacy headings', () => {
  assert.doesNotMatch(htmlToPrayerMarkdown('<h3><br></h3><p>Тэкст</p>'), /^###\s*$/m);
});

test('creates clean text for search and copying', () => {
  assert.equal(
    prayerMarkdownToPlainText('## Раздзел\n\n:::rubric\nУсе ўстаюць.\n:::\n\n**Памолімся.**'),
    'Раздзел\n\nУсе ўстаюць.\n\nПамолімся.',
  );
});

test('prayer invitations and section headings share the reader and editor interpretation', () => {
  const source = [
    '**Малітва**', '', 'Гэты велічны Сакрамэнт', '   Ушануйма шчыра ўсе.',
    '', 'С. _Молiмся_: _Божа, пачуй нас._', '_**Усе**: Каб сталіся мы годнымі абяцанняў Хрыстовых._', '**Ц**. _Рэпліка._',
    'Усе', 'Няхай будзе.', '', 'Молімся за ўсіх.', '', '> Молімся:', '',
    'N. _(імя)_', '', 'Молімся', '', 'Памолімся.', '',
  ].join('\n');
  const html = renderPrayerMarkdown(source, PRAYER_TEXT_FORMAT, { verse: true });
  assert.match(html, /<h2><strong>Малітва<\/strong><\/h2>/);
  assert.match(html, /prayer-strophe">Гэты велічны Сакрамэнт<br>/);
  assert.match(html, /prayer-line-indent">(?:&nbsp;){3}<\/span>Ушануйма/);
  assert.match(html, /<em><span class="prayer-invitation">Молiмся<\/span><\/em><span class="prayer-invitation">:<\/span> <em>Божа/);
  assert.match(html, /data-role="all">Усе:<\/span> <em>Каб сталіся/);
  assert.match(html, /data-role="celebrant">Ц\.<\/span> <em>/);
  assert.match(html, /data-role="all">Усе<\/span><br>/);
  assert.match(html, /<p>Молімся за ўсіх\.<\/p>/);
  assert.match(html, /<p>Молімся:<\/p>/);
  assert.match(html, /class="prayer-name-slot">N\.<\/span> <em>\(імя\)<\/em>/);
  assert.deepEqual(prayerTextRoleRanges(source).map(({ from, to }) => source.slice(from, to)),
    ['Малітва', 'Молiмся', ':', 'N.', 'Молімся', 'Памолімся', '.']);
});

test('name slots preserve punctuation and avoid initials, links and code', () => {
  const source = 'Цэлебрант: Просім за слугу Твайго N. _(імя)_.\nЗмілуйся над сваім слугою N., які маліўся.\n'
    + 'Н. Амэн.\nN. Скарына. [N. (імя)](/prayer/id) `N. (імя)`';
  const html = renderPrayerMarkdown(source, PRAYER_TEXT_FORMAT);
  assert.equal((html.match(/class="prayer-name-slot">N\.<\/span>/g) || []).length, 2);
  assert.match(html, /data-role="people">Н\.<\/span>/);
  assert.match(html, /<a href="\/prayer\/id">N\. \(імя\)<\/a>/);
});

test('joined Way of the Cross turns and bold station headings keep semantic boundaries', () => {
  const html = renderPrayerMarkdown('*С. Кланяемся Табе, Пане Езу Хрыстэ!**Усе: Бо праз Крыж і Муку сваю свет адкупіў Ты!*'
    + '\n\n**Стацыя I. Езус асуджаны на смерць**', PRAYER_TEXT_FORMAT);
  assert.match(html, /class="prayer-speaker" data-role="priest">С\.<\/span> <em>Кланяемся[^<]*<\/em><br>/);
  assert.match(html, /class="prayer-speaker" data-role="all">Усе:<\/span> <em>Бо праз Крыж/);
  assert.match(html, /<h2><strong>Стацыя I\. Езус асуджаны на смерць/);
});

test('blessing crosses preserve their glyph and are shared by editor and preview', () => {
  const source = 'Ойча, спашлі сваё благаслаўленне, *✠* каб ён вызнаваў веру.\n\n'
    + 'Благаславі ✠ гэтыя аплаткі.\n\nУ імя Айца і Сына, ✠ і Духа Святога.\n\n'
    + 'Просім за слугу Твайго N. (імя). Благаславі ✠ яго.\n\n'
    + 'Бог Айцец, і Сын, ✠ і Дух Святы.\n\nПрымаюць гэты шкаплер ✠ у гонар Найсвяцейшай Марыі.\n\n'
    + 'З дапамогаю гэтага малітоўніка ✠ будзе ўзносіць малітвы.\n\n'
    + '✠ Чытанне святога Евангелля. Сімвалы ✠ ✝ † +. `Благаславі ✠ гэтыя` і [благаславі ✠](/prayers).';
  const html = renderPrayerMarkdown(source, PRAYER_TEXT_FORMAT);
  assert.equal((html.match(/<span class="prayer-blessing-cross">✠<\/span>/gu) || []).length, 7);
  assert.match(html, /<em><span class="prayer-blessing-cross">✠<\/span><\/em>/u);
  assert.doesNotMatch(html, /<br\b/iu);
  assert.match(html, /Сімвалы ✠ ✝ † \+/u);
  assert.match(html, /<code>Благаславі ✠ гэтыя<\/code>/u);
  const ranges = prayerTextRoleRanges(source).filter(({role}) => role === 'prayer-blessing-cross');
  assert.equal(ranges.length, 7);
  assert.deepEqual(ranges.map(({from,to}) => source.slice(from,to)), Array(7).fill('✠'));
  assert.match(html, /<span class="prayer-name-slot">N\.<\/span>/u);
});
