import assert from 'node:assert/strict';
import test from 'node:test';
import * as canonicalApi from '../scripts/content/publisher/canonical.mjs';
import { compareCorpusProfiles } from '../scripts/content/publisher/corpus-comparison.mjs';
import { planCorpusReadOnly, verifyCorpusReadTranscript, verifyPrivateCorpusPayload } from '../scripts/content/publisher/corpus-read-plan.mjs';
import {
  planHostingVersion, prepareHostingVersion, readBackHostingVersion,
} from '../scripts/content/publisher/hosting-version.mjs';
import { preparePlan } from '../scripts/content/publisher/plan.mjs';
import { BARRIER_PATH } from '../scripts/content/publisher/release-barrier.mjs';
import { documentPolicy, V1 } from '../scripts/content/publisher/v1-profile.mjs';
import { createReleaseBuilder } from '../scripts/content/release-builder/builder.mjs';
import { fixtureInput } from '../scripts/content/release-builder/fixture.mjs';
import { LEGACY_HOSTING_ALIAS, objectPath, V1_HOSTING_ALIAS } from '../scripts/content/release-builder/format.mjs';
import { verifyCandidateSync } from '../scripts/content/release-builder/verify.mjs';
import { buildPublicPrayerCatalog } from '../src/utils/publicPrayerCatalog.mjs';

const { digest } = canonicalApi;
const sha = 'a'.repeat(64);
const dayPath = 'days/fixture-day';
const readingPath = 'readings/fixture-readings';
const deferredPrayers = ['catholicby-yearcycle-100107', 'catholicby-yearcycle-100108', 'catholicby-yearcycle-100109'];
const builder = createReleaseBuilder({ canonicalApi, policy: documentPolicy, partitionProfile: 'A' });

function verified(input) {
  const bundle = builder.buildArtifacts(input);
  return verifyCandidateSync({ pointerBytes: Buffer.from(bundle.pointer), aliasBytes: Buffer.from(bundle.alias),
    read: (path) => Buffer.from(path === bundle.descriptors.manifest.path ? bundle.manifest : bundle.objects[path]),
    canonicalApi, partitionProfile: 'A' });
}

test('A/B comparison reads back identical projection and client lookup from both partitions', () => {
  const input = fixtureInput();
  const checked = verified(input);
  const alias = JSON.parse(checked.aliasBytes.toString('utf8'));
  const result = compareCorpusProfiles({ records: checked.records, alias }, {
    publishedAt: checked.manifest.publishedAt, catalogTagRevision: checked.manifest.catalogTagRevision,
  });
  assert.equal(result.lookupParity.sha256, checked.manifest.lookup.sha256);
  assert.equal(result.comparison.A.contentVersion, result.comparison.B.contentVersion);
  assert.ok(result.lookupParity.periodSlots > 0);
});

test('V1 defers only the three named prayers and retains category membership and tags of other rows', () => {
  const input = fixtureInput();
  const category = input.documents['prayerCategories/fixture-category'].data;
  const prayer = input.documents['prayers/fixture-prayer'].data;
  const records = deferredPrayers.map((id) => ({
    id, title: 'Editorial fixture', text: '[Раздзел](#old-section)',
    textFormat: 'mybrev-markdown', categoryId: category.id, tags: ['Дзень'],
  }));
  for (const data of records) {
    input.documents[`prayers/${data.id}`] = { data, revision: 1 };
    input.snapshot.inventory.prayers++;
    category.prayerIds.push(data.id);
  }
  category.tags = ['Дзень'];
  const source = structuredClone(input);
  const candidate = verified(input);
  assert.deepEqual(input, source);
  const alias = JSON.parse(candidate.aliasBytes.toString('utf8'));
  for (const id of deferredPrayers) {
    assert.equal(candidate.records.prayers.has(id), false);
    assert.equal(alias.prayers.some((row) => row.id === id), false);
  }
  assert.deepEqual(candidate.records.prayerCategories.get(category.id).prayerIds, [prayer.id]);
  assert.deepEqual(alias.categories.find((row) => row.id === category.id).prayerIds, [prayer.id]);
  assert.deepEqual(candidate.records.prayerCategories.get(category.id).tags, category.tags);
  assert.deepEqual(candidate.records.prayers.get(prayer.id).prayerTagRefs, prayer.prayerTagRefs);
  const legacy = buildPublicPrayerCatalog({ prayers: [prayer, ...records], categories: [category] });
  assert.ok(deferredPrayers.every((id) => legacy.prayers.some((row) => row.id === id)));
  assert.ok(deferredPrayers.every((id) => legacy.categories[0].prayerIds.includes(id)));

  prayer.text = '[Захаваная малітва](/prayer/fixture-prayer)';
  assert.ok(verified(input));
  prayer.textVersions.be = '[Адкладзеная малітва](/prayer/%63atholicby-yearcycle-100107)';
  assert.throws(() => verified(input), /V1 content links to a deferred prayer/u);
  const otherId = 'catholicby-yearcycle-fixture-unlisted';
  input.documents[`prayers/${otherId}`] = { data: { ...records[0], id: otherId }, revision: 1 };
  input.snapshot.inventory.prayers++;
  delete prayer.textVersions.be;
  assert.throws(() => verified(input), /C2 policy rejected content/u);
});

