import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { CONTENT_SCHEMA_VERSION, describeDocuments, storedDocument } from '../scripts/content/lib/app-content.mjs';
import { valueHash } from '../scripts/liturgy/lib/field-patch.mjs';
import { RELEASE_BARRIER_PATH } from '../scripts/lib/release-barrier.mjs';
import { FROZEN_BARRIER, OPEN_BARRIER, seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const exec = promisify(execFile);
const emulator = process.env.FIRESTORE_EMULATOR_HOST;

test('three legacy publishers preserve missing-barrier releases and rollbacks, then share the seeded barrier', { skip: !emulator }, async (t) => {
  assert.match(emulator, /^(127\.0\.0\.1|localhost):[0-9]+$/u);
  const projectId = 'demo-g4-publishers';
  const app = initializeApp({ projectId }, 'g4-legacy-publishers');
  const db = getFirestore(app);
  const work = await mkdtemp(join(tmpdir(), 'g4-publishers-'));
  t.after(() => Promise.all([deleteApp(app), rm(work, { recursive: true, force: true })]));
  const launch = (path, args, mode = '0') => exec(process.execPath, [fileURLToPath(new URL('../' + path, import.meta.url)), ...args], {
    cwd: work, timeout: 50_000, env: {
      ...process.env, GCLOUD_PROJECT: projectId, CONTENT_RELEASE_BARRIER_REQUIRED: mode,
      GOOGLE_APPLICATION_CREDENTIALS: join(work, 'absent-adc.json'), FIRESTORE_PREFER_REST: 'true',
    },
  });
  const normal = (mode) => launch('scripts/content/publish-manifest.mjs', ['--collection', 'days', '--apply'], mode);
  const backup = join(work, 'backup');
  const field = 'laudesHymn';
  const original = 'Сінтэтычны гімн.';
  const patched = 'Выпраўлены гімн.';
  const day = db.doc('days/g4-day');
  const calendar = db.doc('liturgicalCalendarMeta/current');
  const current = db.doc('contentManifest/current');
  const index = db.doc('contentManifest/days');
  const barrier = db.doc(RELEASE_BARRIER_PATH);
  const baseDay = { _date: '2026-12-24', [field]: original };
  const baseline = describeDocuments([storedDocument(day.id, baseDay)]);
  const contentVersion = Date.now() + 86_400_000;
  await Promise.all([
    barrier.delete(),
    day.set(baseDay),
    calendar.set({ revision: 1 }),
    current.set({ schemaVersion: CONTENT_SCHEMA_VERSION, contentVersion, publishedAt: new Date(contentVersion).toISOString(),
      collections: { days: { digest: baseline.digest, count: 1, bytes: baseline.bytes, version: 1 } } }),
    index.set({ collection: 'days', digest: baseline.digest, hashes: baseline.hashes, sizes: baseline.sizes, version: 1 }),
  ]);
  const change = (collection, document, field, before, after) => ({
    collection, document, field, before, after, beforeSha256: valueHash(before), afterSha256: valueHash(after),
  });
  const patchFile = async (label, before, after, oldRevision, newRevision) => {
    const file = join(work, label + '.json');
    const bytes = JSON.stringify({ project: projectId, changes: [
      change('days', day.id, field, before, after),
      change('liturgicalCalendarMeta', 'current', 'revision', oldRevision, newRevision),
    ] });
    await writeFile(file, bytes);
    return { file, sha: createHash('sha256').update(bytes).digest('hex') };
  };
  const forward = await patchFile('forward', original, patched, 1, 2);
  const rollback = await patchFile('rollback', patched, original, 2, 3);
  const apply = ({ file, sha }, mode) => launch('scripts/liturgy/apply-field-patch.mjs',
    ['--patch', file, '--apply', '--confirm', sha, '--backup', backup], mode);
  const publish = ({ file }, mode) => launch('scripts/content/publish-patch-manifest.mjs', ['--patch', file, '--apply'], mode);
  const revision = async () => (await barrier.get()).get('revision');

  await assert.rejects(apply(forward, '1'), /release-barrier-invalid/u);
  await apply(forward);
  await publish(forward);
  assert.equal((await current.get()).get('contentVersion'), contentVersion + 1);
  const patchedDigest = (await index.get()).get('digest');
  assert.notEqual(patchedDigest, baseline.digest);
  await apply(rollback);
  assert.match((await normal()).stdout, /SAFE CONTENT PATCH/u);
  assert.equal((await day.get()).get(field), original);
  assert.equal((await index.get()).get('digest'), baseline.digest);
  assert.equal((await current.get()).get('contentVersion'), contentVersion + 2);
  assert.equal((await calendar.get()).get('revision'), 3);
  assert.equal((await barrier.get()).exists, false);

  const next = await patchFile('next', original, patched, 3, 4);
  const after = await patchFile('after', patched, original, 4, 5);
  await seedReleaseBarrier(db, OPEN_BARRIER);
  // Default compatibility mode uses the barrier as soon as the document exists.
  await apply(next);
  assert.equal(await revision(), 1);
  await seedReleaseBarrier(db, { ...FROZEN_BARRIER, revision: 1 });
  await assert.rejects(apply(after), /release-writes-frozen/u);
  await assert.rejects(publish(next), /release-writes-frozen/u);
  await assert.rejects(normal(), /release-writes-frozen/u);
  assert.equal((await index.get()).get('digest'), baseline.digest);
  assert.equal((await day.get()).get(field), patched);
  assert.equal((await calendar.get()).get('revision'), 4);
  assert.equal(await revision(), 1);

  await seedReleaseBarrier(db, { ...OPEN_BARRIER, revision: 1, fence: 2 });
  await apply(next, '1'); // replay has no writes
  assert.equal(await revision(), 1);
  await publish(next, '1');
  await publish(next, '1');
  assert.equal(await revision(), 2);
  assert.equal((await index.get()).get('digest'), patchedDigest);
  await apply(after, '1');
  await normal('1');
  await normal('1');
  assert.equal((await calendar.get()).get('revision'), 5);
  assert.equal((await index.get()).get('digest'), baseline.digest);
  assert.equal((await current.get()).get('contentVersion'), contentVersion + 4);
  assert.deepEqual((await barrier.get()).data(), { ...OPEN_BARRIER, revision: 4, fence: 2 });
  assert.equal((await readdir(backup)).length, 4);
});
