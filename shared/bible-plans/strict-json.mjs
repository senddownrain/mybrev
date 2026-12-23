import { isWellFormed } from '../../src/utils/contentRelease/format.mjs';
import { FormatError, LIMITS, pathAt } from './profile.mjs';

const decoder = new globalThis.TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

// Tokenize before building each object so even equivalent escaped keys are duplicates.
export function parseJson(bytes, { maxBytes = LIMITS.catalogBytes } = {}) {
  if (!(bytes instanceof Uint8Array)) throw new FormatError('UTF8', '');
  if (bytes.byteLength > maxBytes) throw new FormatError('LIMIT', '');
  let text;
  try {
    text = decoder.decode(bytes);
  } catch {
    throw new FormatError('UTF8', '');
  }
  if (text.startsWith('\uFEFF')) throw new FormatError('UTF8', '');

  const tokens = /[ \t\r\n]*("|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?|true|false|null|[{}[\],:]|$)/y;
  const stringBoundary = /["\\]/g;
  let token;
  const advance = (path) => {
    const match = tokens.exec(text);
    if (!match) throw new FormatError('JSON', path);
    token = match[1];
  };
  const requireToken = (expected, path) => {
    if (token !== expected) throw new FormatError('JSON', path);
    advance(path);
  };
  const stringValue = (path) => {
    const start = tokens.lastIndex - 1;
    stringBoundary.lastIndex = tokens.lastIndex;
    let end = stringBoundary.exec(text);
    while (end?.[0] === '\\') {
      stringBoundary.lastIndex += 1;
      end = stringBoundary.exec(text);
    }
    if (!end) throw new FormatError('JSON', path);
    tokens.lastIndex = end.index + 1;
    let value;
    try {
      value = JSON.parse(text.slice(start, tokens.lastIndex));
    } catch {
      throw new FormatError('JSON', path);
    }
    if (!isWellFormed(value)) throw new FormatError('UNICODE', path);
    advance(path);
    return value;
  };

  function value(path, depth) {
    if (depth > LIMITS.depth) throw new FormatError('LIMIT', path);
    if (token === '{') {
      const entries = [];
      const keys = new Set();
      advance(path);
      if (token !== '}') {
        do {
          if (keys.size > 0) requireToken(',', path);
          if (token !== '"') throw new FormatError('JSON', path);
          const key = stringValue(path);
          const child = pathAt(path, key);
          if (keys.has(key)) throw new FormatError('DUPLICATE_KEY', child);
          keys.add(key);
          requireToken(':', child);
          entries.push([key, value(child, depth + 1)]);
        } while (token === ',');
      }
      requireToken('}', path);
      return Object.fromEntries(entries);
    }
    if (token === '[') {
      const items = [];
      advance(path);
      if (token !== ']') {
        do {
          if (items.length > 0) requireToken(',', path);
          items.push(value(pathAt(path, items.length), depth + 1));
        } while (token === ',');
      }
      requireToken(']', path);
      return items;
    }
    if (token === '"') return stringValue(path);
    if (token === '' || /^[}\],:]$/u.test(token)) throw new FormatError('JSON', path);
    const literal = token;
    const parsed = JSON.parse(literal);
    if (typeof parsed === 'number' && !isExactInteger(literal, parsed)) {
      throw new FormatError('NUMBER', path);
    }
    advance(path);
    return parsed;
  }

  advance('');
  const result = value('', 0);
  if (token !== '' || tokens.lastIndex !== text.length) throw new FormatError('JSON', '');
  return { value: result, text };
}

function isExactInteger(literal, value) {
  if (!Number.isSafeInteger(value)) return false;
  const [mantissa, exponent = '0'] = literal.split(/[eE]/u);
  const [whole, fraction = ''] = mantissa.split('.');
  const digits = (whole + fraction).replace(/^-?0*/u, '');
  if (!digits) return true;
  let trailingZeros = 0;
  while (digits[digits.length - trailingZeros - 1] === '0') trailingZeros += 1;
  return Number(exponent) - fraction.length + trailingZeros >= 0;
}
