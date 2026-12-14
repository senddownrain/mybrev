import { parseCanonical, requireCondition, sha256 } from './canonical.mjs';
import { C12B_PROFILE } from './emulator-snapshot.mjs';
import { withLegacyManifest } from './profile.mjs';
import { V1 } from './v1-profile.mjs';

export const EMULATOR_FIXTURE_SHA = '3ee95d09719476de901c817d7df6556abcb811f9bc132a852f72e31ac04b71e1';
export const ANT_PATH = 'days/advent-w2-d4';
export const META_PATH = 'liturgicalCalendarMeta/current';

export function readEmulatorFixture(bytes) {
  requireCondition(sha256(bytes) === EMULATOR_FIXTURE_SHA && bytes.at(-1) === 10, 'Expected the pinned G1 synthetic input');
  return parseCanonical(bytes.subarray(0, -1));
}

export function emulatorProfile(fixture, firestore = null) {
  const profile = {
    ...V1,
    name: C12B_PROFILE, schemaVersion: 3, storeVersion: 3,
    limits: Object.freeze({ ...V1.limits, documents: 200, planBytes: 512 * 1024, millisecondsPerRun: 120000 }),
    seal: Object.freeze({ ...V1.seal, storeVersion: 3, firestore }),
    isStateId: (id) => typeof id === 'string' && /^emu-[a-z0-9][a-z0-9-]{0,30}$/u.test(id),
    fields: Object.freeze({ [ANT_PATH]: 'laudesAnt1', [META_PATH]: 'notesRevision' }),
    validateValue(path, value) {
      if (path === ANT_PATH) requireCondition(typeof value === 'string' && value.isWellFormed() && value.length <= 2048,
        'Antiphon exceeds the isolated fixture profile');
      else V1.validateValue(path, value);
    },
    bootstrap(stateId) {
      const { documents, snapshot, release } = structuredClone(fixture);
      const { revision, guards, ...source } = snapshot;
      const legacy = withLegacyManifest({ revision, guards, documents, source }, profile);
      return { stateId, legacy, cdn: profile.build(legacy, release).cdn, lastReservedSeq: release.releaseSeq };
    },
  };
  return Object.freeze(profile);
}
