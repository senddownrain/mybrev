import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const fixture = async (path) => readFile(new URL('../' + path, import.meta.url), 'utf8');
const officeReading = await fixture('tests/fixtures/office-readings/palm-sunday-r1.html');
const psalm = JSON.parse(await fixture('tests/fixtures/psalm-27-vespers.json'));
const catalog = JSON.parse(await fixture('shared/prayer-categories/fixture.json'));
const paragraphs = officeReading.split('\n').slice(2).join('\n');
const day = {
  id: 'a2-fixture', _feastName: 'Пальмовая нядзеля', _calendarDate: '2026-03-29',
  _periodType: 'lent', _feast: 'feast-palm-sunday',
  officeOfReadingsAnt1: psalm.vesperAnt1, officeOfReadingsPs1: psalm.vesperPs1,
  officeOfReadingsR1: officeReading, officeOfReadingsR2: officeReading,
};
const prayer = { id: 'rosary-prayer', title: 'Тэставая малітва ружанца', text: paragraphs, source: 'Лакальная тэставая крыніца' };
const publicCatalog = {
  categories: catalog.categories.filter((category) => !category.priestOnly && category.id !== 'closed-child'),
  prayers: catalog.prayers.filter((row) => !row.title.startsWith('PRIVATE') && row.id !== prayer.id).concat(prayer),
};
const readings = ['A', 'B', 'C'].map((year) => ({
  id: 'a2-reading-' + year, title: day._feastName, year, _note: 'Лакальная тэставая нататка',
  reading1: { bible: 'Гбр 10, 1–18', text: paragraphs },
  psalm: { bible: 'Пс 27 (26)', refrain: 'Пан — маё святло і маё збаўленне', text: psalm.vesperPs1 },
  gospel: { bible: 'Гбр 10, 1–18', text: paragraphs },
}));

