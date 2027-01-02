/**
 * Editorial changes prepared in the admin and published by the trusted Publisher.
 * One contract for both sides: the admin stores a change per target document in
 * `editorialChanges/{collection~id}`; a submitted batch keeps an immutable copy in
 * `editorialReleases/{id}/changes`. The published source is only ever changed by the Publisher.
 */
import { exclusiveId, exclusiveRow } from '../accessSetsV2Paths.mjs';
import { PLAN_COLLECTION, PLAN_ORDER, validPlanChange } from '../biblePlans/changes.mjs';

export const EDITORIAL_CHANGES = 'editorialChanges';
export const EDITORIAL_RELEASES = 'editorialReleases';
/** Closed to every client by Rules; only the server queues and the Publisher finishes a job. */
export const EDITORIAL_JOBS = 'priestContentControl/editorialV1/jobs';
export const EDITORIAL_LIMITS = Object.freeze({ changes: 40, bytes: 4 * 1024 * 1024 });
export const TAG_COLLECTION = 'prayerTags';
export const DOCUMENT_COLLECTIONS = Object.freeze(['days', 'liturgicalProperTexts', 'liturgicalTemplates', 'invitatoriums',
  'completoriums', 'readings', 'liturgicalYearOverrides', 'novenaDefinitions']);
export const NOVENA_CHANGES = 'novenaDefinitions';
export const CATALOG_KIND = Object.freeze({ prayers: 'prayers', prayerCategories: 'categories' });
// Written by imports and older editors. They never reach a reader.
const BOOKKEEPING = new Set(['id', 'updatedAt', 'createdAt', 'importedAt', 'parsedAt', 'miniSavedAt']);
const ACTIONS = ['create', 'update', 'delete'];
const own = (object, key) => Object.hasOwn(object, key);
const isMap = (value) => value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype;

export class EditorialError extends Error {
  constructor(code, message) { super(message); this.name = 'EditorialError'; this.code = code; this.catalogMessage = message; }
}
const fail = (code, message) => { throw new EditorialError(code, message); };

function comparable(value) {
  if (Array.isArray(value)) return value.map(comparable);
  if (typeof value === 'bigint') return Number(value);
  if (value && typeof value === 'object') {
    if (Number.isSafeInteger(value.seconds) && Number.isSafeInteger(value.nanoseconds)) return ['time', value.seconds, value.nanoseconds];
    return Object.fromEntries(Object.keys(value).filter((key) => value[key] !== undefined).sort().map((key) => [key, comparable(value[key])]));
  }
  return value;
}
/** Exact value equality. Map order and the SDK class of a timestamp do not matter. */
export const sameValue = (a, b) => JSON.stringify(comparable(a)) === JSON.stringify(comparable(b));

const validId = (id) => typeof id === 'string' && id.length > 0 && id.length <= 200 && !/[/~]/u.test(id) && id !== '.' && id !== '..'
  && !/^__.*__$/u.test(id);
const validField = (name) => /^[A-Za-z_][A-Za-z0-9_]{0,80}$/u.test(name) && !/^__/u.test(name) && !BOOKKEEPING.has(name);
export const changeKey = (collection, id) => `${collection}~${id}`;

/** Value of a stored document an editor may change: no ID, no bookkeeping, no undefined. */
export function editableFields(row) {
  return Object.fromEntries(Object.entries(row || {}).filter(([key, value]) => !BOOKKEEPING.has(key) && value !== undefined));
}

