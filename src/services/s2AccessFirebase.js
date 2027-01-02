import { doc, getDocFromServer, onSnapshot } from 'firebase/firestore';
import { updateDoc, doc as liteDoc, serverTimestamp } from 'firebase/firestore/lite';
import { getPriestActivationDb, getPriestAuth, priestFirebase } from '@/plugins/priestFirebase';
import {
  assertFirestoreQuotaAvailable, isFirestoreQuotaBlocked, noteFirestoreError,
} from '@/utils/firestoreErrors.mjs';
import { ACCESS_V2, accessV2Error, createAccessSetsV2Gateway, exclusiveRoot } from './accessSetsV2Gateway.mjs';
import { createS2AccessSession, S2_LEGACY_PENDING_DISABLE, S2_PENDING_DISABLE } from './s2AccessSession.mjs';

const legacyGrants = 'priestDeviceGrants';
const ref = (name, id, ...path) => doc(priestFirebase.db, name, id, ...path);
const legacyRef = uid => liteDoc(getPriestActivationDb(), legacyGrants, uid);
let gateway;

export function publicDevice(snapshot) {
  const data = snapshot.data();
  // The legacy administrative registry may still contain old proof-bearing rows.
  const keys = ['uid', 'status', 'deviceName', 'client', 'platform', 'label', 'activatedAt', 'lastActiveAt', 'revokedAt'];
  return { ...Object.fromEntries(keys.map(key => [key, data[key] ?? null])), id: snapshot.id };
}

function isLegacyActive(data, uid) {
  return data?.uid === uid && data.status === 'active' && !Object.hasOwn(data, 'activationProof');
}

async function readLegacy(uid) {
  const snapshot = await getDocFromServer(ref(legacyGrants, uid));
  const data = snapshot.data();
  return {
    exists: snapshot.exists(), data,
    confirmed: !snapshot.metadata.fromCache && !snapshot.metadata.hasPendingWrites,
    device: data ? publicDevice(snapshot) : null,
  };
}

async function revokeLegacy(uid) {
  const previous = await readLegacy(uid);
  if (!previous.confirmed) throw accessV2Error('revocation-unconfirmed');
  if (previous.data?.status !== 'active') return;
  let writeError;
  try {
    await updateDoc(legacyRef(uid), { status: 'revoked', revokedAt: serverTimestamp() });
  } catch (error) {
    writeError = error;
  }
  const current = await readLegacy(uid).catch(error => { throw writeError || error; });
  if (!current.confirmed || current.data?.status !== 'revoked') {
    throw writeError || accessV2Error('revocation-unconfirmed');
  }
}

const touching = new Set();
function touchLegacy({ data, confirmed }, uid) {
  if (!confirmed || !isLegacyActive(data, uid) || touching.has(uid)
    || Date.now() - (data.lastActiveAt?.toMillis?.() || 0) < 3600000) return;
  touching.add(uid);
  updateDoc(legacyRef(uid), { lastActiveAt: serverTimestamp() })
    .catch(noteFirestoreError)
    .finally(() => touching.delete(uid));
}