const base = 'http://127.0.0.1:5189';
const baseline = process.env.A2_BASELINE_REF;
const baselineFiles = baseline ? Object.fromEntries(
  execFileSync('git', ['diff', '--name-only', baseline, '--', 'src'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean)
    .map((file) => [file, execFileSync('git', ['show', `${baseline}:${file}`], { encoding: 'utf8' })]),
) : {};
const server = await createServer({
  server: {
    host: '127.0.0.1', port: 5189, strictPort: true,
    headers: { 'Content-Security-Policy': "connect-src 'self' ws://127.0.0.1:5189" },
  },
  plugins: [{
    name: 'accessibility-local-fixtures',
    enforce: 'pre',
    transform(code, id) {
      const path = id.replaceAll('\\', '/').split('?')[0];
      const old = baselineFiles[path.slice(path.lastIndexOf('/src/') + 1)];
      if (old && (!id.includes('?') || !path.endsWith('.vue'))) return old;
      if (path.endsWith('/src/plugins/firebase.js')) return `
        import { initializeApp } from 'firebase/app';
        import { disableNetwork, initializeFirestore, memoryLocalCache } from 'firebase/firestore';
        import { createFirestoreCacheRecovery } from '/src/utils/firestoreCacheRecovery.js';
        const projectId = 'demo-web-accessibility';
        export const firebaseApp = initializeApp({ projectId, apiKey: 'demo-key' });
        export const db = initializeFirestore(firebaseApp, { localCache: memoryLocalCache() });
        void disableNetwork(db);
        export const firestoreCacheRecovery = createFirestoreCacheRecovery({ projectId });`;
      if (path.endsWith('/src/services/prayerContentService.js')) {
        return code.replace('publicRequest ??= loadPublic(checkRevision).finally(() => { publicRequest = null; });',
          `publicRequest = Promise.resolve(${JSON.stringify(publicCatalog)});`);
      }
      if (path.endsWith('/src/composables/useResolvedLiturgicalDay.js')) return `
        import { ref } from 'vue';
        export const hourLoadError = Symbol('hourLoadError');
        export function useResolvedLiturgicalDay() {
          return { day: ref(${JSON.stringify(day)}), dayOptions: ref([]), context: ref(null), periodDay: ref(null),
            pending: ref(false), error: ref(''), reload() {} };
        }`;
      if (path.endsWith('/src/composables/useReadings.js')) return `
        import { ref } from 'vue';
        export function useReadings() {
          const items = ref(${JSON.stringify(readings)});
          const context = ref({ sundayCycle: 'A' });
          return { items, context, isLoading: ref(false), error: ref(null), loadForDate: async () => ({ items: items.value, context: context.value }) };
        }`;
    },
  }],
});

const routes = {
  catalog: '/prayers?category=root',
  office: '/day/2026-03-29/ora/a2-fixture/lectionis',
  readings: '/readings/2026-03-29',
  prayer: '/prayer/rosary-prayer',
};
await server.listen();
console.log(Object.entries(routes).map(([name, path]) => `${name} ${base}${path}`).join('\n'));
if (process.argv.includes('--serve')) {
  await new Promise((resolve) => process.once('SIGINT', resolve));
  await server.close();
  process.exit();
}

const stage = process.env.A2_CAPTURE_STAGE || 'after';
const out = 'audit-evidence/web-ui-accessibility/' + stage;
await mkdir(out, { recursive: true });
const browser = await chromium.launch({ executablePath: process.env.BENCHMARK_BROWSER_PATH });
const reports = [];
const cases = [
  ['catalog', 390, 'light', 1, '.subcategory-link > span:not(.category-icon-glyph), .prayer-title-text, .prayers-page-eyebrow, .prayer-search-input', 'catalog-390'],
  ['office', 1440, 'light', 1, '.office-lection .ora-text [role=tabpanel], .ora-ant p, .ora-ant :is(.ora-antiphon-label,span[style*="color"]), .office-lection [data-office-label]', 'office-1440'],
  ['readings', 390, 'light', 1, '.section-text, .cycle-choice__hint, .reading-set-meta__note, .pill-item', 'readings-bottom-390'],
  ['readings', 320, 'dark', 1.8, '.section-label, .section-text, .cycle-choice__hint, .pill-item', 'readings-320-large-dark'],
  ['office', 768, 'dark', 1, '.ora-ant p, .ora-ant :is(.ora-antiphon-label,span[style*="color"]), .office-lection [data-office-label]'],
  ['office', 768, 'marian', 1, '.ora-ant p, .ora-ant :is(.ora-antiphon-label,span[style*="color"]), .office-lection [data-office-label]'],
  ['readings', 1440, 'marian', 1, '.section-text, .cycle-choice__hint, .reading-set-meta__note, .pill-item'],
  ['prayer', 1440, 'light', 1, '.prayer-text, .prayer-source, .prayer-reading-eyebrow', 'prayer-1440'],
  ['prayer', 768, 'dark', 1, '.prayer-text, .prayer-source'],
  ['prayer', 768, 'marian', 1, '.prayer-text, .prayer-source'],
];
try {
  for (const [view, width, theme, scale, selectors, screenshot] of cases) {
    const context = await browser.newContext({ viewport: { width, height: width < 600 ? 800 : 920 }, reducedMotion: 'reduce', serviceWorkers: 'block' });
    await context.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
    await context.addInitScript(({ theme, scale }) => {
      localStorage.setItem('themePreference', theme);
      localStorage.setItem('fontSizeMultiplier', String(scale));
    }, { theme, scale });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (error) => { errors.push(error.message); console.error(error.message); });
    page.on('console', (message) => { if (message.type() === 'warning') console.warn(message.text()); });
    try {
      console.log(`Checking ${view} at ${width}px, ${theme}, Aa ${scale}`);
      await page.goto(base + routes[view], { waitUntil: 'commit', timeout: 90000 });
      await page.locator(selectors.split(',')[0]).first().waitFor({ timeout: 90000 }).catch(async (error) => {
        console.error((await page.locator('body').innerText()).slice(0, 1000));
        throw error;
      });
      await page.evaluate(() => document.fonts.ready);
      const metrics = await page.evaluate((selectors) => {
        const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
        const rgba = (color) => {
          canvas.clearRect(0, 0, 1, 1);
          canvas.fillStyle = color;
          canvas.fillRect(0, 0, 1, 1);
          return [...canvas.getImageData(0, 0, 1, 1).data];
        };
        const composite = (fg, bg) => fg.slice(0, 3).map((value, i) => (value * fg[3] + bg[i] * (255 - fg[3])) / 255);
        const luminance = (rgb) => rgb.reduce((sum, value, i) => {
          const s = value / 255;
          return sum + [0.2126, 0.7152, 0.0722][i] * (s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4);
        }, 0);
        return Object.fromEntries(selectors.split(', ').map((selector) => {
          const el = document.querySelector(selector);
          if (!el) return [selector, null];
          const style = getComputedStyle(el);
          const backgrounds = [];
          for (let node = el; node; node = node.parentElement) backgrounds.push(rgba(getComputedStyle(node).backgroundColor));
          const bg = backgrounds.reduceRight((under, over) => composite(over, under), [255, 255, 255]);
          const fg = composite(rgba(style.color), bg);
          const levels = [luminance(bg), luminance(fg)].sort((a, b) => b - a);
          return [selector, {
            size: parseFloat(style.fontSize), weight: style.fontWeight, lineHeight: style.lineHeight,
            measure: el.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight),
            color: style.color, background: bg.map(Math.round), contrast: +((levels[0] + .05) / (levels[1] + .05)).toFixed(2),
          }];
        }));
      }, selectors);
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      let bottom;
      if (screenshot === 'office-1440') {
        await page.locator('.office-lection').first().evaluate((el) => {
          window.scrollBy(0, el.getBoundingClientRect().top - 80);
        });
      }
      if (screenshot === 'readings-bottom-390') {
        await page.locator('.readings-feedback a').last().focus();
        await page.keyboard.press('End');
        await page.waitForFunction(() => window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 1);
        bottom = await page.evaluate(() => {
          const dock = document.querySelector('.pill-nav-outer').getBoundingClientRect();
          const link = document.querySelector('.readings-feedback a').getBoundingClientRect();
          const top = document.querySelector('.back-to-top')?.getBoundingClientRect();
          const lastText = [...document.querySelectorAll('.section-text')].at(-1).getBoundingClientRect();
          return {
            linkGap: dock.top - link.bottom, backToTopGap: top ? dock.top - top.bottom : null,
            linkToBackToTopGap: top ? top.top - link.bottom : null,
            lastTextGap: dock.top - lastText.bottom,
          };
        });
        await page.keyboard.press('Tab');
        if (stage === 'after') {
          assert.ok(bottom.linkGap >= 0);
          assert.ok(bottom.backToTopGap >= 0);
          assert.ok(bottom.linkToBackToTopGap >= 0);
          assert.ok(bottom.lastTextGap >= 0);
          await page.getByRole('button', { name: 'Знайсці літургічны дзень' }).focus();
          await page.keyboard.press('Tab');
          await page.keyboard.press('Tab');
          const date = page.getByRole('button', { name: 'Выбраць дату', exact: true });
          assert.equal(await date.evaluate((el) => el.matches(':focus-visible') && getComputedStyle(el).outlineWidth === '2px'), true);
          await page.keyboard.press('Enter');
          await page.getByRole('dialog').waitFor();
          await page.keyboard.press('Escape');
          await page.getByRole('dialog').waitFor({ state: 'hidden' });
        }
      }
      reports.push({ view, width, theme, scale, overflow, metrics, bottom, errors });
      if (screenshot) await page.screenshot({ path: `${out}/${screenshot}.png`, animations: 'disabled' });
      if (stage === 'after') {
        assert.ok(overflow <= 1, `${view}/${width}: horizontal overflow ${overflow}px`);
        assert.deepEqual(errors, []);
        if (view === 'catalog') {
          assert.equal(Object.values(metrics)[0].size, 18);
          assert.equal(metrics['.prayer-title-text'].size, 18);
          const search = page.getByRole('searchbox', { name: 'Пошук малітваў' });
          await search.fill('Fixture tagged');
          await page.locator('.prayer-title-text').filter({ hasText: 'Fixture tagged' }).waitFor();
          await page.waitForFunction(() => document.querySelectorAll('.prayer-list-item').length === 1);
        }
        if (screenshot === 'readings-bottom-390') {
          bottom.safeInsetDelta = await page.evaluate(() => {
            const dock = document.querySelector('.pill-nav-row');
            const previous = dock.getBoundingClientRect().bottom;
            document.documentElement.style.setProperty('--app-safe-bottom', '28px');
            return previous - dock.getBoundingClientRect().bottom;
          });
          assert.equal(bottom.safeInsetDelta, 20);
          await page.evaluate(() => localStorage.setItem('readingHighlightsEnabled', 'true'));
          await page.reload({ waitUntil: 'commit' });
          const sentence = page.locator('.reading-sentence').first();
          await sentence.focus();
          await page.keyboard.press('Enter');
          await page.locator('.reading-highlight-bar').waitFor();
          bottom.highlightGap = await page.evaluate(() =>
            document.querySelector('.pill-nav-outer').getBoundingClientRect().top
            - document.querySelector('.reading-highlight-bar').getBoundingClientRect().bottom);
          assert.ok(bottom.highlightGap >= 0);
        }
      }
    } finally {
      await context.close();
    }
  }
  if (stage === 'after') {
    const zoom = await chromium.launchPersistentContext('', {
      executablePath: process.env.BENCHMARK_BROWSER_PATH,
      viewport: null,
      args: ['--window-size=1280,950'],
      serviceWorkers: 'block',
    });
    try {
      const settings = zoom.pages()[0];
      await settings.goto('chrome://settings/appearance');
      await settings.evaluate(() => window.chrome.settingsPrivate.setDefaultZoom(2));
      await zoom.route('**/*', (route) => new URL(route.request().url()).origin === base ? route.continue() : route.abort());
      const page = await zoom.newPage();
      await page.goto(base + routes.readings, { waitUntil: 'commit' });
      await page.locator('.section-text').first().waitFor();
      const metrics = await page.evaluate(() => ({
        zoom: window.devicePixelRatio,
        width: window.innerWidth,
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        labelOverflow: Math.max(...[...document.querySelectorAll('.section-label')].map((el) => el.scrollWidth - el.clientWidth)),
      }));
      await page.getByRole('button', { name: 'Выбраць дату', exact: true }).click();
      await page.getByRole('dialog').waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('dialog').waitFor({ state: 'hidden' });
      reports.push({ view: 'readings-browser-zoom', ...metrics });
      assert.equal(metrics.zoom, 2);
      assert.ok(metrics.overflow <= 1 && metrics.labelOverflow <= 1);
    } finally {
      await zoom.close();
    }
  }
} finally {
  await writeFile(`${out}/measurements.json`, JSON.stringify(reports, null, 2) + '\n');
  await browser.close();
  await server.close();
}
