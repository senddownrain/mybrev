import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertDocumentContent, POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { EXCLUDED, NOVENA_SCHEMA_VERSION } from '../src/utils/novena/core.mjs';
import { NOVENA_COLLECTION, NOVENA_DRAFTS_COLLECTION, pickDefinition, validateSchedule } from '../src/utils/novena/document.mjs';
import { stableJson } from '../src/utils/novena/drafts.mjs';
import { novenaDraftDigest } from './novena-publication.mjs';

const fail = (code) => { throw new CatalogError(code); };
const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value, keys) => Object.keys(value).every((key) => keys.includes(key));
const boundedString = (value, max) => typeof value === 'string' && value.length <= max;
const intIn = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const digestOrNull = (value) => value === null || (typeof value === 'string' && /^[a-f0-9]{64}$/u.test(value));
const exactTime = (value) => plain(value) && onlyKeys(value, ['seconds', 'nanoseconds'])
  && Number.isSafeInteger(value.seconds) && intIn(value.nanoseconds, 0, 999_999_999);
const sameTime = (snapshot, expected) => snapshot.updateTime.seconds === expected.seconds
  && snapshot.updateTime.nanoseconds === expected.nanoseconds;

// Draft keys the editor owns. Versions, publication history and bookkeeping
// (contentVersion, everPublished, importHash, updatedAt, updatedBy) come from the server.
const DRAFT_INPUT_FIELDS = Object.freeze(['schemaVersion', 'novenaId', 'sourcePrayerId', 'title', 'durationDays', 'status',
  'trackerEnabled', 'template', 'days', 'schedule', 'blockers']);
const BLOCK_FIELDS = { section: ['type', 'prayerId', 'heading', 'occurrence'], prayer: ['type', 'prayerId'],
  inline: ['type', 'kind', 'text'], daySection: ['type'] };
// A draft may be incomplete while it is edited: empty prayer, heading or text,
// unchecked dates. These schedule errors are tolerated for primitive values only.
const INCOMPLETE_SCHEDULE = new Set(['schedule:extraDates', 'schedule:date', 'schedule:offsetDays', 'schedule:event']);
const prayerIdOrEmpty = (value) => value === '' || (boundedString(value, 1500) && validCatalogId(value));

function draftBlockValid(block, inDay) {
  if (!plain(block) || !Object.hasOwn(BLOCK_FIELDS, block.type) || !onlyKeys(block, BLOCK_FIELDS[block.type])) return false;
  if (block.type === 'daySection') return !inDay;
  if (block.type === 'inline') return ['text', 'rubric'].includes(block.kind) && boundedString(block.text, 200_000);
  if (!prayerIdOrEmpty(block.prayerId)) return false;
  return block.type === 'prayer' || (boundedString(block.heading, 2000)
    && (block.occurrence === undefined || intIn(block.occurrence, 1, 1000)));
}

function draftScheduleValid(schedule) {
  if (!plain(schedule)) return false;
  const errors = validateSchedule(schedule);
  if (errors.some((error) => !INCOMPLETE_SCHEDULE.has(error))) return false;
  if (!Array.isArray(schedule.extraDates) || schedule.extraDates.length > 400
    || schedule.extraDates.some((value) => !boundedString(value, 40))) return false;
  return ['month', 'day', 'offsetDays', 'event'].every((key) => schedule[key] === undefined || schedule[key] === null
    || (typeof schedule[key] === 'number' && Number.isFinite(schedule[key])) || boundedString(schedule[key], 40));
}

/** Allowed shape of an editable (possibly incomplete) draft. Publication checks stay in publishNovena. */
export function validDraftInput(draft) {
  return plain(draft) && onlyKeys(draft, DRAFT_INPUT_FIELDS)
    && draft.schemaVersion === NOVENA_SCHEMA_VERSION && validCatalogId(draft.novenaId) && boundedString(draft.novenaId, 1500)
    && draft.sourcePrayerId === draft.novenaId && !Object.hasOwn(EXCLUDED, draft.novenaId)
    && boundedString(draft.title, 200) && draft.title.trim() !== '' && draft.status === 'draft'
    && typeof draft.trackerEnabled === 'boolean' && intIn(draft.durationDays, 1, 31)
    && Array.isArray(draft.template) && draft.template.length <= 200 && draft.template.every((block) => draftBlockValid(block, false))
    && Array.isArray(draft.days) && draft.days.length === draft.durationDays
    && draft.days.every((day, index) => plain(day) && onlyKeys(day, ['number', 'blocks']) && day.number === index + 1
      && Array.isArray(day.blocks) && day.blocks.length <= 200 && day.blocks.every((block) => draftBlockValid(block, true)))
    && draftScheduleValid(draft.schedule)
    && Array.isArray(draft.blockers) && draft.blockers.length <= 200 && draft.blockers.every((value) => boundedString(value, 2000));
}

// Empty inline texts are allowed in a draft. They are replaced by a neutral
// block so that diagnostics keep the stored block indexes.
function assertDraftContent(draft, policyVersion) {
  const view = (blocks) => blocks.map((block) => (block.type === 'inline' && block.text.trim() === '' ? { type: 'daySection' } : block));
  assertDocumentContent(NOVENA_COLLECTION, { template: view(draft.template),
    days: draft.days.map((day) => ({ ...day, blocks: view(day.blocks) })) }, { stage: 'write', policyVersion });
}

