import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkContent, POLICY_VERSION } from '../src/utils/contentPolicy/node.mjs';
import { cases } from './fixtures/html-content-policy.mjs';
import { checkContent as checkWithoutBrowser } from '../src/utils/contentPolicy/web.mjs';
import { scrollPrayerSection } from '../src/utils/prayerSectionAnchors.mjs';
import { prayerMarkdownToPlainText } from '../src/utils/prayerMarkdown.js';
import { normalizeLegacyPrayerAnchors } from '../scripts/content/publisher/corpus-prayer-anchors.mjs';

for (const fixture of cases) {
  test(fixture.name, () => {
    const input = { type: fixture.type ?? 'html', value: fixture.value, path: 'textVersions.be' };
    const context = { profile: fixture.profile, anchorScope: 'c21-test' };
    const published = checkContent(input, { ...context, stage: 'publish' });
    const rendered = checkContent(input, { ...context, stage: 'render' });
    assert.equal(published.policyVersion, POLICY_VERSION);
    assert.equal(published.ok, fixture.ok, JSON.stringify(published.diagnostics));
    assert.equal(rendered.ok, published.ok);
    if (fixture.ok) {
      assert.equal(rendered.checkedHtml, published.checkedHtml);
      if (fixture.value.includes('content-intro')) {
        assert.match(rendered.checkedHtml, /id="content-c21-test-intro"/u);
        assert.match(rendered.checkedHtml, /href="#content-c21-test-intro"/u);
      }
      if (fixture.name === 'prayer with semantic markup') {
        assert.match(rendered.checkedHtml, /prayer-rubric/u);
        assert.match(rendered.checkedHtml, /prayer-line-indent/u);
        assert.match(rendered.checkedHtml, /prayer-blessing-cross/u);
        assert.match(rendered.checkedHtml, /<hr>/u);
      }
    } else {
      assert.equal(published.checkedHtml, undefined);
      assert.ok(published.diagnostics.some(item => item.code === fixture.code && item.path === input.path));
      assert.doesNotMatch(rendered.checkedHtml ?? '', /onclick=|<svg|src=|href="http:|aria-pressed=/u);
    }
  });
}

test('real Psalm 27 and Office reading fixtures keep approved source structure', () => {
  const psalm = JSON.parse(readFileSync(new URL('./fixtures/psalm-27-vespers.json', import.meta.url), 'utf8'));
  const reading = readFileSync(new URL('./fixtures/office-readings/palm-sunday-r1.html', import.meta.url), 'utf8');
  for (const value of [...Object.values(psalm), reading]) {
    const result = checkContent({ type: 'html', value, path: 'field' }, { profile: 'liturgical', stage: 'publish' });
    assert.equal(result.ok, true, JSON.stringify(result.diagnostics));
    assert.equal((result.checkedHtml.match(/<br>/gu) ?? []).length, (value.match(/<br\s*\/?>/gu) ?? []).length);
    assert.match(result.checkedHtml, /color: #ff0000/u);
  }
});

test('context, version and invalid input fail closed', () => {
  const input = { type: 'plain', value: '<тэкст>\nдругі радок', path: 'text' };
  assert.equal(checkContent(input, { stage: 'publish', profile: 'reading' }).checkedHtml, '&lt;тэкст&gt;<br>другі радок');
  for (const context of [{ profile: 'unknown', stage: 'publish' },
    { profile: 'reading', stage: 'publish', policyVersion: 'unknown' },
    { profile: 'liturgical', stage: 'write', psalmody: true }]) {
    assert.equal(checkContent(input, context).diagnostics[0].code, 'context-invalid');
    assert.equal(checkContent(input, context).checkedHtml, undefined);
  }
  assert.equal(checkContent({ ...input, value: [] }, { stage: 'publish', profile: 'reading' }).diagnostics[0].code, 'input-invalid');
  const unavailable = checkWithoutBrowser(input, { stage: 'render', profile: 'reading' });
  assert.equal(unavailable.diagnostics[0].code, 'validator-unavailable');
  assert.equal(unavailable.checkedHtml, undefined);
});

test('only attribute-free horizontal dividers enter the Office and reading profiles', () => {
  for (const profile of ['liturgical', 'reading']) {
    const policy = { profile, stage: 'publish' };
    const inspect = value => checkContent({ type: 'html', value, path: 'fixture' }, policy);
    assert.equal(inspect('<p>А.</p><hr /><p>Б.</p>').checkedHtml, '<p>А.</p><hr><p>Б.</p>');
    for (const attribute of ['class="rubric"', 'style="color:red"', 'onclick="run()"', 'id="content-mark"']) {
      assert.equal(inspect(`<hr ${attribute}>`).ok, false);
    }
  }
  assert.equal(checkContent({ type: 'html', value: '<hr>', path: 'fixture' }, { profile: 'source', stage: 'publish' }).ok, false);
});

test('a liturgical inline space accepts exactly one space and two fixed attributes', () => {
  const { inlineSpace } = JSON.parse(readFileSync(new URL('./fixtures/corpus-compatibility.json', import.meta.url), 'utf8'));
  const inspect = (value, profile = 'liturgical') => checkContent({ type: 'html', value, path: 'fixture' },
    { profile, stage: 'publish' });
  assert.equal(inspect(inlineSpace.html).checkedHtml, inlineSpace.html);
  assert.equal(inspect(inlineSpace.html, 'reading').ok, false);
  for (const value of [
    inlineSpace.html.replace('> </span>', '>А</span>'),
    inlineSpace.html.replace('> </span>', '>  </span>'),
    inlineSpace.html.replace('style=', 'onclick="run()" style='),
    inlineSpace.html.replace('white-space:pre', 'white-space:pre;position:absolute'),
  ]) assert.equal(inspect(value).ok, false);
});

test('Office presentation preserves only the registered styles of marked paragraphs and spans', () => {
  const { officePresentation } = JSON.parse(readFileSync(new URL('./fixtures/corpus-compatibility.json', import.meta.url), 'utf8'));
  const inspect = (value, { profile = 'liturgical', stage = 'publish' } = {}) =>
    checkContent({ type: 'html', value, path: 'fixture' }, { profile, stage });
  const { paragraph: p, superscript: span } = officePresentation;
  for (const value of [p, span]) assert.equal(inspect(value).checkedHtml, value);
  assert.equal(inspect(p, { stage: 'write' }).ok, false);
  assert.equal(inspect(p, { profile: 'reading' }).ok, false);
  for (const value of [
    p.replace(' data-liturgical-presentation=""', ''),
    p.replace('18pt', '9999pt'),
    p.replace('18pt', 'calc(18pt + 1px)'),
    p.replace('18pt', '18pt;background:url(https://example.test/)'),
    p.replace('18pt', '18pt;text-indent:18pt'),
    p.replace('18pt', '18pt;position:absolute'),
    span.replace('vertical-align:super', "font-family:'Unknown'"),
    span.replace('>1<', ' onclick="run()">1<'),
  ]) assert.equal(inspect(value).ok, false);
});

test('Office retains imported antiphon and psalm blocks without allowing arbitrary classes', () => {
  const check = (value, { profile = 'liturgical', stage = 'publish' } = {}) =>
    checkContent({ type: 'html', value, path: 'fixture' }, { profile, stage });
  const value = '<div class="ora-ant"><p>Антыфон.</p></div><div class="ora-psalm"><p>Страфа.</p></div>';
  assert.equal(check(value).checkedHtml, value);
  assert.equal(check(value, { stage: 'write' }).ok, false);
  assert.equal(check(value, { profile: 'prayer' }).ok, false);
  assert.equal(check(value.replace('ora-ant', 'ora-ant modal')).ok, false);
});

test('prayer anchors preserve existing blocks and fail closed for absent or duplicate targets', () => {
  const { legacy, format, source, targets } = JSON.parse(readFileSync(new URL('./fixtures/prayer-section-anchors.json', import.meta.url), 'utf8'));
  const inspect = (value, more = {}) => checkContent({ type: 'markdown', value, path: 'text' },
    { profile: 'prayer', stage: 'publish', markdownFormat: format, ...more });
  assert.equal(normalizeLegacyPrayerAnchors(legacy), source);
  assert.equal(normalizeLegacyPrayerAnchors(source), source);
  assert.equal(normalizeLegacyPrayerAnchors(legacy + '\n\nРаніца.'), legacy + '\n\nРаніца.');
  assert.equal(prayerMarkdownToPlainText(source, format), prayerMarkdownToPlainText(legacy, format));
  const out = inspect(source, { anchorScope: 'c21-fixture' });
  assert.equal(out.ok, true);
  for (const { id, label, tag, html } of targets) {
    const scoped = id.replace('content-', 'content-c21-fixture-');
    assert.ok(out.checkedHtml.includes(`<a href="#${scoped}">${label}</a>`));
    assert.ok(out.checkedHtml.includes(`<${tag} id="${scoped}">${html}</${tag}>`));
  }
  for (const [invalid, code] of [
    [source.replace('{#content-section-1}', '{#content-section-3}'), 'anchor-missing'],
    [source.replace('{#content-section-2}', '{#content-section-1}'), 'anchor-duplicate'],
    [source + '\n\n{#content-section-3}', 'anchor-invalid'],
    [source.replace('{#content-section-1}', '<p id="content-section-1"></p>'), 'markdown-raw-html'],
  ]) {
    const rejected = inspect(invalid);
    assert.equal(rejected.ok, false);
    assert.equal(rejected.checkedHtml, undefined);
    assert.ok(rejected.diagnostics.some(d => d.code === code));
  }
});

test('a fragment click scrolls and focuses a section only inside its current prayer body', () => {
  const effects = [];
  const link = { getAttribute: () => '#content-section-1' };
  const target = { scrollIntoView: () => effects.push('scroll'), focus: () => effects.push('focus') };
  const root = { contains: node => node === link, querySelector: sel => sel === '[id="content-section-1"]' ? target : null };
  const event = { preventDefault: () => effects.push('prevent') };
  assert.equal(scrollPrayerSection(event, root, { getAttribute: () => '#content-section-1' }), false);
  assert.equal(scrollPrayerSection(event, root, link), true);
  assert.deepEqual(effects, ['prevent', 'scroll', 'focus']);
  assert.equal(target.tabIndex, -1);
});

test('only Mass renderer context preserves the generated section navigation', () => {
  const input = {
    type: 'html', path: 'text',
    value: '<p class="mass-block mass-spoken" id="mass-entrance" data-mass-section="entrance" tabindex="-1">Уступ</p>',
  };
  const rendered = checkContent(input, { profile: 'prayer', stage: 'render', mass: true });
  assert.equal(rendered.ok, true);
  assert.equal(rendered.checkedHtml, input.value);
  assert.equal(checkContent(input, { profile: 'prayer', stage: 'publish' }).ok, false);
});
