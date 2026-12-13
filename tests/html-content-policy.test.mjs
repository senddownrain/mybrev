import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { checkContent, POLICY_VERSION } from '../src/utils/contentPolicy/node.mjs';
import { cases } from './fixtures/html-content-policy.mjs';
import { checkContent as checkWithoutBrowser } from '../src/utils/contentPolicy/web.mjs';
import { checkDocumentContent } from '../src/utils/contentPolicy/documents.mjs';

test('final C2 shares the Publisher policy while keeping editorial writes strict', () => {
  const record = { laudesAnt1: '<p data-liturgical-presentation="" style="text-indent:18pt">Антыфон.</p>' };
  assert.equal(POLICY_VERSION, 'c2.1-4');
  assert.equal(checkDocumentContent('days', record, { stage: 'publish' }).ok, true);
  assert.equal(checkDocumentContent('days', record, { stage: 'write' }).ok, false);
  assert.equal(checkDocumentContent('days', { laudesAnt1: '<p>Антыфон.</p>' }, {
    stage: 'write', policyVersion: 'c2.1-1',
  }).ok, false);
  const proper = { _schema: 2, _contentStatus: { hours: 'common-only' } };
  assert.equal(checkDocumentContent('liturgicalProperTexts', proper, {
    stage: 'publish', verifiedProperInheritance: true,
  }).ok, true);
  assert.equal(checkDocumentContent('liturgicalProperTexts', proper, {
    stage: 'write', verifiedProperInheritance: true,
  }).ok, false);
});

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
