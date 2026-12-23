import { FieldValue } from 'firebase-admin/firestore';
import { resolveAdminRole } from '../../src/utils/adminAccess.js';
import { catalogError } from '../../src/utils/accessSetsV2Policy.mjs';
import { assertDocumentContent, POLICY_VERSION } from '../../src/utils/contentPolicy/documents.mjs';
import { CONTENT_CONTROL, MAX_ATOMIC_CONTENT_WRITES } from '../../src/utils/prayerStoragePlan.mjs';
import {
  assertCatalogParity, catalogDigest, CATALOG_KINDS, CATALOG_PATHS, CATALOG_ROLLOUT,
  planCanonicalCatalog, planCatalogRestore, planPrayerTagRestore, summarizeCatalogPlan,
} from './access-sets-v2-storage-plan.mjs';

import { LEGACY_PRAYER_TAG_REVISION, PRAYER_TAG_REGISTRY, PUBLIC_PRAYER_TAG_REVISION, protectedPrayerTagRevision } from '../../src/utils/prayerTags.mjs';
import { catalogValueJson, digestCatalogValue } from './access-sets-v2-content-values.mjs';
import { draftAuditPath, prepareDraftPublication, validatePublication, writeDraftPublication } from './access-sets-v2-draft-publication.mjs';
import { advanceReleaseBarrier, checkLegacyReleaseBarrier, checkReleaseBarrier, RELEASE_BARRIER_PATH, validReleaseBarrier } from './release-barrier.mjs';

const MAX_CATALOG_SCAN_READS = 2500;
const fail = (code) => { throw catalogError(code); };
const releaseManager = (record) => record?.role === 'superadmin' || record?.accessSetsV2 === true;
const contentCollections = new Map([
  ...CATALOG_PATHS.prayers.map(path => [path, 'prayers']),
  ...CATALOG_PATHS.categories.map(path => [path, 'prayerCategories']),
]);

export function assertPlanContent(operations) {
  for (const { path, after } of operations) {
    const [collection, , nested] = path.split('/');
    const kind = !nested && contentCollections.get(collection);
    if (kind && after !== null) assertDocumentContent(kind, after, { stage: 'write' });
  }
}

