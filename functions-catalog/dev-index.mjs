import { getApps, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { FieldValue, getFirestore, setLogFunction } from 'firebase-admin/firestore';
import { defineSecret } from 'firebase-functions/params';
import { createExclusiveAccess } from './exclusive-access.mjs';
import { createAccessCodes } from './access-codes.mjs';
import { write as reportError } from 'firebase-functions/logger';
import { HttpsError, onCall } from 'firebase-functions/v2/https';
import { createCanonicalCatalogHandler } from '../scripts/lib/access-sets-v2-writer.mjs';
import { createCatalogAuthorization } from './authorization.mjs';
import { bindCanonicalCatalogCallable } from './bind.mjs';
import { createEditorialContent, validEditorialRequest } from './editorial-content.mjs';

const projectId = 'malitounik-dev';
const appId = '1:1014733316034:web:0870443100d3cf2b2ec05b';
const adminRole = (_uid, record) => ['admin', 'superadmin'].includes(record?.role) ? record.role : null;

let services;
function connect() {
  if (services) return services;
  const runtimeProject = JSON.parse(process.env.FIREBASE_CONFIG || '{}').projectId;
  if (runtimeProject !== projectId) throw new Error('Expected the DEV Firebase project');
  const app = getApps().find(item => item.name === 'canonical-catalog-dev')
    ?? initializeApp({ projectId }, 'canonical-catalog-dev');
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  setLogFunction(null);
  services = { db, auth: getAuth(app) };
  return services;
}

const options = {
  region: 'europe-west1',
  serviceAccount: 'dev-catalog-writer@malitounik-dev.iam.gserviceaccount.com',
  timeoutSeconds: 60,
  maxInstances: 1,
  cors: ['https://malitounik-dev.web.app', 'https://malitounik-dev.firebaseapp.com', 'https://dev.malitounik.by'],
};

const accessKey = defineSecret('ACCESS_CODES_V2_KEY');
let accessHandler, exclusiveHandler;
export const accessCodesV2Admin = onCall({
  ...options, enforceAppCheck: true, secrets: [accessKey], concurrency: 1,
  serviceAccount: 'dev-access-codes@malitounik-dev.iam.gserviceaccount.com',
}, request => {
  if (request.data?.scope === 'superadmin_only') {
    exclusiveHandler ??= createExclusiveAccess({
      readerAppIds: [appId, '1:1014733316034:android:e3d82eafa4759b2a2ec05b', '1:1014733316034:ios:b7888019eeb8de6f2ec05b'],
      ...connect(), HttpsError, appId, adminRole, timestamp: FieldValue.serverTimestamp, secret: () => accessKey.value(),
    });
    return exclusiveHandler(request);
  }
  accessHandler ??= createAccessCodes({
    ...connect(), HttpsError, appId, adminRole, timestamp: FieldValue.serverTimestamp, secret: () => accessKey.value(),
  });
  return accessHandler(request);
});

export const canonicalCatalog = bindCanonicalCatalogCallable({
  onCall, HttpsError, reportError, options,
  async loadHandler() {
    const { db, auth } = connect();
    return createCanonicalCatalogHandler({ db, adminRole,
      authorize: createCatalogAuthorization({ db, auth, HttpsError, appId, adminRole }) });
  },
});

/** Starts the Cloud Run job dev-publisher. This account may start only that job and passes nothing to it. */
async function startPublisher() {
  const signal = globalThis.AbortSignal.timeout(15_000);
  const token = await fetch('http://metadata.google.internal/computeMetadata/v1/instance/service-accounts/default/token',
    { headers: { 'Metadata-Flavor': 'Google' }, signal });
  const { access_token: bearer } = await token.json();
  const response = await fetch(`https://run.googleapis.com/v2/projects/${projectId}/locations/${options.region}/jobs/dev-publisher:run`,
    { method: 'POST', headers: { Authorization: 'Bearer ' + bearer }, redirect: 'error', signal });
  if (!response.ok) {
    reportError({ severity: 'ERROR', message: 'dev-publisher was not started', status: response.status });
    throw new Error('dev-publisher was not started');
  }
}

// Queues a prepared publication and starts the Publisher: scripts/dev/editorial-worker.mjs.
export const editorialContent = bindCanonicalCatalogCallable({
  onCall, HttpsError, reportError, options,
  async loadHandler() {
    const { db, auth } = connect();
    return createEditorialContent({ db, adminRole, startPublisher,
      authorize: createCatalogAuthorization({ db, auth, HttpsError, appId, adminRole, validRequest: validEditorialRequest }) });
  },
});
