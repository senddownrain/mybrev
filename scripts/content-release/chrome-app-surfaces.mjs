/**
 * Full-app Chrome check of every V1 public surface (LOCAL ONLY, synthetic corpus).
 * Serves a compile-only demo build from the fixture origin. Every other origin is
 * blocked and counted, so Firestore, Auth and App Check attestation are all
 * unreachable, which is also the "blocked attestation" case.
 * CORPUS=retired adds retired days/Propers (forged locally): their text must never be
 * on a page. CORPUS=retired-control keeps the same records current: the text must appear.
 * Usage: APP_DIST=<dist> [EXPECT_MODE=v1|legacy] node scripts/content-release/chrome-app-surfaces.mjs
 */
import { rmSync } from 'node:fs';
import { chromium } from 'playwright-core';
import {
  buildRelease, COVERAGE, recordsWithRetired, RETIRED_TEXT, writeRelease,
} from '../../tests/helpers/content-release-forge.mjs';
import { startFixtureServer } from './fixture-server.mjs';

const executablePath = process.env.BROWSER_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const mode = process.env.EXPECT_MODE || 'v1';
const corpus = process.env.CORPUS || 'coverage';
async function forgedFixture() {
  const records = recordsWithRetired();
  if (corpus === 'retired-control') {
    for (const name of ['days', 'liturgicalProperTexts']) for (const row of Object.values(records[name])) delete row._obsolete;
  }
  return writeRelease(await buildRelease(records));
}
const fixture = corpus === 'coverage' ? COVERAGE : await forgedFixture();
const server = await startFixtureServer({ fixture, seq: 1, app: process.env.APP_DIST });
const browser = await chromium.launch({ executablePath, headless: true });
const NOW = new Date('2026-12-09T09:00:00');
// `expect` is synthetic text that exists only in the coverage corpus. Ordo and the
// picker render from the engine.
const HOURS = '/day/2026-12-09/ora/advent-w2-d4';
const ROUTES = [
  { surface: 'hours-list', path: '/day/2026-12-09' },
  { surface: 'laudes', path: `${HOURS}/laudes`, expect: 'Сінтэтычны антыфон Адвэнту, версія N.' },
  { surface: 'vesper', path: `${HOURS}/vesper`, expect: 'Гімн Нешпараў Адвэнту' },
  { surface: 'invitatorium', path: `${HOURS}/invitatorium`, expect: 'Пс 100' },
  { surface: 'compline', path: `${HOURS}/completorium`, expect: 'Камплета advent-d4: Гімн' },
  { surface: 'readings', path: '/readings/2026-12-09', expect: 'Чытанне' },
  { surface: 'readings-fixed-date', path: '/readings/2026-12-08', expect: 'Беззаганнае Зачацце' },
  { surface: 'ordo-month', path: '/ordo', expect: 'II тыдзень Адвэнту' },
  { surface: 'ordo-day', path: '/ordo/2026-12-09', expect: 'Адвэнт' },
  { surface: 'period-picker', path: '/picker', expect: 'Знайсці дзень' },
  { surface: 'prayers', path: '/prayers/list', expect: 'Публічная малітва' },
];
if (corpus !== 'coverage') {
  ROUTES.push(
    // Retired documents opened by their own address, and the dates they used to serve.
    { surface: 'retired-fixed-url', path: '/day/2026-12-08/ora/08-12-retired/laudes' },
    { surface: 'retired-period-url', path: '/day/2026-12-11/ora/advent-w2-d6-retired/laudes' },
    { surface: 'retired-period-list', path: '/day/2026-12-11' },
    { surface: 'fixed-day-list', path: '/day/2026-12-08', expect: 'Беззаганнага Зачацця' },
    { surface: 'fixed-day-laudes', path: '/day/2026-12-08/ora/08-12-immaculate/laudes' },
    { surface: 'fixed-day-vesper1', path: '/day/2026-12-08/ora/08-12-immaculate/vesper1' },
    { surface: 'period-day-laudes', path: '/day/2026-12-10/ora/advent-w2-d5-legacy/laudes' },
    // The antiphon is the document's own, the hymn comes from the weekday by `_fromDayFields`.
    { surface: 'from-day-antiphon', path: '/day/2026-12-09/ora/09-12-from-day/laudes', expect: 'Уласны антыфон 09.12' },
    { surface: 'from-day-hymn', path: '/day/2026-12-09/ora/09-12-from-day/laudes', expect: recordsWithRetired().days['advent-w2-d4'].laudesHymn.replace(/<[^>]+>/gu, '') },
    { surface: 'reading-without-week', path: '/readings/2026-12-11', expect: 'Евангелле без тыдня' },
  );
}
const report = { scope: 'LOCAL ONLY, SYNTHETIC', mode, corpus, browser: browser.version(), runs: [] };

