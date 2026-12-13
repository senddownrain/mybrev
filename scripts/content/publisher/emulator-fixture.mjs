import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Timestamp } from '@google-cloud/firestore';
import { describeDocuments, storedDocument } from '../lib/app-content.mjs';
import { sha256, requireCondition } from './canonical.mjs';
import { EMULATOR_FIXTURE_SHA, readEmulatorFixture } from './emulator-profile.mjs';
import { CONTROL_PATHS, C12B_PROFILE, emulatorBuilder, emulatorTarget, HEAD_PATH, PROFILE_PATH } from './emulator-snapshot.mjs';
import { BARRIER_PATH } from './release-barrier.mjs';

const ROOT = new URL('../../../', import.meta.url);
const OUT = new URL('outputs/c12b/', ROOT);
const PINS = [
  ['source-synthetic-input-1.json', EMULATOR_FIXTURE_SHA,
    'b14228b850bf86f3b248aa322dcf33f598adb418:tests/fixtures/content-release-v1/coverage-v1/source-synthetic-input/1.json'],
  ['fixture-SHA256SUMS', '83e50c495d42ff3ff756a61e405d59d7a956c4459dabe940f544743248b2bf89',
    'b14228b850bf86f3b248aa322dcf33f598adb418:tests/fixtures/content-release-v1/SHA256SUMS'],
  ['g4-release-barrier.mjs', 'bbcaa53abefd3f956f3f05f0a5a77f5607f5efdde00a4f9f6512e1f8d3a8949a',
    'e9eab5c1dae8e827615382d27a3dcdaaeaca22f9:scripts/lib/release-barrier.mjs'],
  ['hosting-retention.mjs', '57c055452b99339b05d5d39f1e41a088f119fd717ea8936542ed3a683c49161b',
    '4aeecd920187c1173277dafa64692817138ccb45:scripts/backup-recovery/hosting-retention.mjs'],
  ['legacy-hosting-alias.json', '8eb3c389240fd3643373a7ad3b4dfc135e3b07c2d69ebe9b983947eb1bf69e7f',
    '163fc9b470af1ca09628929c8559aaf4fc199351:tests/fixtures/content-release-v1/synthetic-c12a/states/1/public-prayers-v1.json'],
];

export function prepareFixtureFiles() {
  const files = PINS.map(([name, hash, spec]) => {
    const bytes = execFileSync('git', ['show', spec], { cwd: fileURLToPath(ROOT), maxBuffer: 1024 * 1024 });
    requireCondition(sha256(bytes) === hash, 'Pinned Emulator fixture bytes disagree');
    return [name, bytes];
  });
  mkdirSync(OUT, { recursive: true, mode: 0o700 });
  for (const [name, bytes] of files) writeFileSync(new URL(name, OUT), bytes, { mode: 0o600 });
}

function seedValue(value) {
  if (Array.isArray(value)) return value.map(seedValue);
  if (value?.__firestoreType === 'timestamp') return new Timestamp(value.seconds, value.nanoseconds);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, seedValue(v)]));
  return value;
}

export async function seedPublisherEmulator(db, bytes) {
  emulatorTarget(db);
  const fixture = readEmulatorFixture(bytes);
  const batch = db.batch();
  for (const [path, { data }] of Object.entries(fixture.documents)) batch.create(db.doc(path), seedValue(data));
  const guardInventory = {};
  for (const [collection, rows] of Object.entries(fixture.snapshot.guards.exclusions)) {
    guardInventory[collection] = rows.length;
    for (const { id, ...data } of rows) batch.create(db.doc(collection + '/' + id), data);
  }
  const { access, accessMode, publicTags, legacyTags } = CONTROL_PATHS;
  batch.create(db.doc(access), { version: 1, lockUid: '' });
  batch.create(db.doc(accessMode), { mode: 'canonical' });
  batch.create(db.doc(publicTags), { revision: 1 });
  batch.create(db.doc(legacyTags), { revision: 1 });
  batch.create(db.doc(BARRIER_PATH), { schemaVersion: 1, revision: 1, fence: 0, directWritesFrozen: false, owner: null });
  batch.create(db.doc(PROFILE_PATH), { profile: C12B_PROFILE, fixtureSha: EMULATOR_FIXTURE_SHA, guardInventory });
  batch.create(db.doc(HEAD_PATH), { releaseSeq: 1, sha256: sha256(emulatorBuilder.buildArtifacts(fixture).manifest) });
  const collections = {};
  for (const name of ['days', 'liturgicalCalendarMeta']) {
    const docs = Object.entries(fixture.documents).filter(([path]) => path.startsWith(name + '/'))
      .map(([, { data }]) => storedDocument(data.id, data));
    const { hashes, sizes, ...summary } = describeDocuments(docs);
    batch.create(db.doc('contentManifest/' + name), { hashes, sizes, digest: summary.digest, version: 1 });
    collections[name] = { ...summary, version: 1 };
  }
  batch.create(db.doc('contentManifest/current'), { schemaVersion: 1, contentVersion: 1, collections });
  // create() refuses the already seeded target in one atomic commit.
  await batch.commit();
}
