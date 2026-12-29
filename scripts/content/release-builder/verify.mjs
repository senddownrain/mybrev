import { buildPublicPrayerCatalog, validatePublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';
import { collectionDigest, contentVersion, releaseFields } from './builder.mjs';
import { decodeShard } from './codec.mjs';
import {
  boundJson, budget, checkCanonical, COLLECTIONS, isSha, keys, LIMITS, objectPath, partitionOf,
  positive, PROFILES, releasePath, REQUIRES, requireValid,
} from './format.mjs';
import { makeLookup, validatePeriodDayIdentities } from './lookup.mjs';
import { isDisabledCalendarDefinition, projectRecord, validateDependencies } from './schema.mjs';

function reference(value, max, extras = []) {
  requireValid(keys(value, ['sha256', 'bytes', ...extras]) && isSha(value.sha256)
    && positive(value.bytes) && value.bytes <= max, 'Invalid artifact descriptor');
}

export function readPointer(bytes, parseCanonical) {
  requireValid(Buffer.isBuffer(bytes) && bytes.length <= LIMITS.pointer, 'Invalid pointer bytes');
  const pointer = parseCanonical(bytes);
  requireValid(keys(pointer, ['schemaVersion', 'releaseSeq', 'manifest'])
    && pointer.schemaVersion === 1 && positive(pointer.releaseSeq), 'Invalid pointer schema or sequence');
  reference(pointer.manifest, LIMITS.manifest);
  return pointer;
}

export const parentOf = (verified) => ({ releaseSeq: verified.pointer.releaseSeq, sha256: verified.pointer.manifest.sha256 });

export function verifyBaseline(manifest, head) {
  if (head === null) {
    requireValid(manifest.parent === null, 'Candidate parent does not match empty fixture head');
    return;
  }
  requireValid(manifest.releaseSeq !== head.releaseSeq, 'Repeated release sequence');
  requireValid(manifest.releaseSeq > head.releaseSeq, 'Candidate release sequence is older than fixture head');
  requireValid(manifest.parent?.releaseSeq === head.releaseSeq && manifest.parent.sha256 === head.sha256,
    'Candidate parent does not match fixture head');
}

// Verify wire integrity independently of the source projection. A1's reduced
// fixtures pass their own collection inventory explicitly. To establish public
// eligibility or activate a fixture, also call verifyProjection with its input.
function* verifyWire({
  pointerBytes, canonicalApi, partitionProfile, head, expectedCollections = COLLECTIONS, aliasBytes, checked,
}) {
  checkCanonical(canonicalApi);
  requireValid(Object.hasOwn(PROFILES, partitionProfile), 'Choose partition profile A or B');
  const profile = PROFILES[partitionProfile];
  const { canonical, parseCanonical, sha256, digest } = canonicalApi;
  const spend = budget();
  const pointer = readPointer(pointerBytes, parseCanonical);
  function* loadBytes(path, { bytes, sha256: hash }) {
    spend(bytes);
    const raw = yield { path, bytes };
    requireValid(Buffer.isBuffer(raw) && raw.length === bytes, 'Artifact byte length mismatch');
    requireValid(sha256(raw) === hash, 'Artifact SHA-256 mismatch');
    return raw;
  }
  function* load(path, ref) {
    const raw = yield* loadBytes(path, ref);
    return { raw, value: parseCanonical(raw) };
  }
  const manifestPath = releasePath(pointer.releaseSeq, pointer.manifest.sha256);
  const { raw: manifestBytes, value: manifest } = yield* load(manifestPath, pointer.manifest);
  requireValid(keys(manifest, ['schemaVersion', 'releaseSeq', 'parent', 'publishedAt', 'requires', 'collections', 'lookup', 'contentVersion'],
    ['catalogTagRevision', 'restoresReleaseSeq'])
    && manifest.schemaVersion === 1 && manifest.releaseSeq === pointer.releaseSeq
    && canonical(manifest.requires) === canonical(REQUIRES) && isSha(manifest.contentVersion)
    && keys(manifest.collections, expectedCollections), 'Invalid manifest schema, compatibility or collection inventory');
  const { releaseSeq, parent, publishedAt, catalogTagRevision, restoresReleaseSeq } = manifest;
  releaseFields({ releaseSeq, parent, publishedAt, ...(catalogTagRevision !== undefined && { catalogTagRevision }),
    ...(restoresReleaseSeq !== undefined && { restoresReleaseSeq }) });
  if (head !== undefined) verifyBaseline(manifest, head);

  const records = {};
  const objects = new Map();
  let documents = 0;
  for (const [collection, spec] of Object.entries(manifest.collections)) {
    requireValid(Object.hasOwn(profile, collection) && keys(spec, ['count', 'digest', 'objects'])
      && Number.isSafeInteger(spec.count) && spec.count >= 0 && isSha(spec.digest) && Array.isArray(spec.objects)
      && spec.objects.length <= 2 ** profile[collection], 'Invalid collection descriptor');
    // Releases share most collections. The same descriptor over bytes with the same SHA-256 decodes to the same
    // rows, so they are decoded once; every byte is still read and hashed for every release.
    const key = checked && partitionProfile + collection + canonical(spec);
    const known = checked?.get(key);
    const rows = known?.rows ?? new Map();
    let decodedBytes = 0;
    let previous = '';
    for (const ref of spec.objects) {
      reference(ref, LIMITS.object, ['partition', 'count']);
      requireValid(typeof ref.partition === 'string' && /^[a-f0-9]{2}$/u.test(ref.partition) && ref.partition > previous
        && positive(ref.count) && ref.count <= spec.count, 'Unsorted or invalid partition descriptor');
      documents += ref.count;
      requireValid(documents <= LIMITS.documents, 'Release document budget exceeded');
      previous = ref.partition;
      const raw = yield* loadBytes(objectPath(ref.sha256), ref);
      objects.set(ref.sha256, ref.bytes);
      if (known) continue;
      const packet = parseCanonical(raw);
      requireValid(packet?.collection === collection && packet.partition === ref.partition, 'Shard identity mismatch');
      const decoded = decodeShard(packet, canonical);
      const size = boundJson(decoded, LIMITS.decoded);
      decodedBytes += size;
      spend(size);
      requireValid(Object.keys(decoded).length === ref.count, 'Shard record count mismatch');
      for (const [id, row] of Object.entries(decoded)) {
        requireValid(!rows.has(id) && partitionOf(id, profile[collection], sha256) === ref.partition,
          'Duplicate ID or incorrect record partition');
        requireValid(!isDisabledCalendarDefinition(collection, row), 'Disabled definition in public shard');
        const projected = projectRecord(collection, row, () => {});
        requireValid(canonical(projected) === canonical(row), 'Shard contains non-public projection fields');
        rows.set(id, row);
      }
    }
    if (known) spend(known.decodedBytes);
    else {
      requireValid(rows.size === spec.count && collectionDigest(rows, digest) === spec.digest, 'Collection digest or count mismatch');
      checked?.set(key, { rows, decodedBytes });
    }
    records[collection] = rows;
  }
  if (records.days) validatePeriodDayIdentities(records.days);
  reference(manifest.lookup, LIMITS.object);
  const { raw: lookupBytes } = yield* load(objectPath(manifest.lookup.sha256), manifest.lookup);
  requireValid(lookupBytes.equals(Buffer.from(canonical(makeLookup(records, canonical)))), 'Lookup selector coverage or ID mismatch');
  objects.set(manifest.lookup.sha256, manifest.lookup.bytes);
  requireValid(contentVersion(manifest.collections, catalogTagRevision, digest) === manifest.contentVersion, 'Content version mismatch');
  if (aliasBytes !== undefined) {
    requireValid(Buffer.isBuffer(aliasBytes) && aliasBytes.length <= LIMITS.alias && aliasBytes.at(-1) === 10
      && records.prayers && records.prayerCategories, 'Invalid public alias bytes');
    const alias = parseCanonical(aliasBytes.subarray(0, -1));
    validatePublicPrayerCatalog(alias);
    const expected = buildPublicPrayerCatalog({
      prayers: [...records.prayers.keys()].sort().map((id) => records.prayers.get(id)),
      categories: [...records.prayerCategories.keys()].sort().map((id) => records.prayerCategories.get(id)),
      tagRevision: catalogTagRevision,
    }, publishedAt);
    requireValid(canonical(alias) === canonical(expected), 'Alias diverges from release projection');
  }
  validateDependencies(records);
  spend();
  return { partitionProfile, pointer, manifest, records, objects, pointerBytes, manifestBytes, aliasBytes };
}

export async function verifyCandidate({ read, ...input }) {
  const wire = verifyWire(input);
  let step = wire.next();
  while (!step.done) step = wire.next(await read(step.value.path, step.value.bytes));
  return step.value;
}

// SQLite supplies the already-loaded bounded bytes inside its synchronous CAS.
export function verifyCandidateSync({ read, ...input }) {
  const wire = verifyWire(input);
  let step = wire.next();
  while (!step.done) step = wire.next(read(step.value.path, step.value.bytes));
  return step.value;
}

export function verifyProjection(verified, expected) {
  requireValid(verified.partitionProfile === expected.partitionProfile
    && verified.pointerBytes.equals(Buffer.from(expected.pointer))
    && verified.manifestBytes.equals(Buffer.from(expected.manifest))
    && verified.aliasBytes?.equals(Buffer.from(expected.alias)), 'Artifacts differ from the checked source projection');
}

export function compareReleases(before, after, cached = before.objects) {
  requireValid(before.partitionProfile === after.partitionProfile, 'Partition profile changed within release chain');
  const added = [...after.objects].filter(([hash]) => !cached.has(hash));
  const removed = [...before.objects.keys()].filter((hash) => !after.objects.has(hash)).sort();
  const pointerChanged = before.pointer.manifest.sha256 !== after.pointer.manifest.sha256;
  const manifestBytes = pointerChanged ? after.manifestBytes.length : 0;
  const pointerBytes = after.pointerBytes.length;
  const newObjectBytes = added.reduce((total, [, bytes]) => total + bytes, 0);
  return {
    contentChanged: before.manifest.contentVersion !== after.manifest.contentVersion,
    pointerChanged,
    changedCollections: Object.keys(after.manifest.collections).filter((name) =>
      before.manifest.collections[name]?.digest !== after.manifest.collections[name].digest),
    newObjects: added.map(([hash]) => hash).sort(), removedObjects: removed,
    reusedObjects: after.objects.size - added.length, pointerBytes, manifestBytes, newObjectBytes,
    deltaBytes: pointerBytes + manifestBytes + newObjectBytes,
  };
}

export function rollbackCandidate({ builder, historical, head, input }) {
  const { release } = input;
  verifyBaseline(release, parentOf(head));
  requireValid(release.restoresReleaseSeq === historical.manifest.releaseSeq, 'Rollback source sequence mismatch');
  const bundle = builder.buildArtifacts(input);
  requireValid(bundle.partitionProfile === historical.partitionProfile && bundle.partitionProfile === head.partitionProfile,
    'Partition profile changed within release chain');
  requireValid(Object.keys(bundle.objects).length === historical.objects.size
    && [...historical.objects.keys()].every((sha) => Object.hasOwn(bundle.objects, objectPath(sha)))
    && release.catalogTagRevision === historical.manifest.catalogTagRevision,
  'Historical content no longer matches the projection under current guards and policy');
  return bundle;
}
