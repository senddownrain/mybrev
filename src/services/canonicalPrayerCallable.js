import { getFunctions, httpsCallable } from 'firebase/functions';
import { firebaseApp } from '@/plugins/firebase';
import { getClientAppCheckToken } from '@/plugins/firebaseAppCheck';
import { ADMIN_TAG_SAVE_DEADLINE, withAdminCatalogDeadline } from '@/utils/adminCatalogDeadline.mjs';
import { canonicalCatalogErrorMessage } from '@/utils/canonicalCatalogErrors.mjs';
import { createCanonicalPrayerSaveApi } from './prayerStorageService';

export function connectCanonicalPrayerSaveApi(region = 'europe-west1', { tagOperation = false } = {}) {
  // The primary admin app supplies both Firebase Auth and App Check. The
  // named reader app uses a separate identity and never invokes this API.
  const functions = getFunctions(firebaseApp, region);
  const write = httpsCallable(functions, 'canonicalCatalog', { timeout: 70_000 });
  const read = tagOperation ? httpsCallable(functions, 'canonicalCatalog', { timeout: 30_000 }) : write;
  return createCanonicalPrayerSaveApi(async (request) => {
    const saving = request.action === 'save';
    const invoke = async () => {
      if (import.meta.env.MODE === 'malitounik-dev' && !(await getClientAppCheckToken(firebaseApp))) {
        throw Object.assign(new Error('app-check-required'), { code: 'functions/unauthenticated' });
      }
      return (await (saving ? write : read)(request)).data;
    };
    // The SDK starts its timer after acquiring Auth and App Check tokens.
    try {
      return await (tagOperation ? withAdminCatalogDeadline(invoke, saving ? ADMIN_TAG_SAVE_DEADLINE : 45_000) : invoke());
    } catch (error) {
      throw Object.assign(error, { catalogMessage: canonicalCatalogErrorMessage(error) });
    }
  });
}
