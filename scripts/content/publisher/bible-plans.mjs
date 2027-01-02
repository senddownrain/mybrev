// Adapter of Bible plans for the shared Publisher: the private queue on one side, the static catalog
// bible-plans/v1 (contract BIBLE-01K) on the other. The published bytes are the only source of the previous state.
import { BUNDLED_HISTORY, loadCorpus } from '../../../shared/bible-plans/edition.mjs';
import { prepareCatalogExport } from '../../../shared/bible-plans/index.mjs';
import { canonical as planJson } from '../../../shared/bible-plans/profile.mjs';
import { applyPlanChanges, PLAN_ORDER } from '../../../src/utils/biblePlans/changes.mjs';
import { PLANS_POINTER, PLANS_ROOT, plansObject } from '../../backup-recovery/hosting-retention.mjs';
import { canonical, digest, exactKeys, isSha, parseCanonical, PublisherError, requireCondition, same, sha256 } from './canonical.mjs';

const POINTER_FIELDS = ['transportVersion', 'schemaVersion', 'releaseSeq', 'minReader', 'corpusSha256', 'bytes', 'sha256', 'allowEmpty'];
const positive = (value) => Number.isSafeInteger(value) && value > 0;

export function readPlanPointer(bytes) {
  requireCondition(Buffer.isBuffer(bytes) && bytes.length <= 4096, 'Invalid plan pointer');
  const pointer = parseCanonical(bytes);
  requireCondition(exactKeys(pointer, POINTER_FIELDS) && pointer.transportVersion === 1 && pointer.schemaVersion === 2 && pointer.minReader === 1
    && positive(pointer.releaseSeq) && positive(pointer.bytes) && isSha(pointer.sha256) && isSha(pointer.corpusSha256)
    && typeof pointer.allowEmpty === 'boolean', 'Invalid plan pointer');
  return pointer;
}

/** What readers have now, and every plan revision that was ever public. */
export function publishedPlans(files) {
  const objects = new Map(Object.keys(files).filter((path) => path.startsWith(PLANS_ROOT + '/objects/')).map((path) => {
    const sha = sha256(files[path]);
    requireCondition(path === plansObject(sha), 'A published plan catalog is damaged');
    return [sha, parseCanonical(files[path])];
  }));
  const pointer = files[PLANS_POINTER] ? readPlanPointer(files[PLANS_POINTER]) : null;
  requireCondition(!pointer || (objects.has(pointer.sha256) && files[plansObject(pointer.sha256)].length === pointer.bytes), 'The current plan catalog is missing');
  const history = new Map([...BUNDLED_HISTORY, ...[...objects.values()].flatMap(({ plans }) => plans.map((plan) => ({
    planId: plan.id, revision: plan.revision, planSha256: digest(plan) })))].map((row) => [canonical(row), row]));
  return { pointer, catalog: pointer ? objects.get(pointer.sha256) : null, history: [...history.values()] };
}

/**
 * Exact bytes of the next catalog. `reviews` are the stored reports of plans that do not change;
 * a changed plan brings its own.
 */
export async function buildPlanRelease({ files, changes, reviews = {} }) {
  const { pointer: parent, catalog, history } = publishedPlans(files);
  const corpus = await loadCorpus();
  const conflict = (id) => { throw new PublisherError('conflict', 'The published plan changed: ' + id); };
  const next = await applyPlanChanges(catalog, changes, conflict);
  requireCondition(!catalog || !same(catalog, next), 'The plans do not change');
  const edited = new Map(changes.filter(({ documentId, plan }) => documentId !== PLAN_ORDER && plan).map((change) => [change.documentId, change]));
  const used = Object.fromEntries(next.plans.map(({ id }) => [id, edited.has(id) ? JSON.parse(edited.get(id).review ?? 'null') : reviews[id]])
    .filter(([, review]) => review));
  // Legacy plans require v2. Never expose a draft to an old reader.
  for(const id of edited.keys()) {
    requireCondition(![
      'legacy-nt-chronological-92','legacy-bible-beginners','legacy-bible-year-classic',
      'legacy-bible-three-years','legacy-bible-two-years','legacy-eight-bookmarks',
    ].includes(id), 'BIBLE-08 requires the v2 channel');
  }
  const bytes = Buffer.from(planJson(next));
  // An empty catalog is only ever the result of archiving every plan by name.
  const archived = changes.some(({ action }) => action === 'delete');
  const result = await prepareCatalogExport(bytes, { corpus, reviews: used, history, previousCatalog: catalog ?? undefined,
    ...(!next.plans.length && archived && { archiveApproval: { sha256: sha256(bytes), corpusSha256: corpus.corpusSha256 } }) });
  if (!result.ok) {
    const { code, planId, dayId } = result.issues.find(({ severity }) => severity === 'blocker');
    throw new PublisherError('validation', ['Plan check failed', code, planId, dayId].filter(Boolean).join(' '));
  }
  const pointer = { transportVersion: 1, schemaVersion: 2, releaseSeq: (parent?.releaseSeq ?? 0) + 1, minReader: 1,
    corpusSha256: corpus.corpusSha256, bytes: result.bytes.byteLength, sha256: result.sha256, allowEmpty: !next.plans.length };
  return {
    parent, pointer, catalog: next, reviews: used, pointerBytes: Buffer.from(canonical(pointer)), catalogBytes: Buffer.from(result.bytes),
    plans: result.plans.map(({ planId, revision, planSha256 }) => ({ planId, revision, planSha256 })),
  };
}
