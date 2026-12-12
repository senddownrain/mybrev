import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { matchesSnapshotFilters } from '../scripts/lib/firestore-snapshot.mjs';
import { readingQueriesOfPlan } from '../src/utils/ordo/readingsPlan.js';
import { createReleaseBuilder } from '../scripts/content/release-builder/builder.mjs';
import { decodeShard, encodeShard } from '../scripts/content/release-builder/codec.mjs';
import { dependencyRoot, loadDependencies } from '../scripts/content/release-builder/dependencies.mjs';
import { CANARY, fixtureInput } from '../scripts/content/release-builder/fixture.mjs';
import { boundJson, LIMITS, objectPath, partitionOf, releasePath } from '../scripts/content/release-builder/format.mjs';
import { fixtureStore } from '../scripts/content/release-builder/local.mjs';
import { makeLookup, selectorsFor } from '../scripts/content/release-builder/lookup.mjs';
import { compareReleases, parentOf, rollbackCandidate, verifyCandidate } from '../scripts/content/release-builder/verify.mjs';

const sha = (value) => createHash('sha256').update(value).digest('hex');
const dayPath = 'days/fixture-day';
const prayerPath = 'prayers/fixture-prayer';

test('Codec 1 orders IDs and fields by UTF-16 and rejects ambiguous or oversized expansion', () => {
  const first = 'first'.repeat(10);
  const second = 'second'.repeat(10);
  const packet = encodeShard('days', '00', [
    ['2', { id: '2', antiphon: second }],
    ['10', { id: '10', '2': [second, 'short'], '10': first }],
  ]);
  assert.deepEqual(packet.strings, [first, second]);
  assert.deepEqual(decodeShard(packet, JSON.stringify)['10'], { id: '10', '2': [second, 'short'], '10': first });
  assert.throws(() => encodeShard('days', '00', [['x', { id: 'x', antiphon: '\u0001literal' }]]), /literal/iu);
  assert.throws(() => encodeShard('days', '00', [['x', { id: 'x' }], ['x', { id: 'x' }]]), /duplicate/u);
  assert.throws(() => decodeShard({ ...packet, docs: { x: { id: 'y' } } }, JSON.stringify), /ID/u);
  assert.throws(() => decodeShard({ ...packet, codecVersion: 2 }, JSON.stringify), /schema\/codec/u);
  for (const value of ['\u000100', '\u0001-1', '\u000199', '\u0001']) {
    assert.throws(() => decodeShard({ ...packet, docs: { x: { id: 'x', value } } }, JSON.stringify), /reference/u);
  }
  assert.throws(() => decodeShard({ ...packet, strings: [...packet.strings, 'unused'.repeat(10)] }, JSON.stringify), /string table/u);
  assert.throws(() => decodeShard({
    ...packet, strings: ['а'.repeat(100_000)], docs: { x: { id: 'x', items: new Array(30).fill('\u00010') } },
  }, JSON.stringify), /expansion budget/u);
  assert.throws(() => boundJson({ nested: ['translation'] }, 12), /budget/u);
  assert.throws(() => boundJson({ bad: '\uD800' }, 100), /Unicode/u);
  assert.throws(() => boundJson([Number.MAX_SAFE_INTEGER + 1], 100), /number/u);
  assert.throws(() => boundJson(new Array(2), 100), /array/u);
  assert.equal(partitionOf('fixture-day', 6, sha), '0e');
  assert.equal(partitionOf('fixture-day', 5, sha), '07');
});

