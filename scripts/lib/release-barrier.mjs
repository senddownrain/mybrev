// Writer side of the single release barrier (C1.2b contract, #370:
// docs/content-release-trusted-publisher/REVISION_BARRIER.md). Path, schema and
// call order are owned there; this module adds no marker of its own. It lives
// here so that the Functions candidate can be staged without Publisher code.
import { CatalogError } from '../../src/utils/accessSetsV2Policy.mjs';

export const RELEASE_BARRIER_PATH = 'contentReleaseControl/writers';
const FIELDS = ['directWritesFrozen', 'fence', 'owner', 'revision', 'schemaVersion'];
const tickets = new WeakMap();

const plain = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;
const exactKeys = (value, keys) => plain(value) && JSON.stringify(Object.keys(value).sort()) === JSON.stringify(keys);
const integer = (value) => (typeof value === 'bigint' ? Number(value) : value);
const counter = (value) => Number.isSafeInteger(integer(value)) && integer(value) >= 0;

export function validReleaseBarrier(value) {
  return exactKeys(value, FIELDS) && integer(value.schemaVersion) === 1 && counter(value.revision) && counter(value.fence)
    && typeof value.directWritesFrozen === 'boolean' && value.directWritesFrozen === (value.owner !== null)
    && (value.owner === null || (exactKeys(value.owner, ['approvedSha', 'releaseSeq'])
      && typeof value.owner.approvedSha === 'string' && /^[a-f0-9]{64}$/u.test(value.owner.approvedSha)
      && counter(value.owner.releaseSeq) && integer(value.owner.releaseSeq) > 0));
}

/**
 * Read the barrier through the caller's transaction, before its first write.
 * A missing or malformed document and an open release window refuse the write.
 * The Admin SDK reruns a retried callback with the same Transaction object, so
 * each check replaces the ticket of the previous attempt.
 */
async function acquireReleaseBarrier(tx, db, allowUnseeded = false) {
  tickets.delete(tx);
  const ref = db.doc(RELEASE_BARRIER_PATH);
  const snapshot = await tx.get(ref);
  if (allowUnseeded && snapshot.exists === false) return null;
  const barrier = snapshot.data();
  if (!validReleaseBarrier(barrier)) throw new CatalogError('release-barrier-invalid');
  if (barrier.owner !== null) throw new CatalogError('release-writes-frozen');
  const ticket = Object.freeze({});
  tickets.set(tx, { ticket, ref, revision: integer(barrier.revision) });
  return ticket;
}

export function checkReleaseBarrier(tx, db) {
  return acquireReleaseBarrier(tx, db);
}

// Only existing release paths use this bridge. Reading even a missing document
// in the transaction makes the first seed serialize with every legacy commit.
export function checkLegacyReleaseBarrier(tx, db, env = process.env) {
  const required = env.CONTENT_RELEASE_BARRIER_REQUIRED;
  if (required !== undefined && required !== '0' && required !== '1') {
    throw new CatalogError('release-barrier-mode-invalid');
  }
  return acquireReleaseBarrier(tx, db, required !== '1');
}

/** Exactly once, after all reads, and only when the transaction really changes covered data. */
export function advanceReleaseBarrier(tx, ticket) {
  const granted = tickets.get(tx);
  if (!ticket || granted?.ticket !== ticket) throw new CatalogError('release-barrier-ticket-invalid');
  tickets.delete(tx);
  if (granted.revision === Number.MAX_SAFE_INTEGER) throw new CatalogError('release-barrier-invalid');
  tx.update(granted.ref, { revision: granted.revision + 1 });
}

/** One barrier-protected transaction for operator writers. `write(tx)` only writes, or reads before it writes. */
export function writeWithReleaseBarrier(db, write) {
  return db.runTransaction(async (tx) => {
    const ticket = await checkReleaseBarrier(tx, db);
    const result = await write(tx);
    advanceReleaseBarrier(tx, ticket);
    return result;
  });
}
