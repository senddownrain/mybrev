import {
  catalogError, evaluateAccessSets, hasV2ContentFields, isPriestMirror, validCatalogId, validAccessSetList,
} from '../../src/utils/accessSetsV2Policy.mjs';
import { ACCESS_SET_ID } from '../../src/utils/accessSetsV2Code.mjs';
import { removeCategoryFromContent } from '../../src/utils/prayerCategoryMembership.mjs';
import { isPublishedPrayerContent, normalizePrayerCategoryComment, validPrayerCategoryCommentFields } from '../../src/utils/prayerCategoryComment.mjs';
import { PRAYER_STORAGE, MAX_ATOMIC_CONTENT_WRITES } from '../../src/utils/prayerStoragePlan.mjs';
import { ACCESS_V2, exclusiveId, exclusiveRow } from '../../src/utils/accessSetsV2Paths.mjs';
import { catalogContentHash, catalogPayload, catalogValueJson, digestCatalogValue } from './access-sets-v2-content-values.mjs';
import { POLICY_VERSION } from '../../src/utils/contentPolicy/node.mjs';

import { prayerAccessPolicy } from '../../src/utils/priestPolicy.mjs';
import { LEGACY_PRAYER_TAG_REVISION, PRAYER_TAG_REGISTRY, PUBLIC_PRAYER_TAG_REVISION, protectedPrayerTagRevision } from '../../src/utils/prayerTags.mjs';
import { applyPrayerTagReferences, tagMembershipImpact, inventoryPrayerTags, preparePrayerTagChange, projectPrayerTagAliases } from './prayer-tags-plan.mjs';

export const CATALOG_ROLLOUT = 'priestContentControl/accessSetsV2';
export const CATALOG_PATHS = Object.freeze({
  prayers: ['prayers', PRAYER_STORAGE.prayers, ACCESS_V2.prayers],
  categories: ['prayerCategories', PRAYER_STORAGE.prayerCategories, ACCESS_V2.categories],
});
export const CATALOG_KINDS = Object.keys(CATALOG_PATHS);
const fail = (code) => { throw catalogError(code); };
const same = (a, b) => catalogValueJson(a) === catalogValueJson(b);
const owns = (object, key) => Object.hasOwn(object, key);
// For these fields null is a stored value. In any other field of a patch it erases the field.
const NULLABLE = { prayers: ['categoryId'], categories: ['parentId', 'comment'] };
const indexPath = (set, kind, id) => `${ACCESS_V2.sets}/${set}/${kind}/${id}`;
const sortedRows = (docs) => [...docs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0);
export const catalogDigest = (docs) => digestCatalogValue(
  sortedRows(docs).map(([path, data]) => ({ path, digest: digestCatalogValue(data) })),
);