test('V1 defers only named Proper records and blocks new active references to them', () => {
  const input = fixtureInput();
  const collection = 'liturgicalProperTexts';
  const proper = input.documents[collection + '/fixture-proper'].data;
  const scaffold = '01-09-bl-bronislawa-grodno';
  const authored = '05-07-our-lady-trakai-sanctuary';
  for (const [id, _scaffold, _celebrationId] of [
    [scaffold, true, 'missing-fixture'],
    [authored, false, 'missing-fixture'],
    ['unlisted-scaffold', true, 'fixture-celebration'],
  ]) {
    input.documents[collection + '/' + id] = { revision: 1, data: { ...proper, id, _scaffold, _celebrationId } };
    input.snapshot.inventory[collection]++;
  }
  const source = structuredClone(input);
  const result = verified(input);
  assert.deepEqual(input, source);
  for (const id of [scaffold, authored]) assert.equal(result.records[collection].has(id), false);
  assert.ok(result.records[collection].has('unlisted-scaffold'));
  input.documents[collection + '/unlisted-scaffold'].data._celebrationId = 'missing-fixture';
  assert.throws(() => verified(input), /Missing public dependency in liturgicalCelebrations/u);
  input.documents[collection + '/unlisted-scaffold'].data._celebrationId = 'fixture-celebration';
  input.documents['liturgicalCelebrations/fixture-celebration'].data.daysRef.dayIds.push(scaffold);
  assert.throws(() => verified(input), /Missing public day dependency/u);
});

test('V1 repairs only the missing Bobola link and preserves the second explicit reading link', () => {
  const input = fixtureInput();
  const alternate = '16-05-sv-andrei-bobola-minsk-mohilev';
  const retired = '16-05-sv-andrei-bobola-vitebsk';
  const replacement = '16-05-sv-andrei-bobola-minsk-mohilev--vitebsk';
  const proper = input.documents['liturgicalProperTexts/fixture-proper'].data;
  input.documents['liturgicalProperTexts/' + replacement] = {
    revision: 1, data: { ...proper, id: replacement, _date: '16.05', _place: 'vitebsk', _rank: 'memoria' },
  };
  input.snapshot.inventory.liturgicalProperTexts++;
  input.documents['days/' + alternate] = { revision: 1, data: { ...input.documents[dayPath].data, id: alternate, _date: '16.05' } };
  input.snapshot.inventory.days++;
  const reading = input.documents[readingPath].data;
  Object.assign(reading, { _date: '16.05', _dayIds: [alternate, retired] });
  const source = structuredClone(input);
  const result = verified(input);
  assert.deepEqual(input, source);
  const row = result.records.readings.get(reading.id);
  assert.deepEqual(row._dayIds, [alternate, replacement]);
  assert.deepEqual(row.massReadings, reading.massReadings);
  const candidate = builder.buildArtifacts(input);
  const lookup = JSON.parse(candidate.objects[objectPath(result.manifest.lookup.sha256)]);
  assert.ok(lookup.entries.some(([selector, ids]) => selector[0] === 'readings' && selector[1] === 'dayId'
    && selector[2] === replacement && ids.includes(reading.id)));
  reading._dayIds = [retired];
  assert.throws(() => verified(input), /Missing public day dependency/u);
});

