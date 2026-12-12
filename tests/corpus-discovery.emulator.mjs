import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { collectCorpusReadOnly, firestoreReadTransport } from '../scripts/content/publisher/corpus-discovery.mjs';
import { planCorpusReadOnly, sameFirestoreReadTime } from '../scripts/content/publisher/corpus-read-plan.mjs';
import { seedPublisherEmulator } from '../scripts/content/publisher/emulator-fixture.mjs';
import { openPublisherEmulator } from '../scripts/content/publisher/emulator-snapshot.mjs';

const fixture = readFileSync(new URL('../outputs/c12b/source-synthetic-input-1.json', import.meta.url));

async function setup(t, overrides = {}) {
  const projectId = 'demo-c12b-' + randomBytes(5).toString('hex');
  const db = openPublisherEmulator(projectId);
  t.after(() => db.terminate());
  await seedPublisherEmulator(db, fixture);
  const sealed = planCorpusReadOnly({
    target: { projectId, databaseId: '(default)' },
    implementation: 'a'.repeat(64),
    limits: { pageSize: 4, maxDocuments: 200, maxPages: 80, maxReadUnits: 300, maxPrivateBytes: 1024 * 1024,
      maxMilliseconds: 30000, ...overrides },
    estimates: { sourceDocuments: 0, guardDocuments: 0 },
  });
  const port = (request) => firestoreReadTransport({
    target: sealed.plan.target, origin: 'http://' + process.env.FIRESTORE_EMULATOR_HOST, request,
  });
  return { db, sealed, port };
}

test('Firestore REST returns every page using one readTime and reads only projected guard fields', async (t) => {
  const { sealed, port } = await setup(t);
  const bodies = [];
  const observed = port((url, options) => {
    bodies.push({ url, body: JSON.parse(options.body), redirect: options.redirect });
    return globalThis.fetch(url, options);
  });
  const result = await collectCorpusReadOnly(sealed.plan, sealed.planSha256, observed);
  assert.equal(result.report.documentCount, 76);
  assert.equal(result.report.controlDocumentCount, 8);
  assert.equal(result.report.inventory.days, 12);
  assert.deepEqual(result.capture.pages.filter(({ collection }) => collection === 'days').map(({ rows }) => rows.length), [4, 4, 4, 0]);
  assert.ok(bodies.every(({ url, redirect }) => /:(?:batchGet|runQuery)$/u.test(url) && redirect === 'error'));
  assert.ok(bodies.slice(1).every(({ body }) => sameFirestoreReadTime(body.readTime, result.capture.readTime)));
  assert.ok(bodies.some(({ body }) => body.structuredQuery?.select?.fields
    .map(({ fieldPath }) => fieldPath).join() === '__name__'));
  assert.deepEqual(result.payload.records['protectedPrayers/p-canonical-protected'], {});
});

async function observeBudgetStop(t, overrides, { expectedLimits, charged, documents }) {
  const { sealed, port } = await setup(t, overrides);
  const limits = [];
  const observed = port((url, options) => {
    if (url.endsWith(':runQuery')) limits.push(JSON.parse(options.body).structuredQuery.limit);
    return globalThis.fetch(url, options);
  });
  await assert.rejects(collectCorpusReadOnly(sealed.plan, sealed.planSha256, observed), (error) => {
    assert.equal(error.code, 'budget');
    if (documents !== undefined) assert.equal(error.evidence.documents, documents);
    assert.equal(error.evidence.charged, charged);
    assert.equal(error.evidence.worstCaseUnconfirmed, 0);
    return true;
  });
  assert.deepEqual(limits, expectedLimits);
}

test('Firestore REST discovery counts control documents toward the document cap', async (t) => {
  await observeBudgetStop(t, { maxDocuments: 22 }, { expectedLimits: [4, 4, 4, 3], charged: 33, documents: 22 });
});

test('Firestore REST discovery reserves read units before sending the next page', async (t) => {
  await observeBudgetStop(t, { maxReadUnits: 36 }, { expectedLimits: [4, 4, 4, 4, 2, 1], charged: 36 });
});

test('Firestore REST discovery stops at the page cap before issuing another query', async (t) => {
  await observeBudgetStop(t, { maxPages: 1 }, { expectedLimits: [4], charged: 22, documents: 11 });
});

test('an unknown response is charged at the requested limit and never retried', async (t) => {
  const { sealed, port } = await setup(t);
  let queries = 0;
  const observed = port(async (url, options) => {
    const response = await globalThis.fetch(url, options);
    if (!url.endsWith(':runQuery')) return response;
    queries++;
    // The real Emulator executed the read, but the client cannot prove it.
    await response.body?.cancel();
    throw new Error('test response lost');
  });
  await assert.rejects(collectCorpusReadOnly(sealed.plan, sealed.planSha256, observed), (error) => {
    assert.equal(error.code, 'unknown-read-result');
    assert.equal(error.evidence.worstCaseUnconfirmed, 4);
    assert.equal(error.evidence.charged, 19);
    return true;
  });
  assert.equal(queries, 1);
});

test('a different server readTime invalidates the discovery on the first page', async (t) => {
  const { sealed, port } = await setup(t);
  let queries = 0;
  const observed = port(async (url, options) => {
    const response = await globalThis.fetch(url, options);
    if (!url.endsWith(':runQuery')) return response;
    queries++;
    const lines = await response.json();
    for (const line of lines) line.readTime = '2026-01-01T00:00:00.000000Z';
    return new globalThis.Response(JSON.stringify(lines), { status: 200 });
  });
  await assert.rejects(collectCorpusReadOnly(sealed.plan, sealed.planSha256, observed), { code: 'snapshot-unproven' });
  assert.equal(queries, 1);
});