export function assertCatalogParity({ documents, sets, mode }) {
  if (mode === 'legacy') return readLegacyContent(documents);
  const activeSets = new Set([...sets].filter(([, data]) => data.status === 'active').map(([id]) => id));
  const content = { prayers: [], categories: [] };
  const publicIds = { prayers: new Set(), categories: new Set() };
  const canonical = { prayers: new Map(), categories: new Map() };
  const mirrors = { prayers: new Map(), categories: new Map() };
  const observedIndexes = new Set();
  for (const [path, data] of documents) {
    if (path === PRAYER_TAG_REGISTRY || path === LEGACY_PRAYER_TAG_REVISION || path === PUBLIC_PRAYER_TAG_REVISION
      || [...sets.keys()].some((set) => path === protectedPrayerTagRevision(set))) continue;
    const [collection, id, indexKind, indexId, ...extra] = path.split('/');
    if (collection === ACCESS_V2.sets) {
      if (!ACCESS_SET_ID.test(id) || !sets.has(id) || !CATALOG_KINDS.includes(indexKind)
        || !validCatalogId(indexId) || extra.length || Object.keys(data).length) fail('invalid-content-index');
      observedIndexes.add(path);
      continue;
    }
    const kind = CATALOG_KINDS.find((key) => CATALOG_PATHS[key].includes(collection));
    if (!kind || !validCatalogId(id) || indexKind !== undefined || owns(data, 'id')) fail('invalid-content-path');
    const [publicPath, mirrorPath] = CATALOG_PATHS[kind];
    if (collection === publicPath) {
      if (hasV2ContentFields(data) || (data.priestOnly !== undefined && data.priestOnly !== false)
        || (data.effectivePriestOnly !== undefined && data.effectivePriestOnly !== false)) fail('protected-public-document');
      publicIds[kind].add(id);
      content[kind].push({ ...data, id });
    } else if (collection === mirrorPath) {
      if (hasV2ContentFields(data)) fail('invalid-legacy-mirror');
      mirrors[kind].set(id, data);
    } else {
      canonical[kind].set(id, data);
      content[kind].push({ ...data, id });
    }
  }
  const effective = evaluateAccessSets(content, activeSets);
  for (const kind of CATALOG_KINDS) {
    for (const id of publicIds[kind]) if (effective[kind].get(id)) fail('protected-public-document');
    for (const [id, row] of canonical[kind]) {
      const expected = effective[kind].get(id);
      if (!expected || ![2, 2n].includes(row.accessSchemaVersion) || !validAccessSetList(row.accessSets)
        || !validAccessSetList(row.effectiveAccessSets) || !same([...row.effectiveAccessSets].sort(), expected)
        || row.contentHash !== catalogContentHash(row)) fail('invalid-canonical-content');
      if (isPriestMirror(expected) !== mirrors[kind].has(id)
        || (mirrors[kind].has(id) && row.contentHash !== catalogContentHash(mirrors[kind].get(id)))) fail('legacy-mirror-drift');
      for (const set of expected) if (!observedIndexes.delete(indexPath(set, kind, id))) fail('missing-content-index');
    }
    for (const id of mirrors[kind].keys()) if (!canonical[kind].has(id)) fail('missing-canonical-copy');
  }
  if (observedIndexes.size) fail('orphan-content-index');
  return { content, activeSets };
}

function readLegacyContent(documents) {
  const content = { prayers: [], categories: [] };
  for (const kind of CATALOG_KINDS) {
    const [publicPath, mirrorPath] = CATALOG_PATHS[kind];
    const ids = new Set();
    for (const [path, row] of documents) {
      const [collection, id] = path.split('/');
      if (collection !== publicPath && collection !== mirrorPath) continue;
      if (!validCatalogId(id) || ids.has(id) || hasV2ContentFields(row)) fail('invalid-legacy-catalog');
      ids.add(id);
      content[kind].push({ ...row, id });
    }
  }
  return { content };
}

function legacyAccess(content) {
  const policy = prayerAccessPolicy(content.prayers, content.categories);
  return {
    prayers: new Map(content.prayers.map((row) => [row.id, policy.prayerRestricted(row) ? ['priest'] : null])),
    categories: new Map(content.categories.map((row) => [row.id, policy.categoryRestricted(row.id) ? ['priest'] : null])),
  };
}

function projectLegacyCatalog(content, effective, before, beforeAccess, tagChange, tagsById) {
  const desired = new Map();
  for (const kind of CATALOG_KINDS) {
    const [publicPath, mirrorPath] = CATALOG_PATHS[kind];
    for (const row of content[kind]) {
      const publicKey = `${publicPath}/${row.id}`;
      const mirrorKey = `${mirrorPath}/${row.id}`;
      const oldPrivate = before.get(mirrorKey);
      const opaqueLegacyPlacement = oldPrivate && !beforeAccess[kind].get(row.id)
        && row.priestOnly === oldPrivate.priestOnly;
      const movedToPrivate = Boolean(effective[kind].get(row.id) || opaqueLegacyPlacement);
      const key = tagChange ? (before.has(mirrorKey) ? mirrorKey : publicKey)
        : movedToPrivate ? mirrorKey : publicKey;
      const { id: _id, ...payload } = row;
      projectPrayerTagAliases(payload, tagsById, key === mirrorKey ? ['priest'] : null);
      if (!tagChange && (!before.has(key) || !same(before.get(key), payload))) {
        payload.effectivePriestOnly = movedToPrivate;
      }
      desired.set(key, payload);
    }
  }
  return desired;
}

