#!/usr/bin/env node
// B6 reproducible restore drill — local Firestore Emulator only.
//
//   npm run test:backup-drill
//
// Seeds a synthetic source database (demo-b6-source), takes a verified
// snapshot, restores it into a NEW isolated database (demo-b6-restore) with an
// injected partial failure + resume, proves digest/readback/public-projection
// parity and canary exclusion, then runs the compensation rollback
// (N -> bad N+1 -> N+2 restoring N under a NEW releaseSeq) including a
// concurrent-writer abort. Prints a JSON report; exits non-zero on any failure.

import { writeFile } from 'node:fs/promises';
import { assertIsolatedTarget } from './guard.mjs';
import { CONTROL_PATH, contentDigest, planCompensation, publicProjection, syntheticCorpus } from './drill-model.mjs';
import { docDigest, emulatorClient, fromFields, restoreSnapshot, takeSnapshot, toFields, verifySnapshot } from './snapshot.mjs';

export const SOURCE = Object.freeze({ projectId: 'demo-b6-source', databaseId: '(default)' });
export const RESTORE = Object.freeze({ projectId: 'demo-b6-restore', databaseId: '(default)' });
// Pinned digests of the deterministic synthetic corpus (update only together with drill-model.mjs).
export const PINNED = Object.freeze({
  snapshotDigest: 'e14e8633f97a2c3f0bff2285b62d96060c36224fccfb854d3fd886d83aeae371',
  publicDigest: '5dedb5cdc0b9dc401f8d8ccb02bb50ea6f62df8ee915a27cba42f3b62b6a73a3',
});

async function wipe(client) {
  // Emulator-only helper: clears a demo-* project between runs. Guarded by emulatorClient.
  const url = `${client.base.replace(/\/v1\/projects\/.*/, '')}/emulator/v1/projects/${client.ref.projectId}/databases/${encodeURIComponent(client.ref.databaseId)}/documents`;
  const response = await fetch(url, { method: 'DELETE', redirect: 'error' });
  if (!response.ok) throw new Error(`emulator wipe failed ${response.status}`);
}

async function seed(client, docs) {
  for (let i = 0; i < docs.length; i += 300) {
    await client.commit(docs.slice(i, i + 300).map((d) => ({ path: d.path, fields: d.fields, precondition: { exists: false } })));
  }
  const control = await client.getDoc(CONTROL_PATH);
  const all = await client.readAll();
  const ctl = fromFields(control.fields);
  await client.commit([{ path: CONTROL_PATH, fields: toFields({ ...ctl, digest: contentDigest(all) }), precondition: { updateTime: control.updateTime } }]);
}

