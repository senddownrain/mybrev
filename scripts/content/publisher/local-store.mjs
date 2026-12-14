import { DatabaseSync } from 'node:sqlite';
import { canonical, parseCanonical, requireCondition } from './canonical.mjs';
import { FIXTURE } from './profile.mjs';

function transaction(db, begin, run) {
  db.exec(begin);
  try {
    const result = run();
    requireCondition(typeof result?.then !== 'function', 'SQLite transactions require synchronous work');
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

// The lock database is only a local mutex. SQLite releases it on process exit,
// including a crash. Data commits use a separate connection and survive that exit.
function lockWriter(filename) {
  const lock = new DatabaseSync(filename);
  try {
    try {
      lock.exec('BEGIN IMMEDIATE');
    } catch (error) {
      if (error.errcode === 5) requireCondition(false, 'Fixture already has an active writer', 'busy');
      throw error;
    }
    return lock;
  } catch (error) {
    lock.close();
    throw error;
  }
}

export function withLocalWriter(filename, run) {
  const lock = lockWriter(filename);
  try { return run(); } finally { lock.close(); }
}

export async function withLocalWriterAsync(filename, run) {
  const lock = lockWriter(filename);
  try { return await run(); } finally { lock.close(); }
}

// Separate commits for legacy, CDN and journal model the service boundaries.
// Each side stores its ownership proof in the same commit as the mutation.
export function openLocalStore(filename, stateId, { create = false, profile = FIXTURE } = {}) {
  requireCondition(profile.isStateId(stateId), 'Invalid fixture state identity');
  const db = new DatabaseSync(filename, { readOnly: !create });
  const maxRowBytes = 2 * profile.limits.snapshotBytes + profile.limits.planBytes;
  const reader = () => {
    const read = db.prepare(`SELECT CASE WHEN length(CAST(payload AS BLOB)) <= ? THEN payload END AS payload
      FROM fixture WHERE key = ?`);
    return (key) => {
      const row = read.get(maxRowBytes, key);
      requireCondition(row?.payload !== null, 'Stored fixture row exceeds the byte limit', 'reconciliation-required');
      return row ? parseCanonical(Buffer.from(row.payload)) : null;
    };
  };
  try {
    if (create) transaction(db, 'BEGIN IMMEDIATE', () => {
      db.exec('CREATE TABLE IF NOT EXISTS fixture (key TEXT PRIMARY KEY, payload TEXT NOT NULL) STRICT');
      if (db.prepare("SELECT 1 FROM fixture WHERE key = 'identity'").get()) return;
      const { legacy, cdn, lastReservedSeq } = profile.bootstrap(stateId);
      const insert = db.prepare('INSERT INTO fixture VALUES (?, ?)');
      const set = (key, value) => insert.run(key, canonical(value));
      set('identity', { stateId, version: profile.storeVersion, ...(profile !== FIXTURE && { profile: profile.name }) });
      set('control', { lastReservedSeq, epoch: 0, active: null });
      set('legacy', legacy);
      if (profile.writeCdn) profile.writeCdn({ get: reader(), set }, cdn);
      else set('cdn', cdn);
    });
    const get = reader();
    const scan = db.prepare('SELECT key FROM fixture WHERE key >= ? AND key < ? ORDER BY key LIMIT ?');
    const keys = (prefix, limit) => {
      requireCondition(prefix.endsWith('/') && Number.isSafeInteger(limit) && limit > 0 && limit <= 4096,
        'Invalid fixture key scan');
      const upper = prefix.slice(0, -1) + '0';
      const rows = scan.all(prefix, upper, limit + 1);
      requireCondition(rows.length <= limit, 'Fixture key scan budget exceeded', 'budget');
      return rows.map(({ key }) => key);
    };
    const write = create ? db.prepare('INSERT OR REPLACE INTO fixture VALUES (?, ?)') : null;
    const set = (key, value) => {
      const payload = canonical(value);
      requireCondition(Buffer.byteLength(payload) <= maxRowBytes, 'Stored fixture row exceeds the byte limit', 'budget');
      write.run(key, payload);
    };
    const update = (run) => transaction(db, 'BEGIN IMMEDIATE', () => run({ get, set }));
    const identity = get('identity');
    requireCondition(identity?.stateId === stateId && identity.version === profile.storeVersion
      && (identity.profile ?? FIXTURE.name) === profile.name, 'Local state identity mismatch');
    return {
      read: (run) => transaction(db, 'BEGIN', () => run({ get, keys })),
      update,
      close: () => db.close(),
      stateId, profile,
    };
  } catch (error) {
    db.close();
    throw error;
  }
}

export function readSnapshot(tx, stateId, profile = FIXTURE) {
  return { stateId, legacy: tx.get('legacy'), cdn: profile.readCdn ? profile.readCdn(tx) : tx.get('cdn'),
    lastReservedSeq: tx.get('control').lastReservedSeq };
}
