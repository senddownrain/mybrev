import { getPeriodDayDocumentId } from '../ordo/periods.js';
import { canonicalPeriodDayId, validPeriodSelector } from './selectors.mjs';
import { decodeShard } from './codec.mjs';
import { PUBLIC_FIELDS } from './publicFields.mjs';
import { partitionOf, sha256Hex } from './hash.mjs';
import { bytesEqual, canonical, parseCanonicalBytes, utf8 } from './jcs.mjs';
import {
  check, COLLECTIONS, ERR, hasKeys, isId, isPlainObject, isSha, isTimestamp, LIMITS, LOOKUP_COLLECTIONS,
  positive, PROFILE_A, READER_VERSION, SUPPORTED_CODECS, SUPPORTED_LITURGY_DATA, SUPPORTED_SCHEMA,
} from './format.mjs';

function descriptor(value, max, extras = []) {
  check(hasKeys(value, ['sha256', 'bytes', ...extras]) && isSha(value.sha256) && positive(value.bytes)
    && value.bytes <= max, ERR.schema, 'Invalid artifact descriptor');
}

/** Exact bytes first: length and SHA-256 before any parse. */
export async function verifyBytes(bytes, { bytes: length, sha256 }) {
  check(bytes.byteLength === length, ERR.length, 'Artifact byte length mismatch');
  check(await sha256Hex(bytes) === sha256, ERR.hash, 'Artifact SHA-256 mismatch');
  return parseCanonicalBytes(bytes);
}

export function readPointer(bytes) {
  check(bytes.byteLength <= LIMITS.pointer, ERR.oversize, 'Pointer exceeds 4 KiB');
  const { value } = parseCanonicalBytes(bytes);
  check(isPlainObject(value) && Object.hasOwn(value, 'schemaVersion'), ERR.schema, 'Invalid pointer');
  check(value.schemaVersion === SUPPORTED_SCHEMA, ERR.unsupported, 'Unknown pointer schemaVersion');
  check(hasKeys(value, ['schemaVersion', 'releaseSeq', 'manifest']) && positive(value.releaseSeq), ERR.schema,
    'Invalid pointer schema or sequence');
  descriptor(value.manifest, LIMITS.manifest);
  return value;
}

/** Reader compatibility gate, checked before any object is downloaded. */
export function checkRequires(requires) {
  check(hasKeys(requires, ['minReaderVersion', 'codecVersions', 'liturgyDataVersion']), ERR.schema, 'Invalid requires');
  const { minReaderVersion, codecVersions, liturgyDataVersion } = requires;
  check(positive(minReaderVersion) && positive(liturgyDataVersion) && Array.isArray(codecVersions)
    && codecVersions.length > 0 && codecVersions.every(positive)
    && codecVersions.every((value, index) => index === 0 || value > codecVersions[index - 1]), ERR.schema,
  'Invalid requires values');
  check(minReaderVersion <= READER_VERSION, ERR.unsupported, 'Release requires a newer reader');
  check(codecVersions.every((value) => SUPPORTED_CODECS.includes(value)), ERR.unsupported, 'Unknown codec version');
  check(liturgyDataVersion === SUPPORTED_LITURGY_DATA, ERR.unsupported, 'Unknown liturgyDataVersion');
}

export const contentVersionOf = (collections, catalogTagRevision) => sha256Hex(canonical({
  collections: Object.fromEntries(Object.entries(collections).map(([name, value]) => [name, value.digest])),
  catalogTagRevision: catalogTagRevision ?? null,
}));

/**
 * Verify a manifest against its pointer. Returns the manifest and its canonical
 * text. Objects are verified separately because Web installs a bounded window.
 */
