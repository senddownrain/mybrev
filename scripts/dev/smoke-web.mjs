import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { devOrigin, devProject, devAppId, readDevFirebaseConfig } from './web-config.mjs';

const config = await readDevFirebaseConfig();
const browser = await chromium.launch({ executablePath: process.env.BENCHMARK_BROWSER_PATH || undefined });
try {
  const context = await browser.newContext({ serviceWorkers: 'block' });
  const unexpected = new Set();
  const cdnPaths = new Set();
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === devOrigin) {
      if (url.pathname.startsWith('/content-release/v1/')) cdnPaths.add(url.pathname);
      return route.continue();
    }
    if (['fonts.googleapis.com', 'fonts.gstatic.com'].includes(url.hostname)) return route.continue();
    if (['https://www.google.com', 'https://www.gstatic.com', 'https://recaptcha.google.com'].includes(url.origin)
        && url.pathname.startsWith('/recaptcha/')) return route.continue();
    if (url.origin === 'https://content-firebaseappcheck.googleapis.com'
        && url.pathname === `/v1/projects/${devProject}/apps/${devAppId}:exchangeRecaptchaEnterpriseToken`
        && url.searchParams.get('key') === config.apiKey) return route.continue();
    if (url.origin === 'https://' + config.authDomain && url.pathname.startsWith('/__/auth/')) return route.continue();
    if (['identitytoolkit.googleapis.com', 'securetoken.googleapis.com'].includes(url.hostname)
        && url.searchParams.get('key') === config.apiKey) return route.continue();
    if (url.hostname === 'firestore.googleapis.com'
        && decodeURIComponent(url.href).includes('/malitounik-dev/databases/')) return route.continue();
    unexpected.add(url.hostname + url.pathname);
    return route.abort();
  });
  const page = await context.newPage();
  page.setDefaultTimeout(40_000);
  const open = async path => {
    const response = await page.goto(devOrigin + path, { waitUntil: 'domcontentloaded' });
    assert.equal(response.status(), 200, path);
  };
  await open('/prayers/list');
  const prayer = page.locator('.prayer-list-item').first();
  await prayer.click();
  await page.locator('.prayer-reading-surface').waitFor();
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.locator('.prayer-reading-surface').waitFor();
  assert(cdnPaths.has('/content-release/v1/current.json') && [...cdnPaths].some(path => path.includes('/objects/')));
  console.log('Public prayer opened and reloaded through DEV CDN');
  await open('/readings/2026-12-18');
  await page.locator('.readings-content').waitFor();
  console.log('Daily readings rendered');
  await open('/day/2026-12-18');
  await page.locator('.day-options-list .day-option').first().click();
  await page.locator('a[href*="/ora/"][href$="/vesper"]').first().click();
  await page.locator('.liturgical-hour-column .ora .ora-text').first().waitFor();
  console.log('Liturgy of the Hours rendered');
  for (const path of ['/admin/access-sets', '/prayer/edit/dev-alpha']) {
    await open(path);
    await page.waitForURL(url => url.pathname === '/login');
    await page.locator('#login-title').waitFor();
  }
  await open('/feedback');
  await page.locator('[data-test="feedback-not-configured"]').waitFor();
  assert.deepEqual([...unexpected], [], 'Unexpected network destinations in DEV');
  console.log('Anonymous admin/editor access redirected to login; feedback and external telemetry isolated');
} finally {
  await browser.close();
}
