import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { TextDecoder } from 'node:util';
import * as canonicalApi from '../scripts/content/publisher/canonical.mjs';
import { planHostingVersion, prepareHostingVersion, readBackHostingVersion } from '../scripts/content/publisher/hosting-version.mjs';
import { LEGACY_HOSTING_ALIAS, V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../scripts/content/release-builder/format.mjs';
import { verifyCandidateSync } from '../scripts/content/release-builder/verify.mjs';
import { LEGACY_ONLY_PRAYER_IDS, runSyntheticChain } from '../scripts/content/client-fixtures/synthetic-chain.mjs';
import {
  checkFixtureTree, FIXTURE_ROOT, PROTECTED_MARKERS, verifyState,
} from '../scripts/content/client-fixtures/generate.mjs';

const sha = (bytes) => createHash('sha256').update(bytes).digest('hex');
const file = (path) => readFileSync(join(FIXTURE_ROOT, path));
const sums = new Map(file('SHA256SUMS').toString('utf8').trimEnd().split('\n').map((line) => {
  const [hash, path] = line.split('  ');
  return [path, hash];
}));
const base = 'synthetic-c12a/';
const cdn = V1_HOSTING_PREFIX;
// Final #370 uses distinct logical slots for the two typed period examples.
const CHAIN = [
  [1, '29c02b5d04cec9415701af65a573ca9d7cdc6e73a9061b673e3fbec8c204993e', 'c05dc723f76d99582131871f28a669d46824fd333c56155fa1d95363c21cbfa0'],
  [2, '9c23b18bd57e1e958dfa27e4a88df5fcb78e73ecefeeceb68d246dfc45acba36', 'ed8cf53b75f6c4fb6ac6bb08eb32284b1dd26e7694ae526b3ade82eabd5b9802'],
  [3, '286b86ec5a65cf76f72f634342bd1b35588e2d8c169af245053852d64a280af2', 'c05dc723f76d99582131871f28a669d46824fd333c56155fa1d95363c21cbfa0'],
];

function stateFiles(seq) {
  const files = {};
  for (const path of sums.keys()) {
    if (path.startsWith(base + 'hosting/')) files[path.slice((base + 'hosting/').length)] = file(path).toString('utf8');
  }
  files[cdn + 'current.json'] = file(`${base}states/${seq}/${cdn}current.json`).toString('utf8');
  files[V1_HOSTING_ALIAS] = file(`${base}states/${seq}/${V1_HOSTING_ALIAS}`).toString('utf8');
  files[LEGACY_HOSTING_ALIAS] = file(`${base}states/${seq}/${LEGACY_HOSTING_ALIAS}`).toString('utf8');
  return files;
}

// A deliberately small reader written from the A1 contract text, not from C3.
function independentRead(seq) {
  const raw = (path) => file(`${base}hosting/${cdn}${path}`);
  const strict = (bytes) => JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  const fetchChecked = (path, ref) => {
    const bytes = raw(path);
    assert.equal(bytes.length, ref.bytes, path);
    assert.equal(sha(bytes), ref.sha256, path);
    return strict(bytes);
  };
  const pointer = strict(file(`${base}states/${seq}/${cdn}current.json`));
  assert.equal(pointer.schemaVersion, 1);
  const manifest = fetchChecked(`releases/${pointer.releaseSeq}-${pointer.manifest.sha256}.json`, pointer.manifest);
  assert.deepEqual(manifest.requires, { codecVersions: [1], liturgyDataVersion: 1, minReaderVersion: 1 });
  const records = {};
  for (const [name, spec] of Object.entries(manifest.collections)) {
    records[name] = {};
    for (const ref of spec.objects) {
      const packet = fetchChecked(`objects/${ref.sha256}.json`, ref);
      assert.equal(packet.codecVersion, 1);
      assert.equal(packet.collection, name);
      const expand = (value) => {
        if (typeof value === 'string') return value.startsWith('\u0001') ? packet.strings[Number(value.slice(1))] : value;
        if (Array.isArray(value)) return value.map(expand);
        if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, expand(v)]));
        return value;
      };
      for (const [id, row] of Object.entries(packet.docs)) {
        assert.equal(row.id, id);
        records[name][id] = expand(row);
      }
    }
    assert.equal(Object.keys(records[name]).length, spec.count);
  }
  const lookup = fetchChecked(`objects/${manifest.lookup.sha256}.json`, manifest.lookup);
  return { pointer, manifest, records, lookup };
}