const versionOf = (value) => (intIn(value, 1, Number.MAX_SAFE_INTEGER) ? value : null);

async function readbackDraft(draftRef, expected, code) {
  const stored = await draftRef.get();
  const { updatedAt, ...draft } = stored.data() ?? {};
  if (!stored.exists || !updatedAt || stableJson(draft) !== stableJson(expected)) fail(code);
}

// Save of an editable draft. The published definition is never touched here.
export function createNovenaDraftSave({ db, authorize, serverTimestamp }) {
  return async function saveNovenaDraft(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    const { draft, expectedDraftDigest, policyVersion } = data;
    if (data.action !== 'save' || Object.keys(data).some((key) => !['action', 'draft', 'expectedDraftDigest', 'policyVersion'].includes(key))
      || policyVersion !== POLICY_VERSION || !digestOrNull(expectedDraftDigest) || !validDraftInput(draft)) fail('novena-draft-invalid');
    assertDraftContent(draft, policyVersion);

    const uid = request.auth.uid;
    const draftRef = db.collection(NOVENA_DRAFTS_COLLECTION).doc(draft.novenaId);
    const publishedRef = db.collection(NOVENA_COLLECTION).doc(draft.novenaId);
    diagnostic.mark('save', 'commit');
    const expected = await db.runTransaction(async (transaction) => {
      const [admin, stored, published] = await transaction.getAll(db.collection('admins').doc(uid), draftRef, publishedRef);
      if (!resolveAdminRole(uid, admin.data())) fail('permission-denied');
      const original = stored.data();
      if (novenaDraftDigest(original) !== expectedDraftDigest) fail('draft-conflict');
      const { blockers, ...definition } = draft;
      const record = { ...pickDefinition(definition), status: 'draft',
        contentVersion: versionOf(original?.contentVersion) ?? versionOf(published.data()?.contentVersion) ?? 1,
        blockers, ...(typeof original?.importHash === 'string' && { importHash: original.importHash }),
        ...((original?.everPublished === true || published.exists) && { everPublished: true }), updatedBy: uid };
      transaction.set(draftRef, { ...record, updatedAt: serverTimestamp() });
      return record;
    });

    diagnostic.mark('save', 'readback');
    await readbackDraft(draftRef, expected, 'novena-readback-unconfirmed');
    return { draftDigest: novenaDraftDigest(expected) };
  };
}

// Narrow unpublish. The draft keeps the content and remembers the published
// version so that a later publication increases contentVersion for trackers.
export function createNovenaUnpublish({ db, authorize, serverTimestamp }) {
  return async function unpublishNovena(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    const { novenaId, expectedContentVersion, expectedUpdateTime, expectedDraftDigest, policyVersion } = data;
    if (data.action !== 'save' || Object.keys(data).some((key) => !['action', 'novenaId', 'expectedContentVersion',
      'expectedUpdateTime', 'expectedDraftDigest', 'policyVersion'].includes(key)) || policyVersion !== POLICY_VERSION
      || !validCatalogId(novenaId) || !boundedString(novenaId, 1500) || !intIn(expectedContentVersion, 1, Number.MAX_SAFE_INTEGER)
      || !exactTime(expectedUpdateTime) || !digestOrNull(expectedDraftDigest)) fail('novena-unpublish-invalid');

    const uid = request.auth.uid;
    const draftRef = db.collection(NOVENA_DRAFTS_COLLECTION).doc(novenaId);
    const publishedRef = db.collection(NOVENA_COLLECTION).doc(novenaId);
    diagnostic.mark('save', 'commit');
    const expected = await db.runTransaction(async (transaction) => {
      const [admin, stored, published] = await transaction.getAll(db.collection('admins').doc(uid), draftRef, publishedRef);
      if (!resolveAdminRole(uid, admin.data())) fail('permission-denied');
      const current = published.data();
      if (!published.exists || !sameTime(published, expectedUpdateTime) || current.contentVersion !== expectedContentVersion
        || novenaDraftDigest(stored.data()) !== expectedDraftDigest) fail('novena-unpublish-conflict');
      const original = stored.data();
      const base = original ?? { ...pickDefinition(current), blockers: [] };
      const record = { ...base, status: 'draft', everPublished: true, updatedBy: uid,
        contentVersion: Math.max(versionOf(original?.contentVersion) ?? 1, current.contentVersion) };
      delete record.updatedAt;
      transaction.delete(publishedRef, { lastUpdateTime: published.updateTime });
      transaction.set(draftRef, { ...record, updatedAt: serverTimestamp() });
      return record;
    });

    diagnostic.mark('save', 'readback');
    if ((await publishedRef.get()).exists) fail('novena-readback-unconfirmed');
    await readbackDraft(draftRef, expected, 'novena-readback-unconfirmed');
    return { contentVersion: expected.contentVersion, draftDigest: novenaDraftDigest(expected) };
  };
}