function applyEdit(content, edit, legacy = false) {
  const { kind, id, action, patch } = edit ?? {};
  if (exclusiveId(id) || exclusiveRow(patch)) fail('invalid-content-edit');
  if (!CATALOG_KINDS.includes(kind) || !validCatalogId(id) || !['create', 'update', 'delete'].includes(action)) {
    fail('invalid-content-edit');
  }
  const index = content[kind].findIndex((row) => row.id === id);
  if ((index < 0) !== (action === 'create')) fail('content-edit-conflict');
  if (action === 'delete') {
    if (kind === 'categories') removeCategoryFromContent(content, id);
    else {
      content.prayers.splice(index, 1);
      content.categories = content.categories.map((row) => row.prayerIds?.includes(id)
        ? { ...row, prayerIds: row.prayerIds.filter((value) => value !== id) } : row);
    }
    return;
  }
  if (!patch || Object.getPrototypeOf(patch) !== Object.prototype
    || ['id', 'accessSchemaVersion', 'effectiveAccessSets', 'contentHash', 'priestOnly', 'effectivePriestOnly', 'sourceDraftId', 'prayerTagRefs']
      .some((key) => owns(patch, key))
    || (owns(patch, 'accessSets') && !validAccessSetList(patch.accessSets))) fail('invalid-content-patch');
  const row = { ...content[kind][index], ...patch, id };
  for (const key of Object.keys(patch)) if (patch[key] === null && !NULLABLE[kind].includes(key)) delete row[key];
  if (kind === 'categories' && owns(patch, 'comment')) {
    if (!validPrayerCategoryCommentFields(patch.comment)) fail('invalid-content-patch');
    const comment = normalizePrayerCategoryComment(patch.comment);
    if (comment) row.comment = comment;
    else delete row.comment;
  }
  if (stageIsUnpublished(row)) fail('unpublished-catalog-content');
  if (owns(patch, 'accessSets')) {
    if (legacy && patch.accessSets.some((set) => set !== 'priest')) fail('invalid-access-sets');
    if (legacy) delete row.accessSets;
    delete row.priestOnly;
    if (isPriestMirror(patch.accessSets)) row.priestOnly = true;
  }
  if (kind === 'categories' && (typeof row.name !== 'string' || !row.name.trim())) fail('invalid-category-name');
  if (kind === 'prayers' && (!hasPrayerText(row.title, row.titleVersions) || !hasPrayerText(row.text, row.textVersions))) {
    fail('invalid-prayer-payload');
  }
  for (const field of ['source', 'sourceBook']) {
    if (owns(patch, field) && patch[field] !== null && (typeof patch[field] !== 'string' || patch[field].length > 500)
      && patch[field] !== content[kind][index]?.[field]) fail('invalid-prayer-attribution');
  }
  if (owns(patch, 'source') && patch.source !== null && !owns(patch, 'sourceManual')) row.sourceManual = true;
  if (index < 0) content[kind].push(row);
  else content[kind][index] = row;
}

function stageIsUnpublished(row) {
  return row.published === false || ['draft', 'pending', 'review', 'rejected', 'archived']
    .includes(String(row.status || '').toLowerCase());
}

function hasPrayerText(plain, localized) {
  const filled = (value) => typeof value === 'string' && Boolean(value.trim());
  return filled(plain) || (localized && typeof localized === 'object' && Object.values(localized).some(filled));
}

