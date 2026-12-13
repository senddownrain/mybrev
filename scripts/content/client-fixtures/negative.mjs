// G1 · C3.1 negative vectors. Each case is an overlay over one synthetic-c12a
// state: replaced/added files plus the pointer and the client head to assume.
// "Re-sealed" cases recompute every SHA up the chain so that exactly the named
// check fails, not an earlier hash check. NEVER publishable.
import * as canonicalApi from '../publisher/canonical.mjs';
import { collectionDigest, contentVersion, packProjection, releaseFields } from '../release-builder/builder.mjs';
import { decodeShard, encodeShard } from '../release-builder/codec.mjs';
import { budget, PROFILES, V1_HOSTING_ALIAS, V1_HOSTING_PREFIX } from '../release-builder/format.mjs';

const { canonical, digest, sha256 } = canonicalApi;
const CDN = V1_HOSTING_PREFIX;
const ALIAS = V1_HOSTING_ALIAS;
const enc = (text) => Buffer.from(text, 'utf8');

function stateOf(states, seq) {
  const files = states[seq - 1].files;
  const pointer = JSON.parse(files[CDN + 'current.json']);
  const manifestPath = `releases/${pointer.releaseSeq}-${pointer.manifest.sha256}.json`;
  return { files, pointer, manifestPath, manifest: JSON.parse(files[CDN + manifestPath]) };
}

// Replace objects (by old SHA) and/or the manifest value, then reseal manifest + pointer.
function reseal(state, { objects = {}, counts = {}, manifest = (value) => value, manifestBytes, pointer = (value) => value } = {}) {
  const added = {};
  const swap = (ref) => {
    if (!Object.hasOwn(objects, ref.sha256)) return ref;
    const bytes = objects[ref.sha256];
    const next = { ...ref, sha256: sha256(bytes), bytes: bytes.length, ...(counts[ref.sha256] && { count: counts[ref.sha256] }) };
    added[`objects/${next.sha256}.json`] = bytes;
    return next;
  };
  let value = structuredClone(state.manifest);
  for (const spec of Object.values(value.collections)) spec.objects = spec.objects.map(swap);
  value.lookup = swap(value.lookup);
  value = manifest(value);
  const body = manifestBytes ? manifestBytes(value) : enc(canonical(value));
  const ref = { sha256: sha256(body), bytes: body.length };
  added[`releases/${value.releaseSeq}-${ref.sha256}.json`] = body;
  const ptr = enc(canonical(pointer({ schemaVersion: 1, releaseSeq: value.releaseSeq, manifest: ref })));
  return { added, pointer: ptr };
}

const objectOf = (state, collection, index = 0) => {
  const ref = state.manifest.collections[collection].objects[index];
  return { ref, value: JSON.parse(state.files[`${CDN}objects/${ref.sha256}.json`]) };
};
const lookupOf = (state) => JSON.parse(state.files[`${CDN}objects/${state.manifest.lookup.sha256}.json`]);

// Pack the invalid rows without running the builder's source validation. The
// lookup, partitions, digests and SHA chain still describe the mutated records.
function periodOverlay(state, { id = 'fixture-string', ...patch }) {
  const records = Object.fromEntries(Object.entries(state.manifest.collections).map(([name, spec]) =>
    [name, new Map(spec.objects.flatMap((_, index) =>
      Object.entries(decodeShard(objectOf(state, name, index).value, canonical))))]));
  const row = records.days.get('fixture-string');
  records.days.delete(row.id);
  records.days.set(id, { ...row, ...patch, id });
  const { releaseSeq, parent, publishedAt, catalogTagRevision } = state.manifest;
  const release = releaseFields({ releaseSeq, parent, publishedAt, catalogTagRevision });
  const bundle = packProjection(records, release, PROFILES.A, canonicalApi, budget());
  const added = Object.fromEntries(Object.entries(bundle.objects).filter(([path]) => !Object.hasOwn(state.files, CDN + path))
    .map(([path, text]) => [path, enc(text)]));
  added[bundle.manifestPath] = enc(bundle.manifest);
  return { added, pointer: enc(bundle.pointer) };
}