/** Smallest change that turns `source` into `next` (null: no document). Null when nothing differs. */
export function documentChange(collection, documentId, source, next) {
  const base = { schemaVersion: 1, type: 'document', collection, documentId };
  if (!source && !next) return null;
  if (!next) return { ...base, action: 'delete', before: editableFields(source), set: {}, remove: [] };
  const wanted = editableFields(next);
  if (!source) return { ...base, action: 'create', before: null, set: wanted, remove: [] };
  const current = editableFields(source);
  const set = Object.fromEntries(Object.entries(wanted).filter(([key, value]) => !own(current, key) || !sameValue(current[key], value)));
  const remove = Object.keys(current).filter((key) => !own(wanted, key)).sort();
  const touched = [...Object.keys(set), ...remove];
  if (!touched.length) return null;
  return { ...base, action: 'update', set, remove,
    before: Object.fromEntries(touched.filter((key) => own(current, key)).map((key) => [key, current[key]])) };
}

/** Structural contract. The Publisher runs it on data an admin client wrote. */
export function assertChange(change) {
  const ok = isMap(change) && change.schemaVersion === 1 && validId(change.documentId);
  if (!ok) fail('invalid-change', 'Няправільны запіс змены.');
  if (change.type === 'document') {
    const { action, before, set, remove, collection } = change;
    const fields = isMap(set) && Array.isArray(remove) ? [...Object.keys(set), ...remove] : null;
    if (!DOCUMENT_COLLECTIONS.includes(collection) || !ACTIONS.includes(action) || !fields || !fields.every(validField)
      || new Set(fields).size !== fields.length || (action === 'create' ? before !== null : !isMap(before))
      || (action === 'create' && (!Object.keys(set).length || remove.length)) || (action === 'delete' && fields.length)
      || (action === 'update' && (!fields.length || Object.keys(before).some((key) => !fields.includes(key))))) {
      fail('invalid-change', 'Няправільны запіс змены дакумента.');
    }
  } else if (change.type === 'catalog') {
    const { action, patch, before, collection } = change;
    if (!own(CATALOG_KIND, collection) || !ACTIONS.includes(action) || (action === 'delete' ? patch !== null : !isMap(patch) || !Object.keys(patch).length)
      || (action === 'create' ? before !== null : !isMap(before))) fail('invalid-change', 'Няправільны запіс змены каталога.');
    if (exclusiveId(change.documentId) || exclusiveRow(patch) || exclusiveRow(before)
      || (patch && own(patch, 'accessSets') && (!Array.isArray(patch.accessSets) || patch.accessSets.length))) {
      fail('protected-change', 'Закрыты тэкст нельга перадаць у агульную публікацыю.');
    }
  } else if (change.type === 'plan') {
    if (change.collection !== PLAN_COLLECTION || !validPlanChange(change)) fail('invalid-change', 'Няправільны запіс біблійнага плана.');
  } else if (change.type !== 'tag' || change.collection !== TAG_COLLECTION || !isMap(change.tagChange)) {
    fail('invalid-change', 'Невядомы тып змены.');
  }
  return change;
}

/** Next state of a document (null: deleted). Refuses a source that moved since the edit began. */
export function applyDocumentChange(row, change) {
  assertChange(change);
  const { action, before, set, remove, collection, documentId } = change;
  const conflict = () => fail('source-changed', `Крыніца змянілася пасля падрыхтоўкі праўкі: ${collection}/${documentId}.`);
  if (action === 'create') {
    if (row) fail('already-exists', `Дакумент ужо існуе: ${collection}/${documentId}.`);
    return { ...set, id: documentId };
  }
  if (!row) conflict();
  if (action === 'delete') {
    if (!sameValue(editableFields(row), editableFields(before))) conflict();
    return null;
  }
  for (const field of [...Object.keys(set), ...remove]) {
    if (own(row, field) !== own(before, field) || (own(row, field) && !sameValue(row[field], before[field]))) conflict();
  }
  const next = { ...row, ...set, id: documentId };
  for (const field of remove) delete next[field];
  return next;
}