test('committed fixture bytes are exactly what the pinned generator produces', () => {
  assert.deepEqual(checkFixtureTree(), []);
});

test('SHA256SUMS covers every fixture file and matches', () => {
  for (const [path, hash] of sums) assert.equal(sha(file(path)), hash, path);
  assert.ok(sums.size >= 30);
});

test('synthetic chain matches the final #370 pins and the C3 verifier', () => {
  let head;
  for (const [seq, manifestSha, contentVersion] of CHAIN) {
    const expected = JSON.parse(file(`${base}expected/${seq}.json`));
    const verified = verifyState(stateFiles(seq), head);
    assert.equal(verified.pointer.manifest.sha256, manifestSha);
    assert.equal(verified.manifest.contentVersion, contentVersion);
    assert.equal(expected.manifest.sha256, manifestSha);
    assert.equal(expected.contentVersion, contentVersion);
    const independent = independentRead(seq);
    assert.deepEqual(independent.records, JSON.parse(file(`${base}expected/${seq}.records.json`)));
    for (const [name, rows] of Object.entries(independent.records)) {
      assert.deepEqual(Object.keys(rows).sort(), Object.keys(expected.recordHashes[name]).sort());
    }
    const alias = file(`${base}states/${seq}/${V1_HOSTING_ALIAS}`);
    assert.equal(alias.at(-1), 10);
    assert.notEqual(alias.at(-2), 10);
    assert.equal(sha(alias), expected.alias.sha256);
    head = { releaseSeq: seq, sha256: manifestSha };
  }
  const second = JSON.parse(file(`${base}expected/2.json`));
  assert.deepEqual(second.delta.changedCollections, ['days']);
  assert.deepEqual(second.delta.newObjects, ['82fa34449896a86d67de144776de1837cec4b62043c0fad09b9a43b46d1cdecb']);
  assert.deepEqual(second.delta.removedObjects, ['fc6d661d6d3277b815f095adc89365117c787ca27110b3ceb3104efb2486a251']);
  assert.equal(second.delta.reusedObjects, 16);
  const third = JSON.parse(file(`${base}expected/3.json`));
  assert.equal(third.restoresReleaseSeq, 1);
  assert.deepEqual(third.objects, JSON.parse(file(`${base}expected/1.json`)).objects);
  assert.ok(third.publishedAt > second.publishedAt);
});

test('lookup answers are fixed, period string and number forms stay separate', () => {
  const answers = Object.fromEntries(JSON.parse(file(`${base}expected/1.json`)).lookupQueries
    .map(({ selector, ids }) => [JSON.stringify(selector), ids]));
  const expect = {
    '["days","date","09.12"]': ['fixture-day'], '["days","date","10.12"]': [],
    '["days","feast","feast-fixture"]': ['fixture-feast'], '["days","period","advent",2,3]': ['fixture-numeric'],
    '["days","period","advent","2","3"]': [], '["days","period","advent",2,"3"]': [],
    '["days","period","advent","2","4"]': ['fixture-string'], '["days","period","advent",2,4]': [],
    '["liturgicalProperTexts","date","09.12"]': ['fixture-proper'], '["readings","date","09.12"]': ['fixture-readings'],
    '["readings","feast","feast-fixture"]': ['fixture-readings'], '["readings","feast","fixture"]': ['fixture-vigil'],
    '["readings","dayId","fixture-day"]': ['fixture-readings'], '["readings","dayId","fixture-numeric"]': ['fixture-readings'],
    '["readings","period","advent",null,3]': ['fixture-readings'], '["readings","period","advent",2,3]': [],
  };
  assert.deepEqual(answers, expect);
  const lookup = independentRead(1).lookup;
  const listed = new Set(lookup.entries.flatMap(([, ids]) => ids));
  assert.ok(!listed.has('office-for-dead'));
});

