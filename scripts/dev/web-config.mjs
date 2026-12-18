import assert from 'node:assert/strict';

export const devProject = 'malitounik-dev';
export const devOrigin = 'https://malitounik-dev.web.app';
export const devAppId = '1:1014733316034:web:0870443100d3cf2b2ec05b';

export async function readDevFirebaseConfig(origin = devOrigin) {
  const response = await fetch(origin + '/__/firebase/init.json', {
    cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(15_000),
  });
  assert.equal(response.status, 200, 'DEV Firebase init.json');
  const config = await response.json();
  assert(config.projectId === devProject && config.appId === devAppId
    && config.authDomain === 'malitounik-dev.firebaseapp.com'
    && config.messagingSenderId === '1014733316034'
    && ['malitounik-dev.appspot.com', 'malitounik-dev.firebasestorage.app'].includes(config.storageBucket)
    && typeof config.apiKey === 'string' && config.apiKey.length > 0, 'Unexpected DEV Firebase config');
  return config;
}

export function devViteEnv(config, env) {
  const region = env.VITE_CANONICAL_CATALOG_REGION || 'europe-west1';
  assert(/^[a-z]+-[a-z]+\d+$/.test(region), 'Invalid DEV canonicalCatalog region');
  return {
    VITE_FIREBASE_API_KEY: config.apiKey,
    VITE_FIREBASE_AUTH_DOMAIN: config.authDomain,
    VITE_FIREBASE_PROJECT_ID: config.projectId,
    VITE_FIREBASE_STORAGE_BUCKET: config.storageBucket,
    VITE_FIREBASE_MESSAGING_SENDER_ID: config.messagingSenderId,
    VITE_FIREBASE_APP_ID: config.appId,
    VITE_FIREBASE_APP_CHECK_SITE_KEY: env.VITE_DEV_APP_CHECK_SITE_KEY || '',
    VITE_FIREBASE_MEASUREMENT_ID: '',
    VITE_FIREBASE_DATABASE_URL: '',
    VITE_FIREBASE_ANALYTICS: 'false',
    VITE_ANALYTICS_LOCAL: 'false',
    VITE_ANALYTICS_STAGING: 'false',
    VITE_ANALYTICS_STAGING_URL: '',
    VITE_ANALYTICS_REPORTS_URL: '',
    VITE_FEEDBACK_API_URL: '',
    VITE_SENTRY_DSN: '',
    VITE_CONTENT_RELEASE_MODE: 'v1',
    VITE_CONTENT_RELEASE_OPT_IN: '0',
    VITE_CANONICAL_CATALOG_REGION: region,
  };
}
