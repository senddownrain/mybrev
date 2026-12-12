import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, rmdir, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import test from 'node:test';
import { assertEditorialContent } from '../scripts/liturgy/lib/editorial-publication.mjs';
import { editorialHash } from '../scripts/liturgy/lib/editorial-responsories.mjs';
import { assertReadingsMigrationContent } from '../scripts/liturgy/migrate-readings-sets.mjs';
import { exportCandidate } from '../scripts/export-public-prayers-hosting.mjs';
import { verifyHostingCandidate } from '../scripts/verify-public-prayers-hosting.mjs';
import { prayerImportDiagnostics, sourceToPrayer } from '../scripts/import-prayer-markdown-collection.mjs';
import { publishDraft } from '../scripts/novena/publish.mjs';
import { checkContent, POLICY_VERSION } from '../src/utils/contentPolicy/node.mjs';
import { checkDocumentContent } from '../src/utils/contentPolicy/documents.mjs';
import { publisherDay, rejectedPublisherField as rejectedHtml } from './fixtures/trusted-publisher-content.mjs';

const { laudesAnt1: antiphon, laudesPs1: psalm } = publisherDay;
const invalidMarkdown = '[Месца](#missing)';
const prayer = { title: 'Сінтэтычная малітва', textFormat: 'mybrev-markdown', text: 'Тэставы тэкст.' };
const blockedAt = path => error => error.code === 'content-policy-rejected'
  && error.diagnostics.some(item => item.path === path);

function planFor(after, document = 'days/fixture') {
  const before = '<p>Папярэдні тэкст.</p>';
  return {
    schema: 3, network: false, summary: { readyFields: 1, readyDocuments: 1 },
    documents: [{ document, updateTime: { seconds: 1, nanoseconds: 0 },
      fields: [{ status: 'ready', path: ['laudesAnt1'], field: 'laudesAnt1', updateMask: 'laudesAnt1',
        before, after, beforeSha256: editorialHash(before), afterSha256: editorialHash(after) }] }],
  };
}

test('C1/C3 field contract accepts both Hours fields with exact source and rejects unknown policy and field', () => {
  const record = publisherDay;
  const context = { profile: 'liturgical', stage: 'publish', policyVersion: POLICY_VERSION };
  for (const [field, value] of Object.entries(record)) {
    const result = checkContent({ type: 'html', value, path: `days/fixture-day/${field}` }, context);
    assert.equal(result.ok, true);
    assert.equal(result.policyVersion, POLICY_VERSION);
  }
  assert.equal(checkDocumentContent('days', record, { stage: 'publish' }).checkedFields, 2);
  assert.deepEqual(record, { laudesAnt1: antiphon, laudesPs1: psalm });
  assert.equal(checkDocumentContent('days', record, { stage: 'publish', policyVersion: 'c2-test-only-v1' }).ok, false);
  assert.equal(checkDocumentContent('days', record, { stage: 'publish', fields: ['madeUp'] }).ok, false);
  assert.equal(checkDocumentContent('days', { ...record, laudesPs1: rejectedHtml }, { stage: 'publish' }).ok, false);
  const rejected = checkContent({ type: 'html', value: rejectedHtml, path: 'days/fixture-day/laudesPs1' }, context);
  assert.equal(rejected.ok, false);
  assert.equal(rejected.checkedHtml, undefined);
  assert.equal(rejected.diagnostics[0].code, 'attribute-disallowed');
});

test('editorial plan checks the exact after value without touching source bytes or masks', () => {
  const plan = planFor(antiphon);
  assert.equal(assertEditorialContent(plan), POLICY_VERSION);
  assert.deepEqual(plan, planFor(antiphon));
  assert.throws(() => assertEditorialContent(planFor(rejectedHtml)), blockedAt('laudesAnt1'));
  const nested = { _seasonalVariants: { advent: { laudesAnt1: rejectedHtml, laudesAnt2: null } } };
  assert.equal(checkDocumentContent('liturgicalTemplates', nested, { stage: 'publish' }).diagnostics[0].path,
    '_seasonalVariants.advent.laudesAnt1');
});