test('no protected canary reaches any public fixture byte', () => {
  for (const path of sums.keys()) {
    if (!path.startsWith(base + 'hosting/') && !path.startsWith(base + 'states/')) continue;
    const text = file(path).toString('utf8');
    for (const marker of PROTECTED_MARKERS) assert.ok(!text.includes(marker), `${marker} in ${path}`);
  }
});

const negativeIndex = JSON.parse(file('negative/INDEX.json'));

function overlay(id) {
  const meta = JSON.parse(file(`negative/${id}/case.json`));
  const seq = Number(meta.base.split('/').pop());
  const files = stateFiles(seq);
  for (const path of meta.removed) delete files[path];
  for (const path of Object.keys(meta.added)) files[path] = file(`negative/${id}/hosting/${path}`);
  if (meta.pointerOverride) files[cdn + 'current.json'] = file(`negative/${id}/${cdn}current.json`);
  if (meta.aliasOverride) files[V1_HOSTING_ALIAS] = file(`negative/${id}/${V1_HOSTING_ALIAS}`);
  return { meta, files };
}

test('every negative vector trips exactly its named C3 check', () => {
  assert.equal(negativeIndex.length, 54);
  assert.equal(new Set(negativeIndex.map(({ id }) => id)).size, negativeIndex.length);
  for (const { id } of negativeIndex) {
    const { meta, files } = overlay(id);
    assert.equal(meta.publishable, false);
    for (const [path, ref] of Object.entries(meta.added)) {
      assert.equal(sha(files[path]), ref.sha256, `${id} ${path}`);
    }
    const raw = Object.fromEntries(Object.entries(files).map(([path, value]) => [path, Buffer.isBuffer(value) ? value : Buffer.from(value)]));
    assert.throws(() => verifyCandidateSync({
      pointerBytes: raw[cdn + 'current.json'], aliasBytes: raw[V1_HOSTING_ALIAS], head: meta.head,
      read: (path) => raw[cdn + path] ?? Buffer.alloc(0), canonicalApi, partitionProfile: 'A',
    }), new RegExp(meta.expect.c3, 'u'), id);
  }
});

test('negative vectors without a head check are client-valid where the contract says so', () => {
  for (const id of ['parent-mismatch']) {
    const { files } = overlay(id);
    const raw = Object.fromEntries(Object.entries(files).map(([path, value]) => [path, Buffer.isBuffer(value) ? value : Buffer.from(value)]));
    // Parent is audit-only for readers: the wire itself verifies without a head.
    verifyCandidateSync({ pointerBytes: raw[cdn + 'current.json'], aliasBytes: raw[V1_HOSTING_ALIAS],
      read: (path) => raw[cdn + path] ?? Buffer.alloc(0), canonicalApi, partitionProfile: 'A' });
  }
});

function hostingReleaseFiles(seq) {
  const expected = JSON.parse(file(`${base}expected/${seq}.json`));
  const immutable = [expected.manifest, expected.lookup, ...expected.objects]
    .map(({ path }) => [path, file(`${base}hosting/${path}`)]);
  const mutable = [expected.alias, expected.pointer].map(({ path }) => [path, file(`${base}states/${seq}/${path}`)]);
  return Object.fromEntries([...immutable, ...mutable]);
}

