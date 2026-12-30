/** Create → publish → read → correct → publish → delete → publish for a prayer, Mass readings and the Hours.
 * Real admin app, Auth, Rules and live Publisher profile on emulators; the readers use the published V1 files.
 * Synthetic records only:
 *   firebase emulators:exec --only auth,firestore --project demo-c12b-e2e "node scripts/smoke-editorial-e2e.mjs"
 * SHOTS_DIR=<dir> writes screenshots; RELEASES_DIR=<dir> keeps the synthetic V1 files of every release for another client. BENCHMARK_BROWSER_PATH overrides the browser.
 */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import vuetify from 'vite-plugin-vuetify';
import { chromium } from 'playwright-core';
import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { createCatalogAuthorization } from '../functions-catalog/authorization.mjs';
import { createEditorialContent, validEditorialRequest } from '../functions-catalog/editorial-content.mjs';
import { createPlanJob } from './content/publisher/bible-plans-job.mjs';
import { CLOSED_TEXT, openEditorialEmulator } from '../tests/helpers/editorial-release.mjs';
import { openFakeHosting } from '../tests/helpers/fake-hosting.mjs';

const [fsHost, authHost] = [process.env.FIRESTORE_EMULATOR_HOST || '', process.env.FIREBASE_AUTH_EMULATOR_HOST || ''];
for (const host of [fsHost, authHost]) assert.match(host, /^(127\.0\.0\.1|localhost):\d+$/u, 'Local emulators required');
const [host, port] = fsHost.split(':');
const projectId = 'demo-c12b-e2e';
const password = 'Synthetic-test-password2345';
const shots = process.env.SHOTS_DIR;
if (shots) await mkdir(shots, { recursive: true });

