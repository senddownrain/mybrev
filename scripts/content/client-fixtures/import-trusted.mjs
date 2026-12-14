#!/usr/bin/env node
// G1 · C3.1 Wave 2. Importer of a verified full C1.2b builder input
// ({documents, snapshot, release}, canonical JCS + optional LF). It reads one local
// file outside git, pinned by SHA-256, makes no network or Firestore request, and
// writes only a fingerprint (hashes, counts, sizes) under the ignored outputs/.
// Document IDs, texts and guard rows never enter the fingerprint or error output.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { gzipSync } from 'node:zlib';
import * as canonicalApi from '../publisher/canonical.mjs';
import { COLLECTIONS, FIXTURE_PROFILE, PROFILES } from '../release-builder/format.mjs';
import { POLICY_VERSION } from '../../../src/utils/contentPolicy/node.mjs';
import { COVERAGE_PROFILES, coverageBuilder, verifyBundle } from './coverage.mjs';
import { edgeCounts, registryGaps } from './registry-gaps.mjs';

const { parseCanonical, sha256 } = canonicalApi;
const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const MAX_INPUT = 128 * 1024 * 1024;

class ImportError extends Error {}
const requireInput = (value, message) => {
  if (!value) throw new ImportError(message);
};
const gzip = (bytes) => gzipSync(bytes, { level: 6 }).length;
// C3 messages may name a record after " at ": keep the rule only.
const ruleOf = (error) => String(error?.message ?? 'unknown').split(' at ')[0].slice(0, 160);

export function parseTrustedInput(bytes, expectedSha) {
  requireInput(/^[a-f0-9]{64}$/u.test(expectedSha ?? ''), 'An exact expected SHA-256 is required');
  requireInput(bytes.length > 0 && bytes.length <= MAX_INPUT, 'Input size is outside the importer limit');
  requireInput(sha256(bytes) === expectedSha, 'Input SHA-256 differs from the approved value');
  let input;
  try {
    input = parseCanonical(bytes.at(-1) === 10 ? bytes.subarray(0, -1) : bytes);
  } catch {
    throw new ImportError('Input is not canonical JCS');
  }
  const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
  requireInput(object(input) && Object.keys(input).sort().join() === 'documents,release,snapshot'
    && object(input.documents) && object(input.snapshot) && object(input.release), 'Input is not a C1.2b builder envelope');
  const inventory = Object.fromEntries(COLLECTIONS.map((name) => [name, 0]));
  for (const [path, row] of Object.entries(input.documents)) {
    const parts = path.split('/');
    requireInput(parts.length === 2 && Object.hasOwn(inventory, parts[0]) && object(row?.data) && row.data.id === parts[1],
      'Input has a document outside the V1 collections or with a wrong ID');
    inventory[parts[0]]++;
  }
  requireInput(object(input.snapshot.inventory)
    && COLLECTIONS.every((name) => input.snapshot.inventory[name] === inventory[name])
    && Object.keys(input.snapshot.inventory).length === COLLECTIONS.length, 'Inventory disagrees with the documents');
  return { input, inventory };
}

function measure(input, profile) {
  const bundle = coverageBuilder(profile).buildArtifacts(input);
  const verified = verifyBundle(bundle, profile, input.release.parent ?? null);
  const { manifest, pointer } = verified;
  const objects = Object.values(bundle.objects).map((text) => Buffer.from(text));
  const lookupBytes = Buffer.from(bundle.objects[`objects/${manifest.lookup.sha256}.json`]);
  const selectors = {};
  for (const [selector] of JSON.parse(lookupBytes).entries) {
    const type = selector.slice(0, 2).join('/');
    selectors[type] = (selectors[type] ?? 0) + 1;
  }
  return {
    partitionBits: PROFILES[profile], pointerSha256: sha256(verified.pointerBytes), manifest: pointer.manifest,
    contentVersion: manifest.contentVersion, alias: { sha256: sha256(verified.aliasBytes), bytes: verified.aliasBytes.length },
    lookup: { ...manifest.lookup, gzip: gzip(lookupBytes), selectors },
    collections: Object.fromEntries(Object.entries(manifest.collections).map(([name, spec]) =>
      [name, { count: spec.count, digest: spec.digest, shards: spec.objects.length, bytes: spec.objects.reduce((sum, ref) => sum + ref.bytes, 0) }])),
    fullDownload: { gets: objects.length + 2, raw: objects.reduce((sum, item) => sum + item.length, 0) + pointer.manifest.bytes,
      gzip6: objects.reduce((sum, item) => sum + gzip(item), 0) + gzip(Buffer.from(bundle.manifest)),
      largestObject: Math.max(...objects.map((item) => item.length)), largestObjectGzip6: Math.max(...objects.map(gzip)) },
  };
}

