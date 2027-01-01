/** One solemnity through the real editor, preview and public reader: I and II Vespers, an own
 * antiphon with a common psalm, other hours, another diocese, reopening. In-memory data only.
 * Run: npm run smoke:office-hours. SHOTS_DIR saves the pictures of docs/editorial/ACCEPTANCE.md.
 */
import assert from 'node:assert/strict';
import { openEditorialHarness } from '../tests/helpers/editorial-harness.mjs';

const EVE = '2027-11-15';
const DATE = '2027-11-16';
const ID = '16-11-our-lady-mother-mercy-grodno';
const LOCAL = '16-11-our-lady-mother-mercy-minsk-mohilev-pinsk--minsk-mohilev';
const COMMON = 'liturgicalTemplates/blessed-virgin-mary';
const p = (text) => `<p>${text}</p>`;
const psalmody = (hour, name) => Object.fromEntries([1, 2, 3].flatMap((n) => [
  [`${hour}Ant${n}`, p(`Агульная антыфона ${name} ${n}`)], [`${hour}Ps${n}`, p(`Агульны псальм ${name} ${n}`)]]));
const common = {
  _schema: 2, title: 'Найсвяцейшая Панна Марыя',
  ...psalmody('vesper1', 'першых'), ...psalmody('vesper', 'другіх'), ...psalmody('laudes', 'раніцы'),
  vesper1AntMag: p('Агульная песня першых'), vesperAntMag: p('Агульная песня другіх'),
  sext2Ant1: p('Агульная антыфона апоўдні'),
};
// A solemnity takes the psalms of Lauds from Sunday of week I and of Daytime Prayer from the complementary psalmody.
const PSALM = { vesper1Ant1: 'Агульны псальм першых 1', vesperAnt1: 'Агульны псальм другіх 1', laudesAnt1: 'Нядзельны псальм раніцы', sext2Ant1: 'Дадатковы псальм апоўдні' };
const proper = (celebration, place, rank) => ({ _schema: 2, _celebrationId: celebration, _date: '16.11', _place: place, _rank: rank,
  _feastName: 'Найсв. Панны Марыі, Маці Міласэрнасці', _templates: ['blessed-virgin-mary'], _defaultTemplate: 'blessed-virgin-mary' });
const weekday = (day) => ({ _periodType: 'ordinary', _periodWeekNumber: 33, _dayOfWeek: day, ...psalmody('vesper', `будняга дня ${day}`), ...psalmody('laudes', `будняга дня ${day}`) });
const start = {
  [`liturgicalProperTexts/${ID}`]: proper('our-lady-mother-mercy-grodno', 'grodno', 'solemnitas'),
  [`liturgicalProperTexts/${LOCAL}`]: proper('our-lady-mother-mercy-minsk-mohilev-pinsk', 'minsk-mohilev', 'memoria'),
  [COMMON]: common,
  'liturgicalTemplates/sunday-week-1': { _schema: 2, title: 'Нядзеля I тыдня', laudesPs1: p(PSALM.laudesAnt1) },
  'liturgicalTemplates/complementary-psalmody': { _schema: 2, title: 'Дадатковая псальмодыя', sext2Ps1: p(PSALM.sext2Ant1) },
  'days/ordinary-w33-d2': weekday(2), 'days/ordinary-w33-d3': weekday(3),
};
const OWN = { vesper1Ant1: 'Уласная антыфона першых', vesperAnt1: 'Уласная антыфона другіх', laudesAnt1: 'Уласная антыфона раніцы', sext2Ant1: 'Уласная антыфона апоўдні' };
const hourOf = (field) => field.replace(/Ant1$/u, '');

const harness = await openEditorialHarness(structuredClone(start));
const { documents, base } = harness;
const pass = (text) => console.log('PASS', text);
const shots = process.env.SHOTS_DIR;
let page;
const part = (field) => page.locator(`[data-field="${field}"]`);
const preview = () => page.locator('[data-test="office-preview"]');
const shot = (name) => shots && page.screenshot({ path: `${shots}/${name}.png` });
const notified = () => page.locator('[data-test="notification"][data-color="success"]').waitFor({ state: 'attached' });
const write = (field, text) => part(field).locator('.ql-editor').evaluate((element, value) => {
  const quill = element.parentElement.__quill;
  quill.setText(value, 'user');
}, text);
const editor = `/admin/day-editor/${ID}?source=liturgicalProperTexts&date=${DATE}&diocese=grodno`;

/** A fresh reader with its own diocese: what a person sees after publication. */
async function read(date, dayId, hour, diocese, expected) {
  const reader = await harness.page();
  await reader.addInitScript((value) => localStorage.setItem('ordoDiocese', value), diocese);
  await reader.goto(`${base}/day/${date}/ora/${dayId}/${hour}`);
  await reader.getByText(expected).first().waitFor();
  const text = await reader.locator('body').innerText();
  await reader.context().close();
  return text;
}

