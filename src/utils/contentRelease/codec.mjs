import { canonical, utf8 } from './jcs.mjs';
import {
  check, ERR, hasKeys, isId, isPlainObject, isWellFormed, LIMITS, SHARED_STRING_MIN, STRING_REF,
} from './format.mjs';

function mapStrings(value, string) {
  if (typeof value === 'string') return string(value);
  if (Array.isArray(value)) return value.map((item) => mapStrings(item, string));
  if (isPlainObject(value)) {
    // Explicit UTF-16 order, including integer-like property names (JCS order).
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, mapStrings(value[key], string)]));
  }
  return value;
}

/** Codec 1 encoder; the reader uses it only to prove the received table is canonical. */
export function encodeShard(collection, partition, rows) {
  const sorted = [...rows].sort(([a], [b]) => (a < b ? -1 : Number(a > b)));
  const strings = [];
  const indices = new Map();
  const docs = mapStrings(Object.fromEntries(sorted), (value) => {
    check(!value.startsWith(STRING_REF), ERR.codec, 'Literal string-table prefix');
    if (value.length < SHARED_STRING_MIN) return value;
    if (!indices.has(value)) {
      indices.set(value, strings.length);
      strings.push(value);
    }
    return STRING_REF + indices.get(value);
  });
  return { codecVersion: 1, collection, partition, strings, docs };
}

/**
 * Decode one Codec 1 collection object with a bounded expansion budget.
 * Re-encoding must reproduce the received packet exactly: first-use order,
 * no unused/duplicate table entries, no long literals, ID equals key.
 */
export function decodeShard(packet, { collection, partition }) {
  check(hasKeys(packet, ['codecVersion', 'collection', 'partition', 'strings', 'docs']), ERR.codec,
    'Invalid collection object schema');
  // `requires` was already accepted, so another codec here is damage, not a newer format.
  check(packet.codecVersion === 1, ERR.codec, 'Object codec differs from the release requirements');
  check(packet.collection === collection && packet.partition === partition, ERR.partition,
    'Object collection/partition differs from its manifest descriptor');
  check(Array.isArray(packet.strings) && isPlainObject(packet.docs), ERR.codec, 'Invalid string table or docs');
  const costs = [];
  const known = new Set();
  for (const value of packet.strings) {
    check(typeof value === 'string' && isWellFormed(value) && value.length >= SHARED_STRING_MIN
      && !value.startsWith(STRING_REF) && !known.has(value), ERR.codec, 'Malformed string table');
    known.add(value);
    costs.push(utf8(JSON.stringify(value)).byteLength);
  }
  let expansion = 0;
  const rows = mapStrings(packet.docs, (value) => {
    if (!value.startsWith(STRING_REF)) {
      check(value.length < SHARED_STRING_MIN, ERR.codec, 'Long literal in encoded object');
      return value;
    }
    const ref = value.slice(1);
    check(/^(?:0|[1-9][0-9]*)$/u.test(ref) && ref.length <= 8 && Number(ref) < packet.strings.length, ERR.codec,
      'Invalid string-table reference');
    expansion += costs[Number(ref)];
    check(expansion <= LIMITS.decoded, ERR.oversize, 'Decoded object exceeds the expansion budget');
    return packet.strings[Number(ref)];
  });
  for (const [id, row] of Object.entries(rows)) {
    check(isId(id) && isPlainObject(row) && row.id === id, ERR.codec, 'Invalid record ID');
  }
  check(utf8(canonical(rows)).byteLength <= LIMITS.decoded, ERR.oversize, 'Decoded object exceeds 4 MiB');
  check(canonical(encodeShard(collection, partition, Object.entries(rows))) === canonical(packet), ERR.codec,
    'Noncanonical string table or object');
  return rows;
}
