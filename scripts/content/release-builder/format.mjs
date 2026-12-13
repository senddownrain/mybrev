export const CONTRACT_VERSION = 'content-release-v1';
export const FIXTURE_PROFILE = 'v1-local-synthetic';
export const V1_HOSTING_PREFIX = 'content-release/v1/';
export const LEGACY_HOSTING_ALIAS = 'public-prayers-v1.json';
export const V1_HOSTING_ALIAS = V1_HOSTING_PREFIX + LEGACY_HOSTING_ALIAS;
export const REQUIRES = Object.freeze({ minReaderVersion: 1, codecVersions: Object.freeze([1]), liturgyDataVersion: 1 });
export const LIMITS = Object.freeze({
  pointer: 4 * 1024, manifest: 256 * 1024, object: 2 * 1024 * 1024,
  decoded: 4 * 1024 * 1024, gzipWarning: 256 * 1024, alias: 12 * 1024 * 1024,
  documents: 10_000, total: 128 * 1024 * 1024, milliseconds: 30_000,
});
const BASE_BITS = {
  days: 6, readings: 5, liturgicalTemplates: 3, liturgicalProperTexts: 4, invitatoriums: 0, completoriums: 0,
  liturgicalCalendarMeta: 0, liturgicalCelebrations: 0, liturgicalDioceseOverrides: 0, liturgicalYearOverrides: 0,
  liturgicalOrdoNotes: 3, prayers: 4, prayerCategories: 0,
};
export const PROFILES = Object.freeze({
  A: Object.freeze(BASE_BITS),
  B: Object.freeze({ ...BASE_BITS, days: 5 }),
});
export const COLLECTIONS = Object.freeze(Object.keys(BASE_BITS).sort());
export const isObject = (value) => value != null && Object.getPrototypeOf(value) === Object.prototype;
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const isId = (value) => typeof value === 'string' && value.isWellFormed() && value.length <= 512
  && !value.includes('/') && !value.includes('\\') && !/\p{Cc}/u.test(value)
  && !['', '.', '..', '__proto__', 'constructor', 'prototype'].includes(value);
export const isTimestamp = (value) => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const keys = (value, required, optional = []) => isObject(value)
  && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

export function requireValid(condition, message) {
  if (!condition) throw new Error(message);
}

export function checkCanonical(api) {
  requireValid(['canonical', 'parseCanonical', 'sha256', 'digest'].every((name) => typeof api?.[name] === 'function'),
    'Required C1 canonical API is unavailable');
}

export function partitionOf(id, bits, sha256) {
  requireValid(isId(id) && Number.isInteger(bits) && bits >= 0 && bits <= 8, 'Invalid partition input');
  return (Number.parseInt(sha256(id).slice(0, 2), 16) >> (8 - bits)).toString(16).padStart(2, '0');
}

export const objectPath = (sha) => `objects/${sha}.json`;
export const releasePath = (seq, sha) => `releases/${seq}-${sha}.json`;
export const byteLength = (text) => Buffer.byteLength(text, 'utf8');
export const describe = (path, text, sha256) => ({ path, sha256: sha256(text), bytes: byteLength(text) });

export function budget(milliseconds = LIMITS.milliseconds) {
  const start = performance.now();
  let total = 0;
  return (bytes = 0) => {
    total += bytes;
    requireValid(total <= LIMITS.total, 'Release byte budget exceeded');
    requireValid(performance.now() - start <= milliseconds, 'Release time budget exceeded');
  };
}

// Bound in-memory input before recursing, applying the C1 parser, or doing policy work.
export function boundJson(value, limit, depth = 32) {
  let left = limit;
  const visit = (item, nesting) => {
    requireValid(nesting <= depth, 'JSON exceeds the nesting budget');
    if (typeof item === 'string') {
      requireValid(item.isWellFormed() && item.length <= left, 'Invalid Unicode or JSON byte budget exceeded');
      left -= byteLength(JSON.stringify(item));
    } else if (typeof item === 'number') {
      requireValid(Number.isFinite(item) && (!Number.isInteger(item) || Number.isSafeInteger(item)), 'Invalid JSON number');
      left -= String(item).length;
    } else if (Array.isArray(item)) {
      requireValid(item.length <= left && Object.keys(item).length === item.length, 'Invalid array or JSON byte budget exceeded');
      left -= 2 + Math.max(0, item.length - 1);
      for (const [index, child] of item.entries()) {
        requireValid(Object.hasOwn(item, index), 'Sparse JSON array');
        visit(child, nesting + 1);
      }
    } else if (isObject(item)) {
      requireValid(Object.getOwnPropertySymbols(item).length === 0, 'Non-JSON key');
      const names = Object.keys(item);
      left -= 2 + names.length + Math.max(0, names.length - 1);
      for (const key of names) {
        requireValid(key.isWellFormed() && key.length <= left, 'Invalid JSON key or byte budget exceeded');
        left -= byteLength(JSON.stringify(key));
        const property = Object.getOwnPropertyDescriptor(item, key);
        requireValid(Object.hasOwn(property, 'value'), 'Non-JSON property');
        visit(property.value, nesting + 1);
      }
    } else {
      requireValid(item === null || typeof item === 'boolean', 'Unsupported JSON value');
      left -= item === false ? 5 : 4;
    }
    requireValid(left >= 0, 'JSON byte budget exceeded');
  };
  visit(value, 0);
  return limit - left;
}
