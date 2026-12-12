// Emulator-only seed of the release barrier; the live document is created once
// by the C1.2b owner under isolation, never by a writer.
import assert from 'node:assert/strict';
import { RELEASE_BARRIER_PATH } from '../../scripts/lib/release-barrier.mjs';

export const OPEN_BARRIER = Object.freeze({ schemaVersion: 1, revision: 0, fence: 0, directWritesFrozen: false, owner: null });
export const FROZEN_BARRIER = Object.freeze({ ...OPEN_BARRIER, fence: 1, directWritesFrozen: true,
  owner: Object.freeze({ approvedSha: 'a'.repeat(64), releaseSeq: 1 }) });

export function seedReleaseBarrier(db, value = OPEN_BARRIER) {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST ?? '', /^(127\.0\.0\.1|localhost):/u);
  assert.match(db.projectId ?? db._settings?.projectId ?? '', /^demo-/u);
  return db.doc(RELEASE_BARRIER_PATH).set(value);
}
export const barrierRevision = async (db) => (await db.doc(RELEASE_BARRIER_PATH).get()).get('revision');
