import { Timestamp } from '@google-cloud/firestore';
import { documentHash, storedDocument } from '../lib/app-content.mjs';
import { createCanonicalCatalogWriter } from '../../lib/access-sets-v2-writer.mjs';
import { LEGACY_PRAYER_TAG_REVISION, PUBLIC_PRAYER_TAG_REVISION } from '../../../src/utils/prayerTags.mjs';
import { CONTENT_CONTROL } from '../../../src/utils/prayerStoragePlan.mjs';
import { captureBatch, nativeValue } from './prayer-batch.mjs';
import { batchChanges, finishEditorial, guardRow, reopenEditorial, stageEditorial } from './editorial-batch.mjs';
import { planDocumentManifest, planPatchManifest } from '../publish-patch-manifest.mjs';
import { reconciliation510 } from './reconcile-510.mjs';
import { valueHash } from '../../liturgy/lib/field-patch.mjs';
import { digest, requireCondition, same } from './canonical.mjs';
import { emulatorProfile, EMULATOR_FIXTURE_SHA } from './emulator-profile.mjs';
import { BASE_PATH, baseHead, CLIENTS_PATH, closedAt, dropParts, isOpen, storeParts } from './source-base.mjs';
import { builderSnapshot, emulatorTarget, HEAD_PATH, readPublisherSnapshot, sourceValue } from './emulator-snapshot.mjs';
import { readSnapshot } from './local-store.mjs';
import { buildPlan } from './plan.mjs';
import { buildRollback, publishWithTransport, publisherStatus } from './publisher.mjs';
import {
  advanceOwnedBarrier, assertReleaseOwner, BARRIER_PATH, finalizeBarrier, readReleaseBarrier, refenceBarrier, reserveBarrier,
} from './release-barrier.mjs';

const CURRENT = 'contentManifest/current';
const journalPath = (sha) => 'contentReleaseJournal/' + sha;
export const proofPath = (sha, step) => journalPath(sha) + '/proofs/' + step;
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');
const uncertain = (ok, message) => requireCondition(ok, message, 'reconciliation-required');
const stamp = ({ seconds, nanoseconds }) => new Timestamp(seconds, nanoseconds);
const stored = (tx, refs) => tx.getAll(...refs);

function precision(value) {
  if (Array.isArray(value)) return value.map(precision);
  if (value?.__firestoreType === 'timestamp') return { ...value, nanoseconds: Math.floor(value.nanoseconds / 1000) * 1000 };
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([field, item]) => [field, precision(item)]));
  return value;
}

export async function planEmulatorRelease(db, store, fixture, implementation, { task, receiptSha } = {}) {
  const read = await readPublisherSnapshot(db, EMULATOR_FIXTURE_SHA);
  conflict(read.barrier.owner === null, 'Firestore already has a reserved release');
  const snapshot = store.read((tx) => readSnapshot(tx, store.stateId, store.profile));
  const input = builderSnapshot(read);
  const values = (documents) => Object.fromEntries(Object.entries(documents).map(([path, record]) => [path, precision(record.data)]));
  const guards = ({ exclusions, ...metadata }) => ({ ...metadata, exclusions: Object.fromEntries(
    Object.entries(exclusions).map(([name, rows]) => [name, [...rows].sort((a, b) => a.id < b.id ? -1 : Number(a.id > b.id))]),
  ) });
  conflict(same(values(snapshot.legacy.documents), values(input.documents))
    && same(guards(snapshot.legacy.guards), guards(input.snapshot.guards))
    && same(read.baseline.controls[HEAD_PATH].data, {
      releaseSeq: snapshot.cdn.release.releaseSeq, sha256: store.profile.validateSource(snapshot.legacy, snapshot.cdn).manifest.sha256,
    }), 'SQLite generation differs from the Firestore source');
  const profile = emulatorProfile(fixture, read);
  if (receiptSha) return buildRollback({ ...store, profile }, receiptSha, implementation);
  return buildPlan(snapshot, task, implementation, undefined, null, profile);
}

