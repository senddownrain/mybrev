import { catalogValueJson } from '../../lib/access-sets-v2-content-values.mjs';
import { Timestamp } from '@google-cloud/firestore';
import { PRAYER_TAG_REGISTRY, PUBLIC_PRAYER_TAG_REVISION } from '../../../src/utils/prayerTags.mjs';
import { sourceForEditor } from '../../../src/utils/prayerSource.mjs';
import { PRAYER_TEXT_FORMAT, PRAYER_TEXT_FORMAT_VERSION, validatePrayerMarkdown } from '../../../src/utils/prayerMarkdown.js';
import { assertPlanContent, createCanonicalCatalogWriter } from '../../lib/access-sets-v2-writer.mjs';
import { CATALOG_PATHS, planCanonicalCatalog, planCatalogRestore } from '../../lib/access-sets-v2-storage-plan.mjs';
import { isId } from '../release-builder/format.mjs';
import { digest, exactKeys, requireCondition, same } from './canonical.mjs';

export const PRAYER_LIMITS = Object.freeze({ edits: 16, categories: 1, bytes: 512 * 1024, scan: 2500 });
const check = (ok) => requireCondition(ok, 'Invalid or out-of-scope prayer batch');
const publicFields = {
  prayers: ['title', 'text', 'textFormat', 'textFormatVersion', 'source', 'tags', 'categoryIds', 'order'],
  categories: ['name', 'parentId', 'order', 'tags', 'prayerIds', 'iconKey'],
};
const validId = id => isId(id) && !Object.hasOwn(Object.prototype, id);
const strings = list => Array.isArray(list) && list.length <= 64 && new Set(list).size === list.length
  && list.every(s => typeof s === 'string' && s.trim() === s && s.length > 0);

export function checkEdits(edits, setId) {
  check(Array.isArray(edits) && edits.length > 0 && edits.length <= PRAYER_LIMITS.edits
    && edits.filter(e => e.kind === 'categories').length <= PRAYER_LIMITS.categories
    && Buffer.byteLength(JSON.stringify(edits)) <= PRAYER_LIMITS.bytes);
  const paths = new Set();
  for (const edit of edits) {
    const { kind, id, action, patch } = edit;
    check(exactKeys(edit, ['kind', 'id', 'action', 'patch']) && Object.hasOwn(publicFields, kind)
      && validId(id) && ['create', 'update'].includes(action) && patch && Object.getPrototypeOf(patch) === Object.prototype
      && Object.keys(patch).length && Object.keys(patch).every(k => publicFields[kind].includes(k) || (setId && k === 'accessSets')));
    if (setId) check(action === 'create' && same(patch.accessSets, [setId]));
    const path = CATALOG_PATHS[kind][setId ? 2 : 0] + '/' + id;
    check(!paths.has(path));
    paths.add(path);
    for (const field of ['title', 'name', 'source']) if (field in patch) {
      check(typeof patch[field] === 'string' && patch[field].trim() && patch[field] === patch[field].trim());
    }
    for (const field of ['categoryIds', 'prayerIds', 'tags']) if (field in patch) {
      check(strings(patch[field]) && (field === 'tags' || patch[field].every(validId)));
    }
    for (const field of ['parentId', 'iconKey']) if (field in patch) check(validId(patch[field]));
    if ('order' in patch) check(Number.isSafeInteger(patch.order) && patch.order >= 0);
    if ('source' in patch) check(sourceForEditor(patch.source) === patch.source);
    if (kind === 'prayers' && action === 'create') check(patch.title && patch.source && patch.text);
    if (['text', 'textFormat', 'textFormatVersion'].some(k => k in patch)) {
      check(patch.textFormat === PRAYER_TEXT_FORMAT && patch.textFormatVersion === PRAYER_TEXT_FORMAT_VERSION
        && typeof patch.text === 'string' && patch.text.trim() && !validatePrayerMarkdown(patch.text).length);
    }
  }
  return paths;
}

