// One lock for everything that replaces the live Hosting version: content releases and site deploys. They run
// in different systems, so a queue of one of them is not enough. The lock is one object in the private bucket.
import { digest, PublisherError, requireCondition } from './canonical.mjs';

const OBJECT = 'lock/hosting.json';
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');

/**
 * @param {{bucket: string, owner: string, bearer: () => Promise<string>, ttl?: number, request?: typeof fetch}} io
 *   `ttl` is how long the lock of a stopped owner blocks the others
 */
export function createHostingLease({ bucket, owner, bearer, ttl = 10 * 60_000, request = fetch, now = Date.now,
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) }) {
  requireCondition(/^[a-z0-9][a-z0-9-]{2,62}$/u.test(bucket ?? '') && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,120}$/u.test(owner ?? ''),
    'Invalid Hosting lock');
  const base = `https://storage.googleapis.com/storage/v1/b/${bucket}/o/${encodeURIComponent(OBJECT)}`;
  let held = null;
  let tail = Promise.resolve();
  // A renewal and a release of the same lock never overlap.
  const inOrder = (work) => (tail = tail.catch(() => {}).then(work));

  async function call(url, options = {}) {
    try {
      return await request(url, { ...options, redirect: 'error', signal: globalThis.AbortSignal.timeout(30_000),
        headers: { Authorization: 'Bearer ' + await bearer(), 'Content-Type': 'application/json' } });
    } catch { throw new PublisherError('unconfirmed', 'The Hosting lock did not answer'); }
  }
  const accepted = (response) => { if (!response.ok) throw new PublisherError('unconfirmed', 'The Hosting lock refused the request'); };

  /** False when somebody else has changed the lock. */
  async function write(generation, acquiredAt) {
    const expiresAt = now() + ttl;
    const response = await call(`https://storage.googleapis.com/upload/storage/v1/b/${bucket}/o?uploadType=media`
      + `&name=${encodeURIComponent(OBJECT)}&ifGenerationMatch=${generation}`,
    { method: 'POST', body: JSON.stringify({ owner, acquiredAt, expiresAt }) });
    if (response.status === 412) return false;
    accepted(response);
    held = { generation: (await response.json()).generation, acquiredAt, expiresAt };
    return true;
  }

  async function read() {
    const response = await call(base + '?alt=media');
    if (response.status === 404) return null;
    accepted(response);
    return { ...await response.json(), generation: response.headers.get('x-goog-generation') };
  }

  async function tryAcquire() {
    const current = await read();
    if (!current) return write(0, now());
    // An own lock is found after a lost answer to the previous request.
    if (current.owner !== owner && now() < current.expiresAt) return false;
    return write(current.generation, now());
  }

  async function renewHeld() {
    conflict(held, 'The Hosting lock is not held');
    const { generation, acquiredAt } = held;
    if (await write(generation, acquiredAt)) return;
    // The previous renewal may have succeeded without an answer.
    const current = await read();
    if (current?.owner === owner && current.acquiredAt === acquiredAt && await write(current.generation, acquiredAt)) return;
    held = null;
    conflict(false, 'The Hosting lock was lost');
  }

  const lease = {
    /** Waits for the previous owner; an unreachable storage is asked again too. */
    async acquire({ wait = 0, every = 10_000 } = {}) {
      const until = now() + wait;
      for (;;) {
        let failure;
        try { if (await inOrder(tryAcquire)) return; } catch (error) { failure = error; }
        if (now() + every > until) throw failure ?? new PublisherError('conflict', 'Another release or deploy holds the Hosting lock');
        await sleep(every);
      }
    },
    renew: () => inOrder(renewHeld),
    /** Evidence for the activation approval; throws unless the lock is certainly held for another minute. */
    evidence() {
      conflict(held && now() + 60_000 < held.expiresAt, 'The Hosting lock is not held');
      return digest({ owner, acquiredAt: held.acquiredAt });
    },
    release: () => inOrder(async () => {
      if (!held) return;
      const { generation } = held;
      held = null;
      const response = await call(`${base}?ifGenerationMatch=${generation}`, { method: 'DELETE' });
      if (![404, 412].includes(response.status)) accepted(response);
    }),
  };
  return Object.freeze(lease);
}
