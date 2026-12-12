import { isDeepStrictEqual } from 'node:util';
import { DAY_EDITOR_FIELDS, LITURGICAL_DAYS_COLLECTION, LITURGICAL_PROPER_TEXTS_COLLECTION } from '../src/constants/days.js';
import { COMPLETORIUM_EDITOR_FIELDS, INVITATORIUM_EDITOR_FIELDS } from '../src/constants/liturgicalEditor.js';
import { OFFICE_CONTENT_FIELDS, isSparseDayDocument } from '../src/constants/officeFields.js';
import { advanceReleaseBarrier, checkReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertDocumentContent, POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { sparseUpdatePayload } from '../src/utils/liturgicalEditorSources.js';
import { isValidFieldRule } from '../src/utils/ordo/fieldRules.js';

const fail = (code) => { throw new CatalogError(code); };
const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const onlyKeys = (value, keys) => plain(value) && Object.keys(value).every((key) => keys.includes(key));
const str = (value) => typeof value === 'string' && value.length <= 200_000;
const texts = (value) => str(value) || (Array.isArray(value) && value.length <= 200 && value.every(str));
const scalar = (value) => value === null || typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || texts(value);
const exactTime = (value) => onlyKeys(value, ['seconds', 'nanoseconds']) && Number.isSafeInteger(value.seconds)
  && Number.isSafeInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1_000_000_000;
const docId = (value) => typeof value === 'string' && value.length <= 1500 && validCatalogId(value);

// Fields DayEditor may write on a `days` document (the form superset plus the review flag).
const DAY_FIELDS = Object.freeze([...DAY_EDITOR_FIELDS, 'checked']);
// Own overrides of a sparse Proper; `_fieldRules` travels separately.
const SPARSE_FIELDS = Object.freeze(['feastComment', ...OFFICE_CONTENT_FIELDS]);
const INVITATORIUM_FIELDS = Object.freeze(INVITATORIUM_EDITOR_FIELDS.map(({ key }) => key));
const COMPLETORIUM_FIELDS = Object.freeze(COMPLETORIUM_EDITOR_FIELDS.map(({ key }) => key));
const maxInvitatoriums = 20;

const fieldsValid = (fields, allowed, value = scalar) => onlyKeys(fields, allowed)
  && Object.entries(fields).every(([, item]) => value(item));
const rulesValid = (rules) => onlyKeys(rules, OFFICE_CONTENT_FIELDS) && Object.values(rules).every((rule) => plain(rule) && isValidFieldRule(rule));
const existingValid = (part, allowed, value) => onlyKeys(part, ['id', 'expectedUpdateTime', 'fields']) && docId(part.id)
  && exactTime(part.expectedUpdateTime) && fieldsValid(part.fields, allowed, value) && Object.keys(part.fields).length > 0;

function dayValid(day) {
  if (day === null || day === undefined) return true;
  if (!plain(day)) return false;
  if (day.mode === 'create') return onlyKeys(day, ['mode', 'fields']) && fieldsValid(day.fields, DAY_FIELDS) && Object.keys(day.fields).length > 0;
  if (day.mode === 'merge') return onlyKeys(day, ['mode', 'id', 'expectedUpdateTime', 'fields']) && docId(day.id)
    && exactTime(day.expectedUpdateTime) && fieldsValid(day.fields, DAY_FIELDS);
  return day.mode === 'sparse' && onlyKeys(day, ['mode', 'collection', 'id', 'expectedUpdateTime', 'fields', 'fieldRules'])
    && [LITURGICAL_PROPER_TEXTS_COLLECTION, LITURGICAL_DAYS_COLLECTION].includes(day.collection) && docId(day.id)
    && exactTime(day.expectedUpdateTime) && fieldsValid(day.fields, SPARSE_FIELDS, (value) => value === null || texts(value))
    && (day.fieldRules === undefined || rulesValid(day.fieldRules));
}

/** Strict request shape of the DayEditor batch. */
export function validOfficeBatch(data) {
  const { day, invitatoriums = [], completorium = null } = data;
  return Object.keys(data).every((key) => ['action', 'policyVersion', 'day', 'invitatoriums', 'completorium'].includes(key))
    && data.action === 'save' && data.policyVersion === POLICY_VERSION && dayValid(day)
    && Array.isArray(invitatoriums) && invitatoriums.length <= maxInvitatoriums
    && invitatoriums.every((part) => existingValid(part, INVITATORIUM_FIELDS, texts))
    && new Set(invitatoriums.map(({ id }) => id)).size === invitatoriums.length
    && (completorium === null || existingValid(completorium, COMPLETORIUM_FIELDS, texts))
    && Boolean(day || invitatoriums.length || completorium);
}

/** Changed top-level fields of `final` against `stored` (removals listed separately). */
export function officeMask(stored, final) {
  const set = Object.fromEntries(Object.entries(final).filter(([field, value]) => !isDeepStrictEqual(stored[field], value)));
  const remove = Object.keys(stored).filter((field) => !Object.hasOwn(final, field));
  return { set, remove };
}

const sameTime = (snapshot, expected) => snapshot.exists && snapshot.updateTime.seconds === expected.seconds
  && snapshot.updateTime.nanoseconds === expected.nanoseconds;

/** Final record of the day part, as DayEditor.saveChanges would leave it. */
export function plannedDay(day, stored) {
  if (day.mode === 'create') {
    return { ...day.fields, allowedAlleluia: day.fields.allowedAlleluia !== false, checked: day.fields.checked === true };
  }
  if (day.mode === 'merge') {
    // set(..., { merge: true }) of the whole loaded day with normalized flags. No
    // field value of the registry is a map, so the merge is a top-level assign.
    const edited = { ...stored, ...day.fields };
    return { ...edited, allowedAlleluia: edited.allowedAlleluia !== false, checked: edited.checked === true };
  }
  // Only the own overrides and rules that changed, never the assembled day.
  const edited = { ...stored, ...day.fields, ...(day.fieldRules !== undefined && { _fieldRules: day.fieldRules }) };
  const { set, remove } = sparseUpdatePayload(stored, edited, SPARSE_FIELDS);
  const final = { ...stored, ...set };
  for (const field of remove) delete final[field];
  return final;
}

// One transaction over every changed part of DayEditor's save. A day is never
// deleted here: the editor does not offer a delete.
export function createOfficeBatchSave({ db, authorize, deleteField }) {
  return async function saveOfficeBatch(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    if (!validOfficeBatch(data)) fail('office-batch-invalid');
    const { day = null, invitatoriums = [], completorium = null, policyVersion } = data;

    const parts = [];
    if (day) {
      const collection = day.mode === 'sparse' ? day.collection : LITURGICAL_DAYS_COLLECTION;
      const ref = day.mode === 'create' ? db.collection(collection).doc() : db.collection(collection).doc(day.id);
      parts.push({ kind: collection, ref, request: day, create: day.mode === 'create' });
    }
    for (const part of invitatoriums) parts.push({ kind: 'invitatoriums', ref: db.collection('invitatoriums').doc(part.id), request: part });
    if (completorium) parts.push({ kind: 'completoriums', ref: db.collection('completoriums').doc(completorium.id), request: completorium });

    const uid = request.auth.uid;
    diagnostic.mark('save', 'commit');
    const writes = await db.runTransaction(async (transaction) => {
      const [admin, ...snapshots] = await transaction.getAll(db.collection('admins').doc(uid), ...parts.map(({ ref }) => ref));
      if (!resolveAdminRole(uid, admin.data())) fail('permission-denied');
      const ticket = await checkReleaseBarrier(transaction, db);
      const planned = [];
      parts.forEach((part, index) => {
        const snapshot = snapshots[index];
        if (part.create ? snapshot.exists : !sameTime(snapshot, part.request.expectedUpdateTime)) fail('content-edit-conflict');
        const stored = part.create ? {} : snapshot.data();
        if (part.request.mode === 'sparse' && !isSparseDayDocument(stored)) fail('office-batch-invalid');
        if (part.request.mode === 'merge' && isSparseDayDocument(stored)) fail('office-batch-invalid');
        const final = part.request.mode ? plannedDay(part.request, stored) : { ...stored, ...part.request.fields };
        const mask = officeMask(stored, final);
        if (!Object.keys(mask.set).length && !mask.remove.length) return;
        // The whole final record, including retained texts, before any write.
        assertDocumentContent(part.kind, final, { stage: 'write', policyVersion });
        planned.push({ ...part, snapshot, final, ...mask });
      });
      for (const { ref, create, snapshot, final, set, remove } of planned) {
        if (create) transaction.create(ref, final);
        else transaction.update(ref, { ...set, ...Object.fromEntries(remove.map((field) => [field, deleteField()])) },
          { lastUpdateTime: snapshot.updateTime });
      }
      if (planned.length) advanceReleaseBarrier(transaction, ticket);
      return planned;
    });

    diagnostic.mark('save', 'readback');
    const readback = writes.length ? await db.getAll(...writes.map(({ ref }) => ref)) : [];
    writes.forEach(({ set, remove }, index) => {
      const snapshot = readback[index];
      if (!snapshot.exists || Object.entries(set).some(([field, value]) => !isDeepStrictEqual(snapshot.get(field), value))
        || remove.some((field) => snapshot.get(field) !== undefined)) fail('office-readback-unconfirmed');
    });
    return { written: writes.map(({ ref, create, set, remove }, index) => ({ path: ref.path, created: Boolean(create),
      fields: [...Object.keys(set), ...remove].sort(),
      updateTime: { seconds: readback[index].updateTime.seconds, nanoseconds: readback[index].updateTime.nanoseconds } })) };
  };
}
