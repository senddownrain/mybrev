/**
 * All shared G1 negative vectors through the client on real Chrome IndexedDB, Web
 * Locks and BroadcastChannel (LOCAL ONLY). Every vector has its own database. After
 * the update a NEW page, with the release origin cut, must read the same generation.
 * Usage: node scripts/content-release/chrome-vectors.mjs
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import {
  aliasCodes, assertOutcome, caseOf, expectedIn, isAlias, NEGATIVE, statesOf, VECTORS,
} from '../../tests/helpers/content-release-vectors.mjs';
import { startFixtureServer } from './fixture-server.mjs';

const executablePath = process.env.BROWSER_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const server = await startFixtureServer({ app: fileURLToPath(new URL('../../', import.meta.url)) });
const browser = await chromium.launch({ executablePath, headless: true });
const context = await browser.newContext();
const foreign = [];
// Interception also turns the HTTP cache off, so vectors cannot influence each other.
await context.route('**/*', (route) => {
  const url = new URL(route.request().url());
  if (url.origin !== server.origin) { foreign.push(url.href); return route.abort(); }
  return route.continue();
});
const report = { scope: 'LOCAL ONLY, SYNTHETIC', browser: browser.version(), vectors: [], failed: [] };

async function inNewPage(id, run) {
  const page = await context.newPage();
  try {
    await page.goto(`${server.origin}/tests/ui/content-release-harness.html?db=${id}`);
    await page.waitForFunction(() => window.harnessReady === true);
    return await page.evaluate(run);
  } finally { await page.close(); }
}
const update = () => window.harness.update();
const state = async () => ({ active: await window.harness.active(), read: await window.harness.snapshot() });

const runs = VECTORS.flatMap((vector) => statesOf(vector).map((start) => ({ item: expectedIn(vector, start), start })));
for (const { item, start } of runs) {
  const row = { id: item.id, start, client: item.client, reason: item.reason };
  const db = `${item.id}-${start}`;
  report.vectors.push(row);
  try {
    let previous = { active: null, read: null };
    server.clearFaults();
    if (start !== 'empty') {
      server.setSeq(caseOf(item).head.releaseSeq);
      assert.equal((await inNewPage(db, update)).status, 'activated');
      previous = await inNewPage(db, state);
      assert.equal(previous.active.manifestSha, caseOf(item).head.sha256);
    }
    if (start === 'cleared') await inNewPage(db, () => window.harness.clearObjects());
    await server.setOverlay(path.join(NEGATIVE, item.id));
    const mark = server.requests.length;
    const result = await inNewPage(db, update);
    row.outcome = result.code ?? result.status;
    const objects = server.requests.slice(mark).map((request) => request.path).filter((file) => file.includes('/objects/'));
    row.objectGets = objects.length;
    assertOutcome(item, row);
    if (isAlias(item)) {
      const code = await inNewPage(db, () => window.harness.aliasError());
      assert.ok(aliasCodes(item).includes(code), item.id + ': unexpected V1 alias result ' + code);
    }
    server.fault('*', { type: 'reset' });
    if (start !== 'installed') {
      assert.deepEqual(await inNewPage(db, () => window.harness.active()), previous.active, 'nothing new is activated');
      row.generation = previous.active ? 'previous kept' : 'none';
      continue;
    }
    const later = await inNewPage(db, state);
    if (item.client === 'accept' || isAlias(item)) {
      assert.notEqual(later.active.manifestSha, previous.active.manifestSha);
      assert.ok(later.read.days.length, 'the new generation is readable offline');
      const removed = caseOf(item).removed.map((file) => `/${file}`);
      assert.ok(!objects.some((file) => removed.includes(file)), 'a removed stored object is not requested');
      row.generation = 'new';
    } else {
      assert.deepEqual(later, previous, 'the previous generation is unchanged and readable offline');
      row.generation = 'previous kept';
    }
  } catch (error) {
    row.error = error.message.slice(0, 400);
    report.failed.push(item.id);
  }
}
report.foreignRequests = foreign.length;
report.status = !report.failed.length && !foreign.length ? 'PASS' : 'FAIL';
if (report.status === 'FAIL') process.exitCode = 1;
console.log(JSON.stringify(report, null, 2));
await browser.close();
await server.close();
