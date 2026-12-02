import { getFunctions, httpsCallable } from 'firebase/functions';
import { firebaseApp } from '@/plugins/firebase';
import { withAdminCatalogDeadline } from '@/utils/adminCatalogDeadline.mjs';
import { createCanonicalPrayerSaveApi } from './prayerStorageService';

export function connectCanonicalPrayerSaveApi(region = 'europe-west1', { tagOperation = false } = {}) {
  // The primary admin app supplies both Firebase Auth and App Check. The
  // named reader app uses a separate identity and never invokes this API.
  const functions = getFunctions(firebaseApp, region);
  const write = httpsCallable(functions, 'canonicalCatalog', { timeout: 70_000 });
  const read = tagOperation ? httpsCallable(functions, 'canonicalCatalog', { timeout: 30_000 }) : write;
  return createCanonicalPrayerSaveApi(async (request) => {
    const saving = request.action === 'save';
    const invoke = async () => (await (saving ? write : read)(request)).data;
    // The SDK starts its timer after acquiring Auth and App Check tokens.
    return tagOperation ? withAdminCatalogDeadline(invoke, saving ? 85_000 : 45_000) : invoke();
  });
}
