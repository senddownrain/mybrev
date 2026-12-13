#!/usr/bin/env node
// G1 · C3.1 shared client fixtures. Writes (or with --check compares) the exact
// wire bytes of the C1.2a synthetic chain plus expected results for Web C4 and
// Flutter C5 readers. Status: SYNTHETIC. Not a FULL or PUBLISHABLE corpus.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as canonicalApi from '../publisher/canonical.mjs';
import { CANARY } from '../release-builder/fixture.mjs';
import { CONTRACT_VERSION, FIXTURE_PROFILE, LEGACY_HOSTING_ALIAS, LIMITS, PROFILES, REQUIRES } from '../release-builder/format.mjs';
import { compareReleases, verifyCandidateSync } from '../release-builder/verify.mjs';
import { POLICY_VERSION } from '../../../src/utils/contentPolicy/node.mjs';
import { ALIAS_PATH, CDN_PREFIX, EDIT_TASK, runSyntheticChain } from './synthetic-chain.mjs';
import { buildNegativeCases } from './negative.mjs';
import { buildCoverage } from './coverage.mjs';
import { buildEdgeCases } from './edge-cases.mjs';
import { buildPositive } from './positive.mjs';

const { canonical, sha256 } = canonicalApi;
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
export const FIXTURE_ROOT = join(ROOT, 'tests/fixtures/content-release-v1');
// The trusted Publisher branch whose C3 builder produces these bytes (contains #362).
export const BASE_SHA = '9c7174b73eb9b75c6535eb9766376b035ff31390';
export const PROTECTED_MARKERS = Object.freeze([CANARY, 'fixture-canonical', 'fixture-legacy', 'fixture-protected',
  'fixture-closed-child', 'fixture-closed-tag', 'fixture-draft', 'restricted-tag']);
const GENERATOR_FILES = ['generate.mjs', 'synthetic-chain.mjs', 'negative.mjs', 'coverage.mjs', 'coverage-corpus.mjs',
  'edge-cases.mjs', 'edge-semantics.mjs', 'lookup-parity.mjs', 'positive.mjs'];
const json = (value) => canonical(value);
// Human-facing metadata files are canonical JCS + LF (not wire artifacts).
const doc = (value) => json(value) + '\n';