async function callExclusive(data) {
  const { getFunctions, httpsCallable } = await import('firebase/functions');
  const call = httpsCallable(getFunctions(priestFirebase.app, 'europe-west1'), 'accessCodesV2Admin');
  try {
    return (await call({ ...data, scope: 'superadmin_only' })).data;
  } catch (error) {
    throw accessV2Error(error.code?.replace(/^functions\//, '') || 'unavailable');
  }
}

function observe({ uid, s1, profileId, exclusive }, observer) {
  const root = exclusive ? exclusiveRoot : '';
  const observeDoc = (kind, reference, project) => {
    return onSnapshot(reference, { includeMetadataChanges: true }, snapshot => {
      if (snapshot.metadata.hasPendingWrites || snapshot.metadata.fromCache) return;
      observer.change(kind, project(snapshot.data()), false);
    }, error => observer.error(kind, error));
  };

  const stops = [observeDoc('legacy', ref(legacyGrants, uid), data => isLegacyActive(data, uid))];
  if (s1) {
    stops.push(observeDoc('mode', ref('priestContentControl', 'accessSetsV2'), data => {
      if (!data || data.mode === 'legacy') return 'legacy';
      return data.mode === 'canonical' ? 'canonical' : 'suspended';
    }));
    stops.push(observeDoc('grant', ref(root + ACCESS_V2.grants, uid), data =>
      data?.uid === uid && data.status === 'active' ? data.codeId : null));
  }
  if (profileId) {
    stops.push(observeDoc('profile', ref(root + ACCESS_V2.profiles, profileId, 'client', 'entitlements'), data =>
      data && Array.isArray(data.allowedSets) ? JSON.stringify([data.revision, [...data.allowedSets].sort()]) : null));
  }
  return () => stops.forEach(stop => stop());
}

function deviceInfo() {
  const ua = navigator.userAgent;
  const browser = /Edg\//.test(ua) ? 'Edge' : /Firefox\//.test(ua) ? 'Firefox'
    : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Браўзер';
  const platform = navigator.userAgentData?.platform || navigator.platform || '';
  return { deviceName: `${browser} · ${platform || 'Web'}`.slice(0, 120), client: 'Web', platform: platform.slice(0, 120) };
}

export const s2Session = createS2AccessSession({
  getAuth: getPriestAuth,
  signIn: async auth => (await import('firebase/auth')).signInAnonymously(auth),
  signOut: async auth => (await import('firebase/auth')).signOut(auth),
  watchAuth: (auth, onChange) => auth.onAuthStateChanged(onChange),
  online: () => navigator.onLine !== false,
  storage: () => window.localStorage,
  lock: typeof window !== 'undefined' && navigator.locks
    ? action => navigator.locks.request('mybrev-device-access', action) : undefined,
  deviceInfo, observe,
  legacy: {
    read: readLegacy,
    isActive: ({ confirmed, data }, uid) => confirmed && isLegacyActive(data, uid),
    revoke: revokeLegacy, touch: touchLegacy,
  },
  v2: () => (gateway ??= createAccessSetsV2Gateway(getPriestActivationDb(),
    priestFirebase.app.options.projectId === 'malitounik-dev' ? callExclusive : undefined)),
});

// S2 also runs on pages that have not imported the prayer catalog yet.
let catalog;
let pageActive = true;
let disconnected = false;
let resuming;
let foregroundRequest;
let wake;
export const inForeground = () => pageActive && !globalThis.document?.hidden;
// Delay data loads started by reactive consumers of a background
// entitlement change. The entitlement handlers themselves keep running.
export function waitForForeground() {
  if (inForeground()) return;
  foregroundRequest ??= new Promise(resolve => { wake = resolve; });
  return foregroundRequest;
}

export function bindPrayerCatalog(handlers) {
  catalog = handlers;
  startS2Access();
}

function resume() {
  if (!inForeground()) return;
  wake?.();
  foregroundRequest = wake = undefined;
  if (s2Session.syncPending()) disconnected = true;
  if (navigator.onLine === false || isFirestoreQuotaBlocked() || resuming) return;
  const needsCheck = disconnected || (catalog ? catalog.needsRefresh() : s2Session.needsRefresh());
  resuming = Promise.resolve().then(async () => {
    if (!inForeground() || navigator.onLine === false) {
      disconnected ||= needsCheck;
      return;
    }
    if (needsCheck) {
      disconnected = false;
      await (catalog ? catalog.refresh() : s2Session.refresh());
    }
    if (inForeground() && navigator.onLine !== false) catalog?.ready();
  }).catch(() => {}).finally(() => {
    resuming = undefined;
    if (disconnected && inForeground() && navigator.onLine !== false) resume();
  });
}

let started = false;
export function startS2Access() {
  if (started || typeof window === 'undefined') return;
  started = true;
  disconnected = navigator.onLine === false;
  window.addEventListener('offline', () => { disconnected = true; });
  window.addEventListener('online', resume);
  window.addEventListener('focus', resume);
  window.addEventListener('pagehide', () => { pageActive = false; });
  window.addEventListener('pageshow', event => {
    pageActive = true;
    disconnected ||= event.persisted;
    resume();
  });
  document.addEventListener('visibilitychange', resume);
  window.addEventListener('storage', event => {
    if (event.key === null || event.key === S2_PENDING_DISABLE || event.key === S2_LEGACY_PENDING_DISABLE) {
      s2Session.storageChanged().catch(() => {});
    }
  });
  // A disabled profile denies even the projection listen. Recheck only that
  // case in a foreground tab so a profile can recover without a second code.
  window.setInterval(() => {
    if (inForeground() && navigator.onLine !== false && !isFirestoreQuotaBlocked()
      && s2Session.access.profileUnavailable) s2Session.check().catch(() => {});
  }, 60000);
}

export async function loadS2Help() {
  try {
    assertFirestoreQuotaAvailable();
    return (await getDocFromServer(ref('priestAccessPublic', 'help'))).data()?.helpText || '';
  } catch (error) {
    noteFirestoreError(error);
    return '';
  }
}
