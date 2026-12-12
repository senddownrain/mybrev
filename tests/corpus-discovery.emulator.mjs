import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { Timestamp } from '@google-cloud/firestore';
import { captureRawArchive, replayRawArchive } from '../scripts/content/publisher/corpus-archive.mjs';
import { collectCorpusReadOnly, firestoreReadTransport } from '../scripts/content/publisher/corpus-discovery.mjs';
import { validateArchivedCorpus } from '../scripts/content/publisher/corpus-local.mjs';
import { planCorpusReadOnly, sameFirestoreReadTime } from '../scripts/content/publisher/corpus-read-plan.mjs';
import { seedPublisherEmulator } from '../scripts/content/publisher/emulator-fixture.mjs';
import { openPublisherEmulator } from '../scripts/content/publisher/emulator-snapshot.mjs';

const fixture = readFileSync(new URL('../outputs/c12b/source-synthetic-input-1.json', import.meta.url));
const approvedSha = 'a'.repeat(64);
const discard = { save() {} };
const archivePath = () => join(process.env.C12B_TEST_RAW_ROOT, 'synthetic-' + randomBytes(8).toString('hex'));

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
  const { db, sealed, port } = await setup(t);
  await db.doc('priestContentControl/accessSetsV2').delete();
  await db.doc('priestContentControl/legacyPrayerTags').delete();
  await db.doc('contentReleaseControl/writers').delete();
  const bodies = [];
  const observed = port((url, options) => {
    bodies.push({ url, body: JSON.parse(options.body), redirect: options.redirect });
    return globalThis.fetch(url, options);
  });
  const archive = archivePath();
  const result = await captureRawArchive(archive, sealed.plan, sealed.planSha256, approvedSha, observed);
  assert.equal(result.status, 'raw-capture-complete');
  assert.equal(result.documents, 81);
  assert.ok(bodies.every(({ url, redirect }) => /:(?:batchGet|runQuery)$/u.test(url) && redirect === 'error'));
  assert.ok(bodies.slice(1).every(({ body }) => sameFirestoreReadTime(body.readTime, result.readTime)));
  assert.ok(bodies.some(({ body }) => body.structuredQuery?.select?.fields
    .map(({ fieldPath }) => fieldPath).join() === '__name__'));
  t.mock.method(globalThis, 'fetch', () => assert.fail('offline validation cannot call Firestore'));
  const dayPages = [];
  await replayRawArchive(archive, result.rawSha256, ({ collection }, { rows }) => {
    if (collection === 'days') dayPages.push(rows.length);
    for (const { path, fields } of rows) if (path === 'protectedPrayers/p-canonical-protected') assert.deepEqual(fields, {});
  });
  assert.deepEqual(dayPages, [4, 4, 4, 0]);
  const verified = await validateArchivedCorpus(archive, result.rawSha256);
  assert.equal(verified.status, 'verified-corpus');
  assert.equal(verified.publishable, false);
  assert.equal(verified.inputInventory.days, 12);
  assert.equal(verified.controlDocumentCount, 5);
  assert.equal(verified.barrierPresent, false);
  assert.equal(verified.legacyTagMarkerPresent, false);
  assert.deepEqual(await validateArchivedCorpus(archive, result.rawSha256), verified);
});

async function observeBudgetStop(t, overrides, { expectedLimits, charged, documents }) {
  const { sealed, port } = await setup(t, overrides);
  const limits = [];
  const observed = port((url, options) => {
    if (url.endsWith(':runQuery')) limits.push(JSON.parse(options.body).structuredQuery.limit);
    return globalThis.fetch(url, options);
  });
  await assert.rejects(collectCorpusReadOnly(sealed.plan, sealed.planSha256, observed, discard), (error) => {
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
    if (queries === 1) return response;
    // The real Emulator executed the read, but the client cannot prove it.
    await response.body?.cancel();
    throw new Error('test response lost');
  });
  const archive = archivePath();
  const outcome = await captureRawArchive(archive, sealed.plan, sealed.planSha256, approvedSha, observed);
  assert.equal(outcome.code, 'unknown-read-result');
  assert.equal(outcome.evidence.worstCaseUnconfirmed, 4);
  assert.equal(outcome.evidence.charged, 22);
  assert.equal(queries, 2);
  assert.deepEqual(readdirSync(archive).sort(), ['0000.raw.json', '0001.raw.json', '0002.raw.json', 'INCOMPLETE.json']);
  await assert.rejects(validateArchivedCorpus(archive, approvedSha), { code: 'raw-incomplete' });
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
  await assert.rejects(collectCorpusReadOnly(sealed.plan, sealed.planSha256, observed, discard), { code: 'snapshot-unproven' });
  assert.equal(queries, 1);
});

test('raw capture retains Firestore wire types and survives repeated local schema failures', async (t) => {
  const { db, sealed, port } = await setup(t);
  const probe = 'capture-probe';
  await db.doc('days/' + probe).create({ id: probe, dataOutsideV1: {
    big: 9223372036854775807n, epoch: new Timestamp(1760000000, 123456000), finite: -0, unusual: Number.NaN,
    bytes: Buffer.from([0, 128, 255]), reference: db.doc('days/advent-w2-d4'),
  } });
  const archive = archivePath();
  const result = await captureRawArchive(archive, sealed.plan, sealed.planSha256, approvedSha, port());
  assert.equal(result.status, 'raw-capture-complete');
  const complete = join(archive, 'RAW_COMPLETE.json');
  const manifest = readFileSync(complete);
  t.mock.method(globalThis, 'fetch', () => assert.fail('local replay cannot call Firestore'));
  let wire;
  await replayRawArchive(archive, result.rawSha256, (_step, { rows }) => {
    const captured = rows.find(({ path }) => path === 'days/' + probe);
    if (captured) wire = captured.fields.dataOutsideV1.mapValue.fields;
  });
  assert.equal(wire.big.integerValue, '9223372036854775807');
  assert.match(wire.epoch.timestampValue, /\.123456Z$/u);
  assert.ok(Object.hasOwn(wire.finite, 'doubleValue'));
  assert.equal(wire.unusual.doubleValue, 'NaN');
  assert.equal(wire.bytes.bytesValue, 'AID/');
  assert.match(wire.reference.referenceValue, /\/documents\/days\/advent-w2-d4$/u);
  await assert.rejects(validateArchivedCorpus(archive, result.rawSha256), { code: 'source-schema' });
  await assert.rejects(validateArchivedCorpus(archive, result.rawSha256), { code: 'source-schema' });
  assert.deepEqual(readFileSync(complete), manifest);
  assert.equal(existsSync(join(archive, 'INCOMPLETE.json')), false);
});

test('a missing public tag control is a local failure after a complete capture', async (t) => {
  const { db, sealed, port } = await setup(t);
  await db.doc('priestContentControl/publicPrayerTags').delete();
  const archive = archivePath();
  const result = await captureRawArchive(archive, sealed.plan, sealed.planSha256, approvedSha, port());
  assert.equal(result.status, 'raw-capture-complete');
  t.mock.method(globalThis, 'fetch', () => assert.fail('local validation cannot call Firestore'));
  await assert.rejects(validateArchivedCorpus(archive, result.rawSha256), { code: 'control-missing' });
});
