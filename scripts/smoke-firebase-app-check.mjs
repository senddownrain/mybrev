import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const siteKey = 'local-test-enterprise-site-key';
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
    resolveId(id) { return id === '/__app_check_sdk.js' ? '\0app-check-sdk' : null; },
    load(id) { return id === '\0app-check-sdk' ? 'export { initializeApp } from "firebase/app";' : null; },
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
      return route.fulfill({ contentType: 'application/javascript', body: `
        window.__widgets ??= [];
        window.grecaptcha = { enterprise: {
          ready: fn => fn(),
          render: (id, config) => window.__widgets.push({ id, config }) - 1,
          execute: async index => {
            const { id, config } = window.__widgets[index];
            config.callback();
            return id;
          },
        }};
      ` });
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
} finally {
  await browser?.close();
  await server.close();
}
