import { DatabaseSync } from 'node:sqlite';
import { canonical, parseCanonical, requireCondition } from './canonical.mjs';
import { fixtureSnapshot } from './fixture.mjs';
import { fixtureId } from './plan.mjs';

function transaction(db, begin, run) {
  db.exec(begin);
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// The lock database is only a local mutex. SQLite releases it on process exit,
// including a crash. Data commits use a separate connection and survive that exit.
export function withLocalWriter(filename, run) {
  const lock = new DatabaseSync(filename);
  try {
    try {
      lock.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if (error.errcode === 5) requireCondition(false, 'Fixture already has an active writer', 'busy');
      throw error;
    }
    return run();
  } finally {
    lock.close();
  }
}

// Separate commits for legacy, CDN and journal model the service boundaries.
// Each side stores its ownership proof in the same commit as the mutation.
export function openLocalStore(filename, stateId, { create = false } = {}) {
  requireCondition(fixtureId(stateId), 'Invalid fixture state identity');
  const db = new DatabaseSync(filename, { readOnly: !create });
  try {
    if (create) db.exec('CREATE TABLE IF NOT EXISTS fixture (key TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT');
    const read = db.prepare('SELECT payload FROM fixture WHERE key = ?');
    const write = create ? db.prepare('INSERT OR REPLACE INTO fixture VALUES (?, ?)') : null;
    const get = (key) => {
      const row = read.get(key);
      return row ? parseCanonical(Buffer.from(row.payload)) : null;
    };
    const set = (key, value) => write.run(key, canonical(value));
    const update = (run) => transaction(db, 'BEGIN IMMEDIATE', () => run({ get, set }));
    if (create) update(() => {
      if (get('identity') !== null) return;
      const { legacy, cdn, lastReservedSeq } = fixtureSnapshot(stateId);
      set('identity', { stateId, version: 1 });
      set('control', { lastReservedSeq, epoch: 0, active: null });
      set('legacy', legacy);
      set('cdn', cdn);
    });
    const identity = get('identity');
    requireCondition(identity?.stateId === stateId && identity.version === 1, 'Local state identity mismatch');
    return {
      read: (run) => transaction(db, 'BEGIN', () => run({ get })),
      update,
      close: () => db.close(),
      stateId,
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function readSnapshot({ get }, stateId) {
  return { stateId, legacy: get('legacy'), cdn: get('cdn'), lastReservedSeq: get('control').lastReservedSeq };
}