test('V1 defers the exact Lahishyn reading with its Proper while retaining other readings of the date', () => {
  const input = fixtureInput();
  const id = '22-08-our-lady-lahishyn-pinsk';
  const fixture = input.documents[readingPath].data;
  const reading = { id, _date: '22.08', _dayId: id, massReadings: fixture.massReadings };
  input.documents['readings/' + id] = { revision: 1, data: reading };
  input.snapshot.inventory.readings++;
  fixture._date = reading._date;
  const source = structuredClone(input);
  const result = verified(input);
  assert.deepEqual(input, source);
  assert.equal(result.records.readings.has(id), false);
  assert.equal(result.records.readings.get(fixture.id)._date, '22.08');
  reading._dayIds = [fixture._dayId];
  assert.throws(() => verified(input), /Missing public day dependency/u);
});

test('calendar dependencies resolve reader-supported notes and exact Proper reading links', () => {
  const input = fixtureInput();
  const celebration = input.documents['liturgicalCelebrations/fixture-celebration'].data;
  const note = input.documents['liturgicalOrdoNotes/fixture-note'].data;
  celebration.feastCode = 'feast-fixture-code';
  note.selector = { type: 'celebration', celebrationId: 'fixture-code' };
  input.documents[readingPath].data._dayIds.push('fixture-proper');
  assert.ok(verified(input));
  note.selector = { type: 'relative', celebrationId: 'holythursday', offsetDays: 0 };
  assert.ok(verified(input));
  note.selector = { type: 'celebration', celebrationId: 'holythursday' };
  assert.throws(() => verified(input), /Missing public dependency in liturgicalCelebrations/u);
  note.selector = { type: 'relative', celebrationId: 'holythursday', offsetDays: 0 };
  input.documents[readingPath].data._dayIds.push('missing-proper');
  assert.throws(() => verified(input), /Missing public day dependency/u);
});

test('Wave 2 keeps obsolete day and Proper by ID only and keeps its non-editorial field choices', () => {
  const input = fixtureInput();
  for (const [path, from] of [[dayPath, 'laudesAnt1'], ['liturgicalProperTexts/fixture-proper', 'vesper1Ant1']]) {
    Object.assign(input.documents[path].data, { _obsolete: true, _obsoleteReason: 'private fixture note', _fromDayFields: [from] });
  }
  const result = verified(input);
  for (const [collection, id] of [['days', 'fixture-day'], ['liturgicalProperTexts', 'fixture-proper']]) {
    const row = result.records[collection].get(id);
    assert.equal(row._obsolete, true);
    assert.equal(Object.hasOwn(row, '_obsoleteReason'), false);
    assert.equal(row._fromDayFields.length, 1);
    assert.equal(result.manifest.collections[collection].count, input.snapshot.inventory[collection]);
  }
  const lookup = JSON.parse(builder.buildArtifacts(input).objects[
    'objects/' + result.manifest.lookup.sha256 + '.json']);
  assert.ok(!lookup.entries.some(([selector, ids]) => ['days', 'liturgicalProperTexts'].includes(selector[0])
    && ids.some((id) => ['fixture-day', 'fixture-proper'].includes(id))));
});

test('disabled calendar entries are omitted and missing reading weeks preserve other selectors', () => {
  const input = fixtureInput();
  input.documents['liturgicalDioceseOverrides/fixture-diocese'].data.enabled = false;
  input.documents['liturgicalYearOverrides/fixture-transfer'].data.enabled = false;
  delete input.documents[readingPath].data._periodWeekNumber;
  const result = verified(input);
  for (const name of ['liturgicalDioceseOverrides', 'liturgicalYearOverrides']) {
    assert.equal(result.manifest.collections[name].count, 0);
    assert.equal(input.snapshot.inventory[name], 1);
  }
  const lookup = JSON.parse(builder.buildArtifacts(input).objects['objects/' + result.manifest.lookup.sha256 + '.json']);
  assert.ok(lookup.entries.some(([selector, ids]) => selector[0] === 'readings' && selector[1] === 'date'
    && ids.includes('fixture-readings')));
  assert.ok(!lookup.entries.some(([selector, ids]) => selector[0] === 'readings' && selector[1] === 'period'
    && ids.includes('fixture-readings')));
});

test('Wave 2 blocks reader-divergent source shapes even when a day has a valid date', () => {
  for (const [path, patch, error] of [
    [readingPath, { _obsolete: true }, /obsolete readings/iu],
    [dayPath, { _periodType: 'advent', _periodWeekNumber: '2', _dayOfWeek: 3 }, /mixed day period/iu],
    [dayPath, { _periodType: 'advent', _periodWeekNumber: 2, _dayOfWeek: 3, _feast: 'fixture' }, /feast and period/iu],
  ]) {
    const input = fixtureInput();
    Object.assign(input.documents[path].data, patch);
    assert.throws(() => builder.buildArtifacts(input), error);
  }
});

