import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import test from 'node:test';
import { digest } from '../scripts/content/publisher/canonical.mjs';
import {
  checkPrivateDirectory, cloudDiscoveryProposal, cloudEstimatedMaxUsdMicros, validateCloudApproval,
} from '../scripts/content/publisher/corpus-cloud.mjs';
import { collectCorpusReadOnly, firestoreReadTransport, inspectRawStep } from '../scripts/content/publisher/corpus-discovery.mjs';
import { planCorpusReadOnly } from '../scripts/content/publisher/corpus-read-plan.mjs';
import { BARRIER_PATH } from '../scripts/content/publisher/release-barrier.mjs';
import { capturedSourceRow } from '../scripts/content/publisher/corpus-local.mjs';
import { normalizeOfficeHtml } from '../scripts/content/publisher/corpus-office-html.mjs';

const implementation = 'a'.repeat(64);
const compatibility = JSON.parse(readFileSync(new URL('./fixtures/corpus-compatibility.json', import.meta.url), 'utf8'));

test('local source compatibility preserves wire data and the existing public field contract', () => {
  const day = { _id: { stringValue: 'fixture' } };
  assert.deepEqual(capturedSourceRow('days', 'fixture', day), { id: 'fixture' });
  assert.deepEqual(day, { _id: { stringValue: 'fixture' } });
  assert.throws(() => capturedSourceRow('days', 'different', day), { code: 'legacy-day-id' });
  assert.deepEqual(capturedSourceRow('days', 'fixture', { _feast: { stringValue: '' } }), { id: 'fixture' });
  assert.deepEqual(capturedSourceRow('days', 'fixture', { _feast: { stringValue: 'feast-fixture' } }),
    { id: 'fixture', _feast: 'feast-fixture' });
  const readings = { _calendarDate: { stringValue: '29.02.2024' } };
  assert.deepEqual(capturedSourceRow('readings', 'fixture', readings), { id: 'fixture', _calendarDate: '2024-02-29' });
  assert.throws(() => capturedSourceRow('readings', 'fixture', { _calendarDate: { stringValue: '29.02.2025' } }),
    { code: 'legacy-reading-date' });
  const sections = { psalm: { mapValue: { fields: { text: { nullValue: null }, chorus: { stringValue: 'Synthetic refrain' } } } },
    alleluia: { mapValue: { fields: { text: { stringValue: 'Synthetic prose' } } } } };
  assert.deepEqual(capturedSourceRow('readings', 'fixture', sections), { id: 'fixture', psalm: { chorus: 'Synthetic refrain' },
    alleluia: { text: 'Synthetic prose' } });
  assert.deepEqual(sections.psalm.mapValue.fields.text, { nullValue: null });
  assert.deepEqual(capturedSourceRow('liturgicalCalendarMeta', 'current', { counts: { mapValue: {} },
    sourceSha256: { stringValue: 'fixture' }, revision: { integerValue: '5' } }), { id: 'current', revision: 5 });
  assert.deepEqual(capturedSourceRow('prayers', 'fixture', { sourceDraftId: { stringValue: 'synthetic-draft' },
    source: { stringValue: 'Synthetic attribution' }, priestOnly: { booleanValue: true },
    createdAt: { integerValue: '42' } }), { id: 'fixture', source: 'Synthetic attribution', priestOnly: true, createdAt: 42 });
  assert.deepEqual(capturedSourceRow('prayerCategories', 'fixture', { createdAt: { integerValue: '42' },
    addToNewPrayers: { booleanValue: true }, prayerIds: { arrayValue: { values: [{ stringValue: 'synthetic-ref' }] } },
    effectivePriestOnly: { booleanValue: true } }), { id: 'fixture', prayerIds: ['synthetic-ref'], effectivePriestOnly: true });
});

