import { assertDocumentContent } from '../../../src/utils/contentPolicy/documents.mjs';
import { checkContent, POLICY_VERSION } from '../../../src/utils/contentPolicy/node.mjs';
import { PRAYER_TEXT_FORMAT_VERSION } from '../../../src/utils/prayerMarkdown.js';
import { defaultTemplateOf } from '../../../src/utils/ordo/officeAssembly.js';
import { createReleaseBuilder } from '../release-builder/builder.mjs';
import { fixtureInput } from '../release-builder/fixture.mjs';
import {
  boundJson, CONTRACT_VERSION, describe, FIXTURE_PROFILE, LIMITS as FORMAT, objectPath, releasePath, REQUIRES,
  V1_HOSTING_ALIAS, V1_HOSTING_PREFIX,
} from '../release-builder/format.mjs';
import { compareReleases, parentOf, readPointer, verifyCandidateSync, verifyProjection } from '../release-builder/verify.mjs';
import * as canonicalApi from './canonical.mjs';
import { DAY } from './fixture.mjs';
import { withLegacyManifest } from './profile.mjs';

const { digest, exactKeys, requireCondition, same, sha256 } = canonicalApi;
const partitionProfile = 'A';
const guardVersion = 'v1-fixture-guards';
const officeKinds = new Set(['days', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums']);
const documentKinds = new Set([...officeKinds, 'readings', 'prayers', 'prayerCategories']);
const prefix = V1_HOSTING_PREFIX;
const pointerPath = prefix + 'current.json';
const aliasPath = V1_HOSTING_ALIAS;
const limits = Object.freeze({
  documents: 64, operations: 2, snapshotBytes: 512 * 1024, planBytes: 64 * 1024, artifactBytes: 256 * 1024,
  files: 64, releases: 32, attemptsPerStep: 3, millisecondsPerRun: 15000, format: FORMAT,
});

export const documentPolicy = Object.freeze({
    checkContent, POLICY_VERSION,
    checkDocument(collection, row, records) {
      if (!documentKinds.has(collection)) return;
      let verifiedProperInheritance = false;
      if (collection === 'liturgicalProperTexts' && row._schema === 2) {
        const status = row._contentStatus?.hours;
        const celebration = records?.liturgicalCelebrations?.get(row._celebrationId);
        const optionalMemorial = 'memoria-ad-libitum';
        verifiedProperInheritance = status === 'common-only'
          ? records?.liturgicalTemplates?.has(defaultTemplateOf(row)) === true
          : status === 'day-fallback' && celebration?.rank === optionalMemorial
            && (row._rank == null || row._rank === optionalMemorial)
            && !row._templates?.length && !row._defaultTemplate && !row._fieldRules;
      }
      const result = assertDocumentContent(collection, row, { stage: 'publish', policyVersion: POLICY_VERSION, verifiedProperInheritance });
      requireCondition(result?.ok === true && result.policyVersion === POLICY_VERSION,
        'C2 document policy rejected the public projection');
    },
});
const builder = createReleaseBuilder({ canonicalApi, partitionProfile, policy: documentPolicy });

function checked(run, code = 'validation') {
  try {
    return run();
  } catch {
    requireCondition(false, 'V1 snapshot, content or artifact verification failed', code);
  }
}

function sourceOf(legacy) {
  return { ...legacy.source, revision: legacy.revision, guards: legacy.guards };
}

function bundleFor(legacy, release) {
  return builder.buildArtifacts({ documents: legacy.documents, snapshot: sourceOf(legacy), release });
}

export function verifyV1Files(files, head, maxFiles = limits.files) {
  requireCondition(files && Object.hasOwn(files, pointerPath) && Object.hasOwn(files, aliasPath)
    && Object.keys(files).length <= maxFiles, 'Missing or excessive V1 artifacts');
  for (const text of Object.values(files)) {
    requireCondition(typeof text === 'string' && text.isWellFormed(), 'Invalid V1 artifact bytes');
  }
  const verified = verifyCandidateSync({
    pointerBytes: Buffer.from(files[pointerPath]), aliasBytes: Buffer.from(files[aliasPath]),
    read: (path) => Buffer.from(files[prefix + path] ?? ''), head, canonicalApi, partitionProfile,
  });
  const manifestPath = prefix + releasePath(verified.pointer.releaseSeq, verified.pointer.manifest.sha256);
  const paths = [...verified.objects.keys()].map((sha) => prefix + objectPath(sha)).sort();
  requireCondition(exactKeys(files, [manifestPath, pointerPath, aliasPath, ...paths]), 'Unexpected V1 artifact path');
  const descriptor = (path) => describe(path, files[path], sha256);
  const artifacts = {
    contractVersion: CONTRACT_VERSION, partitionProfile, contentVersion: verified.manifest.contentVersion,
    manifest: descriptor(manifestPath), pointer: descriptor(pointerPath), alias: descriptor(aliasPath),
    objects: paths.map(descriptor),
  };
  return { verified, artifacts };
}
const verifyFiles = verifyV1Files;

function prepare(legacy, release) {
  const bundle = bundleFor(legacy, release);
  const pointer = readPointer(Buffer.from(bundle.pointer), canonicalApi.parseCanonical);
  const files = {
    [pointerPath]: bundle.pointer, [aliasPath]: bundle.alias,
    [prefix + releasePath(pointer.releaseSeq, pointer.manifest.sha256)]: bundle.manifest,
    ...Object.fromEntries(Object.entries(bundle.objects).map(([path, text]) => [prefix + path, text])),
  };
  boundJson(files, limits.artifactBytes);
  const { verified, artifacts } = verifyFiles(files, release.parent);
  verifyProjection(verified, bundleFor(legacy, release));
  const { contractVersion, sourceProfile, policyVersion, descriptors } = bundle;
  const unprefix = (item) => ({ ...item, path: item.path.replace(prefix, '') });
  requireCondition(contractVersion === CONTRACT_VERSION && sourceProfile === FIXTURE_PROFILE
    && policyVersion === POLICY_VERSION && bundle.partitionProfile === partitionProfile
    && same(descriptors, {
      manifest: unprefix(artifacts.manifest), pointer: unprefix(artifacts.pointer), alias: unprefix(artifacts.alias),
      objects: artifacts.objects.map(unprefix),
    }), 'Builder descriptors differ from V1 bytes');
  return { cdn: { release, files }, artifacts, bytes: Object.values(files).reduce((sum, text) => sum + Buffer.byteLength(text), 0) };
}

// Only the active pointer and alias are mutable. A single SQLite transaction
// checks existing immutable bytes, then updates both and records ownership.
export function writeV1Cdn(tx, { release, files }, maxFiles = limits.files) {
  if (release === null) {
    requireCondition(exactKeys(files, []) && tx.get('cdn') === null, 'Invalid empty V1 generation');
    tx.set('cdn', { release: null });
    return;
  }
  const { [pointerPath]: pointer, [aliasPath]: alias, ...immutable } = files;
  for (const [path, text] of Object.entries(immutable)) {
    const key = 'immutable/' + path;
    const previous = tx.get(key);
    requireCondition(previous === null || previous === text, 'Archived V1 bytes differ from the approved artifact',
      'reconciliation-required');
    if (previous === null) tx.set(key, text);
  }
  const head = { release, pointer, alias, paths: Object.keys(immutable).sort() };
  const stored = loadFiles(tx, head, maxFiles);
  requireCondition(same(stored, files), 'Stored V1 candidate differs from the computed bytes', 'reconciliation-required');
  checked(() => verifyV1Files(stored, release.parent, maxFiles), 'reconciliation-required');
  tx.set('cdn', head);
}

function loadFiles(tx, head, maxFiles) {
  requireCondition(Array.isArray(head?.paths) && head.paths.length <= maxFiles
    && new Set(head.paths).size === head.paths.length && head.paths.every((path) =>
      typeof path === 'string' && /^content-release\/v1\/(?:objects\/[a-f0-9]{64}|releases\/[1-9]\d*-[a-f0-9]{64})\.json$/u.test(path)),
  'Invalid archive index for the active V1 head', 'reconciliation-required');
  const files = Object.fromEntries(head.paths.map((path) => [path, tx.get('immutable/' + path)]));
  return { ...files, [pointerPath]: head.pointer, [aliasPath]: head.alias };
}

export function readV1Cdn(tx, maxFiles = limits.files) {
  const head = tx.get('cdn');
  if (head?.release === null) return { release: null, files: {} };
  return { release: head?.release, files: loadFiles(tx, head, maxFiles) };
}

export const V1 = Object.freeze({
  name: FIXTURE_PROFILE, schemaVersion: 2, storeVersion: 2, policyVersion: POLICY_VERSION, guardVersion, limits,
  seal: Object.freeze({ storeVersion: 2, sourceProfile: FIXTURE_PROFILE, partitionProfile,
    contractVersion: CONTRACT_VERSION, codecVersions: REQUIRES.codecVersions, rendererVersion: PRAYER_TEXT_FORMAT_VERSION }),
  fields: Object.freeze({ [DAY]: 'laudesAnt1', 'liturgicalCalendarMeta/current': 'notesRevision' }),
  isStateId: (id) => typeof id === 'string' && /^v1-[a-z0-9][a-z0-9-]{0,30}$/u.test(id),
  bootstrap(stateId) {
    const { documents, snapshot, release } = fixtureInput();
    const { revision, guards, ...source } = snapshot;
    const legacy = withLegacyManifest({ revision, guards, documents, source }, V1);
    return { stateId, legacy, cdn: V1.build(legacy, release).cdn, lastReservedSeq: release.releaseSeq };
  },
  validateValue(path, value) {
    requireCondition(path === DAY ? typeof value === 'string' && value.isWellFormed() && value.length <= 2048
      : Number.isSafeInteger(value) && value >= 0 && value <= 99, 'Field value is outside the synthetic profile');
  },
  advance(legacy) {
    legacy.revision += 1;
    legacy.source.readTime = new Date(Date.parse(legacy.source.readTime) + 1).toISOString();
  },
  legacyDigest: (legacy) => digest(legacy.documents),
  snapshotFacts(legacy) {
    return { ...legacy.source, accessRevision: legacy.guards.accessRevision, tagRevision: legacy.guards.tagRevision };
  },
  validateSource(legacy, cdn) {
    requireCondition(exactKeys(legacy, ['revision', 'guards', 'documents', 'source', 'manifest'])
      && exactKeys(cdn, ['release', 'files']), 'Invalid V1 snapshot shape');
    return checked(() => {
      boundJson(cdn.files, limits.artifactBytes);
      const { verified, artifacts } = verifyFiles(cdn.files, cdn.release.parent);
      requireCondition(same(parentOf(verified), { releaseSeq: cdn.release.releaseSeq, sha256: artifacts.manifest.sha256 }),
        'V1 head identity disagrees');
      verifyProjection(verified, bundleFor(legacy, cdn.release));
      return artifacts;
    });
  },
  release({ compatibilityParent, lastReservedSeq, compensation, legacy }) {
    const releaseSeq = lastReservedSeq + 1;
    requireCondition(releaseSeq <= limits.releases, 'Synthetic archive release budget exhausted', 'budget');
    return {
      releaseSeq, parent: compatibilityParent,
      publishedAt: new Date(Date.parse(legacy.source.readTime) + releaseSeq * 1000).toISOString(),
      catalogTagRevision: legacy.guards.tagRevision,
      ...(compensation && { restoresReleaseSeq: compensation.restoresReleaseSeq }),
    };
  },
  build: (legacy, release) => checked(() => prepare(legacy, release)),
  writeCdn: writeV1Cdn,
  readCdn: readV1Cdn,
  compare: compareV1Releases,
  readback(cdn, legacy) {
    return checked(() => {
      const { verified, artifacts } = verifyFiles(cdn.files, cdn.release.parent);
      verifyProjection(verified, bundleFor(legacy, cdn.release));
      return artifacts;
    }, 'reconciliation-required');
  },
  compensation(tx, historical) {
    const { verified, artifacts } = checked(() => verifyFiles(historical.files), 'conflict');
    for (const [path, bytes] of Object.entries(historical.files)) {
      if (path === pointerPath || path === aliasPath) continue;
      requireCondition(tx.get('immutable/' + path) === bytes, 'Historical immutable bytes are unavailable', 'conflict');
    }
    return { contentVersion: verified.manifest.contentVersion, objects: artifacts.objects };
  },
  verifyCompensation(artifacts, compensation) {
    requireCondition(!compensation || (artifacts.contentVersion === compensation.contentVersion
      && same(artifacts.objects, compensation.objects)), 'Historical content is ineligible under current policy', 'conflict');
  },
});

export function compareV1Releases(before, after) {
  return compareReleases(verifyFiles(before.files).verified, verifyFiles(after.files).verified);
}