export function legacyChanges(plan) {
  const baseline = plan.firestore.baseline;
  const current = baseline.controls[CURRENT].data;
  const documents = new Map(Object.entries(baseline.documents).map(([path, row]) => [path, { ...row.data }]));
  const indexes = new Map(Object.entries(current.collections).map(([collection]) => {
    const index = baseline.controls['contentManifest/' + collection]?.data;
    conflict(index, 'Legacy manifest index is missing');
    return [collection, index];
  }));
  if (!plan.operations.length) {
    conflict(plan.release.releaseSeq === 1 && plan.release.parent === null, 'Only the initial release may omit a content patch');
    return { documents, manifest: [] };
  }
  if (plan.firestore.batch) {
    const [{ catalog }] = plan.operations;
    const changes = [];
    const writes = [];
    for (const { path, before, after } of batchChanges(plan.operations[0])) {
      if (path === PUBLIC_PRAYER_TAG_REVISION || path === LEGACY_PRAYER_TAG_REVISION) {
        writes.push({ path, value: after, previous: baseline.controls[path] });
        continue;
      }
      const [collection, document] = path.split('/');
      const value = after && { ...after, id: document };
      if (value) documents.set(path, value);
      else documents.delete(path);
      // Older bundles have no calendar metadata index. A generated revision bump
      // accompanies its proper text or template in V1, never a new legacy collection.
      if (path === 'liturgicalCalendarMeta/current' && !current.collections[collection]) {
        const next = { ...before };
        for (const [name, field] of [['liturgicalProperTexts', 'properTextsRevision'], ['liturgicalTemplates', 'templatesRevision']]) {
          if (plan.operations[0].documents?.some(row => row.path.startsWith(name + '/'))) next[field] = (next[field] ?? 0) + 1;
        }
        conflict(before && !same(before, next) && same(next, after), 'Unexpected calendar metadata edit');
      } else changes.push({ collection, document, before });
      writes.push({ path, value, previous: baseline.documents[path], document: true });
    }
    for (const guard of catalog?.guards ?? []) writes.push({ path: guard.path, value: guard, guard: guard.data, previous: guardRow(baseline, guard.path) });
    if (catalog) {
      const control = baseline.controls[CONTENT_CONTROL];
      const updatedAt = sourceValue(Timestamp.fromMillis(Date.parse(plan.release.publishedAt)));
      writes.push({ path: CONTENT_CONTROL, previous: control,
        value: { ...control.data, version: catalog.version + 1, updatedAt } });
    }
    const reconciliation = reconciliation510(plan.firestore);
    if (reconciliation) {
      // Include the existing reading in the old-client index only. No write to the reading.
      const [collection, document] = reconciliation.reading.split('/');
      changes.push({ collection, document, before: baseline.documents[reconciliation.reading].data });
    }
    const patch = planDocumentManifest({ changes, documents, current, indexes, catalog: true, now: Date.parse(plan.release.publishedAt),
      source: plan.firestore });
    conflict(patch.changed && !patch.heldBack.length, 'A batch requires SAFE CONTENT PATCH');
    return { documents, writes, manifest: [[CURRENT, patch.nextCurrent],
      ...Array.from(patch.nextIndexes, ([name, data]) => ['contentManifest/' + name, data])] };
  }
  const changes = plan.operations.map(({ path, fieldMask: [field], before, after }) => {
    const [collection, document] = path.split('/');
    const row = documents.get(path);
    conflict(row?.[field] === before && current.collections[collection]
      && documentHash(storedDocument(document, row)) === indexes.get(collection)?.hashes[document],
    'Legacy baseline is not synchronized or the field is outside the patch');
    row[field] = after;
    return { collection, document, field, beforeSha256: valueHash(before), afterSha256: valueHash(after) };
  });
  const patch = planPatchManifest({ patch: { changes }, documents, current, indexes, now: Date.parse(plan.release.publishedAt) });
  conflict(patch.changed && !patch.heldBack.length, 'Legacy change is not a SAFE CONTENT PATCH');
  return {
    documents, manifest: [[CURRENT, patch.nextCurrent],
      ...Array.from(patch.nextIndexes, ([collection, row]) => ['contentManifest/' + collection, row])],
  };
}

