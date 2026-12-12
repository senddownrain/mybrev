import { isDeepStrictEqual } from 'node:util';
import { advanceReleaseBarrier, checkReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { YEAR_OVERRIDE_STORED_FIELDS, yearOverrideDocument, yearOverrideErrors } from '../src/utils/ordo/yearOverrideDocument.mjs';

// C2.3 candidate for the YearOverrides editor (`liturgicalYearOverrides`), which
// writes directly from the Web today. The server builds the stored body from the
// draft with the editor's own pure builder; createdAt/updatedAt and the id of a
// new record come from the server. Ordo collections have no registry in the C2
// content policy, so the body is checked against the Ordo schema and plain data
// limits instead. The shared revision barrier is not integrated (C1.2b).
export const YEAR_OVERRIDES = 'liturgicalYearOverrides';
// `action` stays 'save': the shared callable authorization accepts only its own
// action names. The kind of write is a separate field.
const OPERATIONS = new Set(['save', 'setEnabled', 'delete']);
const MAX_STRING = 4000;
// Schema diagnostics stay server-side (the binder forwards only C2 policy diagnostics);
// the editor runs the same Ordo validation before calling.
const fail = (code, diagnostics) => { throw Object.assign(new CatalogError(code), diagnostics && { diagnostics }); };
const plainObject = (value) => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const validTime = (value) => plainObject(value) && Object.keys(value).length === 2
  && Number.isSafeInteger(value.seconds) && value.seconds >= 0
  && Number.isSafeInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1e9;
const sameTime = (timestamp, expected) => timestamp?.seconds === expected.seconds && timestamp?.nanoseconds === expected.nanoseconds;

// Plain JSON data only: bounded strings without control characters, finite
// numbers, booleans, small arrays and objects. No Firestore sentinels.
function plainData(value, path, diagnostics, depth = 0) {
  if (typeof value === 'string') {
    // eslint-disable-next-line no-control-regex
    if (value.length > MAX_STRING || /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/u.test(value)) diagnostics.push({ code: 'input-invalid', path });
  } else if (typeof value === 'number') {
    if (!Number.isFinite(value)) diagnostics.push({ code: 'input-invalid', path });
  } else if (typeof value === 'boolean') {
    // allowed
  } else if (Array.isArray(value) && depth < 4 && value.length <= 50) {
    value.forEach((item, index) => plainData(item, `${path}[${index}]`, diagnostics, depth + 1));
  } else if (plainObject(value) && depth < 4 && Object.keys(value).length <= 50) {
    for (const [key, item] of Object.entries(value)) {
      if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/u.test(key)) diagnostics.push({ code: 'input-invalid', path: `${path}.${key}` });
      else plainData(item, `${path}.${key}`, diagnostics, depth + 1);
    }
  } else diagnostics.push({ code: 'input-invalid', path });
}

export function checkYearOverrideBody(data) {
  const diagnostics = [];
  for (const [field, value] of Object.entries(data)) {
    if (!YEAR_OVERRIDE_STORED_FIELDS.includes(field)) diagnostics.push({ code: 'field-unknown', path: field });
    else plainData(value, field, diagnostics);
  }
  for (const message of yearOverrideErrors(data)) diagnostics.push({ code: 'schema-invalid', path: message });
  if (diagnostics.length) fail('year-override-rejected', diagnostics);
}

function parseRequest(data) {
  if (!plainObject(data) || data.action !== 'save' || !OPERATIONS.has(data.operation) || data.policyVersion !== POLICY_VERSION) fail('year-override-invalid');
  const keys = {
    save: ['action', 'operation', 'policyVersion', 'id', 'expectedUpdateTime', 'override'],
    setEnabled: ['action', 'operation', 'policyVersion', 'id', 'expectedUpdateTime', 'enabled'],
    delete: ['action', 'operation', 'policyVersion', 'id', 'expectedUpdateTime'],
  }[data.operation];
  if (Object.keys(data).some((key) => !keys.includes(key))) fail('year-override-invalid');
  const creating = data.operation === 'save' && data.id === null;
  if (!creating && !validCatalogId(data.id)) fail('year-override-invalid');
  // A new record has no revision: `expectedUpdateTime: null` states the expected absence.
  if (creating ? data.expectedUpdateTime !== null : !validTime(data.expectedUpdateTime)) fail('year-override-invalid');
  if (data.operation === 'save' && !plainObject(data.override)) fail('year-override-invalid');
  if (data.operation === 'setEnabled' && typeof data.enabled !== 'boolean') fail('year-override-invalid');
  return { ...data, creating };
}

export function createYearOverrideWrite({ db, authorize, serverTimestamp }) {
  return async function writeYearOverride(request, diagnostic) {
    await authorize(request, diagnostic);
    const input = parseRequest(request.data);
    // Client ids, timestamps and unknown fields never reach the stored body.
    const body = input.operation === 'save' ? yearOverrideDocument({ ...input.override, id: undefined, createdAt: undefined }) : null;
    if (body) checkYearOverrideBody(body);
    const collection = db.collection(YEAR_OVERRIDES);
    const ref = input.creating ? collection.doc() : collection.doc(input.id);
    const adminRef = db.collection('admins').doc(request.auth.uid);
    diagnostic.mark('save', 'commit');
    await db.runTransaction(async (transaction) => {
      const [admin, current] = await transaction.getAll(adminRef, ref);
      if (!resolveAdminRole(request.auth.uid, admin.data())) fail('permission-denied');
      const ticket = await checkReleaseBarrier(transaction, db);
      if (input.creating) {
        if (current.exists) fail('content-edit-conflict');
        transaction.create(ref, { ...body, createdAt: serverTimestamp(), updatedAt: serverTimestamp() });
        advanceReleaseBarrier(transaction, ticket);
        return;
      }
      if (!current.exists || !sameTime(current.updateTime, input.expectedUpdateTime)) fail('content-edit-conflict');
      if (input.operation === 'delete') transaction.delete(ref);
      else if (input.operation === 'setEnabled') {
        // The retained record must still be valid; an invalid stored record is repaired by a full save.
        checkYearOverrideBody(Object.fromEntries(Object.entries(current.data()).filter(([field]) => !['createdAt', 'updatedAt'].includes(field))));
        transaction.update(ref, { enabled: input.enabled, updatedAt: serverTimestamp() });
      } else {
        // Full replacement like the editor's setDoc, keeping only the server createdAt.
        const createdAt = current.get('createdAt');
        transaction.set(ref, { ...body, ...(createdAt !== undefined && { createdAt }), updatedAt: serverTimestamp() });
      }
      advanceReleaseBarrier(transaction, ticket);
    });

    diagnostic.mark('save', 'readback');
    const after = await ref.get();
    if (input.operation === 'delete') {
      if (after.exists) fail('year-override-readback-unconfirmed');
      return { id: ref.id, deleted: true };
    }
    const stored = after.exists ? after.data() : null;
    const expected = body ?? { enabled: input.enabled };
    if (!stored || Object.entries(expected).some(([field, value]) => !isDeepStrictEqual(stored[field], value))
      || (body && Object.keys(stored).some((field) => !Object.hasOwn(body, field) && !['createdAt', 'updatedAt'].includes(field)))) {
      fail('year-override-readback-unconfirmed');
    }
    return { id: ref.id, updateTime: { seconds: after.updateTime.seconds, nanoseconds: after.updateTime.nanoseconds } };
  };
}