try {
  page = await harness.page();
  await page.goto(`${base}/admin/office`);
  await page.locator('[data-test="office-date"] input').fill(DATE);
  await page.locator('.office-home__controls .v-select').first().click();
  await page.getByRole('option', { name: /Гродз/u }).click();
  await page.locator(`[data-test="edit-${ID}"]`).click();
  await page.locator('[data-hour="vesper1"]').waitFor();
  pass('the solemnity of a diocese is found by date and offers I and II Vespers');

  for (const [field, text] of Object.entries(OWN)) {
    await page.locator(`[data-hour="${hourOf(field)}"]`).click();
    await part(field).getByText('Шаблон:').waitFor();
    await part(field).locator('.office-part__summary').click();
    await part(field).locator('[data-test="make-own"]').click();
    await write(field, text);
    await preview().getByText(text).first().waitFor();
    await part(field.replace('Ant1', 'Ps1')).getByText('Шаблон:').waitFor();
    assert.match(await preview().innerText(), new RegExp(PSALM[field], 'u'), 'the common psalm stays');
    if (field === 'vesper1Ant1') await shot('hours-vespers-1');
    if (field === 'vesperAnt1') assert.doesNotMatch(await preview().innerText(), /першых/u);
  }
  pass('each hour takes its own antiphon and keeps the common psalm; I and II Vespers do not mix');

  await page.locator('[data-test="save-day"]').click();
  await notified();
  assert.equal(harness.pending().length, 1);
  assert.deepEqual(Object.keys(harness.pending()[0].set).sort(), Object.keys(OWN).sort());
  harness.publish();
  assert.deepEqual(documents[COMMON], common);
  assert.deepEqual(documents[`liturgicalProperTexts/${LOCAL}`], start[`liturgicalProperTexts/${LOCAL}`]);
  pass('one change holds exactly the four edited fields; the Common and the other diocese are untouched');

  const [first, second, morning, other] = await Promise.all([
    read(EVE, 'ordinary-w33-d2', 'vesper', 'grodno', OWN.vesper1Ant1),
    read(DATE, ID, 'vesper', 'grodno', OWN.vesperAnt1),
    read(DATE, ID, 'laudes', 'grodno', OWN.laudesAnt1),
    read(DATE, LOCAL, 'vesper', 'minsk-mohilev', 'Марыі'),
  ]);
  assert.match(first, /Агульны псальм першых 1/u);
  assert.doesNotMatch(first, /другіх/u);
  assert.match(second, /Агульны псальм другіх 1/u);
  assert.doesNotMatch(second, /першых/u);
  assert.match(morning, new RegExp(PSALM.laudesAnt1, 'u'));
  assert.doesNotMatch(other, /Уласная/u);
  pass('readers: I Vespers on the eve, II Vespers and Lauds on the day, nothing in the other diocese');

  await page.goto(`${base}${editor}`);
  await page.locator('[data-hour="vesper1"]').click();
  await part('vesper1Ant1').getByText('Уласны тэкст').waitFor();
  await part('vesper1Ant1').locator('.office-part__summary').click();
  assert.match(await part('vesper1Ant1').locator('.ql-editor').innerText(), /Уласная антыфона першых/u);
  await part('vesper1Ant1').locator('[data-test="part-remove"]').click();
  await part('vesper1Ant1').getByText('Шаблон:').waitFor();
  await page.locator('[data-test="save-day"]').click();
  await notified();
  assert.deepEqual(harness.pending()[0].remove, ['vesper1Ant1']);
  harness.publish();
  assert.match(await read(EVE, 'ordinary-w33-d2', 'vesper', 'grodno', 'Агульная антыфона першых 1'), /Агульны псальм першых 1/u);
  assert.equal(documents[`liturgicalProperTexts/${ID}`].vesperAnt1, p(OWN.vesperAnt1));
  pass('reopening shows the saved text; removing it returns the common one and leaves II Vespers alone');

  for (const theme of ['light', 'dark']) {
    page = await harness.page({ width: 390, height: 844 });
    await page.goto(`${base}${editor}&theme=${theme}`);
    await page.locator('[data-hour="vesper"]').click();
    await part('vesperAnt1').locator('.office-part__summary').click();
    await part('vesperAnt1').locator('.ql-editor').waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scroll');
    // Quill's own toolbar colours are made for a light page.
    const icon = await part('vesperAnt1').locator('.ql-bold .ql-stroke').first().evaluate((node) => getComputedStyle(node).stroke.match(/\d+/gu).slice(0, 3).map(Number));
    if (theme === 'dark') assert.ok(Math.min(...icon) > 150, `toolbar icons are visible: ${icon}`);
    await shot(`hours-390-${theme}`);
    await page.locator('[data-test="mode-preview"]').click();
    await preview().getByText(OWN.vesperAnt1).first().waitFor();
  }
  pass('390 px, light and dark: editing and preview fit the screen');
  assert.deepEqual(harness.errors, []);
} catch (error) {
  console.log('FAIL', page?.url(), (await page?.locator('body').innerText().catch(() => 'unavailable'))?.slice(0, 2500));
  await page?.screenshot({ path: `${shots || '.'}/hours-fail.png` }).catch(() => {});
  throw error;
} finally {
  await harness.close();
}
