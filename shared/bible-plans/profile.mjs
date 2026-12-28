import { canonical, utf8 } from '../../src/utils/contentRelease/jcs.mjs';

export { canonical, utf8 };
export const digest = async (bytes) => Array.from(
  new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes)),
  (byte) => byte.toString(16).padStart(2, '0'),
).join('');

export const VERSIONS = Object.freeze(['bel', 'ru']);
export const BOOK_IDS_BY_VERSION = Object.freeze({ ru: Object.freeze({
  jdg: 'jud', jon: 'jn', jn: 'jo', acts: 'act', rom: 'rm', gal: 'gl',
  php: 'ph', col: 'cl', '1th': '1ts', '2th': '2ts', '1ti': '1tm', '2ti': '2tm',
  tit: 'tt', heb: 'hb', jas: 'jm', '1jn': '1jo', '2jn': '2jo', '3jn': '3jo',
  jud: 'jd', rev: 're',
}) });

export const MAP_SHA256 = '68429b1179268303f638f51d6f20d29d5733c2e46e06222581f26db685ccb06b';
export const BASELINE_CORPUS = Object.freeze({
  corpusSha256: 'a78e56f9baf1f819775ad350821879b582111ecf45c84adcf7ccbed3b4b8af00',
  bel: '881fa3099031322b0083113446959c5b10680ef856bb7d481c7015c87ffa0b4b',
  ru: '2d22792001d78b06a6c5794e035def93faae940b8447be96d8c4e2c05ed8f956',
});
export const OLD_TEXT_LOSSES = Object.freeze(['ps/119', 'dn/3']);

export const LIMITS = Object.freeze({
  catalogBytes: 2_097_152,
  depth: 16,
  planBytes: 524_288,
  plans: 64,
  days: 1_500,
  dayBytes: 32_768,
  dayReadings: 32,
  groups: 32,
  readings: 25_000,
  readingParts: 8,
  parts: 50_000,
  recommendations: 64,
});

export const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
export const positive = (value) => Number.isSafeInteger(value) && value > 0;
export const isSha = (value) => typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value);
export const isId = (value) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/u.test(value)
  && value !== 'constructor' && value !== 'prototype';
export const pathAt = (path, key) => path + '/' + String(key).replaceAll('~', '~0').replaceAll('/', '~1');

export function issue(code, path, context = {}, details = {}) {
  return { code, path, severity: 'blocker', ...context, ...details };
}

export class FormatError extends Error {
  constructor(code, path) {
    super(code + ' at ' + path);
    this.issue = issue(code, path);
  }
}

export function mapBook(book, version) {
  return version === 'ru' && Object.hasOwn(BOOK_IDS_BY_VERSION.ru, book)
    ? BOOK_IDS_BY_VERSION.ru[book]
    : book;
}

const BEL_BOOKS = (
  'gn ex lv nm dt js jdg rt 1sm 2sm 1kgs 2kgs 1ch 2ch ezr ne tob jdt et 1mac 2mac job ps prv ec so wis sir is jr lm bar ez dn ho jl am ob jon mi na hk zp hg zc ml '
  + 'mt mk lk jn acts rom 1co 2co gal eph php col 1th 2th 1ti 2ti tit phm heb jas 1pe 2pe 1jn 2jn 3jn jud rev'
).split(' ');

export const BOOKS_BY_VERSION = Object.freeze({
  bel: Object.freeze(BEL_BOOKS),
  ru: Object.freeze(BEL_BOOKS.map((book) => mapBook(book, 'ru'))),
});
export const isBook = (book) => BOOKS_BY_VERSION.bel.includes(book);