test('lookup agrees with strict Web query values and reads both direct day links', () => {
  const { documents } = fixtureInput();
  const records = {};
  for (const [path, { data }] of Object.entries(documents)) {
    const [collection] = path.split('/');
    (records[collection] ??= new Map()).set(data.id, data);
  }
  const lookup = new Map(makeLookup(records, JSON.stringify).entries.map(([key, ids]) => [JSON.stringify(key), ids]));
  const equal = (field, value) => ({ field, value });
  const found = (collection, filters) => [...records[collection].values()]
    .filter((record) => matchesSnapshotFilters(record, filters)).map(({ id }) => id);
  const check = (selector, expected) => assert.deepEqual(lookup.get(JSON.stringify(selector)) ?? [], [...new Set(expected)].sort());
  for (const typed of [[2, 3], ['2', '3']]) {
    const [week, weekday] = typed;
    check(['days', 'period', 'advent', week, weekday], found('days', [equal('_periodType', 'advent'),
      equal('_periodWeekNumber', week), equal('_dayOfWeek', weekday)]));
  }
  for (const [collection, selector, field, value] of [
    ['days', 'date', '_date', '09.12'], ['days', 'feast', '_feast', 'feast-fixture'],
    ['liturgicalProperTexts', 'date', '_date', '09.12'], ['liturgicalProperTexts', 'date', '_date', '11.12'],
  ]) check([collection, selector, value], found(collection, [equal(field, value)]));
  // The actual adapter expands feast aliases, null period weeks and both link paths.
  const plan = { options: [{ lookup: [
    { where: { _feast: 'fixture' } }, { where: { _date: '09.12' } },
    { where: { _periodType: 'advent', _periodWeekNumber: [null, 2], _dayOfWeek: 3 } },
  ] }] };
  for (const { field, value } of readingQueriesOfPlan(plan, { dayId: 'fixture-day' })) {
    if (field === '_dayId' || field === '_dayIds') {
      check(['readings', 'dayId', value], [
        ...found('readings', [equal('_dayId', value)]),
        ...found('readings', [{ field: '_dayIds', op: 'array-contains', value }]),
      ]);
    } else if (field === 'period') {
      check(['readings', 'period', value._periodType, value._periodWeekNumber, value._dayOfWeek],
        found('readings', Object.entries(value).map(([field, value]) => equal(field, value))));
    } else {
      check(['readings', field.slice(1), value], found('readings', [equal(field, value)]));
    }
  }
  for (const collection of Object.keys(records)) for (const [id, row] of records[collection]) {
    for (const selector of selectorsFor(collection, row)) assert.ok(lookup.get(JSON.stringify(selector)).includes(id));
  }
});

test('required dependency checks fail before an artifact can be built', () => {
  assert.throws(() => createReleaseBuilder(), /required C1/iu);
  const unavailable = () => { throw new Error('test has no canonicalizer'); };
  const canonicalApi = Object.fromEntries(['canonical', 'parseCanonical', 'sha256', 'digest'].map((name) => [name, unavailable]));
  assert.throws(() => createReleaseBuilder({ canonicalApi }), /required C2/iu);
});

const compatibleFiles = await access(path.join(dependencyRoot(), 'scripts/content/publisher/canonical.mjs')).then(() => true, () => false);
const integration = { skip: !compatibleFiles && process.env.C3_INTEGRATION !== '1' ? 'PINNED C1/C2 SOURCES NOT TESTED' : false };

function memoryReader(bundle, dependencies, options = {}) {
  const manifestPath = bundle.descriptors.manifest.path;
  return verifyCandidate({
    pointerBytes: Buffer.from(bundle.pointer), aliasBytes: Buffer.from(bundle.alias),
    read: (path) => Buffer.from(path === manifestPath ? bundle.manifest : bundle.objects[path] ?? ''),
    ...dependencies, ...options,
  });
}

