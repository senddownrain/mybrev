/**
 * Bible plans in the shared editorial queue. A prepared plan is one change per plan ID; the plan travels as
 * canonical JSON text, because a year of nested days does not fit Firestore's index limits. The full check
 * (shared/bible-plans) runs in the editor and again in the Publisher; here is only the shape.
 */
import { BOOK_IDS_BY_VERSION, canonical, digest, isId, isObject, isSha, LIMITS, positive, utf8 } from '../../../shared/bible-plans/profile.mjs';

export const PLAN_COLLECTION = 'biblePlans';
/** The order of the plans and the seasonal recommendations. No plan ID can look like this. */
export const PLAN_ORDER = '_order';
const REVIEW_BYTES = 262_144;

const exact = (value, keys) => isObject(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
function parsed(text, max) {
  if (typeof text !== 'string' || utf8(text).byteLength > max) return null;
  try {
    const value = JSON.parse(text);
    return isObject(value) && canonical(value) === text ? value : null;
  } catch { return null; }
}
export const planOf = (change) => (change?.plan ? JSON.parse(change.plan) : null);
export const planSha = (plan) => digest(utf8(canonical(plan)));
const arrangement = ({ plans = [], recommendations = [] } = {}) => ({ order: plans.map(({ id }) => id), recommendations });
export const orderSha = (catalog) => digest(utf8(canonical(arrangement(catalog ?? {}))));

export const emptyCatalog = () => ({ schemaVersion: 2, locale: 'be', bookIdScheme: 'bel', bookIdsByVersion: structuredClone(BOOK_IDS_BY_VERSION), plans: [] });

/** Synchronous shape check for `assertChange`. */
export function validPlanChange({ documentId, action, before, plan, review, order, recommendations }) {
  if (documentId === PLAN_ORDER) {
    return action === 'update' && exact(before, ['sha256']) && isSha(before.sha256) && plan === undefined && review === undefined
      && Array.isArray(order) && order.length <= LIMITS.plans && order.every(isId) && new Set(order).size === order.length
      && Array.isArray(recommendations) && recommendations.length <= LIMITS.recommendations
      && recommendations.every((row) => exact(row, ['planId', 'from', 'through']) && isId(row.planId));
  }
  if (!isId(documentId) || order !== undefined || recommendations !== undefined) return false;
  if (action === 'create' ? before !== null
    : !exact(before, ['revision', 'planSha256']) || !positive(before.revision) || !isSha(before.planSha256)) return false;
  if (action === 'delete') return plan === null && review === null;
  return ['create', 'update'].includes(action) && parsed(plan, LIMITS.planBytes)?.id === documentId
    && (review === null || parsed(review, REVIEW_BYTES)?.planId === documentId);
}

/** `current`: the published plan. `next`: null puts the plan into the archive. */
export async function planChange(current, next, review = null) {
  const id = (next ?? current).id;
  const base = { schemaVersion: 1, type: 'plan', collection: PLAN_COLLECTION, documentId: id };
  if (current && next && canonical(current) === canonical(next)) return null;
  return { ...base, action: !next ? 'delete' : current ? 'update' : 'create',
    before: current ? { revision: current.revision, planSha256: await planSha(current) } : null,
    plan: next ? canonical(next) : null, review: next && review ? canonical(review) : null };
}

export async function orderChange(catalog, order, recommendations) {
  if (canonical(arrangement(catalog ?? {})) === canonical({ order, recommendations })) return null;
  return { schemaVersion: 1, type: 'plan', collection: PLAN_COLLECTION, documentId: PLAN_ORDER, action: 'update',
    before: { sha256: await orderSha(catalog) }, order: [...order], recommendations: structuredClone(recommendations) };
}

/**
 * The next catalog. `conflict` is called when the published plan moved after the change was prepared.
 * Every other plan keeps its bytes and its place.
 */
export async function applyPlanChanges(catalog, changes, conflict) {
  const next = structuredClone(catalog ?? emptyCatalog());
  const ordering = changes.find(({ documentId }) => documentId === PLAN_ORDER);
  if (ordering && ordering.before.sha256 !== await orderSha(catalog)) conflict(PLAN_ORDER);
  for (const change of changes) {
    if (change === ordering) continue;
    const index = next.plans.findIndex(({ id }) => id === change.documentId);
    const current = next.plans[index];
    if (change.action === 'create' ? current : !current || await planSha(current) !== change.before.planSha256) conflict(change.documentId);
    if (change.action === 'create') next.plans.push(planOf(change));
    else if (change.action === 'update') next.plans[index] = planOf(change);
    else next.plans.splice(index, 1);
  }
  const ids = new Set(next.plans.map(({ id }) => id));
  if (ordering) {
    const place = new Map(ordering.order.map((id, index) => [id, index]));
    next.plans.sort((a, b) => (place.get(a.id) ?? place.size) - (place.get(b.id) ?? place.size));
  }
  const recommendations = (ordering?.recommendations ?? next.recommendations ?? []).filter(({ planId }) => ids.has(planId)
    || !changes.some(({ documentId, action }) => documentId === planId && action === 'delete'));
  if (recommendations.length) next.recommendations = structuredClone(recommendations);
  else delete next.recommendations;
  return next;
}