/** A catalog edit keeps the values it was based on. */
export function catalogChange(collection, documentId, action, source, patch, extra = {}) {
  if (exclusiveId(documentId) || exclusiveRow(patch) || exclusiveRow(source)) {
    fail('protected-change', 'Закрыты тэкст нельга перадаць у агульную публікацыю.');
  }
  const base = { schemaVersion: 1, type: 'catalog', collection, documentId, action, ...extra };
  const row = editableFields(source);
  if (action === 'delete') return { ...base, before: row, patch: null };
  const clean = editableFields(patch);
  if (action === 'create') return { ...base, before: null, patch: clean };
  // An omitted optional list and an empty one mean the same to every reader.
  const empty = (value) => value === undefined || value === null || value === '' || (Array.isArray(value) && !value.length);
  const changed = Object.fromEntries(Object.entries(clean).filter(([key, value]) => !(empty(value) && empty(row[key])) && !sameValue(row[key], value)));
  if (!Object.keys(changed).length) return null;
  return { ...base, patch: changed,
    before: Object.fromEntries(Object.keys(changed).filter((key) => own(row, key)).map((key) => [key, row[key]])) };
}

export function assertCatalogSource(row, change) {
  const conflict = () => fail('source-changed', `Крыніца змянілася пасля падрыхтоўкі праўкі: ${change.collection}/${change.documentId}.`);
  if (change.action === 'create') {
    if (row) fail('already-exists', `Дакумент ужо існуе: ${change.collection}/${change.documentId}.`);
    return;
  }
  if (!row) conflict();
  const current = editableFields(row);
  const fields = change.action === 'delete' ? [...new Set([...Object.keys(current), ...Object.keys(change.before)])] : Object.keys(change.patch);
  if (fields.some((field) => own(current, field) !== own(change.before, field)
    || (own(current, field) && !sameValue(current[field], change.before[field])))) conflict();
}

const REVERSIBLE_PATCH = new Set(['sourceDraftId', 'prayerTagRefs', 'priestOnly', 'effectivePriestOnly', 'accessSchemaVersion',
  'effectiveAccessSets', 'contentHash']);

/** Change that restores the state before `change`. It is reviewed and published like any other. */
export function inverseChange(change) {
  const { schemaVersion, type, collection, documentId, action, before } = assertChange(change);
  const base = { schemaVersion, type, collection, documentId };
  if (type === 'document') {
    if (action === 'create') return { ...base, action: 'delete', before: change.set, set: {}, remove: [] };
    if (action === 'delete') return { ...base, action: 'create', before: null, set: editableFields(before), remove: [] };
    const touched = [...Object.keys(change.set), ...change.remove];
    return { ...base, action: 'update', before: change.set, set: before, remove: touched.filter((key) => !own(before, key)).sort() };
  }
  // The previous plan is taken from its published catalog, see biblePlansService.
  if (type === 'plan') fail('not-reversible', 'Папярэдні план вяртаецца ў раздзеле «Біблійныя планы».');
  if (type === 'tag') fail('not-reversible', 'Змену тэга вярніце новай зменай тэга.');
  const kept = (row) => Object.fromEntries(Object.entries(editableFields(row)).filter(([key]) => !REVERSIBLE_PATCH.has(key)));
  if (action === 'create') return { ...base, action: 'delete', before: null, patch: null };
  if (action === 'delete') return { ...base, action: 'create', before: null, patch: kept(before) };
  // Null erases the field: an empty value is not allowed everywhere (a flag, a number, an ID).
  const blank = (value) => (Array.isArray(value) ? [] : null);
  return { ...base, action: 'update', before: change.patch,
    patch: Object.fromEntries(Object.entries(change.patch).map(([key, value]) => [key, own(before, key) ? before[key] : blank(value)])) };
}

/** Order the catalog planner needs: parents first, and removed prayers before their category. */
export function catalogEdits(changes) {
  const rank = ({ collection, action }) => (action === 'delete' ? (collection === 'prayers' ? 2 : 3) : collection === 'prayerCategories' ? 0 : 1);
  return changes.filter(({ type }) => type === 'catalog').sort((a, b) => rank(a) - rank(b))
    .map(({ collection, documentId: id, action, patch }) => ({ kind: CATALOG_KIND[collection], id, action, ...(patch && { patch }) }));
}

