import { isDeepStrictEqual } from 'node:util';
import { advanceReleaseBarrier, checkReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { projectSetToLegacy, SET_CYCLES } from '../src/utils/massReadingSets.js';
import { buildSetsPayload, linkedProjectionUpdates, PROJECTED_FIELDS, sanitizeSetsDraft, validateSetsDraft } from '../src/utils/massReadingSetsEditor.js';
import { assertReadingPolicy } from './reading-set-text-patch.mjs';

// C2.3 candidate for ParsedReadingEditor `saveSets`: the full structured save of
// `massReadings` (add/remove/reorder sets and sections, flatSet, cycles,
// alternatives) together with the flat projection of the document and of every
// linked legacy document (`_massReadingsRef.doc`), in ONE transaction. The editor
// writes the same payloads today with separate setDoc calls. The server rebuilds
// both with the editor's pure builders from the server documents; the client
// sends only the edited `massReadings`. Links themselves (`_massReadingsRef`) are
// not changed here, exactly like the editor. The shared revision barrier is not
// integrated (C1.2b).
const MAX_LINKS = 100;
const REQUEST_FIELDS = new Set(['action', 'policyVersion', 'id', 'expectedUpdateTime', 'massReadings']);
const DRAFT_FIELDS = new Set(['schema', 'flatSet', 'sets']);
const fail = (code, details) => { throw Object.assign(new CatalogError(code), details && { details }); };
const plainObject = (value) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validTime = (value) => plainObject(value) && Object.keys(value).length === 2
  && Number.isSafeInteger(value.seconds) && value.seconds >= 0
  && Number.isSafeInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1e9;
const withoutUpdatedAt = ({ updatedAt: _ignored, ...rest }) => rest;
const projectedOf = (record) => Object.fromEntries(PROJECTED_FIELDS.filter((field) => Object.hasOwn(record, field)).map((field) => [field, record[field]]));

// The stored flat fields must still be the projection of the stored set: a
// projection that drifted (hand edit, partial legacy save) would be silently
// overwritten, so it blocks the whole save instead.
function assertProjectionCurrent(record, set, cycle, path) {
  if (!set) return;
  const expected = projectSetToLegacy(set, cycle);
  // Only fields the stored projection produces; other projected-field leftovers
  // (legacy aliases) are owned by the projection and removed, as in the editor.
  for (const [field, value] of Object.entries(expected)) {
    if (!isDeepStrictEqual(record[field], value)) fail('content-edit-conflict', { path: `${path}.${field}` });
  }
}

function parseRequest(data) {
  if (!plainObject(data) || data.action !== 'save' || data.policyVersion !== POLICY_VERSION
    || Object.keys(data).some((key) => !REQUEST_FIELDS.has(key)) || !validCatalogId(data.id)
    || !validTime(data.expectedUpdateTime) || !plainObject(data.massReadings)) fail('reading-sets-invalid');
  return data;
}

export function createReadingSetsSave({ db, authorize, serverTimestamp }) {
  return async function saveReadingSets(request, diagnostic) {
    await authorize(request, diagnostic);
    const { id, expectedUpdateTime, massReadings: draft } = parseRequest(request.data);
    const errors = validateSetsDraft(draft);
    if (errors.length) fail('reading-sets-rejected', { errors: errors.slice(0, 20) });

    const readings = db.collection('readings');
    const source = readings.doc(id);
    const admin = db.collection('admins').doc(request.auth.uid);
    diagnostic.mark('save', 'commit');
    const planned = await db.runTransaction(async (transaction) => {
      const [role, current] = await transaction.getAll(admin, source);
      if (!resolveAdminRole(request.auth.uid, role.data())) fail('permission-denied');
      const ticket = await checkReleaseBarrier(transaction, db);
      if (!current.exists || current.updateTime.seconds !== expectedUpdateTime.seconds
        || current.updateTime.nanoseconds !== expectedUpdateTime.nanoseconds) fail('content-edit-conflict');
      const original = current.data();
      // A linked legacy projection is edited through its source, never directly.
      if (original._massReadingsRef !== undefined) fail('reading-sets-invalid');
      // Extra massReadings keys are kept from the server document and must not change.
      const stored = plainObject(original.massReadings) ? original.massReadings : null;
      for (const key of Object.keys(draft)) {
        if (!DRAFT_FIELDS.has(key) && !isDeepStrictEqual(draft[key], stored?.[key])) fail('reading-sets-invalid', { path: `massReadings.${key}` });
      }
      if (stored) {
        const storedSets = Array.isArray(stored.sets) ? stored.sets : [];
        const storedFlat = storedSets.find((set) => set?.id === stored.flatSet);
        assertProjectionCurrent(original, storedFlat, storedFlat?.cycle || '', id);
      }

      // Same builder as the editor, from the server document.
      const payload = buildSetsPayload(original, draft);
      assertReadingPolicy(payload, POLICY_VERSION);
      const linked = await transaction.get(readings.where('_massReadingsRef.doc', '==', id).limit(MAX_LINKS + 1));
      if (linked.size > MAX_LINKS) fail('reading-set-too-many-links');
      const linkedDocs = [];
      for (const snapshot of linked.docs) {
        const record = snapshot.data();
        const link = record._massReadingsRef;
        if (link?.projected !== true) continue;
        if (record.massReadings !== undefined || typeof link.set !== 'string'
          || (link.cycle && !SET_CYCLES.includes(link.cycle))) fail('reading-set-invalid-link', { path: snapshot.id });
        // A removed set would leave a projected link without a source: refuse, links change separately.
        if (!sanitizeSetsDraft(draft).sets.some((set) => set.id === link.set)) fail('reading-set-link-orphaned', { path: snapshot.id });
        const storedSet = stored?.sets?.find?.((set) => set?.id === link.set);
        assertProjectionCurrent(record, storedSet, link.cycle || '', snapshot.id);
        linkedDocs.push({ id: snapshot.id, ...record });
      }
      const updates = linkedProjectionUpdates(draft, linkedDocs);
      const writes = [{ ref: source, data: payload }];
      for (const update of updates) {
        assertReadingPolicy(update.data, POLICY_VERSION);
        const before = linkedDocs.find((doc) => doc.id === update.id);
        const { id: _id, ...beforeData } = before;
        // Projection only: nothing outside the projected fields changes in a linked document.
        const outside = (record) => Object.fromEntries(Object.entries(record).filter(([field]) => !PROJECTED_FIELDS.includes(field) && field !== 'updatedAt'));
        if (!isDeepStrictEqual(outside(update.data), outside(beforeData))) fail('reading-set-invalid-link', { path: update.id });
        if (!isDeepStrictEqual(projectedOf(update.data), projectedOf(beforeData))) writes.push({ ref: readings.doc(update.id), data: update.data });
      }
      const updatedAt = serverTimestamp();
      for (const write of writes) transaction.set(write.ref, { ...write.data, updatedAt });
      advanceReleaseBarrier(transaction, ticket);
      return writes;
    });

    diagnostic.mark('save', 'readback');
    const readback = await db.getAll(...planned.map(({ ref }) => ref));
    for (const [index, snapshot] of readback.entries()) {
      if (!snapshot.exists || !isDeepStrictEqual(withoutUpdatedAt(snapshot.data()), withoutUpdatedAt(planned[index].data))) {
        fail('reading-sets-readback-unconfirmed', { path: snapshot.id });
      }
    }
    const { updateTime } = readback[0];
    return { projectedDocuments: planned.length - 1, updateTime: { seconds: updateTime.seconds, nanoseconds: updateTime.nanoseconds } };
  };
}