test('Hosting plan retains the legacy alias and immutable bytes and reads back both exact aliases', async () => {
  const legacy = file(`${base}states/1/${LEGACY_HOSTING_ALIAS}`);
  for (const seq of [1, 2, 3]) {
    const expected = JSON.parse(file(`${base}expected/${seq}.json`));
    const retainedAlias = file(`${base}states/${seq}/${LEGACY_HOSTING_ALIAS}`);
    assert.deepEqual(retainedAlias, legacy);
    assert.deepEqual(expected.legacyAlias, { path: LEGACY_HOSTING_ALIAS, sha256: sha(legacy), bytes: legacy.length });
  }
  const baselineFiles = { ...hostingReleaseFiles(1), [LEGACY_HOSTING_ALIAS]: legacy };
  const candidateFiles = hostingReleaseFiles(2);
  const { plan: publisherPlan, approvedSha: publisherSha } = runSyntheticChain()[1].publisherApproval;
  const { manifest, planSha256 } = planHostingVersion({
    target: { siteId: 'demo-g1-fixtures', channel: 'preview' },
    baselineVersion: 'version1', baselineFiles, candidateFiles, publisherPlan, publisherSha, partitionProfile: 'A',
  });
  const tree = prepareHostingVersion(manifest, planSha256, baselineFiles, candidateFiles, publisherPlan);
  assert.deepEqual(tree[LEGACY_HOSTING_ALIAS], legacy);
  assert.deepEqual(tree[V1_HOSTING_ALIAS], candidateFiles[V1_HOSTING_ALIAS]);
  assert.notDeepEqual(tree[V1_HOSTING_ALIAS], baselineFiles[V1_HOSTING_ALIAS]);
  for (const [path, bytes] of Object.entries(baselineFiles)) {
    if (path.startsWith(cdn + 'objects/') || path.startsWith(cdn + 'releases/')) assert.deepEqual(tree[path], bytes, path);
  }
  const legacyCatalog = JSON.parse(legacy);
  const v1Catalog = JSON.parse(tree[V1_HOSTING_ALIAS]);
  const legacyIds = legacyCatalog.prayers.map(({ id }) => id);
  const v1Ids = v1Catalog.prayers.map(({ id }) => id);
  assert.deepEqual(legacyIds.filter((id) => !v1Ids.includes(id)), LEGACY_ONLY_PRAYER_IDS);
  assert.deepEqual(legacyIds.filter((id) => !LEGACY_ONLY_PRAYER_IDS.includes(id)), v1Ids);
  assert.deepEqual(legacyCatalog.categories.map(({ id }) => id), v1Catalog.categories.map(({ id }) => id));
  const legacyCategory = legacyCatalog.categories.find(({ id }) => id === 'fixture-category');
  const v1Category = v1Catalog.categories.find(({ id }) => id === 'fixture-category');
  assert.deepEqual(legacyCategory.prayerIds, [...v1Category.prayerIds, ...LEGACY_ONLY_PRAYER_IDS]);

  const versionId = 'version2';
  const readBack = (changedPath) => readBackHostingVersion(manifest, planSha256, {
    versionId,
    observeVersion: async () => ({ ...manifest.target, versionId, contentPaths: Object.keys(tree) }),
    readBytes: async (_target, path, { maxBytes }) => {
      const bytes = Buffer.from(tree[path]);
      assert.equal(bytes.length, maxBytes);
      if (path === changedPath) bytes[bytes.length - 1] ^= 1;
      return { status: 200, path, bytes, redirected: false };
    },
  });
  assert.equal((await readBack()).status, 'bytes-verified');
  for (const path of [LEGACY_HOSTING_ALIAS, V1_HOSTING_ALIAS]) {
    await assert.rejects(readBack(path), /exact approved bytes/u);
  }
});

