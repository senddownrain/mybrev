// One publication prepared in the admin: whole-document Office and reading changes plus public
// catalog edits. The Publisher reads it in the same transaction as the baseline, seals it, and
// applies it as a single operation. Closed content never enters the sealed plan.
import { FieldValue } from '@google-cloud/firestore';
import { resolveAdminRole } from '../../../src/utils/adminAccess.js';
import {
  applyDocumentChange, assertBatch, assertCatalogSource, catalogEdits, changeKey, EDITORIAL_CHANGES, EDITORIAL_JOBS, EDITORIAL_LIMITS, EDITORIAL_RELEASES,
  EditorialError, releaseKind,
} from '../../../src/utils/editorial/changes.mjs';
import { normalizeYearOverride, validateYearOverride } from '../../../src/utils/ordo/yearOverrides.js';
import { LEGACY_PRAYER_TAG_REVISION, PRAYER_TAG_REGISTRY, PUBLIC_PRAYER_TAG_REVISION } from '../../../src/utils/prayerTags.mjs';
import { assertPlanContent, createCanonicalCatalogWriter } from '../../lib/access-sets-v2-writer.mjs';
import { CATALOG_PATHS, planCanonicalCatalog } from '../../lib/access-sets-v2-storage-plan.mjs';
import { changesSha, mayPublish } from '../../lib/editorial-seal.mjs';
import { PublisherError, requireCondition, same } from './canonical.mjs';
import { nativeValue, PRAYER_LIMITS } from './prayer-batch.mjs';

const META = 'liturgicalCalendarMeta/current';
const REVISIONS = { liturgicalProperTexts: 'properTextsRevision', liturgicalTemplates: 'templatesRevision' };
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');
const contract = (run) => {
  try { return run(); } catch (error) {
    if (!(error instanceof EditorialError)) throw error;
    throw new PublisherError(['source-changed', 'already-exists'].includes(error.code) ? 'conflict' : 'validation', error.message);
  }
};
// Mistakes of the edit itself. Any other refusal of the catalog planner concerns the stored catalog, not the editor.
const EDIT_ERRORS = { 'content-edit-conflict': 'conflict', 'draft-conflict': 'conflict', ...Object.fromEntries(['invalid-content-edit', 'invalid-content-patch',
  'unpublished-catalog-content', 'invalid-category-name', 'invalid-prayer-payload', 'invalid-prayer-attribution', 'invalid-prayer-tag-assignment',
  'unknown-prayer-tag', 'content-document-too-large'].map((code) => [code, 'validation'])) };
const catalogPlan = (run) => {
  try { return run(); } catch (error) {
    if (!Object.hasOwn(EDIT_ERRORS, error.code ?? '')) throw error;
    throw new PublisherError(EDIT_ERRORS[error.code], 'The catalog refused the edit: ' + error.code);
  }
};
const collectionOf = path => path.split('/')[0];
const PUBLIC = [CATALOG_PATHS.prayers[0], CATALOG_PATHS.categories[0]];
const CLOSED = [...CATALOG_PATHS.prayers.slice(1), ...CATALOG_PATHS.categories.slice(1)];
const CLOSED_CATEGORIES = CATALOG_PATHS.categories.slice(1);
const publicCatalog = documents => new Map(Object.entries(documents).filter(([path]) => PUBLIC.includes(collectionOf(path)))
  .map(([path, { data: { id: _id, ...data } }]) => [path, nativeValue(data)]));
const REVISION_PATHS = [PUBLIC_PRAYER_TAG_REVISION, LEGACY_PRAYER_TAG_REVISION];

export const guardRow = (baseline, path) => {
  const [name, id] = path.split('/');
  return baseline.guards[name]?.find(([key]) => key === id)?.[1];
};

