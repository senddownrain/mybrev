import { isDeepStrictEqual } from 'node:util';
import { advanceReleaseBarrier, checkReleaseBarrier } from '../scripts/lib/release-barrier.mjs';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertDocumentContent, POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { buildParsedReadingPayload, suggestParsedReadingDocumentId, validateParsedReadingDraft } from '../src/utils/parsedReadingEditor.js';

const fail = (code) => { throw new CatalogError(code); };
const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const onlyKeys = (value, keys) => plain(value) && Object.keys(value).every((key) => keys.includes(key));
const str = (value, max = 200_000) => typeof value === 'string' && value.length <= max;
const strOrNull = (value, max) => value === null || value === undefined || str(value, max);
const num = (value) => typeof value === 'number' && Number.isFinite(value);
const exactTime = (value) => onlyKeys(value, ['seconds', 'nanoseconds']) && Number.isSafeInteger(value.seconds)
  && Number.isSafeInteger(value.nanoseconds) && value.nanoseconds >= 0 && value.nanoseconds < 1_000_000_000;

// Fields of a section the editor models. Stored fields outside this list are
// taken from the server document, never from the request.
const SECTION_FIELDS = ['bible', 'comment', 'title', 'text', 'alternatives', 'italicLines'];
const ALTERNATIVE_FIELDS = ['bible', 'comment', 'title', 'text', 'italicLines'];
const FORM_FIELDS = ['title', 'year', 'sourceType', 'date', 'feast', 'periodType', 'periodWeekNumber', 'dayOfWeek', 'variant',
  'linkedDayId', 'linkedDayIds', 'readingSections', 'psalm', 'alleluia', 'sequence', 'gospel'];
const REQUEST_FIELDS = ['action', 'policyVersion', 'id', 'expectedUpdateTime', 'form'];
const SECTION_KEY = /^reading[1-9][0-9]{0,2}$/u;
// Top-level fields buildParsedReadingPayload may set or remove. Everything else is preserved.
const OWNED = /^(?:reading\d+|id|_sourceCategory|_date|_feast|_periodType|_periodWeekNumber|_dayOfWeek|title|year|_variant|_dayId|_dayIds|psalm|alleluia|sequence|gospel)$/u;
const STAMPS = new Set(['updatedAt', 'createdAt']);

function sectionInput(section, fields) {
  return onlyKeys(section, fields) && ['bible', 'comment', 'title', 'text'].every((field) => strOrNull(section[field]))
    && (section.italicLines === undefined || (Array.isArray(section.italicLines) && section.italicLines.length <= 500
      && section.italicLines.every((line) => str(line, 2000))))
    && (section.alternatives === undefined || (Array.isArray(section.alternatives) && section.alternatives.length <= 20
      && section.alternatives.every((item) => sectionInput(item, ALTERNATIVE_FIELDS))));
}

/** Strict shape of the editable form of ParsedReadingEditor (no stored metadata, no unknown section fields). */
export function validReadingForm(form) {
  return onlyKeys(form, FORM_FIELDS) && str(form.title, 500) && strOrNull(form.year, 8)
    && ['linked', 'period', 'date', 'feast'].includes(form.sourceType) && str(form.date, 20) && str(form.feast, 200)
    && str(form.periodType, 40) && (form.periodWeekNumber === null || num(form.periodWeekNumber)) && num(form.dayOfWeek)
    && str(form.variant, 100) && str(form.linkedDayId, 1500)
    && Array.isArray(form.linkedDayIds) && form.linkedDayIds.length <= 100 && form.linkedDayIds.every((value) => str(value, 1500))
    && Array.isArray(form.readingSections) && form.readingSections.length <= 20
    && new Set(form.readingSections.map((section) => section?.key)).size === form.readingSections.length
    && form.readingSections.every((section) => SECTION_KEY.test(section?.key)
      && sectionInput(section, ['key', ...SECTION_FIELDS]))
    && onlyKeys(form.psalm, ['bible', 'chorus', 'altChorus', 'verses', 'text'])
    && ['bible', 'chorus', 'altChorus', 'text'].every((field) => strOrNull(form.psalm[field]))
    && Array.isArray(form.psalm.verses) && form.psalm.verses.length <= 200 && form.psalm.verses.every((verse) => str(verse))
    && onlyKeys(form.alleluia, ['bible', 'verse']) && strOrNull(form.alleluia.bible) && strOrNull(form.alleluia.verse)
    && onlyKeys(form.sequence, ['text']) && strOrNull(form.sequence.text)
    && sectionInput(form.gospel, SECTION_FIELDS);
}

const unknownOf = (stored, known) => Object.fromEntries(Object.entries(plain(stored) ? stored : {})
  .filter(([key]) => !known.includes(key)));