async function signUp(name) {
  const email = `${name}@editorial.example.test`;
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=demo-key`, { method: 'POST',
    headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password, returnSecureToken: true }) });
  assert.ok(response.ok, 'Auth emulator fixture creation failed');
  return { email, uid: (await response.json()).localId };
}
let work;
const [manager, editor, publisher] = await Promise.all(['manager', 'editor', 'publisher'].map(signUp));
const fixture = JSON.parse(await readFile(new URL('../tests/fixtures/liturgical-editor/2026-10-28.json', import.meta.url)));
const DAY = fixture.dayId;
const documents = Object.fromEntries(Object.entries(fixture.documents).filter(([path]) => !path.endsWith(`/${DAY}`)));
Object.assign(documents['liturgicalTemplates/apostles'], { _kind: 'common', title: 'Агульныя тэксты пра апосталаў' });
documents['liturgicalCelebrations/sv-simon-jude-apostles'] = { title: 'Св. Сымона і Юды, апосталаў', rank: 'festum', scope: 'universal',
  dateRule: { type: 'fixed', month: 10, day: 28 }, daysRef: { source: 'fixed', _date: '28.10' }, readingsRef: { _date: '28.10' }, templates: ['apostles'], defaultTemplate: 'apostles' };
const emulator = await openEditorialEmulator({ manager: manager.uid, editor: editor.uid, publisher: publisher.uid, projectId, documents });
await emulator.db.doc('priestContentControl/accessSetsV2').set({ mode: 'canonical' }, { merge: true });
async function keepFiles(seq) {
  if (!process.env.RELEASES_DIR) return;
  for (const [path, body] of Object.entries(emulator.files()).filter(([name]) => name.startsWith('content-release/'))) {
    const target = join(process.env.RELEASES_DIR, String(seq), path);
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, body);
  }
}
await emulator.publish();
// The mode after the owner closes direct client writes. Needs the candidate Rules.
if (process.env.E2E_CLOSED_WRITES) await emulator.closeClients();
await keepFiles(1);
// Bible plans go through the same queue and worker to their own catalog.
const hosting = openFakeHosting({ 'index.html': Buffer.from('app'), 'public-prayers-v1.json': Buffer.from(emulator.rootAlias() ?? emulator.files()['content-release/v1/public-prayers-v1.json']) });
const plans = createPlanJob({ db: emulator.db, openTransport: hosting.open, exclusive: async () => 'e'.repeat(64) });

class HttpsError extends Error { constructor(code, message) { super(message); this.code = code; } }
// The callable as the browser sees it. Only App Check attestation is simulated: it has no emulator.
const auth = getAuth(getApps()[0] ?? initializeApp({ projectId }));
const editorialContent = createEditorialContent({ db: emulator.db,
  authorize: createCatalogAuthorization({ db: emulator.db, auth, HttpsError, validRequest: validEditorialRequest }) });
async function callable(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = Buffer.concat(chunks);
  res.setHeader('Content-Type', 'application/json');
  try {
    const token = req.headers.authorization?.slice(7);
    const uid = token && (await auth.verifyIdToken(token)).uid;
    const result = await editorialContent({ data: JSON.parse(body).data, app: { appId: 'local' }, auth: uid && { uid, token: { firebase: {} } },
      rawRequest: { rawBody: body, get: (name) => req.headers[name] } }, { mark() {} });
    res.end(JSON.stringify({ result }));
  } catch (error) {
    res.statusCode = 500;
    res.end(JSON.stringify({ error: { status: 'INTERNAL', message: error.message } }));
  }
}

const firebaseModule = `import { initializeApp } from 'firebase/app';
import { getFunctions, connectFunctionsEmulator } from 'firebase/functions';
import { initializeFirestore, memoryLocalCache, connectFirestoreEmulator } from 'firebase/firestore';
import { getAuth, connectAuthEmulator } from 'firebase/auth';
export const firebaseApp = initializeApp({ projectId: '${projectId}', apiKey: 'demo-key', authDomain: '${projectId}.firebaseapp.com' });
export const firestoreCacheRecovery = { usesMemoryCache: () => true, recover: () => {} };
export const db = initializeFirestore(firebaseApp, { localCache: memoryLocalCache() });
connectFirestoreEmulator(db, '${host}', ${port});
connectAuthEmulator(getAuth(firebaseApp), 'http://${authHost}', { disableWarnings: true });
connectFunctionsEmulator(getFunctions(firebaseApp, 'europe-west1'), window.location.hostname, Number(window.location.port));
`;
const swap = (source, from, to) => { assert.ok(source.includes(from), `priestFirebase.js changed: ${from}`); return source.replace(from, to); };
const server = await createServer({
  configFile: false, logLevel: 'error', cacheDir: 'node_modules/.vite-editorial-e2e',
  define: { 'process.env': {}, 'import.meta.env.VITE_CONTENT_RELEASE_MODE': '"v1"' },
  resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  // Every dependency is found before the first page: a late discovery reloads the page and ends the session.
  optimizeDeps: { entries: ['src/main.js', 'src/**/*.vue'] },
  server: { host: '127.0.0.1', port: 0 },
  plugins: [vue(), vuetify({ autoImport: true }), {
    name: 'editorial-emulator-only', enforce: 'pre',
    configureServer(vite) {
      vite.middlewares.use((req, res, next) => {
        const path = req.url.split('?')[0].slice(1);
        if (req.method === 'POST' && path === `${projectId}/europe-west1/editorialContent`) { callable(req, res); return; }
        if (!/^(content-release|bible-plans)\//u.test(path)) { next(); return; }
        const body = (path.startsWith('bible-plans/') ? hosting : emulator).files()[path];
        res.statusCode = body === undefined ? 404 : 200;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(body);
      });
    },
    transform(source, id) {
      const file = id.replaceAll('\\', '/').split('?')[0];
      if (file.endsWith('/src/plugins/firebase.js')) return firebaseModule;
      if (!file.endsWith('/src/plugins/priestFirebase.js')) return undefined;
      const local = `const db = initializeFirestore(app, { localCache: memoryLocalCache() }); connectFirestoreEmulator(db, '${host}', ${port}); return { app, db };`;
      let code = swap(source, 'return { app, db: initializeFirestore(app, { localCache: memoryLocalCache() }) };', local);
      code = swap(code, 'initializeAuth(priestEditorFirebase.app, { persistence: inMemoryPersistence })', 'testAuth(initializeAuth(priestEditorFirebase.app, { persistence: inMemoryPersistence }))');
      code = swap(code, 'return getActivationFirestore(priestEditorFirebase.app);', 'return liteDb(priestEditorFirebase.app);');
      return `import { connectFirestoreEmulator } from 'firebase/firestore';import { connectFirestoreEmulator as connectLite } from 'firebase/firestore/lite';import { connectAuthEmulator } from 'firebase/auth';
const testAuth = (auth) => { connectAuthEmulator(auth, 'http://${authHost}', { disableWarnings: true }); return auth; };
let lite;
const liteDb = (app) => { if (!lite) { lite = getActivationFirestore(app); connectLite(lite, '${host}', ${port}); } return lite; };\n${code}`;
    },
  }],
});
await server.listen();
const base = `http://127.0.0.1:${server.httpServer.address().port}`;
const browser = await chromium.launch({ executablePath: process.env.BENCHMARK_BROWSER_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
const errors = [];
let current;

async function open(path, user) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 } });
  await context.route(/https?:\/\//u, (route) => (['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort()));
  const page = await context.newPage();
  current = page;
  page.setDefaultTimeout(20000);
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => { if (message.type() === 'error' && process.env.E2E_DEBUG) console.log('  console:', message.text().slice(0, 400)); });
  page.on('dialog', (dialog) => dialog.accept());
  await page.goto(`${base}${path}`);
  if (user) {
    await page.fill('input[type="email"]', user.email);
    await page.fill('input[type="password"]', password);
    await page.click('button[type="submit"]');
    await page.waitForURL(`${base}${path}`);
  }
  return page;
}
const go = (page, path) => page.evaluate((to) => document.querySelector('#app').__vue_app__.config.globalProperties.$router.push(to), path);
const shot = async (page, name) => { if (shots) await page.screenshot({ path: `${shots}/${name}.png` }); };
const pass = (text) => console.log('PASS', text);
const changePath = (collection, id) => `editorialChanges/${collection}~${id}`;
async function staged(collection, id) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    const row = await emulator.source(changePath(collection, id));
    if (row) return row;
    await new Promise((done) => { setTimeout(done, 150); });
  }
  throw new Error(`Not staged: ${collection}/${id}`);
}
async function waitFor(check) {
  for (let attempt = 0; attempt < 60; attempt += 1) {
    if (await check()) return;
    await new Promise((done) => { setTimeout(done, 150); });
  }
  throw new Error('The expected change was not staged');
}
/** A reader who opens the site for the first time after the publication. */
async function reader(path, check) {
  const page = await open(path);
  try { await check(page); } catch (error) {
    console.log('FAIL reader', page.url(), (await page.locator('body').innerText()).slice(0, 700));
    if (shots) await page.screenshot({ path: `${shots}/fail-reader.png` });
    throw error;
  }
  await page.context().close();
}
const shows = (text) => (page) => page.getByText(text).first().waitFor();

