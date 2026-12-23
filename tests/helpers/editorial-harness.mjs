/** The real admin views, theme and public Hours reader over an in-memory database. Never contacts Firebase. */
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import vuetify from 'vite-plugin-vuetify';
import { chromium } from 'playwright-core';
import { applyDocumentChange, EDITORIAL_CHANGES } from '../../src/utils/editorial/changes.mjs';

const root = fileURLToPath(new URL('../..', import.meta.url));
const html = '<!doctype html><html lang="be"><head><meta name="viewport" content="width=device-width"></head><body><div id="app"></div><script type="module" src="/__editor_test_main.js"></script></body></html>';
const main = `
import { createApp } from 'vue';
import { createPinia } from 'pinia';
import { createRouter, createWebHistory } from 'vue-router';
import { VApp, VMain } from 'vuetify/components';
import vuetify from '/src/plugins/vuetify.js';
import '/src/styles/main.scss';
import { useNotifier } from '/src/composables/useNotifier.js';
if (new URLSearchParams(location.search).get('theme') === 'dark') localStorage.setItem('themePreference', 'dark');
const router = createRouter({ history: createWebHistory(), routes: [
 { path: '/admin/office', name: 'AdminOffice', component: () => import('/src/views/admin/OfficeHome.vue') },
 { path: '/admin/changes', name: 'AdminEditorialChanges', component: () => import('/src/views/admin/EditorialChanges.vue') },
 { path: '/admin/day-editor/:id', name: 'AdminDayEditor', component: () => import('/src/views/admin/DayEditor.vue') },
 { path: '/admin/reading-editor/:id', name: 'AdminParsedReadingEditor', component: () => import('/src/views/admin/ParsedReadingEditor.vue') },
 { path: '/day/:day/ora/:id/vesper', component: () => import('/src/components/oras/Vesper.vue') },
 { path: '/day/:day/ora/:id/laudes', component: () => import('/src/components/oras/Laudes.vue') },
 { path: '/admin/:rest(.*)*', name: 'Admin', component: { template: '<p>admin</p>' } },
] });
window.testRouter = router;
const app = createApp({ setup() { return useNotifier(); }, template: '<v-app><v-main><router-view /></v-main><div data-test="notification" :data-color="snackbar.color" style="position:fixed;bottom:0;left:0;font-size:1px;opacity:0">{{ snackbar.text }}</div></v-app>' });
app.component('VApp', VApp).component('VMain', VMain);
app.use(createPinia()).use(router).use(vuetify);
app.mount('#app');
`;
const STUBS = {
  '/src/plugins/firebase.js': 'export const db = {}; export const firebaseApp = {}; export const firestoreCacheRecovery = { recover: () => {}, usesMemoryCache: () => true };',
  '/src/plugins/priestFirebase.js': 'export const getPriestEditorDb = async () => ({}); export const getPriestDb = async () => ({}); export const getPriestEditorFunctions = async () => ({});',
};