test('real C1 JCS bytes, A1 fixture compatibility and deterministic artifacts', integration, async () => {
  const dependencies = { ...await loadDependencies(), partitionProfile: 'A' };
  const { canonicalApi } = dependencies;
  const { parseCanonical, canonical } = canonicalApi;
  const root = path.join(dependencyRoot(), 'docs/content-release/fixtures');
  let head = null;
  for (const seq of [1, 2, 3]) {
    const verified = await verifyCandidate({
      pointerBytes: await readFile(path.join(root, 'pointers', `${seq}.json`)), head,
      read: (name) => readFile(path.join(root, name)),
      ...dependencies, expectedCollections: ['days', 'liturgicalCalendarMeta'],
    });
    head = parentOf(verified);
  }
  const builder = createReleaseBuilder(dependencies);
  const input = fixtureInput();
  const bundle = builder.buildArtifacts(input);
  const sorted = { ...input, documents: Object.fromEntries(Object.entries(input.documents).reverse()) };
  assert.deepEqual(builder.buildArtifacts(sorted), bundle);
  assert.deepEqual(builder.buildCanonicalInput(Buffer.from(canonical(input))), bundle);
  for (const descriptor of [
    bundle.descriptors.manifest, bundle.descriptors.pointer, bundle.descriptors.alias, ...bundle.descriptors.objects,
  ]) {
    const text = bundle.objects[descriptor.path] ?? {
      [bundle.descriptors.manifest.path]: bundle.manifest,
      'current.json': bundle.pointer, 'public-prayers-v1.json': bundle.alias,
    }[descriptor.path];
    assert.equal(Buffer.byteLength(text), descriptor.bytes);
    assert.equal(sha(text), descriptor.sha256);
  }
  for (const invalid of ['{"a":1,"a":2}', '\uFEFF{}', '{}\n', '{"a":"\\ud800"}', '{"a":9007199254740992}']) {
    assert.throws(() => parseCanonical(Buffer.from(invalid)));
  }
  assert.throws(() => parseCanonical(Buffer.from([0x22, 0xc3, 0x22])));
  assert.equal(canonical({ 'דּ': 1, '😀': 2, '10': 3, '2': 4 }), '{"10":3,"2":4,"😀":2,"דּ":1}');
});

test('verified public projection excludes canaries, validates nested fields, and blocks incomplete evidence', integration, async () => {
  const dependencies = { ...await loadDependencies(), partitionProfile: 'A' };
  const builder = createReleaseBuilder(dependencies);
  const input = fixtureInput();
  const bundle = builder.buildArtifacts(input);
  for (const output of [bundle.pointer, bundle.manifest, bundle.alias, ...Object.values(bundle.objects)]) {
    assert.ok(!output.includes(CANARY));
    assert.ok(!output.includes('fixture-protected'));
    assert.ok(!output.includes('fixture-canonical'));
  }
  const verified = await memoryReader(bundle, dependencies);
  assert.deepEqual([...verified.records.prayers.keys()], ['fixture-prayer']);
  const alias = JSON.parse(bundle.alias);
  assert.deepEqual(alias.categories[0].prayerIds, ['fixture-prayer']);
  assert.equal(alias.prayers[0].createdAt, 1800000000123);
  assert.equal(alias.categoryComments['fixture-category'].content, 'Public *comment*.');
  assert.equal(alias.prayerTagRefs.prayers['fixture-prayer'][0].id, 'day-tag');
  assert.ok(!Object.hasOwn(alias.prayers[0], 'prayerTagRefs'));
  for (const change of [
    ({ snapshot }) => delete snapshot.guards.exclusions.protectedPrayers,
    ({ snapshot }) => { snapshot.profile = 'full-v1'; snapshot.complete = true; },
    ({ snapshot }) => { snapshot.inventory.days++; },
    ({ documents }) => { documents[dayPath].data.privateNote = 'unexpected'; },
    ({ documents }) => { documents[prayerPath].data.prayerTagRefs[0].privateNote = 'unexpected'; },
    ({ documents }) => { documents[prayerPath].data.categoryId = 'missing'; },
    ({ documents }) => { documents['prayerCategories/fixture-category'].data.parentId = 'fixture-category'; },
    ({ documents }) => { documents['liturgicalOrdoNotes/fixture-note'].data.selector.type = 'unknown'; },
    ({ documents }) => { documents['liturgicalOrdoNotes/fixture-note'].data.selector = { type: 'period-phase', period: 'advent', phase: 'unknown' }; },
    ({ documents }) => { documents['readings/fixture-vigil'].data._massReadingsRef.set = 'missing'; },
  ]) {
    const invalid = structuredClone(input);
    change(invalid);
    assert.throws(() => builder.buildArtifacts(invalid));
  }
});

