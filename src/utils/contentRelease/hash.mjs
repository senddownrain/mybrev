import { utf8 } from './jcs.mjs';

const hex = (buffer) => Array.from(new Uint8Array(buffer), (byte) => byte.toString(16).padStart(2, '0')).join('');

function subtle() {
  const api = globalThis.crypto?.subtle;
  if (!api) throw new Error('WebCrypto SHA-256 is unavailable');
  return api;
}

/** Full lowercase SHA-256 of exact bytes (Uint8Array) or of the UTF-8 encoding of a string. */
export async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? utf8(input) : input;
  return hex(await subtle().digest('SHA-256', bytes));
}

/** First byte of SHA-256(UTF-8 id) for the stable shard partition. */
export async function partitionOf(id, bits) {
  const first = Number.parseInt((await sha256Hex(id)).slice(0, 2), 16);
  return (bits === 0 ? 0 : first >> (8 - bits)).toString(16).padStart(2, '0');
}