test('Publisher blocks conflicting period days and retired canonical direct IDs', () => {
  const input = fixtureInput();
  const alias = input.documents['days/fixture-string'].data;
  alias._dayOfWeek = '3';
  assert.throws(() => verified(input), /Conflicting period days/u);
  alias._obsolete = true;
  assert.ok(verified(input));

  const day = input.documents['days/fixture-numeric'];
  delete input.documents['days/fixture-numeric'];
  day.data.id = 'advent-w2-d3';
  input.documents['days/advent-w2-d3'] = day;
  input.documents[readingPath].data._dayIds = ['fixture-day', day.data.id];
  assert.ok(verified(input));
  const { _periodType, _periodWeekNumber, _dayOfWeek } = day.data;
  for (const key of ['_periodType', '_periodWeekNumber', '_dayOfWeek']) delete day.data[key];
  day.data._date = '10.12';
  alias._obsolete = false;
  assert.throws(() => verified(input), /Conflicting period days/u);
  alias._obsolete = true;
  Object.assign(day.data, { _periodType, _periodWeekNumber, _dayOfWeek });
  delete day.data._date;
  day.data._obsolete = true;
  assert.throws(() => verified(input), /Retired canonical period day/u);
});

test('reader-supported nullable section metadata and needs-review transfers retain their source values', () => {
  const input = fixtureInput();
  input.documents[readingPath].data.alleluia = { bible: null, verse: '<p>Fixture verse.</p>' };
  const transfer = input.documents['liturgicalYearOverrides/fixture-transfer'].data;
  transfer.source = 'auto-transfer';
  transfer.status = 'needs-review';
  const result = verified(input);
  assert.equal(result.records.readings.get('fixture-readings').alleluia.bible, null);
  assert.equal(result.records.liturgicalYearOverrides.get('fixture-transfer').status, 'needs-review');
});

test('calendar bounds, weekday antiphons and reference-only Propers survive verified projection', () => {
  const input = fixtureInput();
  const day = input.documents[dayPath].data;
  Object.assign(day, { monday: '<p>А.</p><p>Б.</p><p>В.</p>', laudesAnt2: null });
  const celebration = input.documents['liturgicalCelebrations/fixture-celebration'].data;
  Object.assign(celebration, { validFrom: '2027-12-09', validUntil: '2029-12-09', contentStatus: { proper: 'missing' } });
  const proper = input.documents['liturgicalProperTexts/fixture-proper'].data;
  delete proper.vesper1Ant1;
  proper._contentStatus = { hours: 'common-only' };
  const { records } = verified(input);
  assert.equal(records.days.get('fixture-day').monday, day.monday);
  assert.equal(records.days.get('fixture-day').laudesAnt2, null);
  assert.equal(records.liturgicalCelebrations.get('fixture-celebration').validFrom, celebration.validFrom);
  assert.equal(records.liturgicalCelebrations.get('fixture-celebration').validUntil, celebration.validUntil);
  assert.equal(records.liturgicalCelebrations.get('fixture-celebration').contentStatus.proper, 'missing');
  assert.equal(records.liturgicalProperTexts.get('fixture-proper')._defaultTemplate, 'fixture-common');
  proper.vesper1Ant1 = '<script>run()</script>';
  assert.throws(() => verified(input));
  delete proper.vesper1Ant1;
  proper._contentStatus.hours = 'day-fallback';
  assert.throws(() => verified(input));
  proper._contentStatus.hours = 'common-only';
  proper._templates = [proper._defaultTemplate = 'missing-fixture-common'];
  assert.throws(() => verified(input), /Missing public dependency/);
});

test('Publisher accepts a text-free optional memorial with explicit current-day fallback', () => {
  const input = fixtureInput();
  const proper = input.documents['liturgicalProperTexts/fixture-proper'].data;
  delete proper.vesper1Ant1;
  delete proper._defaultTemplate;
  delete proper._templates;
  proper._contentStatus = { hours: 'day-fallback' };
  const celebration = input.documents['liturgicalCelebrations/fixture-celebration'].data;
  assert.throws(() => verified(input));
  celebration.rank = 'memoria-ad-libitum';
  proper._rank = celebration.rank;
  assert.equal(verified(input).records.liturgicalProperTexts.get('fixture-proper')._contentStatus.hours, 'day-fallback');
  proper._fieldRules = { laudesAnt1: { source: 'common' } };
  assert.throws(() => verified(input));
});