async function visit(context, blocked, { surface, path, expect }, phase) {
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message.slice(0, 160)));
  const mark = server.requests.length;
  blocked.length = 0;
  await page.goto(`${server.origin}${path}`);
  await page.waitForTimeout(phase === 'cold' ? 5000 : 3500);
  const text = (await page.locator('main, body').first().innerText()).replace(/\s+/gu, ' ');
  const local = server.requests.slice(mark).map((item) => item.path);
  const count = (test) => blocked.filter(test).length;
  report.runs.push({
    phase, surface, path: new URL(page.url()).pathname,
    releaseGets: local.filter((item) => item.startsWith('/content-release/')).length,
    aliasGets: local.filter((item) => item === '/public-prayers-v1.json').length,
    firestore: count((host) => host.includes('firestore')),
    attestation: count((host) => /appcheck|recaptcha|gstatic|google\.com$/u.test(host)),
    otherHosts: [...new Set(blocked.filter((host) => !host.includes('firestore')))],
    pageErrors: errors, expected: expect ? text.includes(expect) : null, text: text.slice(0, 420), retiredText: text.includes(RETIRED_TEXT),
  });
  await page.close();
}

async function session(name, { offline = false, storageContext } = {}) {
  const context = storageContext ?? await browser.newContext({ serviceWorkers: 'block', timezoneId: 'Europe/Minsk', locale: 'be-BY' });
  const blocked = context.blocked ??= [];
  if (!storageContext) {
    await context.clock.setFixedTime(NOW);
    await context.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== server.origin) { blocked.push(url.hostname); return route.abort(); }
      return route.continue();
    });
  }
  // "Offline" keeps the app shell (normally the service worker) and cuts all content.
  if (offline) server.fault('*', { type: 'reset' });
  for (const route of ROUTES) await visit(context, blocked, route, name);
  server.clearFaults();
  return context;
}

try {
  const context = await session('cold');
  if (mode === 'v1') {
    // Wait for the background install, then cut the content origin.
    const page = await context.newPage();
    await page.goto(`${server.origin}/day/2026-12-09/ora/advent-w2-d4/laudes`);
    report.installed = await page.evaluate(async () => {
      for (let i = 0; i < 60; i += 1) {
        const names = (await globalThis.indexedDB.databases()).map((db) => db.name).filter((item) => item.includes('content-release'));
        for (const name of names) {
          const active = await new Promise((resolve) => {
            const open = globalThis.indexedDB.open(name);
            open.onsuccess = () => {
              const db = open.result;
              const store = db.objectStoreNames[0];
              if (!store) { db.close(); resolve(null); return; }
              const get = db.transaction(store).objectStore(store).get('active');
              get.onsuccess = () => { db.close(); resolve(get.result ?? null); };
              get.onerror = () => { db.close(); resolve(null); };
            };
            open.onerror = () => resolve(null);
          });
          if (active) { const row = typeof active === 'string' ? JSON.parse(active) : active; return { releaseSeq: row.releaseSeq, objects: row.objects?.length }; }
        }
        await new Promise((resolve) => { setTimeout(resolve, 500); });
      }
      return null;
    });
    await page.close();
    await session('network-failure', { offline: true, storageContext: context });
  }
} finally {
  report.missingText = report.runs.filter((run) => run.expected === false).map((run) => `${run.phase}:${run.surface}`);
  report.retiredText = report.runs.filter((run) => run.retiredText).map((run) => `${run.phase}:${run.surface}`);
  report.totals = {
    firestore: report.runs.reduce((sum, run) => sum + run.firestore, 0),
    alias: report.runs.reduce((sum, run) => sum + run.aliasGets, 0),
    release: report.runs.reduce((sum, run) => sum + run.releaseGets, 0),
  };
  console.log(JSON.stringify(report, null, 2));
  await browser.close();
  await server.close();
  if (corpus !== 'coverage') rmSync(fixture, { recursive: true });
  if (corpus === 'retired' && report.retiredText.length) process.exitCode = 1;
  if (corpus === 'retired-control' && !report.retiredText.length) process.exitCode = 1;
  if (mode === 'v1' && (report.totals.firestore || report.totals.alias || report.missingText.length)) process.exitCode = 1;
}
