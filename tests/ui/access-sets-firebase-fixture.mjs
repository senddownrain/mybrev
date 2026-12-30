// Only Firebase I/O is substituted. S2, its browser listeners, the Lite
// gateway and the catalog subscription run together in the second fixture.
const uid = 'fixture-user';
const listeners = new Map();
const auth = {
  currentUser: { uid },
  authStateReady: async () => {},
  onAuthStateChanged(callback) { auth.changed = callback; },
};
let allowedSets = ['marian', 'priest'];
let revision = 1;
let mode = 'canonical';
let active = true;
let legacy = false;
let checks = 0;
let unblock;
let wait;
const projection = () => ({ allowedSets, revision });
const snapshot = (data, id, fromCache = false) => ({
  id, data: () => data, exists: () => !!data, metadata: { fromCache, hasPendingWrites: false },
});
export const priestFirebase = { db: {} };
export const getPriestAuth = () => auth;
export const getPriestActivationDb = () => ({});
export const getPriestEditorWriteDb = getPriestActivationDb;
export const getPriestEditorDb = getPriestActivationDb;
export const doc = (_, ...path) => path;
export const collection = doc;
export const setLogLevel = () => {};
export const documentId = () => 'id';
export const orderBy = () => {};
export const limit = size => size;
export const startAfter = id => id;
export const query = (path, _, pageSize, after) => ({ path, pageSize, after });
export const serverTimestamp = () => 0;
export const writeBatch = () => { throw Error('Unexpected activation'); };
export const updateDoc = async ([name]) => {
  if (name === 'accessDeviceGrantsV2') active = false;
  else if (name === 'priestDeviceGrants') legacy = false;
};
export const signOut = async () => fixture.user(null);
export const signInAnonymously = writeBatch;
export function onSnapshot([name], _, callback) {
  listeners.set(name, callback);
  return () => listeners.delete(name);
}
export const getDocs = async ({ path: [, set, kind], pageSize, after }) => {
  const { ids } = await window.catalogHarness.gateway.listIds(kind, set, { pageSize, after });
  return { docs: ids.map(id => ({ id })) };
};
export async function getDoc([name, id]) {
  const data = async () => {
    switch (name) {
      case 'priestContentControl': checks++; await wait; return { mode };
      case 'priestDeviceGrants': return legacy ? { uid, status: 'active' } : null;
      case 'accessDeviceGrantsV2': return active ? { uid, status: 'active', codeId: 'fixture' } : null;
      case 'accessCodesV2': return { profileId: 'fixture' };
      case 'accessProfilesV2': return projection();
      case 'protectedPrayers': return window.catalogHarness.gateway.readContent('prayers', id);
      case 'protectedCategories': return window.catalogHarness.gateway.readContent('categories', id);
      default: throw Error('Unexpected Firebase path');
    }
  };
  return snapshot(await data(), id);
}
export const getDocFromServer = getDoc;
export const fixture = {
  checks: () => checks,
  delay() { wait = new Promise(resolve => { unblock = resolve; }); },
  finish() { unblock(); wait = undefined; },
  user(next) { auth.currentUser = next ? { uid: next } : null; auth.changed(); },
  cache() { listeners.get('accessProfilesV2')?.(snapshot(null, '', true)); },
  sets(next) {
    allowedSets = next;
    revision++;
    listeners.get('accessProfilesV2')?.(snapshot(projection()));
  },
  suspend() {
    mode = 'suspended';
    listeners.get('priestContentControl')?.(snapshot({ mode }));
  },
};
