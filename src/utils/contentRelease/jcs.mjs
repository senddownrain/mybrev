import { check, ContentReleaseError, ERR, isPlainObject, isWellFormed, LIMITS } from './format.mjs';

const encoder = new globalThis.TextEncoder();
const strictDecoder = new globalThis.TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

function quote(value) {
  check(isWellFormed(value), ERR.jcs, 'Lone surrogate in JSON string');
  return JSON.stringify(value);
}

/** RFC 8785 for the I-JSON profile of C1 (safe integers, depth 32, UTF-16 key order). */
export function canonical(value, depth = 0) {
  check(depth <= LIMITS.depth, ERR.jcs, 'JSON exceeds the nesting budget');
  if (typeof value === 'string') return quote(value);
  if (value === null || typeof value === 'boolean') return JSON.stringify(value);
  if (typeof value === 'number') {
    check(Number.isFinite(value) && (!Number.isInteger(value) || Number.isSafeInteger(value)), ERR.jcs,
      'Number is outside the JSON profile');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    check(Object.keys(value).length === value.length, ERR.jcs, 'Sparse JSON array');
    return `[${value.map((item) => canonical(item, depth + 1)).join(',')}]`;
  }
  check(isPlainObject(value), ERR.jcs, 'Unsupported JSON value');
  return `{${Object.keys(value).sort().map((key) => `${quote(key)}:${canonical(value[key], depth + 1)}`).join(',')}}`;
}

export const utf8 = (text) => encoder.encode(text);

export function bytesEqual(left, right) {
  if (left.byteLength !== right.byteLength) return false;
  for (let index = 0; index < left.byteLength; index += 1) if (left[index] !== right[index]) return false;
  return true;
}

/**
 * Strict bytes → UTF-8 → JSON → exact JCS round trip. Rejects BOM, invalid
 * UTF-8, duplicate keys, whitespace, non-canonical numbers/escapes and a final LF.
 * Returns the text as well so callers can store the verified canonical form.
 */
export function parseCanonicalBytes(bytes) {
  check(bytes instanceof Uint8Array, ERR.schema, 'Expected bytes');
  let text;
  try { text = strictDecoder.decode(bytes); } catch { throw new ContentReleaseError(ERR.utf8, 'Invalid UTF-8'); }
  check(!text.startsWith('\uFEFF'), ERR.utf8, 'UTF-8 BOM is not allowed');
  let value;
  try { value = JSON.parse(text); } catch { throw new ContentReleaseError(ERR.jcs, 'Invalid JSON'); }
  check(canonical(value) === text, ERR.jcs, 'Expected canonical JCS bytes');
  return { value, text };
}