export function fingerprintTrustedInput(bytes, expectedSha) {
  const { input, inventory } = parseTrustedInput(bytes, expectedSha);
  const records = Object.fromEntries(COLLECTIONS.map((name) => [name, {}]));
  for (const [path, row] of Object.entries(input.documents)) {
    const [collection, id] = path.split('/');
    records[collection][id] = row.data;
  }
  const blockers = [];
  const edgeShapes = edgeCounts(records);
  if (Object.keys(edgeShapes).some((key) => key.endsWith('fail-closed'))) blockers.push('Reader semantics diverge on contested source shapes');
  const supported = input.snapshot.profile === FIXTURE_PROFILE;
  if (!supported) blockers.push('The C3 projection accepts only the synthetic source profile; a C1.2b trusted profile is required');
  const report = {
    status: 'BLOCKED', label: supported ? 'SYNTHETIC' : 'UNVERIFIED', full: false, publishable: false, partitionProfile: 'A (provisional)',
    inputSha256: expectedSha, policyVersion: POLICY_VERSION, inventory, documents: Object.keys(input.documents).length,
    edgeShapes, blockers, profiles: {},
  };
  if (!blockers.length) {
    try {
      for (const profile of COVERAGE_PROFILES) report.profiles[profile] = measure(input, profile);
      requireInput(report.profiles.A.contentVersion === report.profiles.B.contentVersion, 'Profiles disagree on contentVersion');
      report.status = 'BUILT';
    } catch (error) {
      report.profiles = {};
      blockers.push(`C3 build rejected the input: ${ruleOf(error)}`);
    }
  }
  // Includes rows the projection would exclude as protected; field names and counts only.
  if (report.status === 'BLOCKED') report.registry = registryGaps(records);
  return report;
}

function insideGit(directory) {
  try {
    return execFileSync('git', ['-C', directory, 'rev-parse', '--is-inside-work-tree'], { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim() === 'true';
  } catch {
    return false;
  }
}

export function readOutsideGit(path) {
  let real;
  try {
    real = realpathSync(path);
  } catch {
    throw new ImportError('Input file is not readable');
  }
  requireInput(!insideGit(dirname(real)), 'Keep the trusted input outside every git working tree');
  return readFileSync(real);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  try {
    const { values } = parseArgs({ options: { input: { type: 'string' }, 'expected-sha256': { type: 'string' } } });
    requireInput(values.input, 'Usage: import-trusted.mjs --input <file outside git> --expected-sha256 <sha>');
    const report = fingerprintTrustedInput(readOutsideGit(values.input), values['expected-sha256']);
    const out = join(ROOT, 'outputs/g1');
    mkdirSync(out, { recursive: true });
    const file = join(out, `fingerprint-${report.inputSha256.slice(0, 16)}.json`);
    writeFileSync(file, JSON.stringify(report, null, 2) + '\n', { mode: 0o600 });
    console.log(`${report.status} ${report.label} → ${file}`);
    if (report.blockers.length) console.error(report.blockers.join('\n'));
    process.exitCode = report.status === 'BUILT' ? 0 : 2;
  } catch (error) {
    console.error(error instanceof ImportError ? error.message : 'Import failed');
    process.exitCode = 1;
  }
}
