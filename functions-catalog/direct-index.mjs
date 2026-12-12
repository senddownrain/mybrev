import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore } from 'firebase-admin/firestore';
import { write as reportError } from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { CatalogError } from '../src/utils/accessSetsV2Policy.mjs';
import { createCatalogAuthorization } from './authorization.mjs';
import { bindCanonicalCatalogCallable } from './bind.mjs';
import { createOfficeBatchSave } from './office-batch-save.mjs';
import { createNovenaDraftSave, createNovenaUnpublish } from './novena-draft.mjs';
import { createNovenaPublication } from './novena-publication.mjs';
import { createOfficeTextPatch } from './office-text-patch.mjs';
import { createParsedReadingSave } from './parsed-reading-save.mjs';
import { createReadingSetTextPatch } from './reading-set-text-patch.mjs';
import { createReadingSetsSave } from './reading-sets-save.mjs';
import { createYearOverrideWrite } from './year-override-write.mjs';

const local = /^(?:127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u;

function bindCandidate(createHandler) {
  return bindCanonicalCatalogCallable({
    onCall, HttpsError, reportError, options: { region: 'europe-west1', timeoutSeconds: 60 },
    async loadHandler() {
      const projectId = process.env.GCLOUD_PROJECT;
      if (!/^demo-[a-z0-9-]+$/u.test(projectId) || !local.test(process.env.FIRESTORE_EMULATOR_HOST)
        || !local.test(process.env.FIREBASE_AUTH_EMULATOR_HOST)) {
        throw new HttpsError('failed-precondition', 'direct-writer-emulator-required');
      }
      const name = 'direct-writer-candidate';
      const app = getApps().find((item) => item.name === name) ?? initializeApp({ projectId }, name);
      const db = getFirestore(app);
      const handler = createHandler({ db, authorize: createCatalogAuthorization({ db, auth: getAuth(app), HttpsError }),
        serverTimestamp: FieldValue.serverTimestamp, deleteField: FieldValue.delete });
      return async (request, diagnostic) => {
        try {
          return await handler(request, diagnostic);
        } catch (error) {
          if (error instanceof CatalogError && error.code === 'content-policy-rejected') {
            error.diagnostics = error.diagnostics.map(({ code, path }) => ({ code, path }));
          }
          throw error;
        }
      };
    },
  });
}

export const publishNovena = bindCandidate(createNovenaPublication);
export const saveNovenaDraft = bindCandidate(createNovenaDraftSave);
export const unpublishNovena = bindCandidate(createNovenaUnpublish);
export const patchOfficeText = bindCandidate(createOfficeTextPatch);
export const patchReadingSetText = bindCandidate(createReadingSetTextPatch);
export const writeYearOverride = bindCandidate(createYearOverrideWrite);
export const saveParsedReading = bindCandidate(createParsedReadingSave);
export const saveOfficeBatch = bindCandidate(createOfficeBatchSave);
export const saveReadingSets = bindCandidate(createReadingSetsSave);
