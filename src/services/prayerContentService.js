import { publicContentCache, publicContentKey } from '@/utils/publicContentCache';
import { permittedPrayerContent } from '@/utils/priestPolicy.mjs';
import { collection, doc, getDocFromServer, getDocsFromServer } from 'firebase/firestore';
import { PUBLIC_PRAYERS_ASSET, publicPrayerRows, validatePublicPrayerCatalog } from '@/utils/publicPrayerCatalog.mjs';
import { assembleCanonicalCatalog, validCatalogId } from '@/utils/accessSetsV2Policy.mjs';
import { applyPublicPrayerTagProjection, PUBLIC_PRAYER_TAG_REVISION } from '@/utils/prayerTags.mjs';
import { db } from '@/plugins/firebase';
import { withFirestoreQuota } from '@/utils/firestoreErrors.mjs';
import { canReadPrayerCatalog, prayerCatalogAccess, prayerCatalogRevision } from './prayerCatalogAccess';
import { waitForForeground } from './s2AccessFirebase';
import { publicPrayerRevision } from './prayerCatalogRevision';
import { isContentReleaseV1 } from '@/utils/contentRelease/activeMode.js';

let editorGeneration;
let editorReads = new Map();
let editorEpoch = 0;

function readEditorPrayer(id, editorUid, generation, epoch) {
  if (editorGeneration?.uid !== editorUid || editorGeneration?.generation !== generation) {
    editorGeneration = { uid: editorUid, generation };
    editorReads = new Map();
  }
  if (!editorReads.has(id)) editorReads.set(id, import('./prayerStorageService').then(({ readStoredPrayerForEditor }) => {
    if (epoch !== editorEpoch || generation !== prayerCatalogAccess.generation || !canReadPrayerCatalog()) return null;
    return readStoredPrayerForEditor(id);
  }));
  return editorReads.get(id);
}

export function clearEditorPrayerReads() {
  editorEpoch++;
  editorGeneration = undefined;
  editorReads.clear();
}

export const PRAYER_PUBLIC_CACHE_KEY = publicContentKey('prayer-content', 3);
const documents = (snapshot) => snapshot.docs.map((item) => ({ ...item.data(), id: item.id }));
let publicRequest;

export function getPublicPrayerContent({ checkRevision = false } = {}) {
  const revision = isContentReleaseV1() ? publicPrayerRevision.value : 0;
  if (publicRequest?.revision !== revision) {
    const promise = loadPublic(checkRevision).finally(() => {
      if (publicRequest?.promise === promise) publicRequest = null;
    });
    publicRequest = { revision, promise };
  }
  return publicRequest.promise;
}

async function loadPublic(checkRevision) {
  await waitForForeground();
  // Content Release V1: the verified generation is the only public source for
  // this surface. No Firestore list or tag-marker read, no hidden fallback.
  if (isContentReleaseV1()) {
    const { readContentReleasePrayerCatalog, updateContentRelease } = await import('@/utils/contentRelease/index.js');
    // The immediate store watchers also request a check at revision zero.
    // Read the pinned catalogue first; only real invalidations need a refresh barrier.
    const refresh = checkRevision && navigator.onLine !== false;
    const initial = prayerCatalogRevision.value === 0;
    if (refresh && !initial) await updateContentRelease();
    const catalog = await readContentReleasePrayerCatalog();
    if (refresh && initial) void updateContentRelease();
    return publicPrayerRows(catalog);
  }
  if (navigator.onLine === false) {
    await publicContentCache.prime([PRAYER_PUBLIC_CACHE_KEY]);
    // Upgrade fallback for previously cached public prayers.
    if (!publicContentCache.peek(PRAYER_PUBLIC_CACHE_KEY)) {
      const oldPrayers = publicContentKey('prayers');
      const oldCategories = publicContentKey('prayerCategories');
      const oldCombined = publicContentKey('prayer-content', 2);
      await publicContentCache.prime([oldCombined, oldPrayers, oldCategories]);
      const prayers = publicContentCache.peek(oldCombined)?.prayers || publicContentCache.peek(oldPrayers);
      const categories = publicContentCache.peek(oldCombined)?.categories || publicContentCache.peek(oldCategories);
      if (Array.isArray(prayers) && Array.isArray(categories)) {
        const safe = publicPrayerRows({ prayers, categories });
        return safe;
      }
    }
  }
  const entry = await publicContentCache.read(PRAYER_PUBLIC_CACHE_KEY, async (previous) => ({
    data: await readPublic(previous?.data), complete: true,
  }), { fresh: true, ...(checkRevision && { maxAge: 0 }) });
  return publicPrayerRows(entry.data);
}

const withProtected = (publicRows, protectedRows) => [...new Map(
  [...publicRows, ...protectedRows].map((row) => [row.id, row]),
).values()];

export async function getPrayerContent(publicData) {
  if (!Array.isArray(publicData?.prayers) || !Array.isArray(publicData?.categories)) publicData = await getPublicPrayerContent();
  const privateData = await prayerCatalogAccess.catalog();
  if (!privateData || privateData.generation !== prayerCatalogAccess.generation) return publicData;
  if (privateData.mode === 'canonical') return assembleCanonicalCatalog(publicData, privateData.content);
  const legacy = privateData.content;
  // A row physically present in the legacy mirror remains private even if
  // its payload predates the compatibility flags.
  return permittedPrayerContent(withProtected(publicData.prayers, legacy.prayers.map((row) => ({ ...row, priestOnly: true }))),
    withProtected(publicData.categories, legacy.categories.map((row) => ({ ...row, priestOnly: true }))), true, { keepEmptyProtected: true });
}

export async function getPrayerForDeepLink(id, editorUid) {
  if (!validCatalogId(id)) return null;
  const generation = prayerCatalogAccess.generation;
  const epoch = editorEpoch;
  const publicData = await getPublicPrayerContent();
  const existing = publicData.prayers.find((row) => row.id === id);
  if (existing) return existing;
  if (generation !== prayerCatalogAccess.generation) return null;
  if (!editorUid) return prayerCatalogAccess.readPrayer(id, publicData);
  if (epoch !== editorEpoch || !canReadPrayerCatalog()) return null;
  const row = await readEditorPrayer(id, editorUid, generation, epoch);
  return epoch === editorEpoch && generation === prayerCatalogAccess.generation && canReadPrayerCatalog() ? row : null;
}

async function readRemotePublicRows() {
  const [prayers, categories] = await withFirestoreQuota(() => Promise.all(['prayers', 'prayerCategories']
    .map((name) => getDocsFromServer(collection(db, name)))));
  return publicPrayerRows({ prayers: documents(prayers), categories: documents(categories) });
}

async function readPublic(previous) {
  if (import.meta.env.DEV) return readRemotePublicRows();
  const response = await fetch(PUBLIC_PRAYERS_ASSET, { credentials: 'same-origin' });
  if (!response.ok) throw new Error('Не атрымалася загрузіць публічны каталог малітваў.');
  const hosted = validatePublicPrayerCatalog(await response.json());
  let projection;
  try {
    projection = (await withFirestoreQuota(() =>
      getDocFromServer(doc(db, PUBLIC_PRAYER_TAG_REVISION)))).data();
  } catch (error) {
    if (previous?.tagRevision) throw error;
    return hosted;
  }
  if ((hosted.tagRevision ?? 0) >= (projection?.revision ?? 0)) return hosted;
  return applyPublicPrayerTagProjection(hosted, projection);
}
