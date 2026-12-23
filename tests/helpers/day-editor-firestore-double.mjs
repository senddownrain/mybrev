// Browser-only Firestore test double. All persistence goes to the local Vite
// middleware; this module cannot contact Firebase or use production credentials.
let autoId = 0;
const refOf = (parts) => {
  const path = parts.filter((part) => typeof part === 'string').join('/');
  return { path, id: path.split('/').at(-1) };
};
export const collection = (_db, ...parts) => ({ ...refOf(parts), kind: 'collection' });
export function doc(parent, ...parts) {
  if (parent?.kind === 'collection') return refOf([parent.path, parts[0] || `auto-${Date.now()}-${autoId += 1}`]);
  return refOf([parent?.path, ...parts]);
}
export const where = (field, op, value) => ({ field, op, value });
export const orderBy = (field, direction = 'asc') => ({ order: field, direction });
export const limit = (count) => ({ limit: count });
export const query = (ref, ...filters) => ({ ...ref, filters: [...(ref.filters || []), ...filters] });
const snapshot = (path, data) => ({ id: path.split('/').at(-1), ref: refOf([path]), exists: () => data !== null,
  data: () => data, metadata: { fromCache: false, hasPendingWrites: false } });
async function request(body) {
  const res = await fetch('/__editor_test_db', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const result = await res.json();
  if (!res.ok) throw Object.assign(new Error(result.error), { code: result.code });
  return result;
}
export const getDoc = async (ref) => snapshot(ref.path, await request({ op: 'get', path: ref.path }));
export const getDocFromServer = getDoc;
export const getDocFromCache = getDoc;
export async function getDocs(ref) {
  const filters = ref.filters || [];
  let rows = await request({ op: 'query', path: ref.path, filters: filters.filter(({ op }) => op) });
  const order = filters.find((item) => item.order);
  if (order) rows.sort(([, a], [, b]) => (a[order.order] > b[order.order] ? 1 : -1) * (order.direction === 'desc' ? -1 : 1));
  const count = filters.find((item) => item.limit)?.limit;
  if (count) rows = rows.slice(0, count);
  const docs = rows.map(([path, data]) => snapshot(path, data));
  return { docs, size: docs.length, empty: !docs.length, metadata: { fromCache: false, hasPendingWrites: false } };
}
export const getDocsFromServer = getDocs;
export const getDocsFromCache = getDocs;
export const deleteField = () => ({ __delete: true });
export const serverTimestamp = () => Date.now();
const writer = (writes) => ({
  set: (ref, payload, options) => writes.push({ op: options?.merge ? 'update' : 'set', path: ref.path, payload }),
  update: (ref, payload) => writes.push({ op: 'update', path: ref.path, payload }),
  delete: (ref) => writes.push({ op: 'delete', path: ref.path }),
});
export function writeBatch() {
  const writes = [];
  return { ...writer(writes), commit: () => request({ op: 'commit', writes }) };
}
/** Reads first, then one atomic commit. The double has one client, so it never retries. */
export async function runTransaction(_db, work) {
  const writes = [];
  const result = await work({ ...writer(writes), get: getDoc });
  if (writes.length) await request({ op: 'commit', writes });
  return result;
}
/** One confirmed snapshot; this double has no live updates. Accepts the SDK's optional options argument and observer form. */
export function onSnapshot(ref, ...args) {
  const [first, second] = typeof args[0] === 'function' || args[0]?.next ? args : args.slice(1);
  const next = first?.next?.bind(first) || first;
  const fail = first?.error?.bind(first) || second;
  let active = true;
  (ref.kind === 'collection' ? getDocs(ref) : getDoc(ref)).then((value) => active && next(value), (error) => active && fail?.(error));
  return () => { active = false; };
}
