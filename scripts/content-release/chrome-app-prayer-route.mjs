/**
 * Full-app Chrome check of the migrated V1 public prayer route (LOCAL ONLY).
 * Serves a build made with VITE_CONTENT_RELEASE_MODE=v1 and compile-only demo
 * Firebase config from the fixture server origin; every other origin is
 * blocked and counted. Usage: APP_DIST=<dist> node scripts/content-release/chrome-app-prayer-route.mjs
 */
import { chromium } from 'playwright-core';
import { startFixtureServer } from './fixture-server.mjs';

const executablePath = process.env.BROWSER_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const server = await startFixtureServer({ seq: 1, app: process.env.APP_DIST });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext({ serviceWorkers: 'block' });
const blocked = [];
await context.route('**/*', (route) => {
  const url = new URL(route.request().url());
  if (url.origin !== server.origin) { blocked.push(url.hostname); return route.abort(); }
  return route.continue();
});
const report = { scope: 'LOCAL ONLY', mode: process.env.EXPECT_MODE || 'v1', routes: [] };
try {
  for (const path of ['/prayers/list', '/prayer/fixture-prayer']) {
    const page = await context.newPage();
    const mark = server.requests.length;
    blocked.length = 0;
    await page.goto(`${server.origin}${path}`);
    let found = false;
    try {
      await page.getByText('Public prayer', { exact: false }).first().waitFor({ timeout: 15000 });
      found = true;
    } catch { /* reported below */ }
    const text = (await page.locator('body').innerText()).slice(0, 300);
    const local = server.requests.slice(mark).map((item) => item.path);
    report.routes.push({
      path, publicPrayerVisible: found,
      contentReleaseGets: local.filter((item) => item.startsWith('/content-release/')).length,
      aliasGets: local.filter((item) => item === '/public-prayers-v1.json').length,
      firestoreRequests: blocked.filter((host) => host === 'firestore.googleapis.com').length,
      otherBlockedHosts: [...new Set(blocked.filter((host) => host !== 'firestore.googleapis.com'))],
      textSample: text.replace(/\s+/gu, ' '),
    });
    await page.close();
  }
} finally {
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  await server.close();
}