test('editorial CLI blocks a stale or rejected plan before creating a receipt or loading credentials', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mybrev-c22-plan-'));
  const planPath = join(dir, 'plan.gz');
  const authPath = join(dir, 'approval.json');
  const receipt = join(dir, 'receipt.json');
  t.after(async () => {
    await Promise.all([planPath, authPath].map(file => unlink(file)));
    await rmdir(dir);
  });
  const script = fileURLToPath(new URL('../scripts/liturgy/future-publish-editorial-v3.mjs', import.meta.url));
  for (const [after, policyVersion, expected] of [
    [antiphon, undefined, /Content policy version mismatch/u],
    [rejectedHtml, POLICY_VERSION, /content-policy-rejected/u],
  ]) {
    const plan = { ...planFor(after, 'liturgicalProperTexts/fixture'), policyVersion,
      compatibility: { policy: 'proper-only-keep-manifest' } };
    const bytes = gzipSync(JSON.stringify(plan));
    await writeFile(planPath, bytes);
    await writeFile(authPath, JSON.stringify({
      project: 'ibreviaryby', action: 'execute', ownerApproved: true, reason: 'Synthetic rejection fixture',
      massRebuildReleaseGateReviewed: true, planSha256: editorialHash(bytes),
    }));
    const run = spawnSync(process.execPath, [script, '--mode', 'execute', '--plan', planPath, '--authorization', authPath,
      '--service-account', join(dir, 'MUST-NOT-BE-READ.json'), '--receipt', receipt], { encoding: 'utf8' });
    assert.notEqual(run.status, 0);
    assert.match(run.stderr, expected);
    assert.doesNotMatch(run.stderr, /MUST-NOT-BE-READ/u);
    await assert.rejects(readFile(receipt), { code: 'ENOENT' });
  }
});

test('trusted readings migration covers raw alternative and verse postimages', () => {
  const plan = { policyVersion: POLICY_VERSION, changes: [{ after: { massReadings: { schema: 1, sets: [{
    id: 'fixture', label: 'Тэст', sections: [
      { kind: 'reading', text: antiphon, alternatives: [{ text: antiphon }] },
      { kind: 'psalm', verses: [psalm, { text: antiphon }] },
    ],
  }] } } }] };
  assert.doesNotThrow(() => assertReadingsMigrationContent(plan));
  const section = plan.changes[0].after.massReadings.sets[0].sections[1];
  section.verses[1].text = rejectedHtml;
  assert.throws(() => assertReadingsMigrationContent(plan), blockedAt('massReadings.sets[0].sections[1].verses[1]'));
  assert.throws(() => assertReadingsMigrationContent({ ...plan, policyVersion: undefined }), /version mismatch/u);
});

test('import gate validates the actual normalized record', () => {
  const convert = text => sourceToPrayer('fixture.md', `# Тэст\n\n${text}`, ['Тэст']);
  const accepted = convert(prayer.text);
  assert.deepEqual(prayerImportDiagnostics([accepted]), []);
  assert.equal(accepted.text, prayer.text);
  assert.equal(prayerImportDiagnostics([accepted, convert(invalidMarkdown)])[0].index, 1);
});

test('strict candidate validates post-projection, preserves an existing file and refuses missing guards', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mybrev-c22-candidate-'));
  const out = join(dir, 'candidate.json');
  t.after(async () => { await unlink(out).catch(() => {}); await rmdir(dir); });
  const prayers = Array.from({ length: 50 }, (_, index) => ({ ...prayer, id: `prayer-${index}` }));
  const collections = { prayers, categories: [{ id: 'category', name: 'Катэгорыя' }],
    protectedPrayers: [{ id: 'protected', text: invalidMarkdown }], protectedCategories: [] };
  assert.equal((await exportCandidate({ collections, out })).policyVersion, POLICY_VERSION);
  const bytes = await readFile(out, 'utf8');
  assert.deepEqual(JSON.parse(bytes).prayers.map(row => row.text), prayers.map(row => row.text));
  assert.equal(verifyHostingCandidate(bytes).prayers, 50);
  prayers[0].text = invalidMarkdown;
  await assert.rejects(exportCandidate({ collections, out }), blockedAt('text'));
  await assert.rejects(exportCandidate({ collections: { ...collections, protectedCategories: undefined }, out }), /inventories/u);
  assert.equal(await readFile(out, 'utf8'), bytes);
});

test('novena trusted CLI validates an inline block before staging either write', async () => {
  const writes = [];
  const draft = { novenaId: 'fixture', template: [{ type: 'inline', kind: 'rubric', text: invalidMarkdown }], days: [] };
  const db = {
    collection: () => ({ doc: id => ({ id }) }),
    runTransaction: work => work({
      getAll: async () => [{ exists: true, data: () => draft }, { exists: false }],
      set: (...args) => writes.push(args),
    }),
  };
  await assert.rejects(publishDraft(db, draft, draft), blockedAt('template[0].text'));
  assert.equal(writes.length, 0);
  draft.template[0].text = prayer.text;
  await publishDraft(db, draft, draft);
  assert.equal(writes.length, 2);
  assert.equal(writes[0][1].template[0].text, prayer.text);
});