test('offline Office normalization retains words, emphasis, rubric color and separators', () => {
  const legacy = '<p>Ра\u001fдок<span style="font-style: italic; color: red"><br>Рубрыка.</span></p><hr />';
  const normalized = '<p>Радок<span style="color:#ff0000"><em><br>Рубрыка.</em></span></p><hr />';
  assert.equal(normalizeOfficeHtml(legacy), normalized);
  assert.equal(normalizeOfficeHtml(normalized), normalized);
  assert.equal(normalizeOfficeHtml(compatibility.inlineSpace.legacy), compatibility.inlineSpace.html);
  assert.equal(normalizeOfficeHtml('<p style=”text-align: justify;”>А.</p>'), '<p style="text-align:justify">А.</p>');
  assert.equal(normalizeOfficeHtml('<p><span">А.</span> Б.</p>', { repairOfficeSpans: true }), '<p><span>А.</span> Б.</p>');
  assert.equal(normalizeOfficeHtml('<p  text-align: center;">А.</p>'), '<p style="text-align:center">А.</p>');
  const paragraph = '<p style="text-align: justify; text-indent: 18pt">А.</p>';
  const presentation = '<p style="text-align:justify;text-indent:18pt" data-liturgical-presentation="">А.</p>';
  assert.equal(normalizeOfficeHtml(paragraph), presentation);
  assert.equal(normalizeOfficeHtml(presentation), presentation);
  const font = `<span style="font-size: 11pt; font-family: 'Times New Roman';">А.</span>`;
  assert.equal(normalizeOfficeHtml(font), font.replace('">', '" data-liturgical-presentation="">'));
  assert.equal(normalizeOfficeHtml('<p style="text-indent: 18pt; margin-left: -15px">А.</p>'),
    '<p style="text-indent: 18pt; margin-left: -15px">А.</p>');
  for (const source of [
    '<span"><span>А</span>Б</span>В',
    '<span style="font-style:italic; color:url(example)">А.</span>',
    '<span title="А\u001fБ">Радок.</span>',
  ]) assert.equal(normalizeOfficeHtml(source), source);
});

test('offline reading and attribution migration retains the rendered heading and link label', () => {
  const fields = (text, line) => ({ gospel: { mapValue: { fields: {
    text: { stringValue: text }, italicLines: { arrayValue: { values: [{ stringValue: line }] } },
  } } } });
  const { plain, italicLines, html } = compatibility.reading;
  assert.deepEqual(capturedSourceRow('readings', 'fixture', fields(plain, italicLines[0])).gospel, { text: html });
  assert.deepEqual(capturedSourceRow('readings', 'fixture', fields('<em>Загаловак</em>', 'Загаловак')).gospel,
    { text: '<em>Загаловак</em>', italicLines: ['Загаловак'] });
  const link = '[Крыніца](http://brest.catholic.by/)';
  const source = text => ({ textFormat: { stringValue: 'mybrev-markdown' }, text: { stringValue: text } });
  assert.equal(capturedSourceRow('prayers', 'fixture', source(link)).text, '[Крыніца](https://brestcatholic.by/)');
  assert.equal(capturedSourceRow('prayers', 'fixture', source('`' + link + '`')).text, '`' + link + '`');
});
const evidence = 'b'.repeat(64);
const { plan, planSha256 } = cloudDiscoveryProposal(implementation);
const now = Date.parse('2026-01-01T10:00:00.000Z');
const approved = {
  schemaVersion: 1, plan, planSha256, targetEvidenceSha256: evidence,
  principal: { serviceAccount: 'discovery-reader@example-project.iam.gserviceaccount.com', permissionEvidenceSha256: evidence },
  quota: { availableReadUnits: 7000, observedAt: '2026-01-01T09:55:00.000Z', validUntil: '2026-01-01T10:10:00.000Z', evidenceSha256: evidence },
  privateDirectory: resolve('fictional-private-output'),
};

test('cloud discovery requires an explicit exact SHA binding principal, quota, plan and output', () => {
  const approvalSha = digest(approved);
  assert.equal(validateCloudApproval(approved, approvalSha, { implementation, now }), approved);
  for (const change of [
    { principal: { ...approved.principal, serviceAccount: 'different-reader@example-project.iam.gserviceaccount.com' } },
    { quota: { ...approved.quota, availableReadUnits: 7500 } },
    { privateDirectory: resolve('different-private-output') },
  ]) assert.throws(() => validateCloudApproval({ ...approved, ...change }, approvalSha, { implementation, now }), /separately approved/u);
  assert.throws(() => validateCloudApproval(approved, planSha256, { implementation, now }), /separately approved/u);
});

