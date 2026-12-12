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
  assertOutcome, isAlias, needsColdClient, caseOf, NEGATIVE, VECTORS,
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

for (const item of VECTORS) {
  const row = { id: item.id, client: item.client, reason: item.reason };
  report.vectors.push(row);
  try {
    const cold = needsColdClient(item);
    let previous = { active: null, read: null };
    server.clearFaults();
    if (!cold) {
      server.setSeq(caseOf(item).head.releaseSeq);
      assert.equal((await inNewPage(item.id, update)).status, 'activated');
      previous = await inNewPage(item.id, state);
      assert.equal(previous.active.manifestSha, caseOf(item).head.sha256);
    }
    await server.setOverlay(path.join(NEGATIVE, item.id));
    const mark = server.requests.length;
    const result = await inNewPage(item.id, update);
    row.outcome = result.code ?? result.status;
    row.objectGets = server.requests.slice(mark).filter((request) => request.path.includes('/objects/')).length;
    assertOutcome(item, row);
    server.fault('*', { type: 'reset' });
    const later = await inNewPage(item.id, state);
    if (item.client === 'accept' || isAlias(item)) {
      assert.notEqual(later.active.manifestSha, previous.active.manifestSha);
      assert.ok(later.read.days.length, 'the new generation is readable offline');
      row.generation = 'new';
    } else {
      assert.deepEqual(later, previous, 'the previous generation is unchanged and readable offline');
      row.generation = cold ? 'none' : 'previous kept';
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