test('real pinned C2 accepts semantic source bytes and rejects blocked anchors and legacy HTTP', integration, async () => {
  const dependencies = { ...await loadDependencies(), partitionProfile: 'A' };
  const { cases } = await import(pathToFileURL(path.join(dependencyRoot(), 'tests/fixtures/html-content-policy.mjs')).href);
  const builder = createReleaseBuilder(dependencies);
  for (const name of ['Office variant and response', 'duplicate attributes', 'prayer with semantic markup',
    'historical HTTP URL with entity', 'unverified anchor']) {
    const example = cases.find((item) => item.name === name);
    const input = fixtureInput();
    const path = example.profile === 'prayer' ? prayerPath : dayPath;
    const field = example.profile === 'prayer' ? 'text' : 'laudesAnt1';
    const doc = input.documents[path].data;
    doc[field] = example.value;
    if (field === 'text' && example.type !== 'markdown') doc.textFormat = 'legacy-html';
    if (!example.ok) {
      assert.throws(() => builder.buildArtifacts(input), /C2 policy rejected/u);
      continue;
    }
    const verified = await memoryReader(builder.buildArtifacts(input), dependencies);
    const [collection, id] = path.split('/');
    assert.equal(verified.records[collection].get(id)[field], example.value);
  }
  const mismatch = createReleaseBuilder({ ...dependencies, policy: { ...dependencies.policy, POLICY_VERSION: 'unknown' } });
  assert.throws(() => mismatch.buildArtifacts(fixtureInput()), /C2 policy rejected/u);
});

test('generations reuse immutable objects, handle deletion and recheck historical content', integration, async () => {
  const dependencies = { ...await loadDependencies(), partitionProfile: 'A' };
  const builder = createReleaseBuilder(dependencies);
  const initial = await memoryReader(builder.buildArtifacts(fixtureInput()), dependencies);
  const next = await memoryReader(builder.buildArtifacts(fixtureInput(2, parentOf(initial))), dependencies, { head: parentOf(initial) });
  const unchanged = compareReleases(initial, initial);
  assert.equal(unchanged.contentChanged, false);
  assert.equal(unchanged.pointerChanged, false);
  assert.equal(unchanged.deltaBytes, unchanged.pointerBytes);
  assert.deepEqual(initial.manifest.lookup, next.manifest.lookup);
  const delta = compareReleases(initial, next);
  assert.deepEqual(delta.changedCollections, ['days']);
  assert.equal(delta.newObjects.length, 1);
  assert.equal(delta.deltaBytes, delta.pointerBytes + delta.manifestBytes + delta.newObjectBytes);
  const undoInput = fixtureInput(3, parentOf(next), 1);
  const undo = await memoryReader(rollbackCandidate({ builder, historical: initial, head: next, input: undoInput }), dependencies);
  assert.equal(undo.manifest.contentVersion, initial.manifest.contentVersion);
  assert.deepEqual([...undo.objects.keys()].sort(), [...initial.objects.keys()].sort());
  undoInput.snapshot.guards.exclusions.protectedPrayers.push({ id: 'fixture-prayer' });
  assert.throws(() => rollbackCandidate({ builder, historical: initial, head: next, input: undoInput }), /empty public prayer catalog/u);

  const deleted = fixtureInput(5, parentOf(undo));
  delete deleted.documents['days/fixture-string'];
  deleted.snapshot.inventory.days--;
  const remaining = await memoryReader(builder.buildArtifacts(deleted), dependencies, { head: parentOf(undo) });
  assert.ok(!remaining.records.days.has('fixture-string'));
  assert.equal(remaining.records.days.size, initial.records.days.size - 1);
  assert.notDeepEqual(remaining.manifest.lookup, initial.manifest.lookup);
});