/**
 * The editor draft the Web editor would hold: request form plus the stored
 * fields of each section that the editor does not model (createParsedReadingDraft
 * keeps them on the draft). Alternatives with such fields cannot be matched
 * safely and are refused.
 */
export function trustedReadingDraft(form, original) {
  const merge = (section, stored) => {
    for (const alternative of [...(stored?.alternatives || []), ...(section.alternatives || [])]) {
      if (plain(alternative) && Object.keys(unknownOf(alternative, ['key', ...SECTION_FIELDS])).length) fail('reading-structure-unsupported');
    }
    return { ...unknownOf(stored, ['key', ...SECTION_FIELDS]), ...section };
  };
  return { ...form, readingSections: form.readingSections.map((section) => merge(section, original[section.key])),
    gospel: merge(form.gospel, original.gospel) };
}

/** Field mask of the final record against the stored one. Only builder-owned fields may differ. */
export function readingMask(original, payload) {
  const set = {};
  const remove = [];
  for (const [field, value] of Object.entries(payload)) {
    if (STAMPS.has(field) || isDeepStrictEqual(original[field], value)) continue;
    if (!OWNED.test(field)) fail('reading-save-mask-violation');
    set[field] = value;
  }
  for (const field of Object.keys(original)) {
    if (Object.hasOwn(payload, field)) continue;
    if (!OWNED.test(field)) fail('reading-save-mask-violation');
    remove.push(field);
  }
  return { set, remove };
}

// Flat save or create of a `readings` document from ParsedReadingEditor's form.
// Structured sets and linked projections keep their own trusted route.
export function createParsedReadingSave({ db, authorize, serverTimestamp, deleteField }) {
  return async function saveParsedReading(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    const { id, expectedUpdateTime, form, policyVersion } = data;
    const creating = expectedUpdateTime === null;
    if (data.action !== 'save' || Object.keys(data).some((key) => !REQUEST_FIELDS.includes(key)) || policyVersion !== POLICY_VERSION
      || !validReadingForm(form) || (creating ? id !== null : !(str(id, 1500) && validCatalogId(id) && exactTime(expectedUpdateTime)))) {
      fail('reading-save-invalid');
    }
    // The same completeness check the editor runs before saving.
    if (validateParsedReadingDraft(form).length) fail('reading-form-incomplete');

    const readings = db.collection('readings');
    let target;
    if (creating) {
      const suggested = suggestParsedReadingDocumentId(form);
      if (suggested && (!validCatalogId(suggested) || suggested.length > 1500)) fail('reading-save-invalid');
      target = suggested ? readings.doc(suggested) : readings.doc();
    } else {
      target = readings.doc(id);
    }
    const uid = request.auth.uid;
    diagnostic.mark('save', 'commit');
    const planned = await db.runTransaction(async (transaction) => {
      const [admin, current] = await transaction.getAll(db.collection('admins').doc(uid), target);
      if (!resolveAdminRole(uid, admin.data())) fail('permission-denied');
      const ticket = await checkReleaseBarrier(transaction, db);
      if (creating && current.exists) fail('reading-id-exists');
      if (!creating && (!current.exists || current.updateTime.seconds !== expectedUpdateTime.seconds
        || current.updateTime.nanoseconds !== expectedUpdateTime.nanoseconds)) fail('content-edit-conflict');
      const original = creating ? {} : current.data();
      if (original.massReadings !== undefined || (original._massReadingsRef !== undefined
        && original._massReadingsRef?.projected !== false)) fail('reading-structure-unsupported');

      const payload = buildParsedReadingPayload(trustedReadingDraft(form, original), original);
      assertDocumentContent('readings', payload, { stage: 'write', policyVersion });
      const mask = readingMask(original, payload);
      const stamp = serverTimestamp();
      if (creating) {
        transaction.create(target, { ...mask.set, createdAt: stamp, updatedAt: stamp });
      } else {
        transaction.update(target, { ...mask.set, ...Object.fromEntries(mask.remove.map((field) => [field, deleteField()])),
          updatedAt: stamp }, { lastUpdateTime: current.updateTime });
      }
      advanceReleaseBarrier(transaction, ticket);
      return mask;
    });

    diagnostic.mark('save', 'readback');
    const stored = await target.get();
    if (!stored.exists || !stored.get('updatedAt') || (creating && !stored.get('createdAt'))
      || Object.entries(planned.set).some(([field, value]) => !isDeepStrictEqual(stored.get(field), value))
      || planned.remove.some((field) => stored.get(field) !== undefined)) fail('reading-readback-unconfirmed');
    const { seconds, nanoseconds } = stored.updateTime;
    return { id: target.id, created: creating, fields: [...Object.keys(planned.set), ...planned.remove].sort(),
      updateTime: { seconds, nanoseconds } };
  };
}