export async function verifyManifest(bytes, pointer, { profile = PROFILE_A } = {}) {
  check(bytes.byteLength <= LIMITS.manifest, ERR.oversize, 'Manifest exceeds 256 KiB');
  const { value: manifest, text } = await verifyBytes(bytes, pointer.manifest);
  check(isPlainObject(manifest) && manifest.schemaVersion === SUPPORTED_SCHEMA, ERR.unsupported,
    'Unknown manifest schemaVersion');
  // Compatibility first: a release for a newer reader may have another shape.
  checkRequires(manifest.requires);
  // Unknown keys are allowed here only, at the top level (G1 CLIENT_CONTRACT.md); their values are never used.
  check(['releaseSeq', 'parent', 'publishedAt', 'collections', 'lookup', 'contentVersion']
    .every((key) => Object.hasOwn(manifest, key)), ERR.schema, 'Missing manifest fields');
  const { releaseSeq, parent, publishedAt, catalogTagRevision, restoresReleaseSeq } = manifest;
  check(releaseSeq === pointer.releaseSeq, ERR.schema, 'Manifest sequence differs from pointer');
  check(isTimestamp(publishedAt), ERR.schema, 'Invalid publishedAt');
  check(parent === null || (hasKeys(parent, ['releaseSeq', 'sha256']) && positive(parent.releaseSeq)
    && parent.releaseSeq < releaseSeq && isSha(parent.sha256)), ERR.schema, 'Invalid parent');
  check(restoresReleaseSeq === undefined || (parent !== null && positive(restoresReleaseSeq)
    && restoresReleaseSeq < parent.releaseSeq), ERR.schema, 'Invalid restoresReleaseSeq');
  check(catalogTagRevision === undefined || positive(catalogTagRevision), ERR.schema, 'Invalid catalogTagRevision');
  check(hasKeys(manifest.collections, COLLECTIONS), ERR.schema, 'Manifest collection inventory differs from V1 allowlist');
  let documents = 0;
  const seen = new Set();
  for (const [collection, spec] of Object.entries(manifest.collections)) {
    const bits = profile[collection];
    check(hasKeys(spec, ['count', 'digest', 'objects']) && Number.isSafeInteger(spec.count) && spec.count >= 0
      && isSha(spec.digest) && Array.isArray(spec.objects) && spec.objects.length <= 2 ** bits, ERR.schema,
    `Invalid collection descriptor ${collection}`);
    let previous = '';
    let total = 0;
    for (const ref of spec.objects) {
      descriptor(ref, LIMITS.object, ['partition', 'count']);
      check(typeof ref.partition === 'string' && /^[a-f0-9]{2}$/u.test(ref.partition) && ref.partition > previous
        && Number.parseInt(ref.partition, 16) < 2 ** bits && positive(ref.count), ERR.schema,
      `Unsorted or invalid partition in ${collection}`);
      check(!seen.has(ref.sha256), ERR.schema, 'Duplicate object reference');
      seen.add(ref.sha256);
      previous = ref.partition;
      total += ref.count;
    }
    check(total === spec.count, ERR.count, `Partition counts differ from ${collection} count`);
    documents += total;
  }
  check(documents <= LIMITS.documents, ERR.oversize, 'Release document budget exceeded');
  descriptor(manifest.lookup, LIMITS.object);
  check(await contentVersionOf(manifest.collections, catalogTagRevision) === manifest.contentVersion, ERR.digest,
    'contentVersion differs from collection digests');
  return { manifest, text };
}

const CALENDAR_DEFINITIONS = ['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides'];

/** Verify one collection object from its manifest descriptor; returns decoded rows by ID. */
export async function verifyCollectionObject(bytes, ref, collection, { profile = PROFILE_A } = {}) {
  check(bytes.byteLength <= LIMITS.object, ERR.oversize, 'Object exceeds 2 MiB');
  const { value: packet } = await verifyBytes(bytes, ref);
  const rows = decodeShard(packet, { collection, partition: ref.partition });
  const ids = Object.keys(rows);
  check(ids.length === ref.count, ERR.count, 'Object record count mismatch');
  const allowed = PUBLIC_FIELDS[collection];
  for (const id of ids) {
    check(await partitionOf(id, profile[collection]) === ref.partition, ERR.partition, 'Record in the wrong partition');
    for (const key of Object.keys(rows[id])) {
      check(allowed.has(key), ERR.nonPublicField, 'Field outside the public V1 allowlist', { collection, id, field: key });
    }
    // Two states the builder refuses to publish: old and new readers would show them differently.
    check(collection !== 'readings' || rows[id]._obsolete !== true, ERR.schema, 'Retired reading in a public object', { id });
    check(!CALENDAR_DEFINITIONS.includes(collection) || rows[id].enabled !== false, ERR.schema,
      'Disabled calendar definition in a public object', { collection, id });
  }
  return rows;
}