/**
 * Which adapter of the Publisher takes a publication. Plans have their own catalog; novenas are not a part of
 * Content Release V1 and reach the apps with their next content bundle.
 */
export const RELEASE_KINDS = Object.freeze(['content', 'bible-plans', 'novenas']);
const kindOf = ({ type, collection }) => (type === 'plan' ? 'bible-plans' : collection === NOVENA_CHANGES ? 'novenas' : 'content');
export const releaseKind = (changes) => kindOf(changes[0] ?? {});
/** One publication has one kind, so a mixed choice becomes several. Only novenas do not depend on each other. */
export function splitReleases(changes) {
  return RELEASE_KINDS.flatMap((kind) => {
    const rows = changes.filter((change) => kindOf(change) === kind);
    const size = kind === 'novenas' ? EDITORIAL_LIMITS.changes : rows.length;
    return Array.from({ length: rows.length && Math.ceil(rows.length / size) }, (_, index) => rows.slice(index * size, (index + 1) * size));
  });
}

/** A plan nobody has confirmed as proofread. The Publisher refuses it as well. */
export const isDraft = ({ type, plan, review }) => type === 'plan' && Boolean(plan) && !review;

/** Rules of one publication; group members and dependent creations travel together. */
export function assertBatch(changes) {
  if (!Array.isArray(changes) || !changes.length) fail('empty-batch', 'Выберыце хаця б адну змену.');
  if (changes.length > EDITORIAL_LIMITS.changes) fail('batch-too-large', `За адну публікацыю можна перадаць не больш за ${EDITORIAL_LIMITS.changes} змен.`);
  changes.forEach(assertChange);
  const keys = new Set(changes.map(({ collection, documentId }) => changeKey(collection, documentId)));
  if (keys.size !== changes.length) fail('duplicate-change', 'У пакеце ёсць дзве змены аднаго дакумента.');
  if (new Set(changes.map(kindOf)).size > 1) fail('mixed-kinds', 'Біблійныя планы і навэнны публікуйце асобна ад іншых змен.');
  const tags = changes.filter(({ type }) => type === 'tag');
  if (tags.length > 1 || (tags.length && changes.some(({ type }) => type === 'catalog'))) {
    fail('tag-exclusive', 'Змену тэга публікуйце асобна ад іншых змен малітваў і катэгорый.');
  }
  if (new globalThis.TextEncoder().encode(JSON.stringify(changes)).length > EDITORIAL_LIMITS.bytes) {
    fail('batch-too-large', 'Пакет завялікі. Перадайце змены некалькімі публікацыямі.');
  }
  return changes;
}

/** Pending changes that must go in the same publication as `selected`: linked groups and new objects they use. */
export function missingCompanions(selected, all) {
  const keyOf = ({ collection, documentId }) => changeKey(collection, documentId);
  const chosen = new Set(selected.map(keyOf));
  const missing = new Map();
  const need = (change) => { if (change && !chosen.has(keyOf(change))) missing.set(keyOf(change), change); };
  const created = (collection, id) => all.find((row) => row.collection === collection && row.documentId === id && row.action === 'create');
  for (const change of selected) {
    if (change.group) all.filter((row) => row.group === change.group).forEach(need);
    if (change.documentId === PLAN_ORDER && change.type === 'plan') {
      [...change.order, ...change.recommendations.map(({ planId }) => planId)].forEach((id) => need(created(PLAN_COLLECTION, id)));
    }
    if (change.type !== 'catalog' || !change.patch) continue;
    const { categoryId, categoryIds = [], parentId, prayerIds = [] } = change.patch;
    [categoryId, parentId, ...(categoryIds || [])].filter(Boolean).forEach((id) => need(created('prayerCategories', id)));
    (prayerIds || []).forEach((id) => need(created('prayers', id)));
  }
  return [...missing.values()];
}