// Keep timestamps typed for canonical hashes and on restore. The Publisher
// serializer rejects ambiguous maps and unsafe integers at capture.
export function nativeValue(value) {
  if (Array.isArray(value)) return value.map(nativeValue);
  if (value?.__firestoreType === 'timestamp') return new Timestamp(value.seconds, value.nanoseconds);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, nativeValue(v)]));
  return value;
}

export function publicBatch(snapshot, input) {
  const { edits, prior } = input;
  const paths = checkEdits(edits);
  check(snapshot.mode === 'canonical' && snapshot.documents.has(PRAYER_TAG_REGISTRY));
  const pending = edits.filter(({ kind, id, action, patch }) => {
    const row = snapshot.documents.get(CATALOG_PATHS[kind][0] + '/' + id);
    if (!prior && action === 'update' && patch.tags) {
      check(row && (row.tags ?? []).every(tag => patch.tags.includes(tag)));
    }
    if (prior || action !== 'create' || !row) return true;
    check(Object.entries(patch).every(([k, v]) => Object.hasOwn(row, k) && catalogValueJson(row[k]) === catalogValueJson(v))
      && (kind !== 'prayers' || row.sourceManual === true));
    return false;
  });
  const plan = prior ? planCatalogRestore(snapshot, nativeValue(prior))
    : planCanonicalCatalog(snapshot, pending, undefined, { allowEmpty: true });
  for (const { path, before, after } of plan.operations) {
    if (path === PUBLIC_PRAYER_TAG_REVISION) continue;
    check(paths.has(path) && (prior || after));
    if (before && after && !prior) {
      // A tag assignment may refresh canonical tag references, never attribution,
      // text, copyright or other fields outside the explicitly reviewed patch.
      const { patch } = edits.find(e => CATALOG_PATHS[e.kind][0] + '/' + e.id === path);
      const allowed = new Set(Object.keys(patch));
      if ('source' in patch) allowed.add('sourceManual');
      if ('tags' in patch) allowed.add('prayerTagRefs');
      const retained = row => Object.fromEntries(Object.entries(row).filter(([key]) => !allowed.has(key)));
      check(catalogValueJson(retained(before)) === catalogValueJson(retained(after)));
    }
  }
  check(!plan.operations.length || plan.operations.some(op => paths.has(op.path)));
  assertPlanContent(plan.operations);
  return plan;
}

export async function captureBatch(db, tx, input, serialize, spend) {
  spend(2 * PRAYER_LIMITS.scan + 8);
  const snapshot = await createCanonicalCatalogWriter(db).releaseSnapshot(tx, input.uid);
  const { version, beforeDigest, afterDigest, planDigest, operations } = publicBatch(snapshot, input);
  return { input, limits: PRAYER_LIMITS, catalog: serialize({ version, beforeDigest, afterDigest, planDigest, operations }) };
}

export function prayerOperations(prayer, edits, compensation) {
  const { input, catalog } = prayer;
  check(same(input.edits, edits) && same(prayer.limits, PRAYER_LIMITS));
  check(compensation ? input.previousSha === compensation.approvedSha && digest(input.prior) === compensation.catalogSha
    : !input.prior && !input.previousSha);
  checkEdits(edits);
  return catalog.operations.length ? [{ kind: 'prayer-batch', edits, catalog }] : [];
}

export function projectBatch(legacy, op) {
  check(legacy.guards.accessRevision === op.catalog.version);
  for (const { path, before, after } of op.catalog.operations) {
    if (path === PUBLIC_PRAYER_TAG_REVISION) {
      check(before.revision === legacy.guards.tagRevision && after.revision === before.revision + 1);
      legacy.guards.tagRevision = after.revision;
      continue;
    }
    const id = path.split('/')[1];
    const row = legacy.documents[path];
    check(before ? row && same(row.data, { ...before, id }) : !row);
    if (after) legacy.documents[path] = { revision: (row?.revision ?? 0) + 1, data: { ...after, id } };
    else delete legacy.documents[path];
  }
  legacy.guards.accessRevision++;
  return op.catalog.afterDigest;
}
