import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { chromium } from 'playwright-core';
import { checkContent } from '../src/utils/contentPolicy/node.mjs';
import { cases } from '../tests/fixtures/html-content-policy.mjs';

const server = await createServer({
  configFile: false,
  plugins: [
    {
      name: 'local-content-policy-fixtures',
      enforce: 'pre',
      resolveId: id => id === '@/composables/useResolvedLiturgicalDay' ? '\0local-day-fixture' : undefined,
      load: id => id === '\0local-day-fixture'
        ? 'export function useResolvedLiturgicalDay() { throw new Error("Provide fixture dayData"); }' : undefined,
      configureServer(vite) {
        vite.middlewares.use('/content-policy-smoke', (_, response) => {
          response.setHeader('content-type', 'text/html; charset=utf-8');
          response.end('<!doctype html><meta charset="utf-8"><div id="app"></div><script type="module" src="/tests/ui/html-content-policy-harness.mjs"></script>');
        });
      },
    },
    vue(),
  ],
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  server: { host: '127.0.0.1', port: 0 },
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ executablePath: process.env.BENCHMARK_BROWSER_PATH, headless: true });
  const page = await browser.newPage({ viewport: { width: 390, height: 900 } });
  const errors = [];
  const blockedRequests = [];
  page.on('pageerror', error => errors.push(error.message));
  const origin = new URL(server.resolvedUrls.local[0]).origin;
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin === origin && url.pathname !== '/unexpected-resource') return route.continue();
    blockedRequests.push(url.pathname);
    return route.abort();
  });
  await page.goto(origin + '/content-policy-smoke', { waitUntil: 'commit' });
  await page.waitForFunction(() => window.contentPolicySmoke, undefined, { timeout: 60_000 }).catch(error => {
    throw new Error(errors.join('\n') || error.message);
  });
  const webResults = await page.evaluate(() => window.contentPolicySmoke.results);
  for (const [index, fixture] of cases.entries()) {
    const nodeResult = checkContent({ type: fixture.type ?? 'html', value: fixture.value, path: 'textVersions.be' }, {
      profile: fixture.profile, anchorScope: 'c21-test', stage: 'render',
    });
    const webResult = webResults[index];
    assert.equal(webResult.ok, fixture.ok, JSON.stringify({ fixture: fixture.name, diagnostics: webResult.diagnostics }));
    assert.deepEqual(webResult.diagnostics, nodeResult.diagnostics, fixture.name);
    const trees = await page.evaluate(values => values.map(value => {
      const template = document.createElement('template');
      template.innerHTML = value ?? '';
      return [...template.content.childNodes].map(function describe(node) {
        return node.nodeType === 1
          ? [node.localName, [...node.attributes].map(attr => [attr.name, attr.value]).sort(), [...node.childNodes].map(describe)]
          : node.textContent;
      });
    }), [nodeResult.checkedHtml, webResult.checkedHtml]);
    assert.deepEqual(trees[0], trees[1], fixture.name);
  }

  assert.match(await page.locator('#day').innerText(), /Рубрыка/u);
  assert.match(await page.locator('#office').innerText(), /Адказ/u);
  assert.match(await page.locator('#reading').innerText(), /Іншы варыянт/u);
  assert.equal(await page.locator('#reading .psalm-marker').count(), 2);
  assert.equal(await page.locator('#day img, #office img, #preview img, #reading img, [onclick]').count(), 0);
  for (const mode of ['left-break-indent', 'alternating-stanzas']) {
    await page.evaluate(mode => window.contentPolicySmoke.psalmody(mode), mode);
    const strophe = page.locator('#psalm [data-psalm-side="A"]').first();
    assert.equal(await strophe.getAttribute('role'), 'button');
    assert.equal(await strophe.getAttribute('tabindex'), '0');
    await strophe.focus();
    assert.equal(await strophe.evaluate(element => element === document.activeElement), true);
  }
  await page.getByRole('button', { name: 'Рэдагаваць' }).click();
  const editor = page.locator('#preview .ql-editor');
  assert.match(await editor.innerText(), /Рубрыка/u);
  assert.equal(await editor.locator('img, [onclick]').count(), 0);
  await editor.evaluate(element => {
    element.focus();
    const clipboardData = new globalThis.DataTransfer();
    clipboardData.setData('text/html', '<p><strong>Устаўка</strong><img src="/unexpected-resource"></p>');
    element.dispatchEvent(new globalThis.ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }));
  });
  await editor.getByText('Устаўка').waitFor();
  assert.equal(await editor.locator('img').count(), 0);

  const comparisons = [
    { fixture: 'psalm', selector: '#psalm .psalmody-text', theme: 'light', scale: 1.15 },
    { fixture: 'office', selector: '#office-comparison [role="tabpanel"] > div', theme: 'dark', scale: 1.35 },
    { fixture: 'prayer', selector: '#prayer-comparison', theme: 'marian', scale: 1 },
  ];
  for (const { fixture, selector, theme, scale } of comparisons) {
    await page.evaluate(({ theme, scale }) => window.contentPolicySmoke.appearance(theme, scale), { theme, scale });
    const region = page.locator(selector);
    assert.ok((await region.textContent()).trim(), fixture);
    const checked = await region.screenshot({ animations: 'disabled' });
    const currentHtml = await region.evaluate((element, fixture) => {
      const current = element.innerHTML;
      element.innerHTML = window.contentPolicySmoke.baseline(fixture);
      return current;
    }, fixture);
    const baseline = await region.screenshot({ animations: 'disabled' });
    assert.ok(checked.equals(baseline), `${fixture}: visual comparison differs`);
    await region.evaluate((element, html) => { element.innerHTML = html; }, currentHtml);
  }
  assert.deepEqual(blockedRequests, []);
  assert.deepEqual(errors, []);
  console.log(`Chromium: ${cases.length} shared fixtures, day/Office render, two psalmody modes, Quill load/paste and ${comparisons.length} pixel-identical comparisons.`);
} finally {
  await browser?.close();
  await server.close();
}
