/**
 * Content Release V1 reader constants (A1 contract bd1c04be, C3 #361/#362 limits).
 * Pure ESM: shared by the Web client, its Node tests and the local fixture server.
 */
export const READER_VERSION = 1;
export const SUPPORTED_SCHEMA = 1;
export const SUPPORTED_CODECS = Object.freeze([1]);
export const SUPPORTED_LITURGY_DATA = 1;
export const TRUST_ROOT = '/content-release/v1/';

export const LIMITS = Object.freeze({
  pointer: 4 * 1024,
  manifest: 256 * 1024,
  object: 2 * 1024 * 1024,
  decoded: 4 * 1024 * 1024,
  alias: 12 * 1024 * 1024,
  documents: 10_000,
  depth: 32,
});

// Profile A is the owner's preliminary profile. The wire format has no packing
// marker, so the profile is pinned here and checked against every descriptor.
export const PROFILE_A = Object.freeze({
  completoriums: 0, days: 6, invitatoriums: 0, liturgicalCalendarMeta: 0, liturgicalCelebrations: 0,
  liturgicalDioceseOverrides: 0, liturgicalOrdoNotes: 3, liturgicalProperTexts: 4, liturgicalTemplates: 3,
  liturgicalYearOverrides: 0, prayerCategories: 0, prayers: 4, readings: 5,
});
export const COLLECTIONS = Object.freeze(Object.keys(PROFILE_A).sort());
export const LOOKUP_COLLECTIONS = Object.freeze(['days', 'liturgicalProperTexts', 'readings']);
export const SHARED_STRING_MIN = 32;
export const STRING_REF = '\u0001';

export class ContentReleaseError extends Error {
  constructor(code, message, details) {
    super(message);
    this.name = 'ContentReleaseError';
    this.code = code;
    if (details !== undefined) this.details = details;
  }
}

/** Error codes are stable: tests, telemetry and the UI retry message use them. */
export const ERR = Object.freeze({
  transport: 'transport',
  http: 'http-status',
  contentType: 'content-type',
  redirect: 'redirect',
  oversize: 'oversize',
  length: 'byte-length',
  hash: 'sha256',
  utf8: 'utf8',
  jcs: 'jcs',
  schema: 'schema',
  unsupported: 'unsupported-version',
  conflict: 'seq-conflict',
  stale: 'stale-seq',
  codec: 'codec',
  partition: 'partition',
  count: 'count',
  digest: 'digest',
  lookup: 'lookup',
  periodConflict: 'period-day-conflict',
  periodMismatch: 'period-day-canonical-mismatch',
  periodRetired: 'period-day-retired-canonical',
  dangling: 'dangling-ref',
  missing: 'missing',
  noGeneration: 'no-verified-generation',
  nonPublicField: 'non-public-field',
  duplicateId: 'duplicate-id',
  alias: 'alias',
  storage: 'storage',
  disabled: 'disabled',
});

export function check(condition, code, message, details) {
  if (!condition) throw new ContentReleaseError(code, message, details);
}

export const isPlainObject = (value) => value != null && typeof value === 'object'
  && Object.getPrototypeOf(value) === Object.prototype;
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
// `String#isWellFormed` needs Safari 16.4 / Chrome 111. With the `u` flag a
// surrogate class matches only unpaired code units.
export const isWellFormed = (value) => !/\p{Surrogate}/u.test(value);
export const isId = (value) => typeof value === 'string' && isWellFormed(value) && value.length > 0 && value.length <= 512
  && !value.includes('/') && !value.includes('\\') && !/\p{Cc}/u.test(value)
  && !['.', '..', '__proto__', 'constructor', 'prototype'].includes(value);
export const isTimestamp = (value) => typeof value === 'string'
  && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
export const hasKeys = (value, required, optional = []) => isPlainObject(value)
  && required.every((key) => Object.hasOwn(value, key))
  && Object.keys(value).every((key) => required.includes(key) || optional.includes(key));

export const pointerPath = () => 'current.json';
export const manifestPath = (seq, sha) => `releases/${seq}-${sha}.json`;
export const objectPath = (sha) => `objects/${sha}.json`;