async function publish(page, count, seq) {
  await go(page, '/admin');
  await go(page, '/admin/changes');
  await page.locator('[data-test="pending-change"]').nth(count - 1).waitFor();
  assert.equal(await page.locator('[data-test="pending-change"]').count(), count);
  for (const box of await page.locator('[data-test="pending-change"] input[type="checkbox"]').all()) await box.check();
  // Release 3 goes the other way: a release manager passes the code to the release workflow.
  if (seq === 3) {
    await page.locator('[data-test="submit-release"]').click();
    await page.locator('[data-test="release-code"]').waitFor();
    await shot(page, `release-${seq}`);
    const { release } = JSON.parse(await page.locator('[data-test="release-code"]').innerText());
    assert.equal((await emulator.publish(release)).receipt.release.releaseSeq, seq);
    await go(page, '/admin');
    await go(page, '/admin/changes');
  } else {
    await page.locator('[data-test="publish-content"]').click();
    await page.getByRole('heading', { name: 'Публікацыя ў чарзе' }).waitFor();
    assert.equal(await page.locator('[data-test="release-code"]').count(), 0);
    await shot(page, `publish-${seq}`);
    const done = await emulator.work();
    assert.deepEqual([done.status, done.releaseSeq], ['published', seq]);
  }
  await keepFiles(seq);
  // After «Апублікаваць» the open page follows the job by itself.
  await page.getByText(`Апублікавана, выпуск ${seq}`).waitFor();
  assert.equal(await page.locator('[data-test="pending-change"]').count(), 0);
}