const writeSource = (row, mask) => mask && row.exists ? { ...sourceValue(row.data()), id: row.id } : sourceValue(row.data());

function exactObserved(row, expected, proof, mask) {
  uncertain(row.exists && same(writeSource(row, mask), expected) && row.updateTime.isEqual(proof.updateTime),
    'Committed bytes or ownership evidence changed');
}

/**
 * One transaction: the exact owner, its journal, an unchanged revision and head, and no proof of any step.
 * The new fence and the closed journal stop an executor that is still running.
 */
export function cancelReservation(db, plan, approvedSha, { headPath, reserveSha, cancelSha, spend }) {
  const owner = { approvedSha, releaseSeq: plan.release.releaseSeq };
  const steps = [...plan.operations.map((_, index) => 'op-' + index), 'manifest'];
  return db.runTransaction(async (tx) => {
    const { ref, barrier } = await readReleaseBarrier(tx, db);
    const journalRef = db.doc(journalPath(approvedSha));
    spend(3 + steps.length);
    const [row, head, ...proofs] = await tx.getAll(journalRef, db.doc(headPath), ...steps.map(step => db.doc(proofPath(approvedSha, step))));
    const journal = row.exists ? sourceValue(row.data()) : null;
    conflict(journal && same(journal.owner, owner) && journal.reserveSha === reserveSha, 'This reservation does not exist');
    if (journal.cancelled) return { status: 'cancelled', approvedSha };
    uncertain(!journal.finished && journal.head === null && proofs.every(({ exists }) => !exists)
      && barrier.revision === plan.firestore.barrier.revision
      && same(head.exists ? sourceValue(head.data()) : null, plan.release.parent), 'The release has already changed data. Resume it');
    const next = finalizeBarrier(barrier, journal.barrier);
    spend(0, 2);
    tx.set(ref, next);
    tx.set(journalRef, { ...journal, cancelled: { approvalSha: cancelSha, reason: 'reservation-expired', fence: next.fence } });
    return { status: 'cancelled', approvedSha };
  }, { maxAttempts: 1 });
}

/**
 * The first write is proven, but its readback can never pass, so the release can be neither resumed nor
 * cancelled. One transaction returns every document to its sealed preimage and opens the window. It refuses
 * unless this release still owns the window, nothing followed its first write, and nobody touched those rows.
 * Counters that only grow (catalog and tag revisions, the barrier) stay advanced.
 */