export function generatorIdentity() {
  return Object.fromEntries(GENERATOR_FILES.map((name) => [`scripts/content/client-fixtures/${name}`,
    sha256(readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n'))]));
}

export function verifyState(files, head, partitionProfile = 'A') {
  return verifyCandidateSync({
    pointerBytes: Buffer.from(files[CDN_PREFIX + 'current.json']), aliasBytes: Buffer.from(files[ALIAS_PATH]),
    read: (path) => Buffer.from(files[CDN_PREFIX + path] ?? ''), head, canonicalApi, partitionProfile,
  });
}

function recordsOf(verified) {
  return Object.fromEntries(Object.entries(verified.records).map(([name, rows]) =>
    [name, Object.fromEntries([...rows.keys()].sort().map((id) => [id, rows.get(id)]))]));
}

// Queries whose answers are fixed by hand in the test, including absent
// selectors and typed string/number period variants.
export const LOOKUP_QUERIES = Object.freeze([
  ['days', 'date', '09.12'], ['days', 'date', '10.12'], ['days', 'feast', 'feast-fixture'],
  ['days', 'period', 'advent', 2, 3], ['days', 'period', 'advent', '2', '3'], ['days', 'period', 'advent', 2, '3'],
  ['days', 'period', 'advent', '2', '4'], ['days', 'period', 'advent', 2, 4],
  ['liturgicalProperTexts', 'date', '09.12'], ['readings', 'date', '09.12'], ['readings', 'feast', 'feast-fixture'],
  ['readings', 'feast', 'fixture'], ['readings', 'dayId', 'fixture-day'], ['readings', 'dayId', 'fixture-numeric'],
  ['readings', 'period', 'advent', null, 3], ['readings', 'period', 'advent', 2, 3],
]);

function answer(lookup, selector) {
  const key = json(selector);
  return lookup.entries.find(([candidate]) => json(candidate) === key)?.[1] ?? [];
}

function expectedFor(state, verified, previous) {
  const { manifest, pointer } = verified;
  const lookup = JSON.parse(state.files[CDN_PREFIX + `objects/${manifest.lookup.sha256}.json`]);
  const object = (ref, collection) => ({ path: `${CDN_PREFIX}objects/${ref.sha256}.json`, sha256: ref.sha256,
    bytes: ref.bytes, collection, ...(ref.partition && { partition: ref.partition, count: ref.count }) });
  const records = recordsOf(verified);
  const legacyAliasBytes = Buffer.from(state.files[LEGACY_HOSTING_ALIAS]);
  return {
    status: 'SYNTHETIC', releaseSeq: manifest.releaseSeq, parent: manifest.parent,
    restoresReleaseSeq: manifest.restoresReleaseSeq ?? null, publishedAt: manifest.publishedAt,
    catalogTagRevision: manifest.catalogTagRevision ?? null, contentVersion: manifest.contentVersion,
    pointer: { path: CDN_PREFIX + 'current.json', sha256: sha256(verified.pointerBytes), bytes: verified.pointerBytes.length,
      manifest: pointer.manifest },
    manifest: { path: `${CDN_PREFIX}releases/${manifest.releaseSeq}-${pointer.manifest.sha256}.json`, ...pointer.manifest },
    alias: { path: ALIAS_PATH, sha256: sha256(verified.aliasBytes), bytes: verified.aliasBytes.length, trailingLf: true },
    legacyAlias: { path: LEGACY_HOSTING_ALIAS, sha256: sha256(legacyAliasBytes), bytes: legacyAliasBytes.length },
    lookup: object(manifest.lookup, null),
    objects: Object.entries(manifest.collections).flatMap(([name, spec]) => spec.objects.map((ref) => object(ref, name))),
    collections: Object.fromEntries(Object.entries(manifest.collections).map(([name, spec]) =>
      [name, { count: spec.count, digest: spec.digest, partitions: spec.objects.map((ref) => ref.partition) }])),
    recordHashes: Object.fromEntries(Object.entries(records).map(([name, rows]) =>
      [name, Object.fromEntries(Object.entries(rows).map(([id, row]) => [id, sha256(json(row))]))])),
    lookupQueries: LOOKUP_QUERIES.map((selector) => ({ selector, ids: answer(lookup, selector) })),
    delta: previous ? compareReleases(previous, verified) : null,
  };
}

export function buildFixtureTree() {
  const out = new Map();
  const put = (path, content) => {
    const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
    if (out.has(path)) {
      if (!out.get(path).equals(bytes)) throw new Error(`Immutable fixture path has different bytes: ${path}`);
      return;
    }
    out.set(path, bytes);
  };
  const base = 'synthetic-c12a/';
  const states = runSyntheticChain();
  let previous = null;
  const summary = [];
  for (const state of states) {
    const verified = verifyState(state.files, previous && { releaseSeq: previous.pointer.releaseSeq,
      sha256: previous.pointer.manifest.sha256 });
    const seq = verified.manifest.releaseSeq;
    for (const [path, text] of Object.entries(state.files)) {
      for (const marker of PROTECTED_MARKERS) {
        if (text.includes(marker)) throw new Error(`Protected canary reached public bytes: ${path}`);
      }
      if ([ALIAS_PATH, LEGACY_HOSTING_ALIAS, CDN_PREFIX + 'current.json'].includes(path)) put(`${base}states/${seq}/${path}`, text);
      else put(`${base}hosting/${path}`, text);
    }
    put(`${base}expected/${seq}.json`, doc(expectedFor(state, verified, previous)));
    put(`${base}expected/${seq}.records.json`, doc(recordsOf(verified)));
    summary.push({ releaseSeq: seq, manifestSha256: verified.pointer.manifest.sha256,
      contentVersion: verified.manifest.contentVersion });
    previous = verified;
  }
  put(`${base}edit-task.json`, doc(EDIT_TASK));
  for (const [path, text] of buildNegativeCases(states)) put(path, text);
  for (const [path, text] of buildCoverage()) put(path, text);
  for (const [path, text] of buildEdgeCases()) put(path, text);
  for (const [path, text] of buildPositive()) put(path, text);
  put('FIXTURE.json', doc({
    name: 'content-release-v1-client-fixtures', status: 'SYNTHETIC', full: false, publishable: false,
    note: 'Synthetic C1.2a/C3 inputs only. Not a production corpus; never deploy these bytes.',
    base: { pr: 370, sha: BASE_SHA }, contractVersion: CONTRACT_VERSION, sourceProfile: FIXTURE_PROFILE,
    partitionProfile: 'A', partitionBits: PROFILES.A, policyVersion: POLICY_VERSION,
    wire: { schemaVersion: 1, codecVersion: 1, requires: REQUIRES, cdnPrefix: CDN_PREFIX, alias: ALIAS_PATH,
      legacyAlias: LEGACY_HOSTING_ALIAS,
      jcs: 'RFC 8785, UTF-8, no BOM, no trailing LF (V1 alias: exactly one trailing LF)', limits: LIMITS },
    chain: summary, generator: generatorIdentity(),
  }));
  const sums = [...out.keys()].sort().map((path) => `${sha256(out.get(path))}  ${path}`).join('\n') + '\n';
  out.set('SHA256SUMS', Buffer.from(sums));
  return out;
}

function listFiles(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => relative(dir, join(entry.parentPath, entry.name)).split(sep).join('/'))
    .filter((path) => !['README.md', '.gitattributes'].includes(path));
}

export function checkFixtureTree(dir = FIXTURE_ROOT, tree = buildFixtureTree()) {
  const problems = [];
  const present = new Set(listFiles(dir));
  for (const [path, text] of tree) {
    if (!present.delete(path)) problems.push(`missing ${path}`);
    else if (!readFileSync(join(dir, path)).equals(text)) problems.push(`differs ${path}`);
  }
  for (const path of present) problems.push(`unexpected ${path}`);
  return problems;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const check = process.argv.includes('--check');
  const tree = buildFixtureTree();
  if (check) {
    const problems = checkFixtureTree(FIXTURE_ROOT, tree);
    if (problems.length) {
      console.error(problems.join('\n'));
      process.exit(1);
    }
    console.log(`OK ${tree.size} files, SHA256SUMS ${createHash('sha256').update(tree.get('SHA256SUMS')).digest('hex')}`);
  } else {
    for (const path of listFiles(FIXTURE_ROOT)) rmSync(join(FIXTURE_ROOT, path));
    for (const [path, text] of tree) {
      mkdirSync(dirname(join(FIXTURE_ROOT, path)), { recursive: true });
      writeFileSync(join(FIXTURE_ROOT, path), text);
    }
    console.log(`Wrote ${tree.size} files to ${relative(ROOT, FIXTURE_ROOT)}`);
  }
}
