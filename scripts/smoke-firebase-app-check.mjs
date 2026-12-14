import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const siteKey = 'local-test-enterprise-site-key';
const enterpriseStub = `
  window.__widgets = [];
  window.grecaptcha = { enterprise: {
    ready: fn => fn(),
    render: (id, config) => window.__widgets.push({ id, config }) - 1,
    execute: async index => {
      const { id, config } = window.__widgets[index];
      config.callback();
      return id;
    },
  }};
`;
Object.assign(process.env, {
  VITE_FIREBASE_API_KEY: 'demo-key',
  VITE_CONTENT_RELEASE_OPT_IN: '1',
  VITE_FIREBASE_PROJECT_ID: 'demo-app-check',
  VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789012',
  VITE_FIREBASE_APP_CHECK_SITE_KEY: ` ${siteKey} `,
});

const server = await createServer({
  configFile: false,
  envDir: false,
  server: { host: '127.0.0.1', port: 0 },
  optimizeDeps: {
    noDiscovery: true,
    entries: [],
    include: ['firebase/app', 'firebase/app-check', 'firebase/auth', 'firebase/firestore', 'firebase/firestore/lite'],
  },
  plugins: [{
    name: 'app-check-local-harness',
    resolveId(id) {
      if (id === '/__app_check_firestore.js') return '\0app-check-firestore';
      if (id === '/__app_check_sdk.js') return '\0app-check-sdk';
    },
    load(id) {
      if (id === '\0app-check-firestore') return "export { doc, getDoc, getFirestore } from 'firebase/firestore/lite';";
      if (id === '\0app-check-sdk') return 'export { initializeApp } from "firebase/app";';
    },
    configureServer(vite) {
      vite.middlewares.use('/__app_check', (_req, res) => {
        res.setHeader('Content-Type', 'text/html');
        res.end('<!doctype html><title>Local App Check test</title>');
      });
    },
  }],
});
await server.listen();