// Admin Firestore instance, owned by a trusted operator/service. No default
// app initialization or endpoint registration happens when importing S4.
export function createCanonicalCatalogWriter(db, adminRole = resolveAdminRole) {
  async function readSnapshot(transaction, uid, tagChange = false, mayRelease = null, publicRows = null) {
    if (mayRelease && (typeof uid !== 'string' || !uid || uid.includes('/'))) fail('unauthenticated');
    const [role, rollout, control, tags, tagRevision, legacyTagRevision] = await transaction.getAll(
      db.collection('admins').doc(uid), db.doc(CATALOG_ROLLOUT), db.doc(CONTENT_CONTROL),
      db.doc(PRAYER_TAG_REGISTRY), db.doc(PUBLIC_PRAYER_TAG_REVISION), db.doc(LEGACY_PRAYER_TAG_REVISION),
    );
    if (mayRelease && !mayRelease(role.data())) fail('permission-denied');
    if (!adminRole(uid, role.data())) fail('permission-denied');
    const rolloutData = rollout.data();
    const mode = rolloutData?.mode ?? 'legacy';
    if ((mode !== 'canonical' && (mode !== 'legacy' || rolloutData?.legacyWritesFrozen
      || (!tags.exists && !tagChange))) || (control.data()?.lockUid ?? '') !== '') fail('canonical-writer-locked');
    const storedVersion = control.data()?.version ?? (mode === 'legacy' ? 0 : undefined);
    const version = typeof storedVersion === 'bigint' ? Number(storedVersion) : storedVersion;
    if (!Number.isSafeInteger(version) || version < 0 || version >= Number.MAX_SAFE_INTEGER) fail('invalid-content-version');

    const registry = await transaction.get(db.collection('accessSetsV2').limit(MAX_CATALOG_SCAN_READS + 1));
    let reads = Math.max(1, registry.size);
    const sets = new Map(registry.docs.map((doc) => [doc.id, doc.data()]));
    const paths = [
      ...Object.values(CATALOG_PATHS).flat(),
      ...registry.docs.flatMap((doc) => CATALOG_KINDS.map((kind) => `${doc.ref.path}/${kind}`)),
    ];
    const documents = new Map();
    for (const [path, row] of publicRows ?? []) documents.set(path, row);
    const held = publicRows ? CATALOG_KINDS.map((kind) => CATALOG_PATHS[kind][0]) : [];
    for (const path of paths.filter((name) => !held.includes(name))) {
      if (reads >= MAX_CATALOG_SCAN_READS) fail('catalog-scan-limit');
      const page = await transaction.get(db.collection(path).limit(MAX_CATALOG_SCAN_READS - reads + 1));
      reads += Math.max(1, page.size);
      if (reads > MAX_CATALOG_SCAN_READS) fail('catalog-scan-limit');
      for (const doc of page.docs) documents.set(doc.ref.path, doc.data());
    }
    const setMarkers = await Promise.all([...sets.keys()].map((set) => transaction.get(db.doc(protectedPrayerTagRevision(set)))));
    if (mode === 'legacy' && [...documents.keys()].some((path) => path.startsWith('protectedPrayers/')
      || path.startsWith('protectedCategories/') || path.startsWith('accessSetsV2/'))) {
      fail('prayer-tag-staged-catalog');
    }
    for (const doc of [tags, tagRevision, legacyTagRevision, ...setMarkers]) if (doc.exists) documents.set(doc.ref.path, doc.data());
    return { version, sets, documents, mode, reads: reads + 6 + setMarkers.length };
  }

  function apply(transaction, plan, advance = Boolean(plan.operations.length), updatedAt = FieldValue.serverTimestamp()) {
    for (const operation of plan.operations) {
      const ref = db.doc(operation.path);
      if (operation.after === null) transaction.delete(ref);
      else transaction.set(ref, operation.after);
    }
    if (advance) {
      transaction.set(db.doc(CONTENT_CONTROL), { version: plan.version + 1, lockUid: '', updatedAt }, { merge: true });
    }
  }

  async function save(uid, request, prepareImport, diagnostic) {
    if (typeof uid !== 'string' || !uid.length || uid.includes('/')) fail('unauthenticated');
    const { action, edits, draft, tagChange, expectedVersion, planDigest, afterDigest } = request ?? {};
    diagnostic?.mark(action, 'validate');
    if (!['preview', 'save', 'verify'].includes(action)) fail('invalid-writer-action');
    if (tagChange !== undefined && (draft !== undefined || edits !== undefined || prepareImport
      || !['preview', 'save'].includes(action))) fail('invalid-prayer-tag-action');
    if (draft !== undefined) {
      validatePublication(draft);
      if (edits !== undefined) fail('invalid-draft-publication');
    }
    if (['save', 'verify'].includes(action) && (!Number.isSafeInteger(expectedVersion)
      || !/^[a-f0-9]{64}$/.test(action === 'save' ? planDigest : afterDigest))) {
      fail('missing-content-precondition');
    }
    diagnostic?.mark(action, 'snapshot');
    return db.runTransaction(async (transaction) => {
      diagnostic?.mark(action, 'snapshot');
      const ticket = action === 'save' ? await checkLegacyReleaseBarrier(transaction, db) : null;
      const snapshot = await readSnapshot(transaction, uid, Boolean(tagChange));
      diagnostic?.mark(action, 'version');
      if (['save', 'verify'].includes(action) && snapshot.version !== expectedVersion) fail('content-snapshot-drift');
      if (action === 'verify') {
        diagnostic?.mark(action, 'digest-and-parity');
        if (catalogDigest(snapshot.documents) !== afterDigest) fail('content-snapshot-drift');
        assertCatalogParity(snapshot);
        if (draft) {
          const [published, audit] = await transaction.getAll(
            db.collection('prayerDrafts').doc(draft.id), db.doc(draftAuditPath(draft.id, draft.expectedVersion + 1)),
          );
          const receipt = audit.data();
          const state = published.data();
          if (!receipt || !/^[a-f0-9]{64}$/.test(planDigest) || receipt.planDigest !== planDigest
            || state?.status !== 'published' || Number(state.version) !== draft.expectedVersion + 1
            || state.targetPrayerId !== receipt.targetPrayerId) fail('draft-conflict');
          return { version: snapshot.version, parity: 'verified', id: receipt.targetPrayerId };
        }
        return { version: snapshot.version, parity: 'verified' };
      }
      diagnostic?.mark(action, 'plan');
      const publication = draft && await prepareDraftPublication(db, transaction, snapshot, draft);
      const prepared = prepareImport?.(snapshot);
      const plan = planCanonicalCatalog(snapshot, prepared?.edits ?? (publication ? [publication.edit] : edits), draft?.id,
        { allowEmpty: Boolean(prepared), tagChange, preview: action === 'preview' });
      prepared?.check(plan.operations);
      const advance = Boolean(publication || plan.operations.length);
      const extraWrites = publication ? 4 : advance ? 2 : 0; // control, catalog audit, draft, draft audit
      if (plan.operations.length + extraWrites > MAX_ATOMIC_CONTENT_WRITES) fail('content-transaction-too-large');
      diagnostic?.mark(action, 'content-policy');
      assertPlanContent(plan.operations);
      const digest = publication ? digestCatalogValue({
        catalog: plan.planDigest, draftId: draft.id, version: publication.version, patch: publication.saved,
      }) : plan.planDigest;
      const summary = summarizeCatalogPlan(plan);
      const tagPreimage = plan.tagAudit && {
        tag: plan.tagAudit, prayerCount: plan.impact.prayerCount, categoryCount: plan.impact.categories.length,
        afterDigest: plan.afterDigest, registryBefore: snapshot.documents.get(PRAYER_TAG_REGISTRY) ?? null,
        preimage: plan.operations.filter(({ path }) => CATALOG_KINDS.some((kind) =>
          CATALOG_PATHS[kind].some((root) => path.startsWith(root + '/'))))
          .map(({ path, before }) => ({ path, tags: before?.tags ?? null, refs: before?.prayerTagRefs ?? null })),
      };
      if (tagPreimage && Buffer.byteLength(catalogValueJson(tagPreimage)) > 750_000) fail('content-transaction-too-large');
      if (action === 'save') {
        if (digest !== planDigest) fail('content-snapshot-drift');
        diagnostic?.mark(action, 'stage-writes');
        apply(transaction, plan, advance);
        if (publication) writeDraftPublication(db, transaction, publication, uid, digest);
        if (advance) transaction.create(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + (plan.version + 1)), {
          action: publication ? 'publish-draft' : tagChange ? 'edit-prayer-tag' : 'edit-catalog', uid, at: FieldValue.serverTimestamp(),
          version: plan.version + 1, planDigest: digest, writes: summary.writes,
          ...tagPreimage,
        });
        if (advance && ticket) advanceReleaseBarrier(transaction, ticket);
        if (advance) diagnostic?.mark(action, 'commit');
      }
      return { ...summary, policyVersion: POLICY_VERSION, planDigest: digest,
        ...(plan.impact && { impact: plan.impact }), ...(publication && { id: publication.id }),
        ...(prepared && { importPlan: prepared.summary, beforeDigest: plan.beforeDigest, reads: snapshot.reads }),
        extraWrites, committedVersion: action === 'save' ? plan.version + Number(advance) : null };
    }, { maxAttempts: prepareImport ? 1 : 2 });
  }

  return {
    // Trusted Publisher only. Its transaction already owns the fenced window.
    // The caller may name another right only for a sealed batch that changes public texts, and may pass
    // the public rows it already holds for this very state instead of reading them twice.
    releaseSnapshot: (transaction, uid, mayRelease = releaseManager, publicRows) => readSnapshot(transaction, uid, false, mayRelease, publicRows),
    async stageRelease(transaction, plan, { owner, uid, updatedAt }) {
      const gate = (await transaction.get(db.doc(RELEASE_BARRIER_PATH))).data();
      if (!validReleaseBarrier(gate) || !gate.directWritesFrozen || gate.owner?.approvedSha !== owner.approvedSha
        || Number(gate.owner.releaseSeq) !== owner.releaseSeq) fail('release-writes-frozen');
      if (!owner?.approvedSha || !plan.operations.length) fail('missing-content-precondition');
      assertPlanContent(plan.operations);
      apply(transaction, plan, true, updatedAt);
      transaction.create(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + (plan.version + 1)), {
        action: 'edit-catalog', uid, at: updatedAt, version: plan.version + 1,
        planDigest: plan.planDigest, writes: plan.operations.length, approvedSha: owner.approvedSha,
      });
    },
    // Operator-only. No callable request can supply the planner or bypass
    // the normal access, content, version and release barrier checks.
    async protectedRelease(uid, prepare, approvedSha) {
      return db.runTransaction(async tx => {
        const ticket = await checkReleaseBarrier(tx, db);
        const snapshot = await readSnapshot(tx, uid, false, releaseManager);
        if (snapshot.mode !== 'canonical') fail('canonical-writer-locked');
        const result = await prepare(tx, snapshot);
        if (!approvedSha || result.verified) return result;
        const { plan, sha } = result;
        if (sha !== approvedSha || !plan.operations.length || plan.operations.length + 3 > MAX_ATOMIC_CONTENT_WRITES) {
          fail('content-snapshot-drift');
        }
        assertPlanContent(plan.operations);
        apply(tx, plan);
        tx.create(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + (plan.version + 1)), {
          uid, action: 'edit-catalog', version: plan.version + 1, planDigest: plan.planDigest,
          approvedSha, at: FieldValue.serverTimestamp(), writes: plan.operations.length,
        });
        advanceReleaseBarrier(tx, ticket);
        return { committed: true };
      }, { maxAttempts: 1, ...(!approvedSha && { readOnly: true }) });
    },
    // Handler contract: Firebase callable request shape after Auth validation.
    // Bind only to a trusted transport that supplies verified request.auth.
    call: ({ auth, data }, diagnostic) => save(auth?.uid, data, undefined, diagnostic),
    // Trusted local release operator only. The Callable does not expose this callback.
    importBatch: (uid, data, prepare) => save(uid, data, prepare),
    async restoreTag(uid, version, { apply: restore = false, planDigest } = {}) {
      if (typeof uid !== 'string' || !uid || uid.includes('/') || !Number.isSafeInteger(version)) fail('invalid-tag-restore');
      return db.runTransaction(async (transaction) => {
        const ticket = restore ? await checkLegacyReleaseBarrier(transaction, db) : null;
        const snapshot = await readSnapshot(transaction, uid, true);
        const receipt = (await transaction.get(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + version))).data();
        const plan = planPrayerTagRestore(snapshot, receipt);
        assertPlanContent(plan.operations);
        if (restore) {
          if (plan.planDigest !== planDigest || plan.operations.length + 2 > MAX_ATOMIC_CONTENT_WRITES) fail('invalid-tag-restore');
          if (!plan.operations.length) return summarizeCatalogPlan(plan);
          apply(transaction, plan);
          transaction.create(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + (plan.version + 1)), {
            action: 'restore-prayer-tag', uid, at: FieldValue.serverTimestamp(),
            version: plan.version + 1, restoredVersion: version, planDigest, writes: plan.operations.length,
          });
          if (ticket) advanceReleaseBarrier(transaction, ticket);
        }
        return summarizeCatalogPlan(plan);
      }, { maxAttempts: 2 });
    },
    async restore(uid, retainedPlan) {
      if (typeof uid !== 'string' || !uid.length || uid.includes('/')) fail('unauthenticated');
      return db.runTransaction(async (transaction) => {
        const ticket = await checkLegacyReleaseBarrier(transaction, db);
        const plan = planCatalogRestore(await readSnapshot(transaction, uid), retainedPlan);
        assertPlanContent(plan.operations);
        apply(transaction, plan);
        if (plan.operations.length && ticket) advanceReleaseBarrier(transaction, ticket);
        return summarizeCatalogPlan(plan);
      }, { maxAttempts: 2 });
    },
  };
}

export function createCanonicalCatalogHandler({ db, authorize, adminRole }) {
  const writer = createCanonicalCatalogWriter(db, adminRole);
  return async (request, diagnostic) => {
    await authorize(request, diagnostic);
    return writer.call(request, diagnostic);
  };
}