/** The queued publication with the right and the exact changes that were confirmed. Shared by every content type. */
export async function readSubmission(tx, db, id, serialize) {
  requireCondition(/^[A-Za-z0-9_-]{8,64}$/u.test(id ?? ''), 'Invalid publication ID');
  const ref = db.collection(EDITORIAL_RELEASES).doc(id);
  const release = (await tx.get(ref)).data();
  conflict(release?.status === 'submitted' && typeof release.submittedBy === 'string' && release.submittedBy, 'The publication is not waiting for release');
  // Confirmed in the admin, the server job carries the right and the exact changes. Without a job a
  // release manager passes the ID to the release workflow.
  const job = (await tx.get(db.doc(EDITORIAL_JOBS + '/' + id))).data();
  conflict(!job || job.status === 'queued', 'The publication job is already closed');
  const uid = job ? job.uid : release.submittedBy;
  const role = (await tx.get(db.collection('admins').doc(uid))).data();
  requireCondition(resolveAdminRole(uid, role) && (job ? mayPublish(role) : role?.role === 'superadmin' || role?.accessSetsV2 === true),
    job ? 'The right to publish was withdrawn' : 'Only a release manager may submit a publication');
  const changes = await readChanges(tx, ref, release, serialize);
  conflict(!job || job.changesSha === changesSha(changes), 'The changes differ from the confirmed ones');
  contract(() => assertBatch(changes));
  return { ref, job, uid, changes };
}

export async function readChanges(tx, ref, release, serialize) {
  const rows = await tx.get(ref.collection('changes').orderBy('__name__').limit(EDITORIAL_LIMITS.changes + 1));
  const changes = rows.docs.map(doc => serialize(doc.data()));
  requireCondition(rows.docs.every((doc, i) => doc.id === changeKey(changes[i].collection, changes[i].documentId))
    && changes.length === Number(release.count), 'The publication is incomplete');
  return changes;
}

/** The queue rows of a finished publication. An edit prepared meanwhile belongs to another one and stays. */
export async function readOwned(tx, db, changes, releaseId) {
  const rows = await tx.getAll(...changes.map(({ collection, documentId }) => db.collection(EDITORIAL_CHANGES).doc(changeKey(collection, documentId))));
  return rows.filter(row => row.data()?.releaseId === releaseId);
}

/** The queue, the release and its job end in the transaction that makes the content public. */
export function closeSubmission(tx, db, releaseId, owned, job, release = {}) {
  owned.forEach(row => tx.delete(row.ref));
  tx.update(db.collection(EDITORIAL_RELEASES).doc(releaseId), { status: 'published', ...job, ...release });
  tx.update(db.doc(EDITORIAL_JOBS + '/' + releaseId), { status: 'published', ...job });
}

// `source` is the public catalog the caller already holds. `confirm` rereads the touched documents of a trusted copy.
async function capture(db, tx, input, serialize, spend, source) {
  spend(EDITORIAL_LIMITS.changes + 4);
  const { ref, job, uid, changes } = await readSubmission(tx, db, input.release, serialize);
  requireCondition(releaseKind(changes) === 'content', 'This content has its own release');
  await source?.confirm?.([META, ...changes.filter(({ type }) => type !== 'tag').map(row => row.collection + '/' + row.documentId)]);
  let full = null;
  let catalog = null;
  const catalogRows = changes.filter(({ type }) => type !== 'document');
  if (catalogRows.length) {
    spend((source ? 1 : 2) * PRAYER_LIMITS.scan + 8);
    const snapshot = await createCanonicalCatalogWriter(db).releaseSnapshot(tx, uid, job ? mayPublish : undefined,
      source && publicCatalog(source.documents));
    requireCondition(snapshot.mode === 'canonical' && snapshot.documents.has(PRAYER_TAG_REGISTRY), 'The canonical catalog is not active');
    const drafts = {};
    for (const change of catalogRows) {
      if (change.type === 'catalog') contract(() => assertCatalogSource(serialize(snapshot.documents.get(change.collection + '/' + change.documentId) ?? null), change));
      if (!change.draft) continue;
      spend(1);
      const draft = (await tx.get(db.collection('prayerDrafts').doc(change.draft.id))).data();
      conflict(draft?.status === 'draft' && Number(draft.version) === change.draft.version, 'The prayer draft changed after it was submitted');
      drafts[change.documentId] = change.draft.id;
    }
    const tag = catalogRows.find(({ type }) => type === 'tag');
    full = catalogPlan(() => planCanonicalCatalog(snapshot, nativeValue(catalogEdits(catalogRows)), undefined,
      tag ? { tagChange: nativeValue(tag.tagChange) } : { drafts }));
    requireCondition(full.operations.length && !full.impact?.blocked, 'The catalog change has no effect');
    catalogPlan(() => assertPlanContent(full.operations));
    await source?.confirm?.(full.operations.map(({ path }) => path).filter(path => PUBLIC.includes(collectionOf(path))));
    const operations = [];
    const guards = [];
    let hidden = 0;
    for (const { path, before, after } of full.operations) {
      const name = collectionOf(path);
      if (PUBLIC.includes(name) || REVISION_PATHS.includes(path)) { operations.push({ path, before, after }); continue; }
      requireCondition(tag, 'A public publication cannot change closed content');
      hidden += 1;
      if (!CLOSED.includes(name)) continue;
      requireCondition(before && after, 'A tag change cannot move closed content');
      // Only what the public projection already uses to exclude closed rows.
      guards.push({ path, data: CLOSED_CATEGORIES.includes(name)
        ? Object.fromEntries(['tags', 'prayerIds'].filter(key => Object.hasOwn(after, key)).map(key => [key, after[key]])) : {} });
    }
    const { version, beforeDigest, afterDigest, planDigest } = full;
    catalog = serialize({ version, beforeDigest, afterDigest, planDigest, operations, guards, hidden });
  }
  return { ref, full, batch: { input: { release: input.release, uid, ...(job && { job: job.changesSha }) }, limits: EDITORIAL_LIMITS, changes, catalog } };
}

