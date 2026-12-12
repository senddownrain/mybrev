import { isDeepStrictEqual } from 'node:util';
import { OFFICE_CONTENT_FIELDS, TE_DEUM_FIELD, isSparseDayDocument } from '../src/constants/officeFields.js';
import { advanceReleaseBarrier, checkReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertDocumentContent, POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';

const textFields = new Set([...OFFICE_CONTENT_FIELDS.filter((field) => field !== TE_DEUM_FIELD), 'feastComment']);
const fail = (code) => { throw new CatalogError(code); };
const textValue = (value) => typeof value === 'string'
  || (Array.isArray(value) && value.every((text) => typeof text === 'string'));

// Text-only patch of one existing day or Proper. Creation, assembler rules,
// metadata and the companion documents of DayEditor's batch need a separate contract.
export function createOfficeTextPatch({ db, authorize }) {
  return async function patchOfficeText(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    const { collection, id, fields, policyVersion } = data;
    if (data.action !== 'save' || Object.keys(data).some((key) => !['action', 'collection', 'id', 'fields', 'policyVersion'].includes(key))
      || !['days', 'liturgicalProperTexts'].includes(collection) || !validCatalogId(id) || policyVersion !== POLICY_VERSION
      || !Array.isArray(fields) || !fields.length || fields.length > textFields.size) fail('office-patch-invalid');

    const mask = new Set();
    for (const change of fields) {
      if (!change || Object.keys(change).length !== 3 || !textFields.has(change.field) || mask.has(change.field)
        || !Object.hasOwn(change, 'before') || (change.before !== null && !textValue(change.before))
        || !Object.hasOwn(change, 'after') || !textValue(change.after)) fail('office-patch-invalid');
      mask.add(change.field);
    }
    const update = Object.fromEntries(fields.map(({ field, after }) => [field, after]));
    const ref = db.collection(collection).doc(id);
    const adminRef = db.collection('admins').doc(request.auth.uid);
    diagnostic.mark('save', 'commit');
    await db.runTransaction(async (transaction) => {
      const [admin, current] = await transaction.getAll(adminRef, ref);
      if (!resolveAdminRole(request.auth.uid, admin.data())) fail('permission-denied');
      const ticket = await checkReleaseBarrier(transaction, db);
      const original = current.data();
      if (!current.exists || (collection === 'liturgicalProperTexts' && !isSparseDayDocument(original))) fail('office-patch-invalid');
      if (fields.some(({ field, before }) => !isDeepStrictEqual(original[field] ?? null, before))) fail('content-edit-conflict');
      const final = { ...original, ...update };
      // Check the patch registry explicitly and the other registered content retained in the document.
      assertDocumentContent(collection, final, { stage: 'write', policyVersion, fields: [...mask] });
      assertDocumentContent(collection, final, { stage: 'write', policyVersion });
      transaction.update(ref, update);
      advanceReleaseBarrier(transaction, ticket);
    });

    diagnostic.mark('save', 'readback');
    const after = await ref.get();
    if (!after.exists || fields.some(({ field, after: value }) => !isDeepStrictEqual(after.get(field), value))) {
      fail('office-readback-unconfirmed');
    }
    return { fields: [...mask] };
  };
}