test('a read-only transcript binds all pages and cannot turn an incomplete snapshot into a full capture', () => {
  const { plan, planSha256 } = planCorpusReadOnly({
    target: { projectId: 'demo-read-plan', databaseId: '(default)' },
    implementation: sha,
    limits: { pageSize: 1, maxDocuments: 20, maxPages: 20, maxReadUnits: 40, maxPrivateBytes: 512, maxMilliseconds: 30000 },
    estimates: { sourceDocuments: 1, guardDocuments: 1 },
  });
  assert.equal(plan.estimatedReads, 38);
  const readTime = '2026-12-10T00:00:00.000123Z';
  const observed = { readTime, updateTime: readTime, exists: true, sha256: sha };
  const controlReads = Object.fromEntries(plan.controls.map((path) => [path, { ...observed }]));
  controlReads[BARRIER_PATH].data = { schemaVersion: 1, revision: 3, fence: 5, owner: null, directWritesFrozen: false };
  controlReads[BARRIER_PATH].sha256 = digest(controlReads[BARRIER_PATH].data);
  controlReads['contentManifest/current'].data = { collections: { days: {} } };
  const pages = plan.queries.flatMap(({ collection }) => collection === 'days' ? [
    { collection, cursor: null, readTime, rows: [{ id: 'one', updateTime: readTime, sha256: sha }] },
    { collection, cursor: 'one', readTime, rows: [] },
  ] : [{ collection, cursor: null, readTime, rows: [] }]);
  const capture = { readTime, target: plan.target, elapsedMs: 200, storedPrivateBytes: 350, controlReads, pages };
  assert.equal(verifyCorpusReadTranscript(plan, planSha256, capture).documentCount, 1);
  const legacy = structuredClone(capture);
  legacy.controlReads['priestContentControl/accessSetsV2'] = { readTime, exists: false };
  assert.equal(verifyCorpusReadTranscript(plan, planSha256, legacy).controlDocumentCount, plan.controls.length - 1);
  assert.throws(() => verifyCorpusReadTranscript(plan, sha, capture), /approval/iu);
  for (const mutate of [
    (copy) => copy.pages.splice(copy.pages.findIndex(({ cursor }) => cursor === 'one'), 1),
    (copy) => { copy.pages[0].readTime = '2026-12-10T00:00:00.000124Z'; },
    (copy) => { copy.storedPrivateBytes = 513; },
    (copy) => { copy.controlReads['contentManifest/days'].exists = false; },
  ]) {
    const copy = structuredClone(capture);
    mutate(copy);
    assert.throws(() => verifyCorpusReadTranscript(plan, planSha256, copy));
  }
  const payload = {
    controls: Object.fromEntries(plan.controls.map((path) => [path, controlReads[path].data ?? {}])),
    records: { 'days/one': { laudesAnt1: '<p>Fixture.</p>' } },
  };
  capture.storedPrivateBytes = Buffer.byteLength(canonicalApi.canonical(payload));
  assert.ok(capture.storedPrivateBytes > 0);
  const payloadLimits = { ...plan.limits, maxPrivateBytes: capture.storedPrivateBytes };
  const approved = planCorpusReadOnly({ ...plan, limits: payloadLimits });
  pages.find(({ collection }) => collection === 'days').rows[0].sha256 = digest(payload.records['days/one']);
  for (const [path, data] of Object.entries(payload.controls)) controlReads[path].sha256 = digest(data);
  assert.equal(verifyPrivateCorpusPayload(approved.plan, approved.planSha256, capture, payload).status,
    'bytes-verified-owner-gate-pending');
  payload.records['days/one'].laudesAnt1 = '<p>Changed.</p>';
  assert.throws(() => verifyPrivateCorpusPayload(approved.plan, approved.planSha256, capture, payload), /source digest/iu);
});