test('approval cannot override the bound cloud target, code, budget or quota freshness', () => {
  const validate = (envelope, identity = implementation) => validateCloudApproval(envelope, digest(envelope), { implementation: identity, now });
  for (const change of [
    { target: { ...plan.target, databaseId: 'other-db' } },
    { limits: { ...plan.limits, maxReadUnits: 7001 } },
  ]) {
    const changedPlan = { ...plan, ...change };
    assert.throws(() => validate({ ...approved, plan: changedPlan, planSha256: digest(changedPlan) }), /target, budget or implementation/u);
  }
  assert.throws(() => validate(approved, evidence), /implementation/u);
  for (const change of [
    { availableReadUnits: 6999 },
    { observedAt: '2026-01-01T09:40:00.000Z' },
    { validUntil: '2026-01-01T10:00:00.000Z' },
  ]) assert.throws(() => validate({ ...approved, quota: { ...approved.quota, ...change } }), /quota/u);
});

test('cloud discovery rejects private artifact output in the worktree', () => {
  assert.throws(() => checkPrivateDirectory(process.cwd()), /outside the repository/u);
});

test('active Blaze billing covers an exhausted free tier within the approved cost ceiling', () => {
  const paid = { ...approved, principal: { ...approved.principal, expiresAt: '2026-01-01T10:30:00.000Z' }, quota: {
    ...approved.quota, mode: 'blaze-paid', billingEnabled: true, billingEvidenceSha256: evidence, freeReadUnitsRemaining: 0,
    maxSpendUsdMicros: 1_000_000, estimatedMaxUsdMicros: cloudEstimatedMaxUsdMicros,
  } };
  const validate = (envelope) => validateCloudApproval(envelope, digest(envelope), { implementation, now });
  assert.equal(cloudEstimatedMaxUsdMicros, 722950);
  assert.equal(validate(paid), paid);
  for (const change of [
    { billingEnabled: false }, { billingEvidenceSha256: null }, { availableReadUnits: 7001 },
    { estimatedMaxUsdMicros: 0 }, { maxSpendUsdMicros: 722949 }, { maxSpendUsdMicros: 1_000_001 },
  ]) assert.throws(() => validate({ ...paid, quota: { ...paid.quota, ...change } }), /quota|billing/u);
  assert.throws(() => validate({ ...paid, principal: { ...paid.principal, expiresAt: '2026-01-01T10:29:59.999Z' } }),
    /whole approved pass/u);
});

test('Firestore transport caps cumulative response bytes across requests', async () => {
  const target = { projectId: 'demo-c12b-test', databaseId: '(default)' };
  const readTime = '2026-01-01T10:00:00.000Z';
  const path = 'contentReleaseControl/writers';
  const body = JSON.stringify([{ readTime, missing: 'projects/demo-c12b-test/databases/(default)/documents/' + path }]);
  let requests = 0;
  const port = firestoreReadTransport({ target, origin: 'http://127.0.0.1:8894', maxResponseBytes: Buffer.byteLength(body) * 2 - 1,
    request: async () => { requests++; return new globalThis.Response(body); } });
  const budget = { timeoutMs: 1000, maxBytes: Buffer.byteLength(body) };
  assert.deepEqual(await port.readControls([path], null, budget), Buffer.from(body));
  await assert.rejects(port.readControls([path], readTime, budget), { code: 'budget' });
  await assert.rejects(port.readControls([path], readTime, budget), { code: 'budget' });
  assert.equal(requests, 2);
});

test('raw discovery preserves missing controls and completes pagination', async () => {
  const { plan: syntheticPlan, planSha256: syntheticSha } = planCorpusReadOnly({ ...plan,
    target: { projectId: 'demo-c12b-controls', databaseId: '(default)' } });
  const readTime = '2026-01-01T10:00:00.000000Z';
  const requiredPath = 'priestContentControl/publicPrayerTags';
  const documentName = (path) => 'projects/demo-c12b-controls/databases/(default)/documents/' + path;
  const encode = (rows) => Buffer.from(JSON.stringify(rows));
  const observed = {
    target: syntheticPlan.target,
    readControls: (paths) => encode(paths.map((path) => path === requiredPath || path === BARRIER_PATH
      ? { readTime, missing: documentName(path) }
      : { readTime, found: { name: documentName(path), updateTime: readTime, fields: {} } })),
    readPage: () => encode([{ readTime }]),
  };
  const saved = [];
  const result = await collectCorpusReadOnly(syntheticPlan, syntheticSha, observed, { save: (index, bytes) => { saved[index] = bytes; } });
  assert.equal(result.pages, syntheticPlan.queries.length);
  assert.equal(saved.length, result.pages + 2);
  const { rows } = inspectRawStep(syntheticPlan, { kind: 'controls' }, saved[1], readTime);
  assert.deepEqual(rows.find(({ path }) => path === requiredPath), { path: requiredPath, exists: false });
});