function projectCatalog(content, effective, before, tagsById) {
  const desired = new Map();
  const privateIds = effective.prayers;
  // Keep public → private manual membership on the protected prayer. Otherwise
  // IDs in a public category would reveal an index entry outside the grant.
  const extraCategories = new Map();
  for (const category of content.categories) {
    if (effective.categories.get(category.id)) continue;
    for (const id of category.prayerIds || []) {
      if (!privateIds.get(id)) continue;
      if (!extraCategories.has(id)) extraCategories.set(id, []);
      extraCategories.get(id).push(category.id);
    }
    if (Array.isArray(category.prayerIds)) category.prayerIds = category.prayerIds.filter((id) => !privateIds.get(id));
  }
  for (const prayer of content.prayers) {
    if (extraCategories.has(prayer.id)) {
      prayer.categoryIds = [...new Set([...(prayer.categoryIds || []), ...extraCategories.get(prayer.id).sort()])];
    }
  }
  for (const kind of CATALOG_KINDS) {
    const [publicPath, mirrorPath, canonicalPath] = CATALOG_PATHS[kind];
    for (const row of content[kind]) {
      const payload = catalogPayload(row);
      const sets = effective[kind].get(row.id);
      projectPrayerTagAliases(payload, tagsById, sets);
      if (!sets) {
        delete payload.priestOnly;
        delete payload.effectivePriestOnly;
        const publicBefore = before.get(`${publicPath}/${row.id}`);
        if (publicBefore?.priestOnly === false) payload.priestOnly = false;
        if (publicBefore?.effectivePriestOnly === false) payload.effectivePriestOnly = false;
        desired.set(`${publicPath}/${row.id}`, payload);
        continue;
      }
      const ownSets = [...(row.accessSets || [])].sort();
      const mirror = isPriestMirror(sets);
      if (mirror) {
        // Copied legacy records keep their original flags/attribution/types.
        if (!before.has(`${mirrorPath}/${row.id}`)) payload.effectivePriestOnly = true;
        if (isPriestMirror(ownSets) && row.priestOnly === undefined && !before.has(`${mirrorPath}/${row.id}`)) {
          payload.priestOnly = true;
        }
        desired.set(`${mirrorPath}/${row.id}`, payload);
      } else {
        delete payload.priestOnly;
        delete payload.effectivePriestOnly;
      }
      const canonical = { ...payload, accessSchemaVersion: 2, accessSets: ownSets, effectiveAccessSets: sets };
      desired.set(`${canonicalPath}/${row.id}`, { ...canonical, contentHash: catalogContentHash(canonical) });
      for (const set of sets) desired.set(indexPath(set, kind, row.id), {});
    }
  }
  return desired;
}

function makePlan(version, before, after) {
  const operations = [];
  let bytes = 1024; // content control write and protocol overhead
  for (const path of [...new Set([...before.keys(), ...after.keys()])].sort()) {
    const previous = before.get(path);
    const next = after.get(path);
    if (previous && next && same(previous, next)) continue;
    const preimage = previous ? catalogValueJson(previous) : '';
    const postimage = next ? catalogValueJson(next) : '';
    if (Buffer.byteLength(postimage) + Buffer.byteLength(path) > 900_000) fail('content-document-too-large');
    bytes += Buffer.byteLength(preimage) + Buffer.byteLength(postimage) + Buffer.byteLength(path) + 256;
    operations.push({ path, before: previous ?? null, after: next ?? null });
  }
  if (operations.length + 1 > MAX_ATOMIC_CONTENT_WRITES || bytes > 7_000_000) fail('content-transaction-too-large');
  const beforeDigest = catalogDigest(before);
  const afterDigest = catalogDigest(after);
  const planDigest = digestCatalogValue({ version, beforeDigest, afterDigest, policyVersion: POLICY_VERSION });
  return { version, beforeDigest, afterDigest, planDigest, operations };
}

const isPublicPath = (path) => CATALOG_KINDS.some((kind) => path.startsWith(CATALOG_PATHS[kind][0] + '/'));

function publicTagRows(documents) {
  return Object.fromEntries(CATALOG_KINDS.map((kind) => {
    const prefix = CATALOG_PATHS[kind][0] + '/';
    const rows = [...documents].filter(([path, row]) => path.startsWith(prefix) && isPublishedPrayerContent(row));
    return [kind, Object.fromEntries(rows.map(([path, row]) => [
      path.slice(prefix.length), { tags: row.tags ?? [],
        ...(row.prayerTagRefs !== undefined && { prayerTagRefs: row.prayerTagRefs }) },
    ]))];
  }));
}