test('verified artifacts reject tampering, conflicts and failed local activation', integration, async (t) => {
  const dependencies = { ...await loadDependencies(), partitionProfile: 'A' };
  const { canonicalApi } = dependencies;
  const builder = createReleaseBuilder(dependencies);
  const bundle = builder.buildArtifacts(fixtureInput());
  const first = await memoryReader(bundle, dependencies);
  const nextBundle = builder.buildArtifacts(fixtureInput(2, parentOf(first)));
  const next = await memoryReader(nextBundle, dependencies);
  const read = (file) => Buffer.from(bundle.objects[file] ?? bundle.manifest);
  const target = Object.keys(bundle.objects)[0];
  for (const mutate of [() => Buffer.alloc(0), (buf) => buf.subarray(0, -1), (buf) => Buffer.from(buf).fill(0x20, 0, 1)]) {
    await assert.rejects(memoryReader(bundle, dependencies, { read: (file) => file === target ? mutate(read(file)) : read(file) }),
      /artifact (byte length|SHA-256) mismatch/iu);
  }
  const badManifest = canonicalApi.canonical({ ...first.manifest, schemaVersion: 2 });
  const badHash = canonicalApi.sha256(badManifest);
  await assert.rejects(memoryReader(bundle, dependencies, {
    pointerBytes: Buffer.from(canonicalApi.canonical({ ...first.pointer, manifest: { sha256: badHash, bytes: Buffer.byteLength(badManifest) } })),
    read: (file) => file === releasePath(1, badHash) ? Buffer.from(badManifest) : read(file),
  }), /manifest schema/u);
  await assert.rejects(memoryReader(bundle, dependencies, { head: parentOf(next) }), /older/u);
  await assert.rejects(memoryReader(nextBundle, dependencies, { head: { ...parentOf(next), sha256: '0'.repeat(64) } }), /repeated/iu);
  await assert.rejects(memoryReader(nextBundle, dependencies, { head: { ...parentOf(first), sha256: '0'.repeat(64) } }), /parent/u);
  await assert.rejects(memoryReader(bundle, dependencies, { pointerBytes: Buffer.alloc(LIMITS.pointer + 1) }), /pointer bytes/iu);
  await assert.rejects(memoryReader(bundle, dependencies, { aliasBytes: Buffer.from(bundle.alias.replace('Public prayer', 'Other prayer')) }),
    /alias diverges/iu);

  const output = fileURLToPath(new URL('../outputs/content-release/', import.meta.url));
  await mkdir(output, { recursive: true });
  const dir = await mkdtemp(path.join(output, 'fixture-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const store = fixtureStore(dir, dependencies);
  await store.stage(bundle);
  await store.stage(bundle);
  await store.stage(nextBundle);
  await store.activateFixture(1, bundle);
  const current = path.join(dir, 'current.json');
  await assert.rejects(store.activateFixture(2, nextBundle, () => { throw new Error('injected fixture failure'); }), /injected/u);
  assert.equal(await readFile(current, 'utf8'), bundle.pointer);
  await store.activateFixture(2, nextBundle);
  assert.equal(await readFile(current, 'utf8'), nextBundle.pointer);
  const conflict = fixtureInput(2, parentOf(first));
  conflict.documents[dayPath].data.laudesAnt1 = '<p>Different candidate</p>';
  await assert.rejects(store.stage(builder.buildArtifacts(conflict)), /immutable path/iu);
});

test('pinned C1.1 provider handoff preserves source bytes and exposes the fixture index boundary', integration, async () => {
  const dependencies = { ...await loadDependencies(), partitionProfile: 'A' };
  const root = dependencyRoot();
  const { buildCandidate } = await import(pathToFileURL(path.join(root, 'scripts/content/publisher/plan.mjs')).href);
  const { fixtureSnapshot } = await import(pathToFileURL(path.join(root, 'scripts/content/publisher/fixture.mjs')).href);
  const builder = createReleaseBuilder(dependencies);
  const { legacy, cdn } = fixtureSnapshot('fixture-adapter');
  const input = fixtureInput();
  const buildArtifacts = ({ documents, release }) => {
    const { restoresReleaseSeq, ...fields } = release;
    const { data } = documents[dayPath];
    assert.deepEqual(data, input.documents[dayPath].data);
    input.documents[dayPath] = documents[dayPath];
    input.release = { ...input.release, ...fields, ...(restoresReleaseSeq !== null && { restoresReleaseSeq }) };
    const bundle = builder.buildArtifacts(input);
    assert.equal(dependencies.canonicalApi.sha256(bundle.manifest), bundle.descriptors.manifest.sha256);
    return bundle;
  };
  assert.throws(() => buildCandidate(legacy.documents, cdn.release, { buildArtifacts }), /fixture artifact contract mismatch/iu);
  assert.ok(Object.hasOwn(buildArtifacts({ documents: legacy.documents, release: cdn.release }).objects,
    objectPath(JSON.parse(builder.buildArtifacts(input).manifest).lookup.sha256)));
});
