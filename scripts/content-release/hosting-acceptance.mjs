/**
 * LOCAL ONLY. The built app and a synthetic release behind a Firebase Hosting
 * emulator: headers, 404 without SPA fallback, no redirects, and the service worker.
 * Usage: HOSTING_ORIGIN=http://127.0.0.1:<port> node scripts/content-release/hosting-acceptance.mjs
 */
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const origin = process.env.HOSTING_ORIGIN;
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(origin).hostname), 'local emulator only');
const report = { scope: 'LOCAL ONLY, SYNTHETIC', origin, http: [], steps: [] };
const root = '/content-release/v1/';
const get = async (path) => {
  const response = await fetch(origin + path, { redirect: 'manual' });
  const body = await response.text();
  const row = { path, status: response.status, type: response.headers.get('content-type'), cache: response.headers.get('cache-control'),
    nosniff: response.headers.get('x-content-type-options'), etag: Boolean(response.headers.get('etag')), html: /<!doctype html/iu.test(body) };
  report.http.push(row);
  return { ...row, body };
};
let current;
const log = [];
const browser = await chromium.launch({ executablePath: process.env.BROWSER_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', headless: true });
try {
  const pointer = await get(`${root}current.json`);
  const manifestPath = `${root}releases/1-${JSON.parse(pointer.body).manifest.sha256}.json`;
  const manifest = await get(manifestPath);
  const object = await get(`${root}objects/${JSON.parse(manifest.body).lookup.sha256}.json`);
  for (const row of [pointer, manifest, object]) {
    assert.equal(row.status, 200, row.path);
    assert.equal(row.type, 'application/json; charset=utf-8');
    assert.equal(row.nosniff, 'nosniff');
  }
  assert.match(pointer.cache, /no-cache/u);
  for (const row of [manifest, object]) assert.match(row.cache, /immutable/u);
  for (const path of [`objects/${'0'.repeat(64)}.json`, `releases/9-${'0'.repeat(64)}.json`, 'nope', 'objects/']) {
    assert.equal((await get(root + path)).status, 404, `${path} must be 404, not a redirect or the app page`);
  }

  // Service workers stay on; requests are only observed, because interception would bypass them.
  const context = await browser.newContext({ timezoneId: 'Europe/Minsk', locale: 'be-BY' });
  await context.clock.setFixedTime(new Date('2026-12-09T09:00:00'));
  const firestore = [];
  context.on('request', (request) => { const url = new URL(request.url()); if (url.origin !== origin && /firestore|appcheck|recaptcha|google\.com$/u.test(url.hostname)) firestore.push(url.hostname); });
  const page = await context.newPage();
  current = page;
  page.on('console', (message) => { if (message.type() === 'error' || message.type() === 'warning') log.push(message.text().slice(0, 200)); });
  page.on('requestfailed', (request) => log.push(`failed ${request.url().slice(0, 160)} ${request.failure()?.errorText}`));
  const hour = `${origin}/day/2026-12-09/ora/advent-w2-d4/laudes`;
  const antiphon = 'Сінтэтычны антыфон Адвэнту, версія N.';
  await page.goto(hour);
  await page.getByText(antiphon).first().waitFor({ timeout: 20000 });
  await page.evaluate(() => globalThis.navigator.serviceWorker.ready.then(() => true));
  // An async waitForFunction predicate is always truthy, so poll inside the page.
  const installed = await page.evaluate(async () => {
    for (let attempt = 0; attempt < 60; attempt += 1) {
      const name = (await globalThis.indexedDB.databases()).map((db) => db.name).find((item) => item.includes('content-release'));
      const active = name && await new Promise((resolve) => {
        const open = globalThis.indexedDB.open(name);
        open.onsuccess = () => {
          const request = open.result.transaction('entries').objectStore('entries').get('active');
          request.onsuccess = () => { open.result.close(); resolve(request.result); };
        };
      });
      if (active) return JSON.parse(active).releaseSeq;
      await new Promise((resolve) => { setTimeout(resolve, 1000); });
    }
    return null;
  });
  assert.equal(installed, 1, 'the background update installs the release');
  report.steps.push('service worker ready, release installed');
  const cached = await page.evaluate(async () => {
    const urls = [];
    for (const name of await globalThis.caches.keys()) for (const request of await (await globalThis.caches.open(name)).keys()) urls.push(new URL(request.url).pathname);
    return urls;
  });
  report.serviceWorkerEntries = cached.length;
  assert.ok(cached.length > 10);
  assert.ok(!cached.some((path) => path.startsWith('/content-release/')), 'the service worker stores no release file');
  report.steps.push('no release file in CacheStorage');
  await page.reload();
  await page.getByText(antiphon).first().waitFor({ timeout: 20000 });
  await context.setOffline(true);
  await page.goto(hour);
  await page.getByText(antiphon).first().waitFor({ timeout: 20000 });
  report.steps.push('offline navigation: app shell from the service worker, text from IndexedDB');
  await page.goto(`${origin}/readings/2026-12-09`);
  await page.getByText('Чытанне', { exact: false }).first().waitFor({ timeout: 20000 });
  report.steps.push('offline Readings never opened before');
  report.firestoreOrAttestation = firestore.length;
  assert.deepEqual(firestore, []);
  report.status = 'PASS';
} catch (error) {
  report.status = 'FAIL';
  report.error = error.stack;
  report.url = current?.url();
  report.pageText = (await current?.locator('body').innerText().catch(() => ''))?.slice(0, 600);
  report.log = log.slice(-25);
  process.exitCode = 1;
} finally {
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
}