export const recordHash = (row) => sha256Hex(canonical(row));

/** Logical digest over a complete collection (all partitions). */
export async function collectionDigest(rowsById) {
  const ids = Object.keys(rowsById).sort();
  const pairs = [];
  for (const id of ids) pairs.push([id, await recordHash(rowsById[id])]);
  return sha256Hex(canonical(pairs));
}

const SELECTOR_TYPES = Object.freeze({
  days: { date: 1, feast: 1, period: 3 },
  liturgicalProperTexts: { date: 1 },
  readings: { date: 1, feast: 1, dayId: 1, period: 3 },
});


/**
 * Verify lookup bytes. Dangling references are detected structurally here
 * (the ID's partition must exist in the manifest) and finally when the shard is read.
 */
export async function verifyLookup(bytes, ref, manifest, { profile = PROFILE_A } = {}) {
  check(bytes.byteLength <= LIMITS.object, ERR.oversize, 'Lookup exceeds 2 MiB');
  const { value } = await verifyBytes(bytes, ref);
  check(hasKeys(value, ['codecVersion', 'kind', 'entries']) && value.kind === 'lookup', ERR.lookup, 'Invalid lookup');
  check(value.codecVersion === 1, ERR.codec, 'Lookup codec differs from the release requirements');
  check(Array.isArray(value.entries), ERR.lookup, 'Invalid lookup entries');
  const index = new Map();
  const partitions = Object.fromEntries(LOOKUP_COLLECTIONS.map((name) => [name,
    new Set(manifest.collections[name].objects.map((item) => item.partition))]));
  let previous = null;
  const periodDays = new Map();
  const hashed = new Map();
  for (const entry of value.entries) {
    check(Array.isArray(entry) && entry.length === 2 && Array.isArray(entry[0]) && Array.isArray(entry[1]), ERR.lookup,
      'Invalid lookup entry');
    const [selector, ids] = entry;
    const [collection, type, ...values] = selector;
    check(Object.hasOwn(SELECTOR_TYPES, collection) && Object.hasOwn(SELECTOR_TYPES[collection], type)
      && values.length === SELECTOR_TYPES[collection][type]
      && (type === 'period' ? validPeriodSelector(collection, values) : isId(values[0])), ERR.lookup, 'Unknown selector');
    const key = canonical(selector);
    check(previous === null || key > previous, ERR.lookup, 'Lookup selectors are unsorted or repeated');
    previous = key;
    check(ids.length > 0 && ids.every((id, i) => isId(id) && (i === 0 || id > ids[i - 1])), ERR.lookup,
      'Lookup IDs are not unique and sorted');
    for (const id of ids) {
      if (collection === 'days' && type === 'period') {
        const slot = getPeriodDayDocumentId(...values);
        const canonicalId = canonicalPeriodDayId(id);
        check(!canonicalId || canonicalId === slot, ERR.periodMismatch,
          'Canonical day ID differs from its period lookup', { id, slot });
        check(!periodDays.has(slot) || periodDays.get(slot) === id, ERR.periodConflict,
          'Multiple day IDs claim the same period slot', { slot });
        periodDays.set(slot, id);
      }
      const memo = `${collection}\u0000${id}`;
      if (!hashed.has(memo)) hashed.set(memo, await partitionOf(id, profile[collection]));
      check(partitions[collection].has(hashed.get(memo)), ERR.dangling, 'Lookup references a missing partition',
        { collection, id });
    }
    index.set(key, ids);
  }
  return { index, periodDays };
}

export { bytesEqual, utf8 };
