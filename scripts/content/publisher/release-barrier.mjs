import { exactKeys, isSha, requireCondition, same } from './canonical.mjs';

export const BARRIER_PATH = 'contentReleaseControl/writers';
const counter = (value) => Number.isSafeInteger(value) && value >= 0;
const currentTickets = new WeakMap();
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');

export function barrierOf(value) {
  const { owner } = value ?? {};
  requireCondition(exactKeys(value, ['schemaVersion', 'revision', 'fence', 'directWritesFrozen', 'owner'])
    && value.schemaVersion === 1 && counter(value.revision) && counter(value.fence)
    && typeof value.directWritesFrozen === 'boolean' && value.directWritesFrozen === (owner !== null)
    && (owner === null || (exactKeys(owner, ['approvedSha', 'releaseSeq']) && isSha(owner.approvedSha)
      && counter(owner.releaseSeq) && owner.releaseSeq > 0)), 'Missing or invalid global release barrier');
  return value;
}

function increment(value) {
  requireCondition(value < Number.MAX_SAFE_INTEGER, 'Release barrier counter exhausted', 'budget');
  return value + 1;
}

export async function readReleaseBarrier(tx, db) {
  const ref = db.doc(BARRIER_PATH);
  const raw = (await tx.get(ref)).data();
  const integer = (value) => typeof value === 'bigint' ? Number(value) : value;
  const barrier = raw && {
    ...raw, schemaVersion: integer(raw.schemaVersion), revision: integer(raw.revision), fence: integer(raw.fence),
    owner: raw.owner && { ...raw.owner, releaseSeq: integer(raw.owner.releaseSeq) },
  };
  return { ref, barrier: barrierOf(barrier) };
}

export async function checkReleaseBarrier(tx, db) {
  // The SDK may reuse the transaction object for a new attempt. The ticket
  // from that attempt supersedes any unread ticket from an aborted callback.
  const ticket = Object.freeze({});
  const pending = { ticket };
  currentTickets.set(tx, pending);
  const { ref, barrier } = await readReleaseBarrier(tx, db);
  requireCondition(currentTickets.get(tx) === pending, 'Release barrier check was superseded');
  conflict(barrier.owner === null, 'Editorial writes are frozen');
  currentTickets.set(tx, { ticket, ref, revision: barrier.revision });
  return ticket;
}

export function advanceReleaseBarrier(tx, ticket) {
  const granted = currentTickets.get(tx);
  requireCondition(granted && granted.ticket === ticket, 'Release barrier ticket is invalid or already used');
  currentTickets.delete(tx);
  tx.update(granted.ref, { revision: increment(granted.revision) });
}

export function reserveBarrier(barrier, expected, owner) {
  conflict(barrier.owner === null && same(barrier, expected), 'Release barrier baseline changed');
  return barrierOf({ ...barrier, fence: increment(barrier.fence), directWritesFrozen: true, owner });
}

export function assertReleaseOwner(barrier, expected) {
  conflict(barrier.owner !== null && same(barrier, expected), 'Release owner, fence or revision changed');
}

export function advanceOwnedBarrier(barrier, expected) {
  assertReleaseOwner(barrier, expected);
  return { ...barrier, revision: increment(barrier.revision) };
}

export function refenceBarrier(barrier, expected) {
  assertReleaseOwner(barrier, expected);
  return { ...barrier, fence: increment(barrier.fence) };
}

export function finalizeBarrier(barrier, expected) {
  assertReleaseOwner(barrier, expected);
  return { ...barrier, fence: increment(barrier.fence), owner: null, directWritesFrozen: false };
}
