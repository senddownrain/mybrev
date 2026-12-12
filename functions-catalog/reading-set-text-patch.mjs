import { isDeepStrictEqual } from 'node:util';
import { advanceReleaseBarrier, checkReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertDocumentContent, POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { isReferenceOnlySet, projectSetToLegacy, SET_CYCLES, validateMassReadings } from '../src/utils/massReadingSets.js';
import { PROJECTED_FIELDS } from '../src/utils/massReadingSetsEditor.js';

const maxLinks = 100;
const flatSection = /^(?:reading\d*|psalm\d*|epistle|alleluia|gospel|sequence)$/u;
const flatAlias = /^(?:psalm\d+|epistle)$/u;
const requestFields = new Set(['action', 'id', 'policyVersion', 'expectedUpdateTime', 'setId', 'sectionIndex', 'alternativeIndex', 'text']);
const fail = (code) => { throw new CatalogError(code); };
const isIndex = (index) => Number.isSafeInteger(index) && index >= 0;
const hasText = (value) => typeof value === 'string' && value.trim().length > 0;

// The flat projector uses null for an absent body or verse. Exclude these
// sentinels only from the policy input; writes use the original projection.
function flatPolicySection(section) {
  if (!section || typeof section !== 'object' || Array.isArray(section)) return section;
  const result = { ...section };
  if (result.text === null) delete result.text;
  if (result.verse === null) delete result.verse;
  if (Array.isArray(result.alternatives)) result.alternatives = result.alternatives.map(flatPolicySection);
  return result;
}

export function assertReadingPolicy(record, policyVersion) {
  const policyView = { ...record };
  const options = { stage: 'write', policyVersion };
  for (const [field, section] of Object.entries(record)) {
    if (!flatSection.test(field)) continue;
    policyView[field] = flatPolicySection(section);
    // The existing adapter registers reading and psalm. Apply that same policy
    // to the legacy aliases emitted by the structured projector.
    if (flatAlias.test(field)) {
      try {
        assertDocumentContent('readings', { reading: policyView[field] }, options);
      } catch (error) {
        if (error instanceof CatalogError && error.code === 'content-policy-rejected') {
          error.diagnostics = error.diagnostics.map(({ path, ...diagnostic }) => ({ ...diagnostic, path: field + path.slice('reading'.length) }));
        }
        throw error;
      }
    }
  }
  assertDocumentContent('readings', policyView, options);
}

function editSet(massReadings, { setId, sectionIndex, alternativeIndex, text }) {
  if (!Array.isArray(massReadings?.sets) || validateMassReadings(massReadings).length) fail('reading-set-invalid');
  const before = massReadings.sets.find((set) => set.id === setId);
  const section = before?.sections[sectionIndex];
  if (!section || isReferenceOnlySet(before) || !['reading', 'gospel'].includes(section.kind)) fail('reading-set-invalid');
  const alternative = alternativeIndex === undefined ? undefined : section.alternatives?.[alternativeIndex];
  if (!hasText(alternativeIndex === undefined ? section.text : alternative?.text)) fail('reading-set-invalid');
  const edited = alternativeIndex === undefined ? { ...section, text } : { ...section,
    alternatives: section.alternatives.map((item, index) => index === alternativeIndex ? { ...item, text } : item) };
  const after = { ...before, sections: before.sections.map((item, index) => index === sectionIndex ? edited : item) };
  return { before, after, massReadings: { ...massReadings, sets: massReadings.sets.map((set) => set === before ? after : set) } };
}

function projectionChanges(record, { before, after }, cycle) {
  const oldProjection = projectSetToLegacy(before, cycle);
  const newProjection = projectSetToLegacy(after, cycle);
  const changes = {};
  for (const [field, value] of Object.entries(newProjection)) {
    if (isDeepStrictEqual(oldProjection[field], value)) continue;
    if (!PROJECTED_FIELDS.includes(field) || !isDeepStrictEqual(record[field], oldProjection[field])) fail('content-edit-conflict');
    changes[field] = value;
  }
  return changes;
}

export function createReadingSetTextPatch({ db, authorize, serverTimestamp }) {
  return async function patchReadingSetText(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    const { id, expectedUpdateTime, setId, sectionIndex, alternativeIndex, policyVersion, text } = data;
    if (data.action !== 'save' || policyVersion !== POLICY_VERSION || Object.keys(data).some((key) => !requestFields.has(key))
      || !validCatalogId(id) || !hasText(setId) || !isIndex(sectionIndex) || (alternativeIndex !== undefined && !isIndex(alternativeIndex))
      || !hasText(text) || !Number.isSafeInteger(expectedUpdateTime?.seconds)
      || !isIndex(expectedUpdateTime.nanoseconds) || expectedUpdateTime.nanoseconds >= 1_000_000_000) fail('reading-set-request-invalid');

    const readings = db.collection('readings');
    const source = readings.doc(id);
    const admin = db.collection('admins').doc(request.auth.uid);
    diagnostic.mark('save', 'commit');
    const writes = await db.runTransaction(async (transaction) => {
      const [role, current] = await transaction.getAll(admin, source);
      if (!resolveAdminRole(request.auth.uid, role.data())) fail('permission-denied');
      const ticket = await checkReleaseBarrier(transaction, db);
      if (!current.exists || current.updateTime.seconds !== expectedUpdateTime.seconds
        || current.updateTime.nanoseconds !== expectedUpdateTime.nanoseconds) fail('content-edit-conflict');
      const original = current.data();
      if (original._massReadingsRef !== undefined) fail('reading-set-invalid');

      const edit = editSet(original.massReadings, data);
      const sourcePatch = { massReadings: edit.massReadings };
      // Check the structured result before the legacy projector interprets it.
      assertReadingPolicy(sourcePatch, policyVersion);
      if (edit.massReadings.flatSet === setId) Object.assign(sourcePatch, projectionChanges(original, edit, edit.before.cycle));

      const linked = await transaction.get(readings.where('_massReadingsRef.doc', '==', id).limit(maxLinks + 1));
      if (linked.size > maxLinks) fail('reading-set-too-many-links');
      const planned = [{ ref: source, patch: sourcePatch }];
      assertReadingPolicy({ ...original, ...sourcePatch }, policyVersion);
      for (const snapshot of linked.docs) {
        const record = snapshot.data();
        const link = record._massReadingsRef;
        if (link.set !== setId || link.projected === false) continue;
        if (link.projected !== true || record.massReadings !== undefined
          || (link.cycle && !SET_CYCLES.includes(link.cycle))) fail('reading-set-invalid-link');
        const patch = projectionChanges(record, edit, link.cycle);
        if (!Object.keys(patch).length) continue;
        assertReadingPolicy({ ...record, ...patch }, policyVersion);
        planned.push({ ref: snapshot.ref, patch });
      }
      const updatedAt = serverTimestamp();
      for (const { ref, patch } of planned) transaction.update(ref, { ...patch, updatedAt });
      advanceReleaseBarrier(transaction, ticket);
      return planned;
    });

    diagnostic.mark('save', 'readback');
    const readback = await db.getAll(...writes.map(({ ref }) => ref));
    const byId = new Map(readback.map((snapshot) => [snapshot.id, snapshot]));
    for (const { ref, patch } of writes) {
      const snapshot = byId.get(ref.id);
      if (!snapshot?.exists || Object.entries(patch).some(([field, value]) => !isDeepStrictEqual(snapshot.get(field), value))) {
        fail('reading-set-readback-unconfirmed');
      }
    }
    return { projectedDocuments: writes.length - 1 };
  };
}
