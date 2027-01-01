import { readonly, ref, watch } from 'vue';
import { collection, doc, getDoc, getDocs } from 'firebase/firestore/lite';
import { getPriestActivationDb } from '@/plugins/priestFirebase';
import { bindPrayerCatalog, inForeground, s2Session } from './s2AccessFirebase';
import { createAccessSetsCatalogSession } from './accessSetsCatalogSession.mjs';
import { advancePrayerCatalogRevision, prayerCatalogRevision, publicPrayerRevision } from './prayerCatalogRevision.js';
import { isFirestoreQuotaBlocked, withFirestoreQuota } from '@/utils/firestoreErrors.mjs';

export { prayerCatalogRevision };
const demand = ref(0);
export const prayerCatalogDemand = readonly(demand);
export function retainPrayerCatalog() {
  if (!demand.value) prayerCatalogAccess.retryClosed();
  demand.value++;
  return () => { demand.value--; };
}
// A release changes the public half of the join. Keep the last complete
// result in the stores while assembling its replacement.
export function watchPrayerCatalog(prune, load) {
  let loaded;
  return watch([() => demand.value > 0, prayerCatalogRevision, publicPrayerRevision],
    ([requested, revision, release], [, previous, priorRelease]) => {
      const changed = revision !== previous;
      const released = release !== priorRelease;
      if (changed) prune();
      const includeProtected = requested || prayerCatalogAccess.hasListing;
      if (includeProtected) {
        if (!released && loaded === revision) return;
        loaded = revision;
      } else if (!changed && !released) return;
      void load(includeProtected, previous === undefined);
    }, { immediate: true, flush: 'sync' });
}

const offline = ref(globalThis.navigator?.onLine === false);
export const prayerCatalogOffline = readonly(offline);
export const canReadPrayerCatalog = () => globalThis.navigator?.onLine !== false
  && inForeground() && !isFirestoreQuotaBlocked();

const sessionProvider = {
  refresh: s2Session.refresh,
  needsRefresh: s2Session.needsRefresh,
  async confirm() {
    const confirmed = await s2Session.confirmCatalog();
    if (confirmed?.mode !== 'legacy') return confirmed;
    return {
      ...confirmed,
      async readLegacyPrayer(id) {
        const snapshot = await getDoc(doc(getPriestActivationDb(), 'priestProtectedPrayers', id));
        return snapshot.exists() ? { ...snapshot.data(), id } : null;
      },
      async readLegacy(assertCurrent) {
        const db = getPriestActivationDb();
        const read = async (name) => (await withFirestoreQuota(() => getDocs(collection(db, name)))).docs
          .map((doc) => ({ ...doc.data(), id: doc.id }));
        const prayers = await read('priestProtectedPrayers');
        assertCurrent();
        const categories = await read('priestProtectedCategories');
        return { prayers, categories };
      },
    };
  },
  subscribe(invalidate) { return watch(() => s2Session.access.revision, () => invalidate({
    mode: s2Session.access.mode, uid: s2Session.uid, allowedSets: s2Session.access.allowedSets,
    legacyActive: s2Session.access.legacyActive,
  }), { flush: 'sync' }); },
};
let provider = sessionProvider;
export const prayerCatalogAccess = createAccessSetsCatalogSession({
  confirm: () => provider.confirm(), canRead: canReadPrayerCatalog,
  perform: withFirestoreQuota, onInvalidated: () => advancePrayerCatalogRevision(prayerCatalogAccess.retains),
});
const invalidateForEntitlements = rights => prayerCatalogAccess.reconcile(rights);
let unsubscribe = provider.subscribe(invalidateForEntitlements);

// S2 supplies server confirmation and synchronous invalidation on Auth/grant,
// role revision, pending revoke and mode changes. No device Auth logic lives here.
export function installPrayerCatalogEntitlements(nextProvider) {
  if (typeof nextProvider?.confirm !== 'function' || typeof nextProvider?.subscribe !== 'function') {
    throw new TypeError('Invalid prayer catalog entitlements provider');
  }
  unsubscribe?.();
  provider = nextProvider;
  unsubscribe = provider.subscribe(invalidateForEntitlements);
  invalidateForEntitlements();
  return () => { if (provider === nextProvider) installPrayerCatalogEntitlements(sessionProvider); };
}

if (typeof window !== 'undefined') {
  window.addEventListener('offline', () => { offline.value = true; });
  window.addEventListener('online', () => { offline.value = false; });
  bindPrayerCatalog({
    needsRefresh: () => provider.needsRefresh?.(),
    refresh: () => provider.refresh?.(),
    ready: prayerCatalogAccess.retryClosed,
  });
}