const asBuffers = (cdn) => Object.fromEntries(Object.entries(cdn.files).map(([path, text]) => [path, Buffer.from(text)]));
function hostingExample() {
  const snapshot = V1.bootstrap('v1-hosting');
  const baselineFiles = asBuffers(snapshot.cdn);
  const baseline = JSON.parse(baselineFiles[V1_HOSTING_ALIAS]);
  baseline.prayers.push(...deferredPrayers.map((id) => ({ id, title: 'Legacy fixture', text: 'Public legacy prayer' })));
  baselineFiles[LEGACY_HOSTING_ALIAS] = Buffer.from(JSON.stringify(baseline));
  const task = { schemaVersion: 1, edits: [
    { kind: 'set', path: dayPath, field: 'laudesAnt1', value: '<p>Hosting fixture.</p>' },
  ] };
  const sealed = preparePlan(snapshot, task, sha, undefined, null, V1);
  const input = {
    target: { siteId: 'demo-hosting', channel: 'preview' }, baselineVersion: 'version1',
    baselineFiles, candidateFiles: asBuffers(sealed.candidate.cdn),
    publisherPlan: sealed.plan, publisherSha: sealed.approvedSha, partitionProfile: 'A',
  };
  const approval = planHostingVersion(input);
  return { input, approval, tree: prepareHostingVersion(approval.manifest, approval.planSha256,
    input.baselineFiles, input.candidateFiles, input.publisherPlan) };
}

test('Hosting preparation preserves the previous immutable version and requires both exact approvals', () => {
  const { input, approval, tree } = hostingExample();
  for (const [path, bytes] of Object.entries(input.baselineFiles)) {
    if (path.includes('/objects/') || path.includes('/releases/')) assert.ok(tree[path].equals(bytes));
  }
  assert.throws(() => prepareHostingVersion(approval.manifest, sha,
    input.baselineFiles, input.candidateFiles, input.publisherPlan), /approval/iu);
  assert.throws(() => planHostingVersion({ ...input, publisherPlan: { ...input.publisherPlan, stateId: 'v1-other' } }),
    /reviewed version/iu);
  const alias = V1_HOSTING_ALIAS;
  const corrupted = { ...input.candidateFiles, [alias]: Buffer.concat([input.candidateFiles[alias], Buffer.from('\n')]) };
  assert.throws(() => planHostingVersion({ ...input, candidateFiles: corrupted }));
  assert.ok(tree[LEGACY_HOSTING_ALIAS].equals(input.baselineFiles[LEGACY_HOSTING_ALIAS]));
  const legacyIds = JSON.parse(tree[LEGACY_HOSTING_ALIAS]).prayers.map(({ id }) => id);
  const v1Ids = JSON.parse(tree[alias]).prayers.map(({ id }) => id);
  assert.deepEqual(legacyIds.filter((id) => !v1Ids.includes(id)), deferredPrayers);
  assert.throws(() => planHostingVersion({ ...input, candidateFiles: { ...input.candidateFiles,
    [LEGACY_HOSTING_ALIAS]: input.candidateFiles[alias] } }), /Unapproved candidate artifact paths/u);
});

test('Hosting readback refuses truncation, redirects, unexpected paths and version drift', async () => {
  const { approval, tree } = hostingExample();
  const { manifest, planSha256 } = approval;
  const current = { ...manifest.target, versionId: 'version2', contentPaths: Object.keys(tree) };
  const transport = {
    versionId: 'version2', observeVersion: async () => current,
    readBytes: async (_target, path, { maxBytes }) => {
      assert.equal(tree[path].length, maxBytes);
      return { status: 200, path, bytes: tree[path], redirected: false };
    },
  };
  assert.equal((await readBackHostingVersion(manifest, planSha256, transport)).status, 'bytes-verified');
  const read = async (fn) => readBackHostingVersion(manifest, planSha256, { ...transport, ...fn });
  await assert.rejects(read({ observeVersion: async () => ({ ...current, contentPaths: [...current.contentPaths, 'unexpected'] }) }),
    /namespace/iu);
  await assert.rejects(read({ readBytes: async (_target, path) => ({ status: 200, path, bytes: tree[path].subarray(1), redirected: false }) }),
    /exact approved bytes/iu);
  await assert.rejects(read({ readBytes: async (_target, path) => ({ status: 200, path, bytes: tree[path], redirected: true }) }),
    /exact approved bytes/iu);
  let versionReads = 0;
  await assert.rejects(read({ observeVersion: async () => (++versionReads === 1 ? current : { ...current, versionId: 'other' }) }),
    /version/iu);
});
