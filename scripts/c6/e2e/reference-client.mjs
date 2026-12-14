// Reference reader for the acceptance harness: the A1 client contract in its
// smallest form, built on the C3 verifier (verifyCandidate). It is the oracle
// the real Web C4 / Flutter C5 adapters are compared with — it is NOT either
// of them. Adapter slots are in the harness test and stay NOT TESTED until
// G2/G3 hand over their readers.
//
// Contract rules modelled: pointer no-cache; manifest/objects by sha path;
// exact bytes + SHA-256 + sizes (via C3 verify); reject HTML/404; ignore a
// lower releaseSeq after a higher one is active; same seq with a different SHA
// is a conflict; any failure keeps the previous active set (no partial
// activation); a corrupt object is discarded and re-read once.

import { verifyCandidate } from '../../content/release-builder/verify.mjs';
import { ALIAS, ROOT, canonicalApi } from './chain.mjs';

export function createReferenceClient(base, { fetchImpl = fetch } = {}) {
  const cache = new Map(); // relative path -> Buffer (immutable only)
  let active = null;
  const stats = { networkObjectReads: 0, retries: 0 };

  async function get(path, { immutable }) {
    const response = await fetchImpl(base + path, { cache: 'no-store' });
    const type = response.headers.get('content-type') ?? '';
    if (response.status !== 200) throw Object.assign(new Error(`HTTP ${response.status} for ${path}`), { code: 'missing' });
    if (!type.startsWith('application/json')) throw Object.assign(new Error(`Non-JSON ${type} for ${path}`), { code: 'html' });
    if (immutable && !/immutable/u.test(response.headers.get('cache-control') ?? '')) {
      throw Object.assign(new Error(`Immutable path without immutable cache header: ${path}`), { code: 'headers' });
    }
    return Buffer.from(await response.arrayBuffer());
  }

  async function readImmutable(relative, retryOnce) {
    if (cache.has(relative) && !retryOnce) return cache.get(relative);
    stats.networkObjectReads += 1;
    return get(ROOT + relative, { immutable: true });
  }

  async function attempt(pointerBytes, aliasBytes, retry) {
    const fetched = new Map();
    const verified = await verifyCandidate({
      pointerBytes, aliasBytes, canonicalApi, partitionProfile: 'A',
      read: async (relative) => {
        const bytes = await readImmutable(relative, retry.has(relative));
        fetched.set(relative, bytes);
        return bytes;
      },
    });
    return { verified, fetched };
  }

  async function sync() {
    const pointerBytes = await get(ROOT + 'current.json', { immutable: false });
    const pointer = canonicalApi.parseCanonical(pointerBytes);
    if (active) {
      if (pointer.releaseSeq < active.pointer.releaseSeq) return { outcome: 'ignored-older', seq: active.pointer.releaseSeq };
      if (pointer.releaseSeq === active.pointer.releaseSeq) {
        if (pointer.manifest.sha256 !== active.pointer.manifest.sha256) return { outcome: 'conflict', seq: active.pointer.releaseSeq };
        return { outcome: 'unchanged', seq: active.pointer.releaseSeq };
      }
    }
    const aliasBytes = await get(ALIAS, { immutable: false });
    const retry = new Set();
    for (let round = 0; round < 2; round += 1) {
      try {
        const { verified, fetched } = await attempt(pointerBytes, aliasBytes, retry);
        for (const [relative, bytes] of fetched) cache.set(relative, bytes); // only after full verification
        active = verified;
        return { outcome: 'activated', seq: verified.pointer.releaseSeq };
      } catch (error) {
        if (round === 0 && !['missing', 'html', 'headers'].includes(error.code)) {
          // Integrity failure: drop every cached candidate copy and re-read once.
          for (const key of cache.keys()) retry.add(key);
          stats.retries += 1;
          continue;
        }
        return { outcome: 'rejected', reason: error.code ?? error.message, seq: active?.pointer.releaseSeq ?? null };
      }
    }
    return { outcome: 'rejected', seq: active?.pointer.releaseSeq ?? null };
  }

  return { sync, stats, get active() { return active; }, cache };
}
