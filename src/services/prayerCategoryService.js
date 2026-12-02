import { collection, doc, serverTimestamp } from 'firebase/firestore';
import { getPriestEditorDb } from '@/plugins/priestFirebase';
import { DEFAULT_CATEGORIES } from '@/constants/categories';
import { normalizeCategoryIconKey } from '@/constants/prayerCategoryIcons';
import { comparePrayerCategories, validateCategoryChange, removeCategoryFromContent } from '@/utils/prayerCategoryMembership.mjs';
import { normalizePrayerCategoryComment } from '@/utils/prayerCategoryComment.mjs';
import { getPrayerContent } from './prayerContentService';
import { commitCanonicalCatalog, mutatePrayerContent, getCatalogEditorMode, readAdminPrayerContent, usesCanonicalCatalogWriter } from './prayerStorageService';

export const PRAYER_CATEGORIES_COLLECTION = 'prayerCategories';
function cleanTags(tags) { return [...new Set((tags || []).map((tag) => String(tag).trim()).filter(Boolean))]; }
function categoryPayload(category) {
  // iconKey is only written when it is on the allowlist; otherwise an existing stored value is left alone by the merge in update.
  const iconKey = normalizeCategoryIconKey(category.iconKey);
  return { ...(iconKey ? { iconKey } : {}), name: String(category.name || '').trim(), priestOnly: category.priestOnly === true,
    parentId: category.parentId || null, tags: cleanTags(category.tags), prayerIds: category.prayerIds || [],
    order: category.order == null ? Date.now() : Number(category.order) };
}
function applyCommentPatch(category, patch) {
  if (!Object.hasOwn(patch, 'comment')) return;
  const comment = normalizePrayerCategoryComment(patch.comment);
  if (comment) category.comment = comment;
  else delete category.comment;
}
function canonicalCategoryPatch(category, create = false, legacy = false) {
  const { priestOnly, ...normalized } = categoryPayload(category);
  const patch = create ? normalized : Object.fromEntries(Object.entries(normalized)
    .filter(([key]) => Object.hasOwn(category, key)));
  if (category.accessSets !== undefined || (create && priestOnly) || (legacy && Object.hasOwn(category, 'priestOnly'))) {
    patch.accessSets = category.accessSets ?? (priestOnly ? ['priest'] : []);
  }
  if (Object.hasOwn(category, 'comment')) patch.comment = normalizePrayerCategoryComment(category.comment);
  return patch;
}

const sorted = (categories) => categories.map((item) => ({ ...item, tags: cleanTags(item.tags), prayerIds: item.prayerIds || [] })).sort(comparePrayerCategories);
export async function getSavedPrayerCategories(publicData) { return sorted((await getPrayerContent(publicData)).categories); }
export async function updatePrayerCategory(id, category) {
  if (await usesCanonicalCatalogWriter()) {
    await commitCanonicalCatalog({ edits: [{ kind: 'categories', id, action: 'update', patch: canonicalCategoryPatch(category, false, await getCatalogEditorMode() === 'legacy') }] });
    return;
  }
  if (category.accessSets !== undefined) throw new Error('Кананічны каталог недаступны. Абнавіце форму.');
  await mutatePrayerContent((content) => {
    const old = content.categories.find((item) => item.id === id);
    if (!old) throw new Error('Катэгорыя не знойдзена.');
    const next = { ...old, ...categoryPayload({ ...old, ...category }), id, updatedAt: serverTimestamp() };
    applyCommentPatch(next, category);
    validateCategoryChange(next, content.categories, content.prayers);
    content.categories = content.categories.map((item) => item.id === id ? next : item);
  });
}
export async function createPrayerCategory(category) {
  const db = await getPriestEditorDb();
  const id = doc(collection(db, PRAYER_CATEGORIES_COLLECTION)).id;
  if (await usesCanonicalCatalogWriter()) {
    await commitCanonicalCatalog({ edits: [{ kind: 'categories', id, action: 'create', patch: canonicalCategoryPatch(category, true) }] });
    return { id };
  }
  if (category.accessSets !== undefined) throw new Error('Кананічны каталог недаступны. Абнавіце форму.');
  await mutatePrayerContent((content) => {
    const next = { ...categoryPayload(category), id, createdAt: serverTimestamp(), updatedAt: serverTimestamp() };
    applyCommentPatch(next, category);
    validateCategoryChange(next, content.categories, content.prayers);
    content.categories.push(next);
  });
  return { id };
}
export async function deletePrayerCategory(id) {
  if (await usesCanonicalCatalogWriter()) {
    await commitCanonicalCatalog({ edits: [{ kind: 'categories', id, action: 'delete' }] });
    return;
  }
  await mutatePrayerContent((content) => removeCategoryFromContent(content, id));
}
function missingDefaultCategories(categories) {
  const ids = new Set(categories.map((category) => category.id));
  const names = new Set(categories.map((category) => category.name.toLocaleLowerCase('be')));
  return DEFAULT_CATEGORIES.filter((category) => !ids.has(category.id) && !names.has(category.name.toLocaleLowerCase('be')));
}
export async function restoreDefaultPrayerCategories() {
  if (await usesCanonicalCatalogWriter()) {
    const { categories, tagRegistry } = await readAdminPrayerContent();
    const missing = missingDefaultCategories(categories);
    if (missing.length) await commitCanonicalCatalog({ edits: missing.map(category => ({
      kind: 'categories', id: category.id, action: 'create', patch: canonicalCategoryPatch({ ...category, tags: category.tags.map((name) =>
        tagRegistry?.tags?.find((tag) => !tag.deleted && tag.reservedNames.includes(name))?.name ?? name) }, true),
    })) });
    return missing.length;
  }
  return mutatePrayerContent((content) => {
    const missing = missingDefaultCategories(content.categories);
    content.categories.push(...missing.map((category) => ({ ...categoryPayload(category), id: category.id, createdAt: serverTimestamp(), updatedAt: serverTimestamp() })));
    return missing.length;
  });
}