export async function captureEditorial(...args) {
  return (await capture(...args)).batch;
}

export function editorialOperations(batch, changes, compensation, documents) {
  requireCondition(!compensation && same(batch.changes, changes) && same(batch.limits, EDITORIAL_LIMITS), 'Invalid editorial batch');
  contract(() => assertBatch(changes));
  const rows = changes.filter(({ type }) => type === 'document').map(change => {
    const path = change.collection + '/' + change.documentId;
    const before = documents[path]?.data ?? null;
    const after = contract(() => applyDocumentChange(before, change));
    if (after && change.collection === 'liturgicalYearOverrides') {
      const [problem] = validateYearOverride(normalizeYearOverride(after));
      requireCondition(!problem, 'Invalid year override: ' + problem, 'validation');
    }
    return { path, before, after };
  });
  const meta = documents[META]?.data;
  const revisions = Object.entries(REVISIONS).filter(([name]) => rows.some(({ path }) => collectionOf(path) === name));
  if (meta && revisions.length) {
    rows.push({ path: META, before: meta, after: { ...meta, ...Object.fromEntries(revisions.map(([, field]) => [field, (meta[field] ?? 0) + 1])) } });
  }
  return [{ kind: 'editorial-batch', edits: changes, catalog: batch.catalog, documents: rows }];
}

export const batchChanges = ({ catalog, documents = [] }) => [...(catalog?.operations ?? []), ...documents];

export function projectEditorial(legacy, op) {
  const { catalog } = op;
  if (catalog) requireCondition(legacy.guards.accessRevision === catalog.version, 'The catalog revision changed', 'conflict');
  for (const { path, before, after } of batchChanges(op)) {
    if (path === LEGACY_PRAYER_TAG_REVISION) continue;
    if (path === PUBLIC_PRAYER_TAG_REVISION) {
      conflict(before.revision === legacy.guards.tagRevision && after.revision === before.revision + 1, 'The tag revision changed');
      legacy.guards.tagRevision = after.revision;
      continue;
    }
    const id = path.split('/')[1];
    const row = legacy.documents[path];
    conflict(before ? row && same(row.data, { ...before, id }) : !row, 'A document preimage changed');
    if (after) legacy.documents[path] = { revision: (row?.revision ?? 0) + 1, data: { ...after, id } };
    else delete legacy.documents[path];
  }
  for (const { path, data } of catalog?.guards ?? []) {
    const [name, id] = path.split('/');
    const rows = legacy.guards.exclusions[name];
    const index = rows.findIndex(row => row.id === id);
    conflict(index >= 0, 'A closed row is missing');
    rows[index] = { ...data, id };
  }
  if (catalog) legacy.guards.accessRevision++;
  return { catalog: catalog?.afterDigest ?? null, documents: op.documents.map(({ path, after }) => [path, after]) };
}