let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.BENCHMARK_BROWSER_PATH ||
      (process.platform === 'win32' ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : '/usr/bin/google-chrome'),
    headless: true,
  });
  const url = new URL('/__app_check', server.resolvedUrls.local[0]).href;
  const page = await browser.newPage();
  const diagnostics = [];
  page.on('pageerror', (error) => diagnostics.push(error.message));
  page.on('console', (message) => {
    if (['error', 'warning'].includes(message.type())) diagnostics.push(message.text());
  });
  await page.addInitScript(() => {
    const fetch = window.fetch.bind(window);
    window.__exchanges = [];
    window.fetch = async (input, init) => {
      const url = new URL(input, window.location.href);
      if (url.hostname !== 'content-firebaseappcheck.googleapis.com') return fetch(input, init);
      if (!url.pathname.endsWith(':exchangeRecaptchaEnterpriseToken') || url.searchParams.get('key') !== 'demo-key') {
        throw new Error(`Unexpected App Check request: ${url.pathname}`);
      }
      const proof = JSON.parse(init.body).recaptcha_enterprise_token;
      window.__exchanges.push(proof);
      return window.Response.json({ token: `test-token-${proof}`, ttl: '3600s' });
    };
  });
  await page.route('**/*', async (route) => {
    const target = new URL(route.request().url());
    if (target.hostname === '127.0.0.1') return route.continue();
    if (target.href === 'https://www.google.com/recaptcha/enterprise.js') {
      return route.fulfill({ contentType: 'application/javascript', body: enterpriseStub });
    }
    return route.abort();
  });
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { firebaseApp } = await import('/src/plugins/firebase.js');
    const { priestFirebase, priestEditorFirebase } = await import('/src/plugins/priestFirebase.js');
    const { getClientAppCheckToken, initializeClientAppCheck } = await import('/src/plugins/firebaseAppCheck.js');
    const before = document.querySelectorAll('[id^="fire_app_check_"]').length;
    const apps = [firebaseApp, priestFirebase.db.app, priestEditorFirebase.db.app];
    const tokens = await Promise.all(apps.map(getClientAppCheckToken));
    return {
      before,
      names: apps.map((app) => app.name),
      tokens,
      exchanges: window.__exchanges,
      noKey: initializeClientAppCheck(apps[0], '   ') === undefined,
      keys: window.__widgets.map(({ config }) => config.sitekey),
    };
  });
  assert.equal(result.before, 1);
  assert.deepEqual(result.names, ['[DEFAULT]', 'mybrev-priest', 'mybrev-priest-editor']);
  assert.deepEqual(result.keys, [siteKey, siteKey, siteKey]);
  assert.deepEqual(result.tokens, result.names.map((name) => `test-token-fire_app_check_${name}`), diagnostics.join('\n'));
  assert.deepEqual(result.exchanges.sort(), result.names.map((name) => `fire_app_check_${name}`).sort());
  assert.equal(result.noKey, true);

  const onDemand = await page.evaluate(async () => {
    const { firebaseApp } = await import('/src/plugins/firebase.js');
    const { initializeApp } = await import('/__app_check_sdk.js');
    const { getClientAppCheckToken, initializeClientAppCheck } = await import('/src/plugins/firebaseAppCheck.js');
    const app = initializeApp(firebaseApp.options, 'mybrev-public-on-demand');
    const widgets = window.__widgets.length;
    const exchanges = window.__exchanges.length;
    initializeClientAppCheck(app, 'local-test-enterprise-site-key', { onDemand: true });
    const presentBeforeToken = Boolean(document.getElementById('fire_app_check_' + app.name));
    const token = await getClientAppCheckToken(app);
    return {
      presentBeforeToken, token, widgetDelta: window.__widgets.length - widgets,
      exchangeDelta: window.__exchanges.length - exchanges,
    };
  });
  assert.deepEqual(onDemand, {
    presentBeforeToken: false, token: 'test-token-fire_app_check_mybrev-public-on-demand', widgetDelta: 1, exchangeDelta: 1,
  });

  const publicV1 = await browser.newPage();
  const backgroundAttestation = [];
  await publicV1.addInitScript(() => localStorage.setItem('mybrev.contentRelease.mode', 'v1'));
  await publicV1.route('**/*', (route) => {
    const target = new URL(route.request().url());
    if (target.hostname === '127.0.0.1') return route.continue();
    if (/recaptcha|appcheck/u.test(target.href)) backgroundAttestation.push(target.hostname);
    return route.abort();
  });
  await publicV1.goto(url);
  const v1State = await publicV1.evaluate(async () => {
    const { isContentReleaseV1 } = await import('/src/utils/contentRelease/activeMode.js');
    const { getPriestAuth } = await import('/src/plugins/priestFirebase.js');
    const auth = await getPriestAuth();
    await auth.authStateReady();
    return { v1: isContentReleaseV1(), savedUser: Boolean(auth.currentUser) };
  });
  assert.deepEqual(v1State, { v1: true, savedUser: false });
  assert.deepEqual(backgroundAttestation, []);
  await publicV1.close();

  const blocked = await browser.newPage();
  await blocked.route('**/*', (route) =>
    new URL(route.request().url()).hostname === '127.0.0.1' ? route.continue() : route.abort());
  await blocked.goto(url);
  assert.equal(await blocked.evaluate(async () => {
    const { firebaseApp } = await import('/src/plugins/firebase.js');
    const { getClientAppCheckToken } = await import('/src/plugins/firebaseAppCheck.js');
    return (await getClientAppCheckToken(firebaseApp)) === undefined;
  }), true);
  console.log('App Check browser smoke: default, priest, editor, public on-demand, and blocked reCAPTCHA passed');

  const testToken = 'stub-app-check-token';
  async function checkReaderAttestation({ exchangeMs, readMs, outcome }) {
    const context = await browser.newContext({ serviceWorkers: 'block' });
    const exchanges = [];
    const reads = [];
    try {
      await context.route('**/*', async route => {
        const request = route.request();
        const target = new URL(request.url());
        if (target.origin === new URL(url).origin) return route.continue();
        if (target.href === 'https://www.google.com/recaptcha/enterprise.js') {
          return route.fulfill({
            contentType: 'application/javascript',
            body: enterpriseStub,
          });
        }

        const isExchange = target.hostname === 'content-firebaseappcheck.googleapis.com'
          && target.pathname.endsWith(':exchangeRecaptchaEnterpriseToken');
        const isRead = target.hostname === 'firestore.googleapis.com'
          && target.pathname.endsWith('/projects/demo-app-check/databases/(default)/documents:batchGet');
        if (!isExchange && !isRead) return route.abort();

        const headers = {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'POST',
          'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*',
        };
        if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
        const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));
        if (isExchange) {
          exchanges.push(performance.now());
          await delay(exchangeMs);
          return route.fulfill(outcome === 'forbidden'
            ? { status: 403, headers, json: { error: { code: 403, status: 'PERMISSION_DENIED', message: 'App attestation failed.' } } }
            : { headers, json: { token: testToken, ttl: '3600s' } });
        }

        reads.push({ at: performance.now(), verified: request.headers()['x-firebase-appcheck'] === testToken });
        await delay(readMs);
        const [missing] = request.postDataJSON().documents;
        return route.fulfill({ headers, json: [{ missing, readTime: '2026-12-03T08:00:00Z' }] });
      });
      const reader = await context.newPage();
      await reader.goto(url);
      const read = () => reader.evaluate(async () => {
        const { firebaseApp } = await import('/src/plugins/firebase.js');
        const { getDoc, doc, getFirestore } = await import('/__app_check_firestore.js');
        await getDoc(doc(getFirestore(firebaseApp), 'days', 'test'));
      });
      const getCachedToken = () => reader.evaluate(async () => {
        const { firebaseApp } = await import('/src/plugins/firebase.js');
        const { getClientAppCheckToken } = await import('/src/plugins/firebaseAppCheck.js');
        return await getClientAppCheckToken(firebaseApp) ?? null;
      });

      await read();
      assert.equal(reads.length, 1, outcome);
      assert.equal(exchanges.length, 1, outcome);
      assert.equal(reads[0].verified, outcome === 'fast' || outcome === 'within-limit', outcome);

      if (outcome === 'late') {
        assert.ok(reads[0].at < exchanges[0] + exchangeMs, 'first read was held until the late response');
        // Observe persistence before making any more App Check or Firestore calls.
        // Fetching a token here would itself consume the provider's buffered token.
        const saved = await reader.evaluate(async (token) => {
          const database = await new Promise((resolve, reject) => {
            const request = window.indexedDB.open('firebase-app-check-database');
            request.onsuccess = () => resolve(request.result);
            request.onerror = () => reject(request.error);
          });
          try {
            const store = 'firebase-app-check-store';
            const deadline = performance.now() + 10000;
            while (performance.now() < deadline) {
              const entries = await new Promise((resolve, reject) => {
                const request = database.transaction(store).objectStore(store).getAll();
                request.onsuccess = () => resolve(request.result);
                request.onerror = () => reject(request.error);
              });
              if (entries.some(entry => entry.value?.token === token)) return true;
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            return false;
          } finally {
            database.close();
          }
        }, testToken);
        assert.ok(saved, 'SDK persisted the late token without a new consumer');
      } else {
        assert.equal(await getCachedToken(), outcome === 'forbidden' ? null : testToken, outcome);
      }
      await read();
      assert.equal(reads[1].verified, outcome !== 'forbidden', outcome);
      assert.equal(exchanges.length, 1, outcome);

      if (outcome === 'late') {
        await reader.reload();
        await read();
        assert.equal(reads[2].verified, true, 'late token reused after page reload');
        assert.equal(exchanges.length, 1, 'cached SDK token needed no new exchange');
      }
      console.log(outcome + ': ' + JSON.stringify({
        exchangeDelayMs: exchangeMs, firstReadMs: Math.round(reads[0].at - exchanges[0]),
        firstReadVerified: reads[0].verified, laterReadVerified: reads[1].verified,
        exchanges: exchanges.length, reads: reads.length,
      }));
    } finally { await context.close(); }
  }

  for (const scenario of [
    { exchangeMs: 0, readMs: 0, outcome: 'fast' },
    { exchangeMs: 3400, readMs: 0, outcome: 'within-limit' },
    { exchangeMs: 5800, readMs: 1200, outcome: 'late' },
    { exchangeMs: 0, readMs: 0, outcome: 'forbidden' },
  ]) await checkReaderAttestation(scenario);
} finally {
  await browser?.close();
  await server.close();
}