async function readingForm(page, { created, text }) {
  const panel = async (name) => {
    if (name !== 'Першае чытанне') return page.locator('.reading-editor__card').filter({ has: page.locator('.v-card-title').getByText(name, { exact: true }) });
    const found = page.locator('.reading-editor__panel').first();
    if (!await found.getByLabel('Літургічны ўступ').isVisible()) await found.locator('.v-expansion-panel-title').click();
    return found;
  };
  const gospel = await panel('Евангелле');
  if (created) {
    assert.equal(await page.getByLabel('Назва дня або святкавання').inputValue(), documents['liturgicalCelebrations/sv-simon-jude-apostles'].title);
    const reading = await panel('Першае чытанне');
    await reading.getByLabel('Біблійная спасылка').fill('Быц 1, 1');
    await reading.getByLabel('Кароткі сэнсавы загаловак').fill('Пачатак');
    await reading.getByLabel('Літургічны ўступ').fill('Чытанне кнігі Быцця');
    await reading.locator('.ql-editor').fill('На пачатку стварыў Бог неба і зямлю.');
    const psalm = await panel('Рэспансарыйны псальм');
    await psalm.getByLabel('Спасылка на псальм').fill('Пс 19');
    await psalm.getByLabel('Рэфрэн', { exact: true }).fill('Па ўсёй зямлі');
    await psalm.getByLabel('Страфа 1').fill('Нябёсы абвяшчаюць славу Божую.');
    await (await panel('Спеў перад Евангеллем')).getByLabel('Верш').fill('Цябе, Божа, хвалім.');
    await gospel.getByLabel('Біблійная спасылка').fill('Ян 1, 1');
    await gospel.getByLabel('Літургічны ўступ').fill('Чытанне Евангелля паводле Яна');
  }
  await gospel.locator('.ql-editor').first().fill(text);
  await page.locator('[data-test="save-reading"]').click();
}
async function officePart(page, text) {
  const part = page.locator('[data-field="laudesPr"]');
  await part.waitFor();
  await page.locator('[data-test="office-preview"]').waitFor();
  if (!await part.locator('.office-part__body').count()) await part.locator('.office-part__summary').click();
  if (await part.locator('[data-test="make-own"]').count()) await part.locator('[data-test="make-own"]').click();
  await part.locator('.ql-editor').fill(text);
  await page.locator('[data-test="office-preview"]').getByText(text).waitFor();
  await page.locator('[data-test="save-day"]').click();
}

/** A decision about the year waits in the queue and does not change the calendar of readers. */
async function yearScenario() {
  const page = await open('/admin/ordo/year-overrides', publisher);
  await page.getByLabel('Год', { exact: true }).fill('2027');
  await page.getByRole('checkbox', { name: /Уключыць выключэнне francis-xavier/u }).click();
  await page.locator('[data-test="override-pending"]').waitFor();
  const change = (await emulator.db.collection('editorialChanges').where('collection', '==', 'liturgicalYearOverrides').get()).docs[0];
  assert.equal(change.data().set.enabled, false);
  assert.notEqual((await emulator.source(`liturgicalYearOverrides/${change.data().documentId}`)).enabled, false, 'nothing is written directly');
  await shot(page, 'year-overrides');
  await go(page, '/admin/changes');
  await page.getByRole('button', { name: 'Скасаваць' }).click();
  await page.getByText('Змена скасавана.').waitFor();
  await page.context().close();
  pass('year overrides: a decision is prepared, shown as waiting and can be dropped');
}

