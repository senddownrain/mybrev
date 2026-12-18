import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore, setLogFunction } from 'firebase-admin/firestore';
import { write as reportError } from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { createCanonicalCatalogHandler } from '../scripts/lib/access-sets-v2-writer.mjs';
import { createCatalogAuthorization } from './authorization.mjs';
import { bindCanonicalCatalogCallable } from './bind.mjs';

const projectId = 'malitounik-dev';
const appId = '1:1014733316034:web:0870443100d3cf2b2ec05b';
const adminRole = (_uid, record) => ['admin', 'superadmin'].includes(record?.role) ? record.role : null;

async function loadHandler() {
  const runtimeProject = JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
  if (runtimeProject !== projectId) throw new Error('Expected the DEV Firebase project');
  const app = getApps().find(item => item.name === 'canonical-catalog-dev')
    ?? initializeApp({ projectId }, 'canonical-catalog-dev');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  setLogFunction(null);
  const authorize = createCatalogAuthorization({ db, auth: getAuth(app), HttpsError, appId, adminRole });
  return createCanonicalCatalogHandler({ db, authorize, adminRole });
}

export const canonicalCatalog = bindCanonicalCatalogCallable({
  onCall, HttpsError, loadHandler, reportError,
  options: {
    region: 'europe-west1',
    serviceAccount: 'dev-catalog-writer@malitounik-dev.iam.gserviceaccount.com',
    timeoutSeconds: 60,
    maxInstances: 1,
    cors: ['https://malitounik-dev.web.app', 'https://malitounik-dev.firebaseapp.com', 'https://dev.malitounik.by'],
  },
});