export function undoFirstWrite(db, plan, approvedSha, { headPath, reserveSha, undoSha, spend }) {
  const owner = { approvedSha, releaseSeq: plan.release.releaseSeq };
  const { writes, manifest } = legacyChanges(plan);
  conflict(plan.operations.length === 1 && plan.firestore.batch?.input.release && writes.every(({ guard }) => !guard),
    'Only an admin publication without closed rows can be undone');
  const documents = writes.filter(({ document }) => document);
  return db.runTransaction(async (tx) => {
    const { ref, barrier } = await readReleaseBarrier(tx, db);
    const journalRef = db.doc(journalPath(approvedSha));
    spend(8 + writes.length + manifest.length);
    const [row, head, first, next] = await tx.getAll(journalRef, db.doc(headPath),
      ...['op-0', 'manifest'].map(step => db.doc(proofPath(approvedSha, step))));
    const journal = row.exists ? sourceValue(row.data()) : null;
    conflict(journal && same(journal.owner, owner) && journal.reserveSha === reserveSha, 'This reservation does not exist');
    if (journal.cancelled) return { status: 'cancelled', approvedSha };
    assertReleaseOwner(barrier, journal.barrier);
    uncertain(!journal.finished && journal.head === null && !next.exists && barrier.revision === plan.firestore.barrier.revision + 1
      && same(head.exists ? sourceValue(head.data()) : null, plan.release.parent), 'The release went further than its first write');
    uncertain(first.exists && same(sourceValue(first.data()), { step: 'op-0', owner,
      sha256: digest(Object.fromEntries(writes.map(({ path, value }) => [path, value]))) }), 'Missing or invalid Firestore proof');
    const rows = await tx.getAll(...writes.map(({ path }) => db.doc(path)), ...manifest.map(([path]) => db.doc(path)));
    writes.forEach(({ value }, index) => uncertain(value === null ? !rows[index].exists
      : rows[index].exists && rows[index].updateTime.isEqual(first.updateTime), 'A document changed after the first write'));
    manifest.forEach(([path], index) => {
      const sealed = plan.firestore.baseline.controls[path];
      const live = rows[writes.length + index];
      uncertain(sealed ? live.exists && live.updateTime.isEqual(stamp(sealed.updateTime)) : !live.exists, 'The manifest changed after the plan');
    });
    const reopen = await reopenEditorial(db, tx, plan, approvedSha);
    const advanced = advanceOwnedBarrier(barrier, journal.barrier);
    const opened = finalizeBarrier(advanced, advanced);
    spend(0, documents.length + 4, documents.map(({ previous }) => previous?.data ?? null));
    writes.forEach(({ path, previous, document }, index) => {
      if (!document) return;
      if (!previous) return void tx.delete(db.doc(path));
      const { id, ...data } = previous.data;
      tx.set(db.doc(path), nativeValue(rows[index].data()?.id === undefined ? data : { ...data, id }));
    });
    reopen();
    tx.set(ref, opened);
    tx.set(journalRef, { ...journal, cancelled: { approvalSha: undoSha, reason: 'first-write-undone', fence: opened.fence } });
    return { status: 'cancelled', approvedSha };
  }, { maxAttempts: 1 });
}

