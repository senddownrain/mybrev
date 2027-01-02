import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import { chromium } from 'playwright-core';

// Browser invokes only the synthetic caller supplied by the emulator test.
export async function smokeExclusivePanel(call) {
  const server = await createServer({
    configFile: false, plugins: [vue()], cacheDir: 'node_modules/.vite-exclusive',
    resolve: { alias: { '@': fileURLToPath(new URL('../../src', import.meta.url)) } },
    optimizeDeps: { noDiscovery: true, include: ['vue', 'firebase/firestore/lite'] },
    server: { host: '127.0.0.1', port: 4863, strictPort: true },
  });
  let browser;
  try {
    await server.listen();
    browser = await chromium.launch({ executablePath: process.env.BENCHMARK_BROWSER_PATH, headless: true });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.exposeFunction('invoke', data => call(data));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.hostname !== '127.0.0.1') return route.abort();
      if (url.pathname !== '/') return route.continue();
      return route.fulfill({ contentType: 'text/html', body: '<div id="app" class="access-admin"></div>' });
    });
    await page.goto('http://127.0.0.1:4863/');
    const entry = await server.transformRequest('/src/components/admin/accessSets/ExclusivePanel.vue');
    const vuePath = entry.code.match(/from ["']([^"']*\/vue\.js[^"']*)["']/)?.[1];
    assert.ok(vuePath);
    await page.evaluate(async path => {
      const { createApp } = await import(path);
      await import('/src/components/admin/accessSets/accessAdmin.css');
      const { default: Panel } = await import('/src/components/admin/accessSets/ExclusivePanel.vue');
      createApp(Panel, { client: { exclusive: window.invoke } }).mount('#app');
    }, vuePath);
    const click = name => page.getByRole('button', { name, exact: true }).click();
    const select = value => page.getByLabel('Паказаць').selectOption(value);
    const name = value => page.getByLabel('Назва').fill(value);
    await name('UI Prayer');
    await page.getByLabel('Тэкст малітвы').fill('Synthetic body');
    await page.getByLabel('Апублікаваць').check();
    await click('Захаваць');
    await page.getByText('UI Prayer', { exact: true }).waitFor();
    await select('categories');
    await name('UI Book');
    await page.getByLabel('UI Prayer').check();
    await page.getByLabel('Апублікаваць').check();
    await click('Захаваць');
    await page.getByText('UI Book', { exact: true }).waitFor();
    await select('profiles');
    await name('UI Profile');
    await page.getByLabel('UI Book').check();
    await click('Захаваць');
    await page.getByText('UI Profile', { exact: true }).waitFor();
    await select('codes');
    await page.locator('form select').selectOption({ label: 'UI Profile' });
    await page.getByLabel('Пазнака кода').fill('UI code');
    await page.getByLabel('Ліміт актывацый').fill('1');
    await click('Стварыць код');
    await page.getByText('UI code', { exact: true }).waitFor();
    assert.ok(!(await page.locator('body').innerText()).includes('EXCLUSIVE-'));
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await server.close();
  }
}
