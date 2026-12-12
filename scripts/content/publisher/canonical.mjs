import { createHash } from 'node:crypto';
import { TextDecoder } from 'node:util';

export class PublisherError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export function requireCondition(condition, message, code = 'validation') {
  if (!condition) throw new PublisherError(code, message);
}

function quote(value) {
  requireCondition(value.isWellFormed(), 'Invalid Unicode in JSON');
  return JSON.stringify(value);
}

// RFC 8785, using the ECMAScript JSON primitives and UTF-16 key ordering.
// The publisher's I-JSON profile also bounds integers to the safe range.
export function canonical(value, depth = 0) {
  requireCondition(depth <= 32, 'JSON exceeds the nesting budget');
  const encode = (item) => canonical(item, depth + 1);
  if (typeof value === 'string') return quote(value);
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    requireCondition(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)),
      'Number is outside the publisher JSON profile');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    requireCondition(Object.keys(value).length === value.length, 'Expected a dense JSON array');
    return '[' + Array.from(value, encode).join(',') + ']';
  }
  requireCondition(value && Object.getPrototypeOf(value) === Object.prototype, 'Expected a JSON value');
  return '{' + Object.keys(value).sort()
    .map((key) => quote(key) + ':' + encode(value[key])).join(',') + '}';
}

export function parseCanonical(bytes) {
  let value;
  try {
    value = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    throw new PublisherError('validation', 'Expected valid UTF-8 JSON');
  }
  // An exact round trip rejects duplicate keys, BOM, and ambiguous input forms.
  requireCondition(Buffer.from(canonical(value)).equals(bytes), 'Expected canonical JCS bytes');
  return value;
}

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
export const digest = (value) => sha256(canonical(value));
export const same = (left, right) => canonical(left) === canonical(right);
export const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);

export function exactKeys(value, keys) {
  return value != null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}