function projectTagRevisions(before, after, registry, sets, legacy = false) {
  const fields = (row) => row ? { tags: row.tags ?? [], refs: row.prayerTagRefs ?? null, sets: row.effectiveAccessSets ?? [] } : null;
  const changedMarkers = new Set();
  if (registry) {
    for (const path of new Set([...before.keys(), ...after.keys()])) {
      const was = before.get(path);
      const next = after.get(path);
      const legacyMirror = legacy && CATALOG_KINDS.some((kind) => path.startsWith(CATALOG_PATHS[kind][1] + '/'));
      const physical = legacyMirror || CATALOG_KINDS.some((kind) =>
        path.startsWith(CATALOG_PATHS[kind][2] + '/') || path.startsWith(CATALOG_PATHS[kind][0] + '/'));
      if (!physical || same(fields(was), fields(next))) continue;
      if (isPublicPath(path)) changedMarkers.add(PUBLIC_PRAYER_TAG_REVISION);
      if (legacyMirror) changedMarkers.add(LEGACY_PRAYER_TAG_REVISION);
      for (const set of [...(was?.effectiveAccessSets ?? []), ...(next?.effectiveAccessSets ?? [])]) {
        changedMarkers.add(protectedPrayerTagRevision(set));
      }
    }
  }
  for (const path of [PUBLIC_PRAYER_TAG_REVISION, LEGACY_PRAYER_TAG_REVISION, ...[...sets.keys()].map(protectedPrayerTagRevision)]) {
    const marker = before.get(path);
    if (changedMarkers.has(path)) {
      const revision = Number(marker?.revision ?? 0);
      if (!Number.isSafeInteger(revision) || revision >= Number.MAX_SAFE_INTEGER) fail('invalid-content-version');
      after.set(path, { revision: revision + 1,
        ...(path === PUBLIC_PRAYER_TAG_REVISION && { rows: publicTagRows(after) }) });
    } else if (marker) after.set(path, marker);
    else after.delete(path);
  }
}

export function planCanonicalCatalog(snapshot, edits, draftId, { allowEmpty = false, tagChange, preview = false, drafts = {} } = {}) {
  if (!Number.isSafeInteger(snapshot.version) || snapshot.version < 0 || snapshot.version >= Number.MAX_SAFE_INTEGER) {
    fail('invalid-content-version');
  }
  const legacy = snapshot.mode === 'legacy';
  const { content, activeSets } = assertCatalogParity(snapshot);
  const registry = snapshot.documents.get(PRAYER_TAG_REGISTRY);
  const allowed = new Set([...(registry ? inventoryPrayerTags(content, registry).values() : [])]
    .filter((tag) => !tag.deleted).map((tag) => tag.name));
  const tagPlan = tagChange && preparePrayerTagChange(content, registry, tagChange, snapshot.documents);
  if (tagPlan?.impact.blocked) {
    if (!preview) fail('prayer-tag-dependency');
    return { ...makePlan(snapshot.version, snapshot.documents, snapshot.documents), impact: tagPlan.impact };
  }
  const baseline = (tagPlan || legacy) && { prayers: [...content.prayers], categories: [...content.categories] };
  if (tagPlan) edits = tagPlan.edits;
  if (!Array.isArray(edits) || (!allowEmpty && !tagPlan && !edits.length) || edits.length >= MAX_ATOMIC_CONTENT_WRITES) fail('invalid-content-edits');
  for (const edit of edits) {
    const before = content[edit.kind]?.find((row) => row.id === edit.id);
    applyEdit(content, edit, legacy);
    if ((registry || tagPlan) && edit.action !== 'delete' && (edit.action === 'create' || owns(edit.patch, 'tags'))) {
      const row = content[edit.kind].find((item) => item.id === edit.id);
      applyPrayerTagReferences(row, before, tagPlan?.registry ?? registry, allowed, { tagChange: Boolean(tagPlan) });
    }
  }
  if (draftId !== undefined) {
    if (edits.length !== 1 || edits[0].kind !== 'prayers' || edits[0].action === 'delete' || !validCatalogId(draftId)) {
      fail('invalid-draft-publication');
    }
    content.prayers.find((row) => row.id === edits[0].id).sourceDraftId = draftId;
  }
  // Trusted Publisher only: prayers of one batch that come from reviewed drafts.
  for (const [id, draft] of Object.entries(drafts)) {
    const row = content.prayers.find((item) => item.id === id);
    if (!row || !validCatalogId(draft)) fail('invalid-draft-publication');
    row.sourceDraftId = draft;
  }
  const access = (rows) => legacy ? legacyAccess(rows) : evaluateAccessSets(rows, activeSets);
  let effective;
  let impact = tagPlan?.impact;
  const beforeAccess = baseline && access(baseline);
  try {
    effective = access(content);
  } catch (error) {
    if (!tagPlan || !['incompatible-access-sets', 'invalid-legacy-visibility', 'conflicting-legacy-visibility'].includes(error?.code)) {
      throw error;
    }
  }
  if (tagPlan) {
    const { accessChanged, changedCategories } = tagMembershipImpact(baseline, content, beforeAccess, effective,
      tagChange.type !== 'visibility');
    impact = { ...impact, changedCategories };
    if (accessChanged) {
      if (!preview) fail('prayer-tag-access-change');
      return { ...makePlan(snapshot.version, snapshot.documents, snapshot.documents),
        impact: { ...impact, blocked: true, conflicts: ['access'] } };
    }
  }
  const nextRegistry = tagPlan?.registry ?? registry;
  const tagsById = nextRegistry && new Map(nextRegistry.tags.map((tag) => [tag.id, tag]));
  const desired = legacy ? projectLegacyCatalog(content, effective, snapshot.documents, beforeAccess, tagPlan, tagsById)
    : projectCatalog(content, effective, snapshot.documents, tagsById);
  if (nextRegistry) desired.set(PRAYER_TAG_REGISTRY, nextRegistry);
  projectTagRevisions(snapshot.documents, desired, nextRegistry, snapshot.sets, legacy);
  assertCatalogParity({ documents: desired, sets: snapshot.sets, mode: snapshot.mode });
  return { ...makePlan(snapshot.version, snapshot.documents, desired),
    ...(tagPlan && { impact, tagAudit: { type: tagChange.type, before: tagPlan.old ?? null, after: tagPlan.tag } }) };

}