/** First effect of the release: everything is recaptured and compared before the first write. */
export async function stageEditorial(db, tx, plan, { owner, updatedAt }, serialize, spend) {
  const sealed = plan.firestore.batch;
  const { ref, full, batch } = await capture(db, tx, sealed.input, serialize, spend,
    // The window holds the sealed catalog, and every document written here is compared by its updateTime.
    plan.firestore.base && { documents: plan.firestore.baseline.documents });
  conflict(same(batch, sealed), 'The publication, catalog or rights changed after approval');
  if (full) {
    spend(1, 1 + (batch.catalog.hidden ?? 0));
    await createCanonicalCatalogWriter(db).stageRelease(tx, full, { owner, uid: sealed.input.uid, updatedAt });
  }
  for (const { path, before, after } of plan.operations[0].documents) {
    const target = db.doc(path);
    if (!after) tx.delete(target);
    else if (!before) {
      const { id: _id, ...data } = after;
      tx.create(target, nativeValue(data));
    } else {
      const fields = [...new Set([...Object.keys(before), ...Object.keys(after)])]
        // An empty field and a missing one are different bytes for the readback.
        .filter(field => field !== 'id' && !(Object.hasOwn(before, field) === Object.hasOwn(after, field) && same(before[field], after[field])));
      tx.update(target, Object.fromEntries(fields.map(field =>
        [field, Object.hasOwn(after, field) ? nativeValue(after[field]) : FieldValue.delete()])));
    }
  }
  spend(0, 2);
  tx.update(ref, { status: 'publishing', approvedSha: owner.approvedSha });
  if (sealed.input.job) tx.update(db.doc(EDITORIAL_JOBS + '/' + sealed.input.release), { status: 'publishing', approvedSha: owner.approvedSha });
}

/** The publication waits again: the same confirmed changes, sealed by the job as before. */
export async function reopenEditorial(db, tx, plan, approvedSha) {
  const { input } = plan.firestore.batch;
  const ref = db.collection(EDITORIAL_RELEASES).doc(input.release);
  const jobRef = db.doc(EDITORIAL_JOBS + '/' + input.release);
  const [release, job] = (await tx.getAll(ref, jobRef)).map(row => row.data());
  const ours = row => row?.status === 'publishing' && row.approvedSha === approvedSha;
  conflict(ours(release) && (input.job ? ours(job) : !job), 'The publication no longer belongs to this release');
  return () => {
    tx.update(ref, { status: 'submitted', approvedSha: FieldValue.delete() });
    if (input.job) tx.update(jobRef, { status: 'queued', approvedSha: FieldValue.delete() });
  };
}

/** Same transaction as the new public head: the queue is cleared exactly when readers get the release. */
export async function finishEditorial(db, tx, plan, spend) {
  const { input, changes } = plan.firestore.batch;
  const at = new Date(plan.release.publishedAt);
  const refs = changes.map(({ collection, documentId }) => db.collection(EDITORIAL_CHANGES).doc(changeKey(collection, documentId)));
  const drafts = changes.filter(({ draft }) => draft);
  spend(refs.length + drafts.length);
  const pending = await tx.getAll(...refs);
  const draftRows = drafts.length ? await tx.getAll(...drafts.map(({ draft }) => db.collection('prayerDrafts').doc(draft.id))) : [];
  const owned = pending.filter(row => row.data()?.releaseId === input.release);
  spend(0, owned.length + 1 + 2 * drafts.length);
  for (const row of owned) tx.delete(row.ref);
  drafts.forEach(({ draft, documentId }, index) => {
    if (draftRows[index].data()?.status !== 'draft') return;
    const state = { status: 'published', version: draft.version + 1, targetPrayerId: documentId, publishedBy: input.uid };
    tx.update(draftRows[index].ref, { ...state, publishedAt: at, updatedAt: at });
    tx.set(draftRows[index].ref.collection('audit').doc('publish-v1-' + state.version), {
      action: 'publish', uid: input.uid, at, fromStatus: 'draft', toStatus: 'published', version: state.version, targetPrayerId: documentId });
  });
  tx.update(db.collection(EDITORIAL_RELEASES).doc(input.release), {
    status: 'published', releaseSeq: plan.release.releaseSeq, manifestSha: plan.artifacts.manifest.sha256, publishedAt: at });
  if (input.job) {
    spend(0, 1);
    tx.update(db.doc(EDITORIAL_JOBS + '/' + input.release), { status: 'published', releaseSeq: plan.release.releaseSeq, publishedAt: at });
  }
}
