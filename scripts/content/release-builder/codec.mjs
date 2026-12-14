import { SHARED_STRING_MIN, STRING_REF } from '../lib/app-content.mjs';
import { boundJson, byteLength, isId, isObject, keys, LIMITS, requireValid } from './format.mjs';

function mapValues(value, string) {
  if (typeof value === 'string') return string(value);
  if (Array.isArray(value)) return value.map((item) => mapValues(item, string));
  if (isObject(value)) {
    // Enumerate in explicit UTF-16 order, including integer-like property names.
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, mapValues(value[key], string)]));
  }
  return value;
}

export function encodeShard(collection, partition, records) {
  const rows = [...records].sort(([a], [b]) => (a < b ? -1 : Number(a > b)));
  const strings = [];
  const indices = new Map();
  const seen = new Set();
  for (const [id, row] of rows) {
    requireValid(isId(id) && isObject(row) && row.id === id && !seen.has(id), 'Invalid or duplicate shard record ID');
    seen.add(id);
  }
  const decoded = Object.fromEntries(rows);
  boundJson(decoded, LIMITS.decoded);
  const docs = mapValues(decoded, (value) => {
    requireValid(!value.startsWith(STRING_REF), 'Literal string-table prefix');
    if (value.length < SHARED_STRING_MIN) return value;
    if (!indices.has(value)) {
      indices.set(value, strings.length);
      strings.push(value);
    }
    return STRING_REF + indices.get(value);
  });
  return { codecVersion: 1, collection, partition, strings, docs };
}

export function decodeShard(packet, canonical) {
  requireValid(keys(packet, ['codecVersion', 'collection', 'partition', 'strings', 'docs'])
    && packet.codecVersion === 1 && Array.isArray(packet.strings) && isObject(packet.docs), 'Invalid shard schema/codec');
  const { docs, strings, collection, partition } = packet;
  const costs = [];
  const known = new Set();
  for (const value of strings) {
    requireValid(typeof value === 'string' && value.isWellFormed() && value.length >= SHARED_STRING_MIN
      && !value.startsWith(STRING_REF) && !known.has(value), 'Invalid string table');
    known.add(value);
    costs.push(byteLength(JSON.stringify(value)));
  }
  let expansion = 0;
  const rows = mapValues(docs, (value) => {
    if (!value.startsWith(STRING_REF)) {
      requireValid(value.length < SHARED_STRING_MIN, 'Long literal in encoded shard');
      return value;
    }
    const ref = value.slice(1);
    requireValid(/^(?:0|[1-9][0-9]*)$/u.test(ref) && ref.length <= 8 && Number(ref) < strings.length,
      'Invalid string-table reference');
    const index = Number(ref);
    expansion += costs[index];
    requireValid(expansion <= LIMITS.decoded, 'Shard expansion budget exceeded');
    return strings[index];
  });
  // The round trip checks ID/key equality, first-use order, unused entries,
  // short literals and the combined expansion budget including structure.
  requireValid(canonical(encodeShard(collection, partition, Object.entries(rows))) === canonical(packet),
    'Noncanonical string table or shard');
  return rows;
}