/** Plans of the app → a draft → proofread → published → corrected → archived. */
async function plansScenario() {
  const page = await open('/admin/bible-plans', publisher);
  const release = async (count) => {
    await go(page, '/admin/changes');
    await page.locator('[data-test="pending-change"]').nth(count - 1).waitFor();
    for (const box of await page.locator('[data-test="pending-change"] input[type="checkbox"]:not([disabled])').all()) await box.check();
    await page.locator('[data-test="publish-content"]').click();
    await page.locator('[data-test="active-release"]').waitFor();
    const done = await emulator.work({ plans });
    assert.equal(done.status, 'published', JSON.stringify(done));
    await page.getByText(`Біблійныя планы апублікаваны, выпуск ${done.releaseSeq}`).waitFor();
  };
  const current = () => { const files = hosting.files(); return JSON.parse(files[`bible-plans/v1/objects/${JSON.parse(files['bible-plans/v1/current.json']).sha256}.json`]); };
  await page.locator('[data-test="import-bundled"]').click();
  await page.getByText('Планы падрыхтаваны.').waitFor();
  assert.equal(await page.locator('[data-test="plan-row"]').count(), 2);
  await shot(page, 'plans-list');
  await release(3);
  assert.ok(isDeepStrictEqual(current(), JSON.parse(await readFile(new URL('../shared/bible-plans/bundled-catalog.json', import.meta.url)))), 'the published catalog differs from the app');
  pass('plans: both plans of the app are published byte for byte');

  await go(page, '/admin/bible-plans/new');
  await page.getByLabel('Ідэнтыфікатар').fill('demo-plan');
  await page.getByLabel('Назва', { exact: true }).fill('Дэма план');
  await page.locator('[data-test="plan-issues"]').waitFor();
  await page.locator('[data-test="save-draft"]').click();
  await page.waitForURL(`${base}/admin/bible-plans/demo-plan`);
  await page.getByText('Чарнавік захаваны.', { exact: true }).waitFor();
  await go(page, '/admin/changes');
  assert.equal(await page.locator('[data-test="pending-change"] input[type="checkbox"]').first().isDisabled(), true, 'a draft cannot be chosen');
  await go(page, '/admin/bible-plans/demo-plan');
  await page.getByLabel('Апісанне').fill('Праверка раздзела');
  await page.getByLabel('Уступ перад чытаннем').fill('Уступ дэма дня.');
  await page.locator('[data-test="add-day"]').click();
  await page.locator('[data-test="plan-valid"]').waitFor();
  assert.equal(await page.locator('[data-test="save-ready"]').isDisabled(), true, 'needs the proofreading mark');
  await page.locator('[data-test="toggle-preview"]').click();
  await page.locator('[data-test="plan-preview"]').waitFor();
  await page.locator('[data-test="proofread"] input').check();
  await shot(page, 'plan-editor');
  await page.locator('[data-test="save-ready"]').click();
  await page.getByText('План гатовы.').waitFor();
  await release(1);
  assert.deepEqual(current().plans.at(-1).days.map(({ id }) => id), ['day-1', 'day-2']);

  await go(page, '/admin/bible-plans/demo-plan');
  await page.getByLabel('Назва', { exact: true }).fill('Дэма план, выпраўлены');
  await page.locator('[data-test="plan-valid"]').waitFor();
  await page.locator('[data-test="proofread"] input').check();
  await page.locator('[data-test="save-ready"]').click();
  await page.getByText('План гатовы.').waitFor();
  await release(1);
  assert.deepEqual([current().plans.at(-1).revision, current().plans.at(-1).title], [2, 'Дэма план, выпраўлены']);
  await go(page, '/admin/bible-plans/demo-plan');
  await page.getByRole('button', { name: 'Вярнуць гэты змест' }).click();
  await page.locator('[data-test="plan-valid"]').waitFor();
  assert.equal(await page.getByLabel('Назва', { exact: true }).inputValue(), 'Дэма план', 'the earlier text comes back as a new revision');
  await page.setViewportSize({ width: 390, height: 844 });
  await shot(page, 'plan-editor-mobile');
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'no sideways scrolling on a phone');
  await page.context().close();
  pass('plans: a new plan is drafted, proofread, published, corrected and can be returned');
}