// Used only with a retained, trusted preimage. Atomically refuses drift or a
// later edit; the control version always increases, even on restore.
export function planCatalogRestore(snapshot, priorPlan) {
  if (snapshot.version !== priorPlan.version + 1 || catalogDigest(snapshot.documents) !== priorPlan.afterDigest) {
    fail('content-snapshot-drift');
  }
  const restored = new Map(snapshot.documents);
  for (const { path, before } of priorPlan.operations) {
    if (before) restored.set(path, before);
    else restored.delete(path);
  }
  if (catalogDigest(restored) !== priorPlan.beforeDigest) fail('invalid-content-preimage');
  assertCatalogParity({ documents: restored, sets: snapshot.sets, mode: snapshot.mode });
  projectTagRevisions(snapshot.documents, restored, restored.get(PRAYER_TAG_REGISTRY) ?? snapshot.documents.get(PRAYER_TAG_REGISTRY), snapshot.sets, snapshot.mode === 'legacy');
  return makePlan(snapshot.version, snapshot.documents, restored);
}

export function planPrayerTagRestore(snapshot, receipt) {
  if (receipt?.action !== 'edit-prayer-tag' || Number(receipt.version) !== snapshot.version
    || receipt.afterDigest !== catalogDigest(snapshot.documents)) fail('content-snapshot-drift');
  const restored = new Map(snapshot.documents);
  if (receipt.registryBefore) restored.set(PRAYER_TAG_REGISTRY, receipt.registryBefore);
  else restored.delete(PRAYER_TAG_REGISTRY);
  for (const { path, tags, refs } of receipt.preimage) {
    const row = { ...restored.get(path) };
    if (tags === null) delete row.tags;
    else row.tags = tags;
    if (refs === null) delete row.prayerTagRefs;
    else row.prayerTagRefs = refs;
    if (row.contentHash !== undefined) row.contentHash = catalogContentHash(row);
    restored.set(path, row);
  }
  projectTagRevisions(snapshot.documents, restored, restored.get(PRAYER_TAG_REGISTRY)
    ?? snapshot.documents.get(PRAYER_TAG_REGISTRY), snapshot.sets, snapshot.mode === 'legacy');
  assertCatalogParity({ documents: restored, sets: snapshot.sets, mode: snapshot.mode });
  return makePlan(snapshot.version, snapshot.documents, restored);
}

export function summarizeCatalogPlan(plan) {
  return {
    version: plan.version, planDigest: plan.planDigest, writes: plan.operations.length,
    afterDigest: plan.afterDigest,
    creates: plan.operations.filter((op) => op.before === null).length,
    deletes: plan.operations.filter((op) => op.after === null).length,
    parity: 'verified',
  };
}
