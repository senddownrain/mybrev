import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { TextDecoder } from 'node:util';

const read = (file) => readFile(new URL(file, import.meta.url));
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
const sha256 = /^[a-f0-9]{64}$/u;

// Only the I-JSON values used by this fixture.
function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const entries = Object.keys(value).sort()
      .map((key) => `${JSON.stringify(key)}:${canonical(value[key])}`);
    return `{${entries.join(',')}}`;
  }
  return JSON.stringify(value);
}

function parseCanonical(bytes) {
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  assert.deepEqual(bytes, Buffer.from(canonical(parsed)));
  return parsed;
}

function verifyReference(bytes, reference) {
  assert.equal(bytes.length, reference.bytes, 'byte length mismatch');
  assert.match(reference.sha256, sha256);
  assert.equal(hash(bytes), reference.sha256, 'SHA-256 mismatch');
  return parseCanonical(bytes);
}

async function loadObject(reference) {
  assert.match(reference.sha256, sha256);
  return verifyReference(await read(`objects/${reference.sha256}.json`), reference);
}

async function loadRelease(seq) {
  const pointer = parseCanonical(await read(`pointers/${seq}.json`));
  assert.equal(pointer.schemaVersion, 1);
  assert.equal(pointer.releaseSeq, seq);
  assert.match(pointer.manifest.sha256, sha256);
  const bytes = await read(`releases/${seq}-${pointer.manifest.sha256}.json`);
  const manifest = verifyReference(bytes, pointer.manifest);
  assert.equal(manifest.releaseSeq, seq);
  assert.equal(manifest.schemaVersion, 1);
  assert.deepEqual(manifest.requires, { codecVersions: [1], liturgyDataVersion: 1, minReaderVersion: 1 });
  assert.deepEqual(Object.keys(manifest.collections), ['days', 'liturgicalCalendarMeta']);
  return { manifest, sha256: pointer.manifest.sha256 };
}

async function readOnlyRecord(manifest, collection, bits) {
  const descriptor = manifest.collections[collection];
  assert.equal(descriptor.count, 1);
  assert.equal(descriptor.objects.length, 1);
  const [ref] = descriptor.objects;
  assert.equal(ref.count, 1);
  const packet = await loadObject(ref);
  assert.equal(packet.codecVersion, 1);
  assert.equal(packet.collection, collection);
  const ids = Object.keys(packet.docs);
  assert.equal(ids.length, 1);
  const [id] = ids;
  const bucket = parseInt(hash(id).slice(0, 2), 16) >> (8 - bits);
  assert.equal(ref.partition, bucket.toString(16).padStart(2, '0'));
  assert.equal(packet.partition, ref.partition);
  const doc = Object.fromEntries(Object.entries(packet.docs[id]).map(([key, value]) => {
    if (typeof value !== 'string' || !value.startsWith('\u0001')) return [key, value];
    assert.match(value.slice(1), /^(?:0|[1-9][0-9]*)$/u);
    const decoded = packet.strings[Number(value.slice(1))];
    assert.equal(typeof decoded, 'string');
    assert.ok(decoded.length >= 32);
    return [key, decoded];
  }));
  assert.equal(doc.id, id);
  assert.equal(descriptor.digest, hash(canonical([[id, hash(canonical(doc))]])));
  return doc;
}

test('three immutable releases change one antiphon and then restore its original object', async () => {
  const [initial, updated, restored] = await Promise.all([1, 2, 3].map(loadRelease));
  assert.equal(initial.manifest.parent, null);
  assert.deepEqual(updated.manifest.parent, { releaseSeq: 1, sha256: initial.sha256 });
  assert.deepEqual(restored.manifest.parent, { releaseSeq: 2, sha256: updated.sha256 });
  assert.equal(restored.manifest.restoresReleaseSeq, 1);

  const records = [];
  for (const { manifest } of [initial, updated, restored]) {
    const [day, calendar, lookup] = await Promise.all([
      readOnlyRecord(manifest, 'days', 6),
      readOnlyRecord(manifest, 'liturgicalCalendarMeta', 0),
      loadObject(manifest.lookup),
    ]);
    assert.equal(calendar.id, 'current');
    assert.deepEqual(lookup, {
      codecVersion: 1, kind: 'lookup', entries: [[['days', 'date', day._date], [day.id]]],
    });
    assert.deepEqual(manifest.lookup, initial.manifest.lookup);
    assert.deepEqual(manifest.collections.liturgicalCalendarMeta, initial.manifest.collections.liturgicalCalendarMeta);
    const collections = Object.fromEntries(Object.entries(manifest.collections)
      .map(([name, value]) => [name, value.digest]));
    assert.equal(manifest.contentVersion, hash(canonical({ catalogTagRevision: null, collections })));
    records.push(day);
  }
  const [before, after, rollback] = records;
  assert.notEqual(after.laudesAnt1, before.laudesAnt1);
  assert.deepEqual({ ...after, laudesAnt1: before.laudesAnt1 }, before);
  assert.deepEqual(rollback, before);
  assert.notEqual(updated.manifest.contentVersion, initial.manifest.contentVersion);
  assert.equal(restored.manifest.contentVersion, initial.manifest.contentVersion);
  assert.notEqual(updated.manifest.collections.days.objects[0].sha256, initial.manifest.collections.days.objects[0].sha256);
  assert.deepEqual(restored.manifest.collections.days.objects, initial.manifest.collections.days.objects);
});

test('a same-size mutation and a partial download both fail byte verification', async () => {
  const { manifest } = await loadRelease(2);
  const [ref] = manifest.collections.days.objects;
  const bytes = await read(`objects/${ref.sha256}.json`);
  const corrupt = Buffer.from(bytes);
  corrupt[0] = 0x5b;
  assert.throws(() => verifyReference(corrupt, ref), /SHA-256 mismatch/u);
  assert.throws(() => verifyReference(bytes.subarray(0, -1), ref), /byte length mismatch/u);
});
