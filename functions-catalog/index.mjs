import { defineSecret, defineString } from 'firebase-functions/params';
import { write as reportError } from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { bindCanonicalCatalogCallable } from './bind.mjs';

const region = defineString('S4_CATALOG_REGION', { default: 'europe-west1' });
const serviceAccount = 'mybrev-catalog-writer@ibreviaryby.iam.gserviceaccount.com';

async function loadHandler() {
  const [{ getApps, initializeApp }, { getAuth }, { getFirestore, setLogFunction },
    { createCanonicalCatalogHandler }, { createCatalogAuthorization }] = await Promise.all([
    import('firebase-admin/app'), import('firebase-admin/auth'), import('firebase-admin/firestore'),
    import('../scripts/lib/access-sets-v2-writer.mjs'), import('./authorization.mjs'),
  ]);
  const app = getApps().find((app) => app.name === 'canonical-catalog') ?? initializeApp(undefined, 'canonical-catalog');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  setLogFunction(null);
  return createCanonicalCatalogHandler({ db, authorize: createCatalogAuthorization({ db, auth: getAuth(app), HttpsError }) });
}

export const canonicalCatalog = bindCanonicalCatalogCallable({
  onCall, HttpsError, loadHandler, reportError,
  options: {
    region, serviceAccount, timeoutSeconds: 60,
    cors: [
      'https://malitounik.by', 'https://www.malitounik.by',
      'https://ibreviaryby.web.app', 'https://ibreviaryby.firebaseapp.com',
    ],
  },
});

const accessKey = defineSecret('ACCESS_CODES_V2_KEY');
const allowedApp = defineString('ACCESS_CODES_WEB_APP_ID');
let accessHandler;
async function loadAccessCodes() {
  const [{ getApps, initializeApp }, { getAuth }, { FieldValue, getFirestore, setLogFunction },
    { createAccessCodes }] = await Promise.all([
    import('firebase-admin/app'), import('firebase-admin/auth'), import('firebase-admin/firestore'),
    import('./access-codes.mjs'),
  ]);
  const projectId = JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
  const appId = allowedApp.value();
  if (projectId !== 'ibreviaryby' || !appId || !/^1:[0-9]+:web:[a-f0-9]+$/u.test(appId)) {
    throw new HttpsError('failed-precondition', 'access-codes-config');
  }
  const app = getApps().find(item => item.name === 'access-codes')
    ?? initializeApp({ projectId }, 'access-codes');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  setLogFunction(null);
  return createAccessCodes({
    db, auth: getAuth(app), HttpsError, appId, timestamp: FieldValue.serverTimestamp,
    secret: () => accessKey.value(),
  });
}

export const accessCodesV2Admin = onCall({
  region: 'europe-west1',
  serviceAccount: 'mybrev-access-codes@ibreviaryby.iam.gserviceaccount.com',
  timeoutSeconds: 60, maxInstances: 1, concurrency: 1,
  enforceAppCheck: true, secrets: [accessKey],
  cors: [
    'https://malitounik.by', 'https://www.malitounik.by',
    'https://ibreviaryby.web.app', 'https://ibreviaryby.firebaseapp.com',
  ],
}, async request => {
  accessHandler ??= loadAccessCodes();
  const handle = await accessHandler;
  return handle(request);
});