try {
  await yearScenario();
  await plansScenario();
  if (process.env.E2E_ONLY_PLANS) { assert.deepEqual(errors, []); throw Object.assign(new Error('Only plans were asked for'), { stop: true }); }
  // An editor prepares; a release manager publishes.
  work = await open('/admin/office?date=2026-10-28', editor);
  await work.locator(`[data-test="create-${DAY}"]`).click();
  await officePart(work, 'Новая малітва Ютрані.');
  const office = await staged('liturgicalProperTexts', DAY);
  assert.equal(office.action, 'create');
  assert.equal(office.set._celebrationId, 'sv-simon-jude-apostles');
  assert.equal(await emulator.source(`liturgicalProperTexts/${DAY}`), null);
  await shot(work, 'office-created');

  await go(work, `/admin/reading-editor/new?date=2026-10-28&dayId=${DAY}`);
  await readingForm(work, { created: true, text: 'На пачатку было Слова.' });
  const readingChange = await (async () => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const row = (await emulator.db.collection('editorialChanges').where('collection', '==', 'readings').get()).docs[0];
      if (row) return row.data();
      await new Promise((done) => { setTimeout(done, 150); });
    }
    throw new Error('Reading is not staged');
  })();
  assert.deepEqual([readingChange.set._date, readingChange.set._dayId], ['28.10', DAY], 'readers find readings by the calendar date');
  const READING = readingChange.documentId;
  
  await shot(work, 'reading-created');

  await go(work, '/prayer/add');
  await work.getByLabel('Назва малітвы').fill('Сінтэтычная новая малітва');
  await work.locator('.editor-column textarea:not([aria-hidden]):visible, .editor-column [contenteditable="true"]').nth(1).fill('Тэкст новай малітвы.');
  await work.locator('form button[type="submit"], button[type="submit"]').first().click();
  const prayerRow = await (async () => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const row = (await emulator.db.collection('editorialChanges').where('collection', '==', 'prayers').get()).docs[0];
      if (row) return row.data();
      await new Promise((done) => { setTimeout(done, 150); });
    }
    throw new Error('Prayer is not staged');
  })();
  const PRAYER = prayerRow.documentId;
  if (process.env.RELEASES_DIR) await writeFile(join(process.env.RELEASES_DIR, 'ids.json'), JSON.stringify({ day: DAY, reading: READING, prayer: PRAYER }));
  await go(work, '/admin/changes');
  await work.getByText('Апублікаваць змены можа рэдактар з правам публікацыі').waitFor();
  assert.equal(await work.locator('[data-test="submit-release"], [data-test="publish-content"]').count(), 0);
  await shot(work, 'changes-editor');
  pass('an editor prepares a prayer, readings and an Office; nothing is published and the editor cannot submit');

  const release = await open('/admin/changes', manager);
  const own = await open('/admin/changes', publisher);
  await publish(own, 3, 2);
  await Promise.all([
    reader(`/day/2026-10-28/ora/${DAY}/laudes`, shows('Новая малітва Ютрані.')),
    reader(`/prayer/${PRAYER}`, shows('Тэкст новай малітвы.')),
  ]);
  assert.match(JSON.stringify(emulator.rows('readings')[READING]), /На пачатку было Слова/u);
  await reader('/readings/2026-10-28', shows('На пачатку было Слова.'));
  pass('release 2: all three new records reach the public readers');

  await go(work, `/admin/day-editor/${DAY}?date=2026-10-28&field=laudesPr`);
  await officePart(work, 'Выпраўленая малітва Ютрані.');
  assert.deepEqual(Object.keys((await staged('liturgicalProperTexts', DAY)).set), ['laudesPr']);
  await go(work, `/admin/reading-editor/${READING}`);
  await readingForm(work, { text: 'І Слова было ў Бога.' });
  await staged('readings', READING);
  await go(work, `/prayer/edit/${PRAYER}`);
  await work.getByText('Тэкст новай малітвы.').first().waitFor();
  await work.locator('.editor-column textarea:not([aria-hidden]):visible, .editor-column [contenteditable="true"]').nth(1).fill('Выпраўлены тэкст малітвы.');
  await work.locator('button[type="submit"]').first().click();
  await staged('prayers', PRAYER);
  await publish(release, 3, 3);
  await Promise.all([
    reader(`/day/2026-10-28/ora/${DAY}/laudes`, shows('Выпраўленая малітва Ютрані.')),
    reader('/readings/2026-10-28', shows('І Слова было ў Бога.')),
    reader(`/prayer/${PRAYER}`, shows('Выпраўлены тэкст малітвы.')),
  ]);
  pass('release 3: all three corrections reach the public readers under the same IDs');

  // An own text goes away: the review shows the shared text readers will get, not an empty part.
  const PART = 'vesperInter';
  await go(work, `/admin/day-editor/${DAY}?date=2026-10-28&hour=vesper&field=${PART}`);
  const part = work.locator(`[data-field="${PART}"]`);
  await work.locator('[data-test="office-preview"]').waitFor();
  await part.locator('[data-test="make-own"]').click();
  await part.locator('.ql-editor').fill('Уласныя просьбы.');
  await work.locator('[data-test="save-day"]').click();
  await staged('liturgicalProperTexts', DAY);
  await publish(own, 1, 4);
  await go(work, `/admin/day-editor/${DAY}?date=2026-10-28&hour=vesper&field=${PART}`);
  await part.locator('[data-test="part-remove"]').click();
  await work.locator('[data-test="save-day"]').click();
  await waitFor(async () => (await staged('liturgicalProperTexts', DAY)).remove?.includes(PART));
  await go(work, '/admin/changes');
  await work.locator('[data-test="pending-change"] button.changes-item__main').click();
  const inherited = work.locator(`[data-diff="${PART}"] [data-test="inherited-text"]`);
  // The synthetic corpus has the weekday of 2026 only, so the nearest date in 2027 cannot be assembled.
  await work.locator('[data-test="inherited-context"] input[type="date"]').fill('2026-10-28');
  await inherited.getByText(/Будзе выкарыстаны агульны тэкст/u).waitFor();
  const shared = (await inherited.innerText()).replace(/\s+/gu, ' ');
  assert.ok(shared.length > 80 && !/Пуста|Уласныя просьбы/u.test(shared), shared.slice(0, 200));
  await work.locator('[data-test="inherited-context"] input[type="date"]').fill('2026-10-29');
  await inherited.getByText('На гэту дату чытач не адкрывае гэты запіс').waitFor();
  await work.locator('[data-test="inherited-context"] input[type="date"]').fill('2026-10-28');
  await inherited.getByText(/Будзе выкарыстаны/u).waitFor();
  await shot(work, 'inherited-text');
  await work.getByRole('button', { name: 'Скасаваць' }).click();
  await work.getByText('Змена скасавана.').waitFor();
  pass('the review of a removed own text shows the shared text and its source');

  await go(work, `/admin/day-editor/${DAY}?date=2026-10-28`);
  await work.locator('.office-part').first().waitFor();
  await work.locator('[data-test="day-menu"]').click();
  await work.locator('[data-test="delete-day"]').click();
  await work.locator('[data-test="delete-day-dialog"]').waitFor();
  const refused = await work.locator('[data-test="confirm-delete-day"]').count() === 0;
  await shot(work, 'office-delete');
  console.log('  Office deletion:', (await work.locator('[data-test="delete-day-dialog"]').innerText()).replace(/\s+/gu, ' ').slice(0, 260));
  assert.equal(refused, true, 'the reading and the calendar still refer to the Office');
  await work.getByRole('button', { name: 'Зразумела' }).click();
  pass('a referenced Office is not deleted: the dialog names what uses it');

  await go(work, `/admin/reading-editor/${READING}`);
  await work.locator('[data-test="delete-reading"]').click();
  await work.locator('[data-test="confirm-delete-reading"]').click();
  await waitFor(async () => (await staged('readings', READING)).action === 'delete');
  await go(work, `/admin/day-editor/${DAY}?date=2026-10-28&hour=vesper`);
  await work.locator('.office-part').first().waitFor();
  await work.locator('[data-test="day-menu"]').click();
  await work.locator('[data-test="delete-day"]').click();
  await work.locator('[data-test="confirm-delete-day"]').click();
  await waitFor(async () => (await staged('liturgicalProperTexts', DAY)).action === 'delete');
  await go(work, '/admin/prayers');
  await work.getByText('Сінтэтычная новая малітва').first().waitFor();
  await work.locator('.v-list-item, li, article, .v-card').filter({ hasText: 'Сінтэтычная новая малітва' }).last().getByRole('button', { name: 'Выдаліць малітву' }).click();
  await work.getByRole('dialog').getByRole('button', { name: 'Выдаліць', exact: true }).click();
  await waitFor(async () => (await staged('prayers', PRAYER)).action === 'delete');
  await publish(own, 3, 5);
  for (const [name, id] of [['liturgicalProperTexts', DAY], ['readings', READING], ['prayers', PRAYER]]) {
    assert.equal(id in emulator.rows(name), false, `${name}/${id} left the public generation`);
    assert.equal(await emulator.source(`${name}/${id}`), null);
  }
  await Promise.all([
    reader(`/day/2026-10-28/ora/${DAY}/laudes`, async (page) => {
      await page.getByText('Ютрань').first().waitFor();
      assert.equal(await page.getByText('Выпраўленая малітва Ютрані.').count(), 0);
    }),
    reader(`/prayer/${PRAYER}`, async (page) => {
      await page.getByText(/не знойдзена|выдалена/iu).first().waitFor();
      await shot(page, 'deleted-prayer-link');
    }),
  ]);
  assert.equal(JSON.stringify(emulator.files()).includes(CLOSED_TEXT), false, 'a closed text never enters a public file');
  pass('release 5: the records are gone, an old prayer link explains it, no closed text is public');
  assert.deepEqual(errors, []);
} catch (error) {
  if (error.stop) console.log(error.message);
  else for (const [name, page] of [['work', work], ['last', current]]) {
    if (!page || page.isClosed()) continue;
    console.log('FAIL', name, page.url(), (await page.locator('body').innerText().catch(() => '')).slice(0, 900));
    if (shots) await page.screenshot({ path: `${shots}/fail-${name}.png` }).catch(() => {});
  }
  if (!error.stop) throw error;
} finally {
  await browser.close();
  await server.close();
  await emulator.close();
}