export async function openEditorialHarness(documents) {
  const commits = [];
  const errors = [];
  const state = { failCommit: false };
  function apply({ op, path, payload }) {
    if (op === 'delete') { delete documents[path]; return; }
    const data = op === 'update' ? { ...documents[path] } : {};
    for (const [field, value] of Object.entries(payload)) if (value?.__delete) delete data[field]; else data[field] = value;
    documents[path] = data;
  }
  function answer(body) {
    if (body.op === 'get') return documents[body.path] || null;
    if (body.op === 'query') {
      const depth = body.path.split('/').length + 1;
      return Object.entries(documents).filter(([path, data]) => path.startsWith(`${body.path}/`) && path.split('/').length === depth
        && body.filters.every(({ field, op, value }) => (op === '==' ? data[field] === value : op === 'array-contains' && data[field]?.includes?.(value))));
    }
    commits.push(body.writes);
    body.writes.forEach(apply);
    return { ok: true };
  }
  const server = await createServer({
    root, configFile: false, cacheDir: 'node_modules/.vite-day-editor-test', define: { 'process.env': {} }, logLevel: 'error',
    optimizeDeps: { entries: [], noDiscovery: true, include: ['vue', 'vue-router', 'pinia', 'vuetify', 'vuetify/components', '@vueup/vue-quill', 'node-html-parser', 'moment', '@sentry/vue', 'date-fns', 'date-fns/locale', 'markdown-it', 'turndown'] },
    resolve: { dedupe: ['vue', 'pinia'], alias: { '@': `${root}/src`, 'firebase/firestore': `${root}/tests/helpers/day-editor-firestore-double.mjs`, 'firebase/auth': '\0editor-test-auth', 'firebase/functions': '\0editor-test-functions', vue: 'vue/dist/vue.esm-bundler.js' } },
    server: { host: '127.0.0.1', port: 0 },
    plugins: [vue(), vuetify({ autoImport: true }), {
      name: 'local-editor-persistence-test', enforce: 'pre',
      resolveId(id) { if (id === '/__editor_test_main.js') return '\0editor-test-main'; if (['\0editor-test-auth', '\0editor-test-functions'].includes(id)) return id; },
      load(id) {
        if (id === '\0editor-test-main') return main;
        if (id === '\0editor-test-auth') return "export const getAuth = () => ({ currentUser: { uid: 'editor' } });";
        // A page answers for the server through window.testCall; without it every call fails.
        if (id === '\0editor-test-functions') return "export const getFunctions = () => ({}); export const httpsCallable = () => async (body) => { if (!window.testCall) throw Object.assign(new Error('unauthenticated'), { code: 'functions/unauthenticated' }); return { data: await window.testCall(body) }; };";
      },
      transform(_source, id) { return Object.entries(STUBS).find(([path]) => id.split('?')[0].endsWith(path))?.[1]; },
      configureServer(vite) {
        vite.middlewares.use(async (req, res, next) => {
          if (/^\/(?:admin|day)\//u.test(req.url || '')) { res.setHeader('Content-Type', 'text/html'); res.end(html); return; }
          if (req.url !== '/__editor_test_db') { next(); return; }
          let raw = '';
          for await (const part of req) raw += part;
          const body = JSON.parse(raw);
          res.setHeader('Content-Type', 'application/json');
          if (body.op === 'commit' && state.failCommit) { res.statusCode = 500; res.end(JSON.stringify({ error: 'local commit rejected', code: 'unavailable' })); return; }
          res.end(JSON.stringify(answer(body)));
        });
      },
    }],
  });
  await server.listen();
  const browser = await chromium.launch({ executablePath: process.env.BENCHMARK_BROWSER_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
  return {
    documents, commits, errors, state,
    base: `http://127.0.0.1:${server.httpServer.address().port}`,
    async page({ width = 1280, height = 900, timeout = 20000 } = {}) {
      const context = await browser.newContext({ viewport: { width, height } });
      await context.route(/https?:\/\//u, (route) => (['127.0.0.1', 'localhost'].includes(new URL(route.request().url()).hostname) ? route.continue() : route.abort()));
      const page = await context.newPage();
      page.on('pageerror', (error) => { errors.push(error.message); console.log('PAGE ERROR', error.stack); });
      page.on('console', (message) => { if (message.type() === 'error') console.log('BROWSER ERROR', message.text().slice(0, 600)); });
      page.on('dialog', (dialog) => dialog.accept());
      page.setDefaultTimeout(timeout);
      return page;
    },
    pending: () => Object.entries(documents).filter(([path]) => path.startsWith(`${EDITORIAL_CHANGES}/`)).map(([, row]) => row),
    /** What the Publisher does with an approved change, without its release machinery. */
    publish() {
      for (const row of this.pending()) {
        const path = `${row.collection}/${row.documentId}`;
        const next = applyDocumentChange(documents[path] ? { ...documents[path], id: row.documentId } : null, row);
        if (next) { const { id: _id, ...data } = next; documents[path] = data; } else delete documents[path];
        delete documents[`${EDITORIAL_CHANGES}/${row.collection}~${row.documentId}`];
      }
    },
    async close() { await browser.close(); await server.close(); },
  };
}
