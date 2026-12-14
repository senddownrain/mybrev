/**
 * Chrome acceptance of the C4 reader on real IndexedDB, Web Locks and
 * BroadcastChannel against the local fixture server (LOCAL ONLY).
 * BROWSER_PATH overrides the Chrome executable. Prints a JSON report.
 */
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { startFixtureServer } from './fixture-server.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const executablePath = process.env.BROWSER_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const server = await startFixtureServer({ seq: 1, app: repo });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext();
const foreign = [];
await context.route('**/*', (route) => {
  const url = new URL(route.request().url());
  if (url.origin !== server.origin) { foreign.push(url.href); return route.abort(); }
  return route.continue();
});
const report = { scope: 'LOCAL ONLY', origin: server.origin, browser: browser.version(), steps: [] };
const step = (name, data) => { report.steps.push({ name, ...data }); };
const crPaths = (from) => server.requests.slice(from).map((item) => item.path)
  .filter((path) => path.startsWith('/content-release/')).map((path) => path.replace('/content-release/v1/', ''));
const open = async () => {
  const page = await context.newPage();
  await page.goto(`${server.origin}/tests/ui/content-release-harness.html`);
  await page.waitForFunction(() => window.harnessReady === true);
  return page;
};

try {
  let page = await open();
  let mark = server.requests.length;
  let started = Date.now();
  const cold = await page.evaluate(() => window.harness.update());
  assert.equal(cold.status, 'activated');
  const read1 = await page.evaluate(() => window.harness.read());
  assert.match(read1.antiphon, /Першая версія/u);
  step('cold install N', { result: cold, read: read1, requests: crPaths(mark).length, ms: Date.now() - started });

  await page.close();
  page = await open();
  mark = server.requests.length;
  const warm = await page.evaluate(() => window.harness.update());
  assert.equal(warm.status, 'current');
  assert.deepEqual(crPaths(mark), ['current.json']);
  step('warm reopen (new tab, same profile)', { result: warm, requests: crPaths(mark) });

  await context.setOffline(true);
  const offlineRead = await page.evaluate(() => window.harness.read());
  const offlineUpdate = await page.evaluate(() => window.harness.update());
  assert.equal(offlineRead.releaseSeq, 1);
  assert.equal(offlineUpdate.code, 'transport');
  await context.setOffline(false);
  step('offline read from IndexedDB, update fails closed', { read: offlineRead, update: offlineUpdate });

  server.setSeq(2);
  mark = server.requests.length;
  const tabB = await open();
  const [a, b] = await Promise.all([page.evaluate(() => window.harness.update()), tabB.evaluate(() => window.harness.update())]);
  assert.deepEqual([a.status, b.status].sort(), ['activated', 'busy']);
  await page.waitForTimeout(200);
  const heard = await Promise.all([page, tabB].map((p) => p.evaluate(() => window.harness.broadcasts)));
  const objects = crPaths(mark).filter((path) => path.startsWith('objects/'));
  assert.equal(objects.length, 1, 'only the changed shard');
  const read2 = await tabB.evaluate(() => window.harness.read());
  assert.match(read2.antiphon, /Другая версія/u);
  step('two tabs N -> N+1 (Web Locks, one activation, broadcast)', { statuses: [a.status, b.status], broadcasts: heard.map((list) => list.length), objectGets: objects.length, read: read2 });

  server.setSeq(3);
  await context.route('**/content-release/v1/releases/3-*', async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    return route.continue().catch(() => {});
  });
  const pending = tabB.evaluate(() => window.harness.update()).catch((error) => ({ closed: error.message.slice(0, 60) }));
  await new Promise((resolve) => setTimeout(resolve, 100));
  await tabB.close();
  await pending;
  const afterCrash = await page.evaluate(() => window.harness.active());
  assert.equal(afterCrash.releaseSeq, 2, 'tab closed mid-update keeps N+1');
  await context.unroute('**/content-release/v1/releases/3-*');
  mark = server.requests.length;
  const resumed = await page.evaluate(() => window.harness.update());
  assert.equal(resumed.status, 'activated');
  const read3 = await page.evaluate(() => window.harness.read());
  assert.match(read3.antiphon, /Першая версія/u);
  step('interrupted update (tab closed) then N+2 compensation', { activeAfterClose: afterCrash.releaseSeq, result: resumed, objectGets: crPaths(mark).filter((path) => path.startsWith('objects/')).length, read: read3 });

  server.fault('*', { type: 'html' });
  server.setSeq(2);
  const htmlCase = await page.evaluate(() => window.harness.update());
  server.clearFaults();
  assert.equal(htmlCase.code, 'content-type');
  step('SPA HTML response rejected, N+2 kept', { result: htmlCase, active: (await page.evaluate(() => window.harness.active())).releaseSeq });

  server.setSeq(1);
  const stale = await page.evaluate(() => window.harness.update());
  assert.equal(stale.status, 'stale-ignored');
  step('older pointer ignored', { result: stale });

  // Request interception turns the HTTP cache off, so this step has its own context.
  // The page itself is local and requests nothing else.
  server.setSeq(1);
  const cached = await browser.newContext();
  const cachedPage = await cached.newPage();
  await cachedPage.goto(`${server.origin}/tests/ui/content-release-harness.html`);
  await cachedPage.waitForFunction(() => window.harnessReady === true);
  const lookup = `objects/${JSON.parse(await (await fetch(`${server.origin}/content-release/v1/releases/1-${
    (await (await fetch(`${server.origin}/content-release/v1/current.json`)).json()).manifest.sha256}.json`)).text()).lookup.sha256}.json`;
  server.fault(lookup, { type: 'status', status: 404, headers: { 'Cache-Control': 'public, max-age=31536000, immutable' } });
  const statusOf = () => cachedPage.evaluate(async (url) => (await fetch(url)).status, `/content-release/v1/${lookup}`);
  assert.equal(await statusOf(), 404);
  server.clearFaults();
  assert.equal(await statusOf(), 404, 'Chrome keeps the immutable 404');
  const healed = await cachedPage.evaluate(() => window.harness.update());
  assert.equal(healed.status, 'activated');
  step('object published after an immutable 404 was cached', { result: healed });
  await cached.close();

  report.foreignRequests = foreign;
  assert.equal(foreign.length, 0, 'no request left the fixture origin (no Firestore, App Check or reCAPTCHA)');
  report.status = 'PASS';
} catch (error) {
  report.status = 'FAIL';
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  await server.close();
}
