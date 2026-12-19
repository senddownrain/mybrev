import { ACCESS_SET_ID } from '../../../src/utils/accessSetsV2Code.mjs';
import { ACCESS_V2 } from '../../../src/utils/accessSetsV2Paths.mjs';
import { protectedPrayerTagRevision } from '../../../src/utils/prayerTags.mjs';
import { assertPlanContent, createCanonicalCatalogWriter } from '../../lib/access-sets-v2-writer.mjs';
import { CATALOG_ROLLOUT, assertCatalogParity, catalogDigest, planCanonicalCatalog, planCatalogRestore } from '../../lib/access-sets-v2-storage-plan.mjs';
import { digest, isSha, requireCondition, same } from './canonical.mjs';
import { sourceValue } from './emulator-snapshot.mjs';
import { checkEdits, nativeValue, PRAYER_LIMITS } from './prayer-batch.mjs';
import { accounting } from './firestore-live.mjs';
import { readReleaseBarrier } from './release-barrier.mjs';

const guard = ok => requireCondition(ok, 'Protected prayer scope or precondition mismatch', 'conflict');

// One independent set, one protected category and its ordered prayers.
// No public Publisher snapshot, Hosting transport or code proof enters this path.
export function protectedPlan(snapshot, input) {
  const { edits, setId, prior } = input;
  guard(typeof setId === 'string' && ACCESS_SET_ID.test(setId) && !['priest', 'marian'].includes(setId)
    && snapshot.mode === 'canonical' && snapshot.sets.get(setId)?.status === 'active');
  const paths = checkEdits(edits, setId);
  const category = edits.find(e => e.kind === 'categories');
  const prayers = edits.filter(e => e.kind === 'prayers');
  guard(category && prayers.length && same(category.patch.prayerIds, prayers.map(e => e.id))
    && snapshot.documents.has('prayerCategories/' + category.patch.parentId)
    && !category.patch.tags?.length && prayers.every((e, index) => same(e.patch.categoryIds, [category.id])
      && !e.patch.tags?.length && Number.isSafeInteger(e.patch.order)
      && (!index || e.patch.order > prayers[index - 1].patch.order)));
  const indexes = new Set(edits.map(e => ACCESS_V2.sets + '/' + setId + '/' + e.kind + '/' + e.id));
  const marker = protectedPrayerTagRevision(setId);
  const plan = prior ? planCatalogRestore(snapshot, nativeValue(prior))
    : planCanonicalCatalog(snapshot, edits);
  const pending = new Set([...paths, ...indexes]);
  for (const { path, before, after } of plan.operations) {
    if (path === marker) continue;
    guard(pending.delete(path) && (prior ? after === null : before === null));
    const data = prior ? before : after;
    if (paths.has(path)) guard(same(data.accessSets, [setId]) && same(data.effectiveAccessSets, [setId]));
  }
  guard(!pending.size);
  assertPlanContent(plan.operations);
  return plan;
}

export async function publishProtected(db, binding, input, approved) {
  const spend = accounting();
  const { uid, setId } = input;
  const writer = createCanonicalCatalogWriter(db);
  guard(!approved || (digest(approved.body) === approved.sha && same(approved.body.binding, binding)
    && same(approved.body.input, input)));
  const prepare = async (tx, snapshot) => {
    spend(2 * PRAYER_LIMITS.scan + 20);
    guard(typeof setId === 'string' && ACCESS_SET_ID.test(setId));
    const profile = db.doc(ACCESS_V2.profiles + '/' + setId);
    const [main, client, ...others] = await tx.getAll(profile, profile.collection('client').doc('entitlements'),
      ...['priest', 'marian'].map(id => db.doc(ACCESS_V2.profiles + '/' + id + '/client/entitlements')));
    const memberships = await tx.get(db.collection(ACCESS_V2.profiles).where('allowedSets', 'array-contains', setId).limit(2));
    guard(memberships.size === 1 && memberships.docs[0].id === setId
      && others.every(row => !row.exists || !row.get('allowedSets')?.includes(setId)));
    guard(main.get('status') === 'active' && snapshot.sets.get(setId)?.status === 'active'
      && same(main.get('allowedSets'), [setId]) && same(client.get('allowedSets'), [setId])
      && Number(main.get('revision')) >= 1 && main.get('revision') === client.get('revision'));
    const { barrier } = await readReleaseBarrier(tx, db);
    const revision = Number(main.get('revision'));
    if (approved && snapshot.version === approved.body.catalog.version + 1) {
      const audit = await tx.get(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + snapshot.version));
      guard(audit.get('approvedSha') === approved.sha && audit.get('planDigest') === approved.body.catalog.planDigest
        && revision === approved.body.revision && catalogDigest(snapshot.documents) === approved.body.catalog.afterDigest);
      assertCatalogParity(snapshot);
      return { verified: true, version: snapshot.version };
    }
    if (input.prior) {
      const audit = await tx.get(db.doc(CATALOG_ROLLOUT + '/catalogAudit/' + snapshot.version));
      guard(isSha(input.previousSha) && audit.get('approvedSha') === input.previousSha
        && audit.get('planDigest') === input.prior.planDigest);
    }
    const plan = protectedPlan(snapshot, input);
    const body = { schemaVersion: 1, binding, input, revision, barrier, limits: PRAYER_LIMITS, catalog: sourceValue(plan) };
    spend(0, plan.operations.length + 3, body.catalog.operations);
    return { body, sha: digest(body), plan };
  };
  if (!approved) {
    const { body, sha } = await writer.protectedRelease(uid, prepare);
    return { body, sha };
  }
  const result = await writer.protectedRelease(uid, prepare, approved.sha);
  if (result.verified) return result;
  const verified = await writer.protectedRelease(uid, prepare);
  guard(verified.verified);
  return verified;
}