export function firestorePublicationTransport(db, plan, approvedSha, expected, {
  headPath = HEAD_PATH, readSource = (points) => readPublisherSnapshot(db, EMULATOR_FIXTURE_SHA, points),
  spend = () => {}, verifyHosting, checkPreparedHosting, reserveSha, canReserve = true, keepBase = false,
} = {}) {
  const journalRef = db.doc(journalPath(approvedSha));
  const owner = { approvedSha, releaseSeq: plan.release.releaseSeq };
  let window;
  const run = (callback) => db.runTransaction(callback, { maxAttempts: 1 });
  const bind = async (epoch) => {
    if (window) return;
    window = await run(async (tx) => {
      const { ref, barrier } = await readReleaseBarrier(tx, db);
      spend(3, 0);
      const [row, head] = await stored(tx, [journalRef, db.doc(headPath)]);
      if (row.exists) {
        const journal = sourceValue(row.data());
        uncertain(same(journal.owner, owner), 'Firestore journal belongs to another operation');
        uncertain(journal.reserveSha === reserveSha, 'Firestore reservation approval changed');
        conflict(!journal.cancelled, 'This reservation was cancelled. Plan the release again');
        if (journal.finished) {
          uncertain(same(sourceValue(head.data()), journal.head), 'Finalized Firestore head differs');
          return journal;
        }
        assertReleaseOwner(barrier, journal.barrier);
        conflict(epoch >= journal.epoch, 'Local publisher epoch moved backwards');
        if (epoch === journal.epoch) return journal;
        const next = { ...journal, barrier: refenceBarrier(barrier, journal.barrier), epoch };
        spend(0, 2, next);
        tx.set(ref, next.barrier);
        tx.set(journalRef, next);
        return next;
      }
      conflict(canReserve && same(head.exists ? sourceValue(head.data()) : null, plan.release.parent),
        'Firestore reservation is absent or the release parent changed');
      const next = { owner, epoch, barrier: reserveBarrier(barrier, plan.firestore.barrier, owner), finished: false, head: null,
        ...(reserveSha && { reserveSha }) };
      spend(0, 2, next);
      tx.set(ref, next.barrier);
      tx.create(journalRef, next);
      return next;
    });
  };

  function proofMatches(row, step, values) {
    uncertain(row.exists && same(sourceValue(row.data()), { step, owner, sha256: digest(values) }), 'Missing or invalid Firestore proof');
  }

  async function record(step, writes) {
    const proofRef = db.doc(proofPath(approvedSha, step));
    const refs = writes.map(({ path }) => db.doc(path));
    window = await run(async (tx) => {
      const { ref, barrier } = await readReleaseBarrier(tx, db);
      spend(3 + refs.length, 0);
      const [journalRow, proof, ...rows] = await stored(tx, [journalRef, proofRef, ...refs]);
      const journal = sourceValue(journalRow.data());
      const values = Object.fromEntries(writes.map(({ path, value }) => [path, value]));
      assertReleaseOwner(barrier, window.barrier);
      uncertain(same(journal, window), 'Firestore journal changed');
      if (proof.exists) {
        proofMatches(proof, step, values);
        writes.forEach(({ value, mask, document, guard }, index) => {
          if (value === null) uncertain(!rows[index].exists, 'Deleted document reappeared');
          else if (guard) uncertain(rows[index].exists && rows[index].updateTime.isEqual(proof.updateTime), 'Closed row changed');
          else exactObserved(rows[index], value, proof, mask || document);
        });
        return journal;
      }
      spend(0, writes.length + 3, writes.map(({ value }) => value));
      if (step === 'op-0' && plan.firestore.batch) {
        const { input, catalog } = plan.firestore.batch;
        writes.forEach(({ previous, document, guard }, index) => {
          const row = rows[index];
          uncertain(previous ? row.exists && row.updateTime.isEqual(stamp(previous.updateTime))
            && (guard || same(writeSource(row, document), previous.data)) : !row.exists, 'Batch precondition changed');
        });
        const release = { owner, updatedAt: Timestamp.fromMillis(Date.parse(plan.release.publishedAt)) };
        if (input.release) await stageEditorial(db, tx, plan, release, sourceValue, spend);
        else {
          const fresh = await captureBatch(db, tx, input, sourceValue, spend);
          uncertain(same(fresh.catalog, catalog), 'Prayer catalog or rights changed');
          spend(1, 1);
          await createCanonicalCatalogWriter(db).stageRelease(tx, nativeValue(catalog), { ...release, uid: input.uid });
        }
      } else writes.forEach(({ previous, path, value, mask }, index) => {
        const row = rows[index];
        uncertain(row.exists && row.updateTime.isEqual(stamp(previous.updateTime)) && same(writeSource(row, mask), previous.data),
          'Firestore field or updateTime precondition changed');
        const condition = { lastUpdateTime: row.updateTime };
        tx.update(db.doc(path), mask ? Object.fromEntries(mask.map((field) => [field, value[field]])) : value, condition);
      });
      const next = { ...journal, barrier: writes.length ? advanceOwnedBarrier(barrier, journal.barrier) : journal.barrier };
      tx.create(proofRef, { step, owner, sha256: digest(values) });
      tx.set(ref, next.barrier);
      tx.set(journalRef, next);
      return next;
    });
  }

  const operationWrites = expected.writes ? [expected.writes] : plan.operations.map(({ path, fieldMask }) => [{
    path, mask: fieldMask, previous: plan.firestore.baseline.documents[path], value: expected.documents.get(path),
  }]);
  const manifestWrites = expected.manifest.map(([path, value]) => ({ path, previous: plan.firestore.baseline.controls[path], value }));
  const groups = [...operationWrites.map((writes, index) => ['op-' + index, writes]), ['manifest', manifestWrites]];

  // The whole source is compared once, after the window closes direct writes. Until then a client can write
  // without moving the revision. From then on Rules refuse clients, trusted writers refuse a foreign owner,
  // and every transaction here requires the exact owner, fence and revision.
  // A plan made from the trusted copy already had clients closed. While that same closure still stands, and
  // the reservation found the planned revision and fence, nothing is left for the whole comparison to find.
  async function verifyFrozenSource() {
    if (window.verified || window.finished) return;
    const trusted = plan.firestore.base;
    const read = trusted && await readback({ upTo: 0, finalized: false, guards: true });
    if (!trusted || !same(read.clients ?? null, trusted.clients)) await readback({ upTo: 0, finalized: false, whole: true });
    window = await run(async (tx) => {
      const { barrier } = await readReleaseBarrier(tx, db);
      spend(2, 0);
      const journal = sourceValue((await tx.get(journalRef)).data());
      assertReleaseOwner(barrier, window.barrier);
      uncertain(same(journal, window), 'Firestore journal changed');
      const next = { ...window, verified: plan.firestore.baselineSha };
      spend(0, 1, next);
      tx.set(journalRef, next);
      return next;
    });
  }

  /**
   * Without `whole`: the controls and manifests, everything this release writes, and with `guards` the closed
   * lists and the collections clients still edit.
   */
  async function readback({ upTo, finalized, whole = false, guards = false }) {
    const touched = groups.flatMap(([, writes]) => writes).filter(({ mask, document }) => mask || document).map(({ path }) => path);
    const read = await readSource(whole ? undefined : { documents: touched, guards });
    if (!finalized) assertReleaseOwner(read.barrier, window.barrier);
    const wanted = structuredClone(plan.firestore.baseline);
    delete wanted.controls[BARRIER_PATH];
    delete read.baseline.controls[BARRIER_PATH];
    if (finalized) {
      uncertain(same(read.baseline.controls[headPath]?.data ?? null, window.head), 'Firestore head changed during readback');
      wanted.controls[headPath] = read.baseline.controls[headPath];
    }
    for (const [step, writes] of groups.slice(0, upTo)) {
      spend(1, 0);
      const proof = await db.doc(proofPath(approvedSha, step)).get();
      proofMatches(proof, step, Object.fromEntries(writes.map(({ path, value }) => [path, value])));
      for (const { path, value, mask, document, guard } of writes) {
        if (guard) {
          const { seconds, nanoseconds } = proof.updateTime;
          Object.assign(guardRow(wanted, path), { data: guard, updateTime: { seconds, nanoseconds } });
          continue;
        }
        const records = mask || document ? wanted.documents : wanted.controls;
        if (document && Boolean(records[path]) !== Boolean(value)) wanted.inventory[path.split('/')[0]] += value ? 1 : -1;
        if (value === null) {
          delete records[path];
          continue;
        }
        records[path] = { data: value, updateTime: sourceValue(proof.updateTime) };
        delete records[path].updateTime.__firestoreType;
      }
    }
    if (!whole) {
      const compared = new Set([...touched, ...(guards && headPath !== HEAD_PATH ? Object.keys(wanted.documents).filter(isOpen) : [])]);
      wanted.documents = Object.fromEntries([...compared].filter(path => wanted.documents[path]).map(path => [path, wanted.documents[path]]));
      wanted.inventory = {};
      if (!guards) wanted.guards = {};
    }
    uncertain(same(wanted, read.baseline), 'Firestore inventory, guards or exact readback differs');
    return { clients: read.clients, touched, documents: read.baseline.documents };
  }

  /** The proven source after this release, for the next plan. Only an optimization: a failure never stops a release. */
  async function nextBase({ clients, touched, documents }) {
    if (!keepBase || !clients) return null;
    const next = { ...plan.firestore.baseline.documents };
    for (const path of touched) {
      if (documents[path]) next[path] = documents[path];
      else delete next[path];
    }
    const { base, readTime } = plan.firestore;
    try {
      const parts = await storeParts(db, next, { present: base?.parts, spend });
      return parts && { parts, clients, fullAt: base?.fullAt ?? readTime.seconds * 1000 };
    } catch { return null; }
  }

  return async (step, epoch) => {
    await bind(epoch);
    if (step === 'reserve') {
      uncertain(!window.finished, 'Cannot reserve a completed release');
      await verifyFrozenSource();
      return;
    }
    const groupIndex = groups.findIndex(([name]) => name === step);
    if (groupIndex !== -1) {
      if (groupIndex === 0) await checkPreparedHosting?.();
      await verifyFrozenSource();
      // A lost acknowledgement may already have durably committed this group.
      spend(1, 0);
      const proof = await db.doc(proofPath(approvedSha, step)).get();
      await readback({ upTo: groupIndex + Number(proof.exists), finalized: false });
      await record(step, groups[groupIndex][1]);
      return;
    }
    // Closed prayers are compared again right before their exclusions become public.
    const proven = await readback({ upTo: groups.length, finalized: window.finished, guards: step === 'head' });
    if (step === 'head') {
      await verifyHosting?.(true);
      return;
    }
    const hosting = await verifyHosting?.(false);
    if (verifyHosting) {
      uncertain(hosting?.status === 'bytes-verified', 'Missing independent Hosting readback proof');
      if (window.finished) uncertain(window.hostingSha === digest(hosting), 'Finalized Hosting proof changed');
    }
    if (window.finished) return;
    const base = await nextBase(proven);
    let replaced = [];
    window = await run(async (tx) => {
      const { ref, barrier } = await readReleaseBarrier(tx, db);
      spend(3, 0);
      const headRef = db.doc(headPath);
      if (base) {
        spend(2, 1);
        const [old, clients] = await tx.getAll(db.doc(BASE_PATH), db.doc(CLIENTS_PATH));
        // Recorded only if clients stay closed after this very transaction opens the window.
        base.valid = same(closedAt(clients), base.clients);
        replaced = old.data()?.parts ?? [];
      }
      const [row, headRow] = await stored(tx, [journalRef, headRef]);
      uncertain(same(sourceValue(row.data()), window) && same(headRow.exists ? sourceValue(headRow.data()) : null, plan.release.parent),
        'Firestore publication changed before finalization');
      const next = { ...window, finished: true, head: { releaseSeq: plan.release.releaseSeq, sha256: plan.artifacts.manifest.sha256 },
        ...(hosting && { hostingSha: digest(hosting) }) };
      if (plan.firestore.batch?.input.release) await finishEditorial(db, tx, plan, spend);
      spend(0, 3, next);
      const opened = finalizeBarrier(barrier, window.barrier);
      tx.set(ref, opened);
      tx.set(headRef, next.head);
      if (base?.valid) tx.set(db.doc(BASE_PATH), baseHead({ ...base, barrier: opened, release: next.head }));
      tx.set(journalRef, next);
      return next;
    });
    if (base?.valid) await dropParts(db, replaced, base.parts, spend);
  };
}

export async function applyEmulatorRelease(db, store, fixture, plan, approvedSha, options) {
  const binding = plan.firestore;
  conflict(binding?.method === 'firestore-read-only-transaction' && binding.fixtureSha === EMULATOR_FIXTURE_SHA
    && same(binding.target, emulatorTarget(db)) && digest(binding.baseline) === binding.baselineSha, 'Invalid or wrong-target Firestore seal');
  const profile = emulatorProfile(fixture, binding);
  const expected = legacyChanges(plan);
  const effect = firestorePublicationTransport(db, plan, approvedSha, expected);
  return publishWithTransport({ ...store, profile }, plan, approvedSha, {
    ...options,
    beforeCommit: async (step, epoch) => {
      await effect(step, epoch);
      await options.beforeCommit?.(step, epoch);
    },
  });
}

export const emulatorPublicationStatus = publisherStatus;
