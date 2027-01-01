/** Real Vue/Quill/editor/preview/public reader, local persistence double only.
 * No production writes. Run: node scripts/smoke-day-editor-persistence.mjs
 * BENCHMARK_BROWSER_PATH can override /usr/bin/chromium.
 */
import assert from 'node:assert/strict';
import { fixture, properPath, legacyPath } from '../tests/helpers/day-editor-fixture.mjs';
import { openEditorialHarness } from '../tests/helpers/editorial-harness.mjs';

const harness = await openEditorialHarness(structuredClone(fixture.documents));
const { documents, state, base } = harness;
const adminPath = `/admin/day-editor/${fixture.dayId}?date=${fixture.date}`;
const publicPath = `/day/${fixture.date}/ora/${fixture.dayId}/vesper`;
const pass = (text) => console.log('PASS', text);
let page;

const navigate = (path) => page.evaluate((to) => window.testRouter.push(to), path);
const notified = (color) => page.locator(`[data-test="notification"][data-color="${color}"]`).waitFor({ state: 'attached' });
const part = (field) => page.locator(`[data-field="${field}"]`);
const vesperShows = (text) => page.waitForFunction((value) => document.querySelector('.intercessions')?.textContent.includes(value), text);
async function openVespers() {
  await page.locator('[data-hour="vesper"]').click();
  await part('vesperInter').getByText('Шаблон: Апосталы').waitFor();
}
/** Quill does not register a programmatic edit of the DOM, so the edit goes through its own API. */
const edit = (field, before, after) => part(field).locator('.ql-editor').evaluate((element, [from, to]) => {
  const quill = element.parentElement.__quill;
  const at = quill.getText().indexOf(from);
  if (at < 0) throw new Error('Quill did not load the text');
  quill.deleteText(at, from.length, 'user');
  quill.insertText(at, to, 'user');
}, [before, after]);

try {
  page = await harness.page();
  await page.goto(`${base}${publicPath}`);
  await vesperShows('хторупліва');
  pass('production-shaped fixture reproduces public typo before edits');

  await navigate(adminPath);
  await openVespers();
  await part('vesperInter').locator('.office-part__summary').click();
  assert.match(await part('vesperInter').locator('.office-part__text').innerText(), /хторупліва/);
  await part('vesperInter').locator('[data-test="make-own"]').click();
  await edit('vesperInter', 'хторупліва', 'хто рупліва');
  await page.locator('[data-test="office-preview"]').getByText('хто рупліва').waitFor();
  assert.equal(harness.commits.length, 0, 'editing and preview write nothing');
  pass('inherited text becomes an own draft, and the reader preview shows it before saving');

  await page.locator('[data-test="save-day"]').click();
  await notified('success');
  const [change] = harness.pending();
  assert.equal(harness.pending().length, 1);
  assert.equal(`${change.collection}/${change.documentId}`, properPath);
  assert.deepEqual(Object.keys(change.set), ['vesperInter']);
  assert.match(change.set.vesperInter, /хто рупліва/);
  assert.deepEqual(documents, { ...documents, ...fixture.documents }, 'published documents are untouched');
  pass('saving prepares exactly one field of the Proper and leaves every published document unchanged');

  await navigate(publicPath);
  await vesperShows('хторупліва');
  harness.publish();
  await page.goto('about:blank');
  await page.context().clearCookies();
  const reader = await harness.page();
  await reader.goto(`${base}${publicPath}`);
  await reader.waitForFunction(() => document.querySelector('.intercessions')?.textContent.includes('хто рупліва'));
  await reader.context().close();
  assert.deepEqual(documents[legacyPath], fixture.documents[legacyPath]);
  assert.deepEqual(documents['liturgicalTemplates/apostles'], fixture.documents['liturgicalTemplates/apostles']);
  pass('readers see the text only after publication; the shared template keeps its own');

  await page.goto(`${base}${adminPath}`);
  await page.locator('[data-hour="vesper"]').click();
  await part('vesperInter').getByText('Уласны тэкст').waitFor();
  await part('vesperInter').locator('.office-part__summary').click();
  await edit('vesperInter', 'хто рупліва', 'другая праўка');
  state.failCommit = true;
  await page.locator('[data-test="save-day"]').click();
  await notified('error');
  assert.equal(harness.pending().length, 0);
  assert.match(await part('vesperInter').locator('.ql-editor').innerText(), /другая праўка/);
  pass('a failed save reports the error and keeps the text in the editor');
  state.failCommit = false;

  documents[`editorialChanges/liturgicalProperTexts~${fixture.dayId}`] = { ...change, version: 7, releaseId: null };
  await page.locator('[data-test="save-day"]').click();
  await page.waitForFunction(() => document.querySelector('[data-test="notification"]')?.textContent.includes('у іншым акне'));
  assert.equal(harness.pending()[0].version, 7);
  delete documents[`editorialChanges/liturgicalProperTexts~${fixture.dayId}`];
  pass('a change prepared in another window is not overwritten');

  await part('vesperInter').locator('[data-test="part-remove"]').click();
  await part('vesperInter').getByText('Шаблон: Апосталы').waitFor();
  await page.locator('[data-test="save-day"]').click();
  await notified('success');
  assert.deepEqual(harness.pending()[0].remove, ['vesperInter']);
  harness.publish();
  assert.deepEqual(documents[properPath], fixture.documents[properPath]);
  pass('removing the own text restores the inherited one and the original document');

  assert.deepEqual(harness.errors, []);
} catch (error) {
  console.log('FAIL DOM', (await page?.locator('body').innerText().catch(() => 'unavailable'))?.slice(-4000));
  throw error;
} finally {
  await harness.close();
}