test('coverage chain: N+1 edits and deletes, N+2 restores N under a new seq (A and B)', () => {
  const coverage = JSON.parse(file('coverage-v1/COVERAGE.json'));
  const versions = {};
  for (const profile of ['a', 'b']) {
    const dir = `coverage-v1/profile-${profile}/`;
    const [e1, e2, e3] = [1, 2, 3].map((seq) => JSON.parse(file(`${dir}expected/${seq}.json`)));
    const [r1, r2, r3] = [1, 2, 3].map((seq) => JSON.parse(file(`${dir}expected/${seq}.records.json`)));
    assert.deepEqual([e1.releaseSeq, e2.releaseSeq, e3.releaseSeq], [1, 2, 3]);
    assert.equal(e2.parent.sha256, e1.manifest.sha256);
    assert.equal(e3.parent.sha256, e2.manifest.sha256);
    assert.equal(e3.restoresReleaseSeq, 1);
    assert.equal(e3.contentVersion, e1.contentVersion);
    assert.notEqual(e2.contentVersion, e1.contentVersion);
    assert.notEqual(e3.manifest.sha256, e1.manifest.sha256);
    assert.deepEqual(e3.collections, e1.collections);
    assert.equal(e3.lookup.sha256, e1.lookup.sha256);
    assert.ok(r1.readings['r-delete-me'] && !r2.readings['r-delete-me'] && r3.readings['r-delete-me']);
    assert.notEqual(r2.days['advent-w2-d4'].laudesAnt1, r1.days['advent-w2-d4'].laudesAnt1);
    assert.deepEqual(r3, r1);
    for (const [feature, paths] of Object.entries(coverage)) {
      for (const path of paths) {
        const [collection, id] = path.split('/');
        assert.ok(r1[collection]?.[id], `${feature}: ${path}`);
      }
    }
    assert.equal(Object.keys(e1.collections).length, 13);
    for (const [name, spec] of Object.entries(e1.collections)) assert.ok(spec.count > 0, name);
    versions[profile] = [e1, e2, e3].map((item) => item.contentVersion);
    const verified = verifyState(coverageState(profile, 1), undefined, profile.toUpperCase());
    assert.equal(verified.manifest.contentVersion, e1.contentVersion);
  }
  // Partition profile changes packaging only: identical logical versions, different manifests.
  assert.deepEqual(versions.a, versions.b);
  assert.notEqual(JSON.parse(file('coverage-v1/profile-a/expected/1.json')).manifest.sha256,
    JSON.parse(file('coverage-v1/profile-b/expected/1.json')).manifest.sha256);
});

function coverageState(profile, seq) {
  const prefix = `coverage-v1/profile-${profile}/`;
  const files = {};
  for (const path of sums.keys()) {
    if (path.startsWith(prefix + 'hosting/')) files[path.slice((prefix + 'hosting/').length)] = file(path).toString('utf8');
  }
  files[cdn + 'current.json'] = file(`${prefix}states/${seq}/${cdn}current.json`).toString('utf8');
  files[V1_HOSTING_ALIAS] = file(`${prefix}states/${seq}/${V1_HOSTING_ALIAS}`).toString('utf8');
  return files;
}

test('no protected coverage canary or protected ID reaches public coverage or negative bytes', () => {
  const markers = ['g1-coverage-protected-canary', 'closed-tag', 'cat-protected', 'cat-collision', 'cat-closed-tag',
    'p-canonical-protected', 'p-legacy-priest', 'p-in-protected-child', 'p-closed-tag', 'p-draft', 'p-priest-only',
    'p-unpublished', 'p-in-collision', ...PROTECTED_MARKERS];
  let checked = 0;
  for (const path of sums.keys()) {
    if (path.includes('source-synthetic-input/')) continue;
    const text = file(path).toString('utf8');
    for (const marker of markers) assert.ok(!text.includes(marker), `${marker} in ${path}`);
    checked++;
  }
  assert.ok(checked > 200);
  // The synthetic input does contain them: the exclusion is real, not vacuous.
  assert.match(file('coverage-v1/source-synthetic-input/1.json').toString('utf8'), /g1-coverage-protected-canary/u);
});