export function negativeCases(states) {
  const s1 = stateOf(states, 1);
  const s2 = stateOf(states, 2);
  const head1 = { releaseSeq: 1, sha256: s1.pointer.manifest.sha256 };
  const head2 = { releaseSeq: 2, sha256: s2.pointer.manifest.sha256 };
  // The days shard that uses the string table (holds the edited fixture-day).
  const days = s2.manifest.collections.days.objects.map((_, index) => objectOf(s2, 'days', index))
    .find(({ value }) => value.strings.length > 0);
  const readings = objectOf(s2, 'readings', 0);
  const cases = [];
  const add = (id, description, base, head, expect, { added = {}, pointer, alias, removed = [] }) =>
    cases.push({ id, description, baseState: base, head, expect, added, pointer, alias, removed });
  const resealed = (id, description, base, head, expect, change) => add(id, description, base.manifest.releaseSeq, head, expect,
    reseal(base, change));
  const mutateDays = (fn) => ({ objects: { [days.ref.sha256]: enc(canonical(fn(structuredClone(days.value)))) } });

  add('stale-pointer', 'Head is seq 2; the server still returns the seq 1 pointer.', 1, head2,
    { client: 'ignore', reason: 'stale-seq', c3: 'older than fixture head' }, { pointer: enc(states[0].files[CDN + 'current.json']) });
  resealed('seq-conflict', 'Same releaseSeq 2 as the active head but a different manifest SHA.', s2, head2,
    { client: 'reject', reason: 'seq-conflict', c3: 'Repeated release sequence' },
    { manifest: (m) => ({ ...m, publishedAt: '2026-12-09T00:00:02.999Z' }) });
  add('pointer-wrong-bytes', 'Pointer declares manifest bytes + 1.', 2, head1,
    { client: 'reject', reason: 'byte-length', c3: 'byte length mismatch' },
    { pointer: enc(canonical({ ...s2.pointer, manifest: { ...s2.pointer.manifest, bytes: s2.pointer.manifest.bytes + 1 } })) });
  {
    const bytes = enc(s2.files[CDN + s2.manifestPath].replace('"publishedAt":"2026', '"publishedAt":"2027'));
    add('manifest-wrong-hash', 'Manifest bytes at the pointer path differ (same length).', 2, head1,
      { client: 'reject', reason: 'sha256', c3: 'SHA-256 mismatch' }, { added: { [s2.manifestPath]: bytes } });
  }
  {
    const path = `objects/${days.ref.sha256}.json`;
    const text = s2.files[CDN + path];
    const bytes = enc(text.slice(0, -2) + (text.at(-2) === '}' ? ']' : '}') + text.at(-1));
    add('object-wrong-hash', 'Object bytes differ from the manifest SHA (same length).', 2, head1,
      { client: 'reject', reason: 'sha256', c3: 'SHA-256 mismatch' }, { added: { [path]: bytes } });
  }
  add('object-missing', 'A referenced object returns 404.', 2, head1,
    { client: 'reject', reason: 'missing-object', c3: 'byte length mismatch' }, { removed: [`objects/${days.ref.sha256}.json`] });
  // Releases 1 and 2 share this lookup SHA, so the outcome depends on what the client already stores.
  add('lookup-missing', 'The lookup object returns 404. `client` is the result without stored objects.', 2, head1,
    { client: 'reject', reason: 'missing-object', c3: 'byte length mismatch',
      byStoredObjects: { none: 'reject', 'release-1': 'accept' } },
    { removed: [`objects/${s2.manifest.lookup.sha256}.json`] });
  resealed('invalid-utf8', 'Re-sealed object with an invalid UTF-8 sequence.', s2, head1,
    { client: 'reject', reason: 'utf8', c3: 'valid UTF-8 JSON' },
    { objects: { [days.ref.sha256]: Buffer.concat([enc(canonical(days.value)).subarray(0, -1), Buffer.from([0xc3, 0x28]), enc('}')]) } });
  resealed('not-jcs-whitespace', 'Re-sealed object with insignificant whitespace (not JCS).', s2, head1,
    { client: 'reject', reason: 'jcs', c3: 'canonical JCS' }, { objects: { [days.ref.sha256]: enc(JSON.stringify(days.value, null, 1)) } });
  resealed('not-jcs-key-order', 'Re-sealed manifest with keys not in UTF-16 order.', s2, head1,
    { client: 'reject', reason: 'jcs', c3: 'canonical JCS' },
    { manifestBytes: (m) => enc(JSON.stringify({ schemaVersion: m.schemaVersion, ...m })) });
  resealed('duplicate-key', 'Re-sealed manifest with a duplicated key.', s2, head1,
    { client: 'reject', reason: 'duplicate-key', c3: 'canonical JCS' },
    { manifestBytes: (m) => enc(canonical(m).replace('{', '{"contentVersion":"0",')) });
  resealed('unknown-schema', 'Manifest schemaVersion 2.', s2, head1,
    { client: 'keep-previous', reason: 'unknown-schema', c3: 'Invalid manifest schema' }, { manifest: (m) => ({ ...m, schemaVersion: 2 }) });
  resealed('unknown-codec-required', 'requires.codecVersions [1,2].', s2, head1,
    { client: 'keep-previous', reason: 'unknown-codec', c3: 'Invalid manifest schema' },
    { manifest: (m) => ({ ...m, requires: { ...m.requires, codecVersions: [1, 2] } }) });
  resealed('reader-too-old', 'requires.minReaderVersion 2.', s2, head1,
    { client: 'keep-previous', reason: 'min-reader', c3: 'Invalid manifest schema' },
    { manifest: (m) => ({ ...m, requires: { ...m.requires, minReaderVersion: 2 } }) });
  resealed('unknown-liturgy-data', 'requires.liturgyDataVersion 2.', s2, head1,
    { client: 'keep-previous', reason: 'liturgy-data-version', c3: 'Invalid manifest schema' },
    { manifest: (m) => ({ ...m, requires: { ...m.requires, liturgyDataVersion: 2 } }) });
  resealed('object-unknown-codec', 'Object codecVersion 2.', s2, head1,
    { client: 'reject', reason: 'unknown-codec', c3: 'Invalid shard schema/codec' }, mutateDays((v) => ({ ...v, codecVersion: 2 })));
  resealed('string-table-ref-out-of-range', 'String reference beyond the table.', s2, head1,
    { client: 'reject', reason: 'string-table', c3: 'Invalid string-table reference' }, mutateDays((v) => {
      const [id] = Object.keys(v.docs);
      v.docs[id].laudesAnt1 = '\u0001' + v.strings.length;
      return v;
    }));
  resealed('string-table-short-entry', 'Table entry shorter than 32 UTF-16 units.', s2, head1,
    { client: 'reject', reason: 'string-table', c3: 'Invalid string table' }, mutateDays((v) => ({ ...v, strings: [...v.strings, 'short'] })));
  resealed('string-table-leading-zero', 'Reference with a leading zero.', s2, head1,
    { client: 'reject', reason: 'string-table', c3: 'Invalid string-table reference' }, mutateDays((v) => {
      const row = Object.values(v.docs).find((item) => Object.values(item).some((value) => String(value).startsWith('\u0001')));
      const key = Object.keys(row).find((name) => String(row[name]).startsWith('\u0001'));
      row[key] = '\u00010' + row[key].slice(1);
      return v;
    }));
  resealed('string-table-unused-entry', 'Unused (or out of first-use order) table entry.', s2, head1,
    { client: 'reject', reason: 'string-table', c3: 'Noncanonical string table' },
    mutateDays((v) => ({ ...v, strings: [...v.strings, 'Невыкарыстаны радок табліцы, даўжэйшы за 32 знакі.'] })));
  resealed('long-literal', 'A ≥32-unit literal not moved to the table.', s2, head1,
    { client: 'reject', reason: 'string-table', c3: 'Long literal' }, mutateDays((v) => {
      const [id] = Object.keys(v.docs);
      v.docs[id].laudesPs1 = '<p>Доўгі літарал, які павінен быў трапіць у табліцу радкоў.</p>';
      return v;
    }));
  resealed('id-key-mismatch', 'Decoded row id differs from its key.', s2, head1,
    { client: 'reject', reason: 'id-mismatch', c3: 'Invalid or duplicate shard record ID' }, mutateDays((v) => {
      const [id] = Object.keys(v.docs);
      v.docs[id].id = id + '-other';
      return v;
    }));
  resealed('wrong-partition', 'Record placed in a shard its ID does not hash to.', s2, head1,
    { client: 'reject', reason: 'partition', c3: 'Shard identity mismatch|incorrect record partition' },
    mutateDays((v) => ({ ...v, partition: v.partition === '00' ? '01' : '00' })));
  resealed('count-mismatch', 'Collection count + 1.', s2, head1,
    { client: 'reject', reason: 'count', c3: 'Collection digest or count mismatch' },
    { manifest: (m) => ({ ...m, collections: { ...m.collections, days: { ...m.collections.days, count: m.collections.days.count + 1 } } }) });
  resealed('digest-mismatch', 'Collection digest of another collection.', s2, head1,
    { client: 'reject', reason: 'digest', c3: 'Collection digest or count mismatch' },
    { manifest: (m) => ({ ...m, collections: { ...m.collections, days: { ...m.collections.days, digest: m.collections.readings.digest } } }) });
  resealed('content-version-mismatch', 'contentVersion of release 1 on release 2 bytes.', s2, head1,
    { client: 'reject', reason: 'content-version', c3: 'Content version mismatch' },
    { manifest: (m) => ({ ...m, contentVersion: s1.manifest.contentVersion }) });
  {
    const target = objectOf(s2, 'readings', 1);
    const extra = Object.keys(readings.value.docs).length;
    const other = structuredClone(target.value);
    Object.assign(other.docs, structuredClone(readings.value.docs));
    resealed('duplicate-id-across-shards', 'One readings ID repeated in a second shard (counts adjusted).', s2, head1,
      { client: 'reject', reason: 'duplicate-id', c3: 'Duplicate ID or incorrect record partition' },
      { objects: { [target.ref.sha256]: enc(canonical(other)) }, counts: { [target.ref.sha256]: target.ref.count + extra },
        manifest: (m) => ({ ...m, collections: { ...m.collections,
          readings: { ...m.collections.readings, count: m.collections.readings.count + extra } } }) });
  }
  resealed('non-public-field', 'Shard row carries an access field (priestOnly).', s2, head1,
    { client: 'reject', reason: 'non-public-field', c3: 'Unregistered fields|non-public projection fields' }, mutateDays((v) => {
      const [id] = Object.keys(v.docs);
      v.docs[id].priestOnly = false;
      return v;
    }));
  {
    const lookup = lookupOf(s2);
    const dangling = structuredClone(lookup);
    dangling.entries[0][1] = [...dangling.entries[0][1], 'missing-record'].sort();
    resealed('dangling-selector', 'Lookup lists an ID absent from the collection.', s2, head1,
      { client: 'reject', reason: 'lookup', c3: 'Lookup selector coverage or ID mismatch' },
      { objects: { [s2.manifest.lookup.sha256]: enc(canonical(dangling)) } });
    const missing = structuredClone(lookup);
    missing.entries.pop();
    resealed('lookup-missing-selector', 'Lookup omits a selector present in the records.', s2, head1,
      { client: 'reject', reason: 'lookup', c3: 'Lookup selector coverage or ID mismatch' },
      { objects: { [s2.manifest.lookup.sha256]: enc(canonical(missing)) } });
    const unsorted = structuredClone(lookup);
    unsorted.entries.reverse();
    resealed('lookup-unsorted', 'Lookup entries not in JCS selector order.', s2, head1,
      { client: 'reject', reason: 'lookup', c3: 'Lookup selector coverage or ID mismatch' },
      { objects: { [s2.manifest.lookup.sha256]: enc(canonical(unsorted)) } });
  }
  resealed('unknown-collection', 'Manifest adds a collection outside the V1 allowlist.', s2, head1,
    { client: 'reject', reason: 'collection-inventory', c3: 'Invalid manifest schema' },
    { manifest: (m) => ({ ...m, collections: { ...m.collections, songs: m.collections.invitatoriums } }) });
  resealed('missing-collection', 'Manifest omits one V1 collection.', s2, head1,
    { client: 'reject', reason: 'collection-inventory', c3: 'Invalid manifest schema' }, { manifest: (m) => {
      const { prayers: _omit, ...collections } = m.collections;
      return { ...m, collections };
    } });
  {
    const big = enc(canonical({ ...s2.pointer, padding: 'x'.repeat(4096) }));
    add('oversized-pointer', 'current.json above the 4 KiB limit.', 2, head1,
      { client: 'reject', reason: 'oversized', c3: 'Invalid pointer bytes' }, { pointer: big });
  }
  const alias = states[1].files[ALIAS];
  add('alias-no-lf', 'V1 alias without its trailing LF.', 2, head1,
    { client: 'reject', reason: 'alias-bytes', c3: 'Invalid public alias bytes' }, { alias: enc(alias.slice(0, -1)) });
  add('alias-crlf', 'V1 alias ending in CRLF.', 2, head1,
    { client: 'reject', reason: 'alias-bytes', c3: 'canonical JCS' }, { alias: enc(alias.slice(0, -1) + '\r\n') });
  add('alias-diverges', 'V1 alias of release 1 served with release 2 (different publishedAt).', 2, head1,
    { client: 'reject', reason: 'alias-projection', c3: 'Alias diverges' }, { alias: enc(states[0].files[ALIAS]) });
  resealed('parent-mismatch', 'Parent points to a SHA that is not the head. Client may install; publisher rejects.', s2, head1,
    { client: 'accept', reason: 'audit-only', c3: 'parent does not match' },
    { manifest: (m) => ({ ...m, parent: { releaseSeq: 1, sha256: '0'.repeat(64) } }) });

  // Wave 2 (CLIENT_CONTRACT.md). Compatibility: decided from pointer and manifest alone.
  resealed('manifest-extra-metadata', 'Unknown top-level manifest key. The reader ignores it and installs.', s2, head1,
    { client: 'accept', reason: 'compatible-metadata', c3: 'Invalid manifest schema' },
    { manifest: (m) => ({ ...m, g1BuildLabel: 'synthetic' }) });
  add('pointer-unknown-schema', 'Pointer schemaVersion 2. Nothing else is requested.', 2, head1,
    { client: 'keep-previous', reason: 'unknown-schema', c3: 'Invalid pointer schema', fetchObjects: false },
    { pointer: enc(canonical({ ...s2.pointer, schemaVersion: 2 })) });
  add('pointer-extra-field', 'Unknown pointer key (only top-level manifest metadata is extensible).', 2, head1,
    { client: 'reject', reason: 'schema', c3: 'Invalid pointer schema', fetchObjects: false },
    { pointer: enc(canonical({ ...s2.pointer, g1BuildLabel: 'synthetic' })) });
  const everyObject = [...new Set([...Object.values(s2.manifest.collections).flatMap((spec) => spec.objects), s2.manifest.lookup]
    .map((ref) => `objects/${ref.sha256}.json`))].sort();
  // All objects are absent: a reader that fetches before deciding reports a missing object instead.
  const beforeFetch = (id, description, reason, client, change, c3 = 'Invalid manifest schema') => add(id, description, 2, head1,
    { client, reason, c3, fetchObjects: false }, { ...reseal(s2, { manifest: change }), removed: everyObject });
  const requires = (patch) => (m) => ({ ...m, requires: { ...m.requires, ...patch } });
  beforeFetch('before-fetch-schema', 'Manifest schemaVersion 2, no objects served.', 'unknown-schema', 'keep-previous',
    (m) => ({ ...m, schemaVersion: 2 }));
  beforeFetch('before-fetch-min-reader', 'minReaderVersion 2, no objects served.', 'min-reader', 'keep-previous', requires({ minReaderVersion: 2 }));
  beforeFetch('before-fetch-codec-added', 'codecVersions [1,2], no objects served.', 'unknown-codec', 'keep-previous', requires({ codecVersions: [1, 2] }));
  beforeFetch('before-fetch-codec-replaced', 'codecVersions [2], no objects served.', 'unknown-codec', 'keep-previous', requires({ codecVersions: [2] }));
  beforeFetch('before-fetch-liturgy-data', 'liturgyDataVersion 2, no objects served.', 'liturgy-data-version', 'keep-previous', requires({ liturgyDataVersion: 2 }));
  beforeFetch('requires-extra-key', 'Unknown key inside requires.', 'schema', 'reject', requires({ g1Capability: 1 }));
  beforeFetch('requires-empty-codecs', 'codecVersions [].', 'schema', 'reject', requires({ codecVersions: [] }));
  beforeFetch('requires-missing-key', 'requires without liturgyDataVersion.', 'schema', 'reject', (m) => {
    const { liturgyDataVersion: _omit, ...rest } = m.requires;
    return { ...m, requires: rest };
  });
  beforeFetch('descriptor-extra-key', 'Unknown key inside a collection descriptor.', 'schema', 'reject',
    (m) => ({ ...m, collections: { ...m.collections, completoriums: { ...m.collections.completoriums, g1Hint: 1 } } }),
    'Invalid collection descriptor');
  {
    // Fully re-sealed (digest and contentVersion too): only the field allowlist can catch it.
    const rows = new Map(s2.manifest.collections.days.objects.flatMap((_, index) =>
      Object.entries(decodeShard(objectOf(s2, 'days', index).value, canonical))));
    const shard = decodeShard(days.value, canonical);
    const [id] = Object.keys(shard);
    shard[id] = { ...shard[id], g1Unregistered: 'synthetic' };
    rows.set(id, shard[id]);
    const packet = encodeShard('days', days.ref.partition, new Map(Object.entries(shard)), canonical);
    resealed('unknown-public-field', 'Row with a field outside the V1 registry; every SHA, digest and contentVersion is consistent.', s2, head1,
      { client: 'reject', reason: 'unknown-field', c3: 'Unregistered fields' },
      { objects: { [days.ref.sha256]: enc(canonical(packet)) }, manifest: (m) => {
        const collections = { ...m.collections, days: { ...m.collections.days, digest: collectionDigest(rows, digest) } };
        return { ...m, collections, contentVersion: contentVersion(collections, m.catalogTagRevision, digest) };
      } });
  }
  add('period-day-conflict', 'Two current days claim the same logical period slot with different tuple types.', 2, head1,
    { client: 'reject', reason: 'period-day-conflict', c3: 'Conflicting period days' },
    periodOverlay(s2, { _dayOfWeek: '3' }));
  add('period-day-canonical-mismatch', 'A canonical ID disagrees with its own period selector.', 2, head1,
    { client: 'reject', reason: 'period-day-canonical-mismatch', c3: 'Canonical period day conflicts with its selector' },
    periodOverlay(s2, { id: 'advent-w2-d5' }));
  add('period-day-retired-canonical', 'A retired day occupies a canonical ID that the reader could still resolve directly.', 2, head1,
    { client: 'reject', reason: 'period-day-retired-canonical', c3: 'Retired canonical period day' },
    periodOverlay(s2, { id: 'advent-w2-d4', _obsolete: true }));
  return cases;
}

export function buildNegativeCases(states) {
  const out = [];
  const index = [];
  for (const item of negativeCases(states)) {
    const dir = `negative/${item.id}/`;
    const files = {};
    for (const [path, bytes] of Object.entries(item.added)) {
      out.push([`${dir}hosting/${CDN}${path}`, bytes]);
      files[CDN + path] = { sha256: sha256(bytes), bytes: bytes.length };
    }
    if (item.pointer) out.push([`${dir}${CDN}current.json`, item.pointer]);
    if (item.alias) out.push([`${dir}${ALIAS}`, item.alias]);
    const meta = {
      id: item.id, description: item.description, publishable: false, base: `synthetic-c12a/states/${item.baseState}`,
      head: item.head, pointerOverride: Boolean(item.pointer), aliasOverride: Boolean(item.alias),
      removed: item.removed.map((path) => CDN + path), added: files, expect: item.expect,
    };
    out.push([`${dir}case.json`, canonical(meta) + '\n']);
    index.push({ id: item.id, ...item.expect });
  }
  out.push(['negative/INDEX.json', canonical(index) + '\n']);
  return out;
}