export async function runDrill({ env = process.env, out } = {}) {
  assertIsolatedTarget({ env, source: SOURCE, target: RESTORE });
  const report = { startedAt: new Date().toISOString(), steps: {} };
  const source = emulatorClient(SOURCE, { env });
  const target = emulatorClient(RESTORE, { env });
  await wipe(source);
  await wipe(target);

  // 1. Seed synthetic N (releaseSeq 1).
  await seed(source, syntheticCorpus());
  const snapshot = await takeSnapshot(source);
  verifySnapshot(snapshot);
  const sourceProjection = publicProjection(snapshot.docs);
  report.steps.snapshot = {
    count: snapshot.count, digest: snapshot.digest, collections: Object.keys(snapshot.collections).length,
    publicDocs: sourceProjection.count, publicDigest: sourceProjection.digest,
  };
  if (snapshot.digest !== PINNED.snapshotDigest || sourceProjection.digest !== PINNED.publicDigest) {
    throw new Error(`synthetic corpus drifted from pinned digests ${JSON.stringify(report.steps.snapshot)}`);
  }
  if (out) await writeFile(out, `${JSON.stringify(snapshot, null, 2)}\n`);

  // 2. Guards: live ID, same-database, tampered snapshot.
  const refusals = [];
  for (const [label, fn] of [
    ['live project', () => assertIsolatedTarget({ env, source: SOURCE, target: { projectId: 'ibreviaryby' } })],
    ['restore onto source', () => assertIsolatedTarget({ env, source: SOURCE, target: SOURCE })],
    ['non-loopback emulator', () => assertIsolatedTarget({ env: { FIRESTORE_EMULATOR_HOST: 'firestore.googleapis.com:443' }, target: RESTORE })],
    ['tampered snapshot', () => verifySnapshot({ ...snapshot, docs: snapshot.docs.map((d, i) => (i ? d : { ...d, fields: { x: { stringValue: 'tamper' } } })) })],
  ]) {
    try { fn(); refusals.push({ label, refused: false }); } catch (error) { refusals.push({ label, refused: true, error: error.message.slice(0, 120) }); }
  }
  try { await restoreSnapshot(snapshot, source); refusals.push({ label: 'restore over non-empty source', refused: false }); }
  catch (error) { refusals.push({ label: 'restore over non-empty source', refused: true, error: error.message.slice(0, 120) }); }
  report.steps.guards = refusals;
  if (refusals.some((r) => !r.refused)) throw new Error(`guard did not refuse: ${JSON.stringify(refusals)}`);

  // 3. Restore with an injected partial failure, then resume.
  const journal = [];
  const partialDocs = snapshot.docs.slice(0, 7);
  const partial = { ...snapshot, docs: partialDocs };
  // First batch writes only part of the corpus (simulated crash after a partial commit).
  await target.commit(partialDocs.map((d) => ({ path: d.path, fields: d.fields, precondition: { exists: false } })));
  journal.push({ event: 'simulated-crash-after-partial-commit', docs: partial.docs.length });
  let refusedWithoutResume = false;
  try { await restoreSnapshot(snapshot, target, { journal }); } catch { refusedWithoutResume = true; }
  let injected = false;
  try { await restoreSnapshot(snapshot, target, { journal, allowResume: true, failAfterBatches: 0 }); } catch (error) { injected = error.code === 'INJECTED'; }
  const resumed = await restoreSnapshot(snapshot, target, { journal, allowResume: true });
  const restoredDocs = (await target.readAll()).map(({ path, fields }) => ({ path, fields }));
  const restoredProjection = publicProjection(restoredDocs);
  report.steps.restore = {
    refusedWithoutResume, injectedFailure: injected, resumedFrom: resumed.resumedFrom, written: resumed.written,
    readbackDigest: resumed.readback.digest, digestMatch: resumed.readback.digest === snapshot.digest,
    publicDigestMatch: restoredProjection.digest === sourceProjection.digest, journal,
  };
  if (!refusedWithoutResume || !injected || !report.steps.restore.digestMatch || !report.steps.restore.publicDigestMatch) {
    throw new Error(`restore checks failed ${JSON.stringify(report.steps.restore)}`);
  }

  // 4. Rollback by compensation on the isolated restore target.
  //    N+1: bad edit (change pater, delete a reading, add a stray doc, revoke 'ave').
  const ctl0 = await target.getDoc(CONTROL_PATH);
  const pater = await target.getDoc('prayers/pater');
  const reading = await target.getDoc('readings/nativity-night');
  await target.commit([
    { path: 'prayers/pater', fields: toFields({ ...fromFields(pater.fields), title: 'BAD EDIT' }), precondition: { updateTime: pater.updateTime } },
    { path: 'readings/nativity-night', delete: true, precondition: { updateTime: reading.updateTime } },
    { path: 'prayers/stray', fields: toFields({ prayerId: 'stray', visibility: 'public', title: 'stray' }), precondition: { exists: false } },
    { path: 'prayers/ave', fields: toFields({ prayerId: 'ave', visibility: 'revoked' }), precondition: { exists: true } },
    { path: CONTROL_PATH, fields: toFields({ ...fromFields(ctl0.fields), releaseSeq: 2, contentVersion: 'cv-2', revoked: ['prayers/ave'] }), precondition: { updateTime: ctl0.updateTime } },
  ]);
  const afterBad = await target.readAll();
  const ctl1 = await target.getDoc(CONTROL_PATH);
  const plan = planCompensation({ baselineDocs: snapshot.docs, currentDocs: afterBad, control: ctl1, reason: 'b6-drill rollback of seq 2' });

  // 4a. Concurrent writer bumps the control between plan and apply -> whole plan must fail.
  await target.commit([{ path: CONTROL_PATH, fields: toFields({ ...fromFields(ctl1.fields), touchedBy: 'concurrent-writer' }), precondition: { updateTime: ctl1.updateTime } }]);
  let staleRejected = false;
  try { await target.commit(plan.writes); } catch (error) { staleRejected = error.status === 400 || error.status === 409 || /FAILED_PRECONDITION|precondition/i.test(error.message); }
  const unchanged = await target.getDoc('prayers/pater');
  const stalePlanAtomic = fromFields(unchanged.fields).title === 'BAD EDIT';

  // 4b. Re-plan from fresh state and apply.
  const fresh = await target.readAll();
  const ctl2 = await target.getDoc(CONTROL_PATH);
  const plan2 = planCompensation({ baselineDocs: snapshot.docs, currentDocs: fresh, control: ctl2, reason: 'b6-drill rollback of seq 2' });
  await target.commit(plan2.writes);
  const finalDocs = await target.readAll();
  const ctlFinal = fromFields((await target.getDoc(CONTROL_PATH)).fields);
  const finalDigest = contentDigest(finalDocs);
  const byPath = new Map(finalDocs.map((d) => [d.path, d]));
  const baseline = new Map(snapshot.docs.map((d) => [d.path, d]));
  const restoredNonRevoked = ['prayers/pater', 'readings/nativity-night'].every((path) => byPath.get(path) && docDigest(byPath.get(path)) === docDigest(baseline.get(path)));
  const revokedStays = fromFields(byPath.get('prayers/ave').fields).visibility === 'revoked';
  report.steps.compensation = {
    fromSeq: plan2.fromSeq, newSeq: ctlFinal.releaseSeq, seqMonotonic: ctlFinal.releaseSeq === 3,
    planSha256: plan2.planSha256, writes: plan2.writes.length, staleRejected, stalePlanAtomic,
    readbackDigestMatchesPlan: finalDigest === plan2.expectedDigest && ctlFinal.digest === finalDigest,
    restoredNonRevoked, revokedNotResurrected: revokedStays, strayRemoved: !byPath.has('prayers/stray'),
    skippedRevoked: plan2.skippedRevoked,
  };
  const c = report.steps.compensation;
  if (!(c.seqMonotonic && staleRejected && stalePlanAtomic && c.readbackDigestMatchesPlan && restoredNonRevoked && revokedStays && c.strayRemoved)) {
    throw new Error(`compensation checks failed ${JSON.stringify(c)}`);
  }
  report.emulatorRequests = { source: source.requests(), restore: target.requests() };
  report.result = 'PASS';
  report.finishedAt = new Date().toISOString();
  return report;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const outIndex = process.argv.indexOf('--snapshot-out');
  runDrill({ out: outIndex > 0 ? process.argv[outIndex + 1] : undefined })
    .then((report) => { console.log(JSON.stringify(report, null, 2)); })
    .catch((error) => { console.error(`B6 drill FAILED: ${error.message}`); process.exit(1); });
}
