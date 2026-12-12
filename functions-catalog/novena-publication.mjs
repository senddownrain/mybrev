import { createHash } from 'node:crypto';
import { CatalogError, validCatalogId } from '../src/utils/accessSetsV2Policy.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { assertDocumentContent, POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { NOVENA_COLLECTION, NOVENA_DRAFTS_COLLECTION, pickDefinition, publicationErrors, validateShape } from '../src/utils/novena/document.mjs';
import { publicationDocument, stableJson } from '../src/utils/novena/drafts.mjs';
import { publicPrayerRows } from '../src/utils/publicPrayerCatalog.mjs';

const fail = (code) => { throw new CatalogError(code); };
const rows = (snapshots) => snapshots.filter((snapshot) => snapshot.exists)
  .map((snapshot) => ({ ...snapshot.data(), id: snapshot.id }));

export function novenaDraftDigest(value) {
  return value == null ? null : createHash('sha256')
    .update(stableJson({ ...pickDefinition(value), blockers: value.blockers || [],
      everPublished: value.everPublished === true, importHash: value.importHash ?? null })).digest('hex');
}

// Only this operation is exposed. Collection names, bookkeeping and versions
// come from the server. No client-supplied storage paths or metadata are written.
export function createNovenaPublication({ db, authorize, serverTimestamp }) {
  return async function publish(request, diagnostic) {
    await authorize(request, diagnostic);
    const data = request.data;
    const { definition, expectedDraftDigest, policyVersion } = data;
    if (data.action !== 'save' || Object.keys(data).some((key) => !['action', 'definition', 'expectedDraftDigest', 'policyVersion'].includes(key))
      || policyVersion !== POLICY_VERSION || (expectedDraftDigest !== null
        && (typeof expectedDraftDigest !== 'string' || !/^[a-f0-9]{64}$/u.test(expectedDraftDigest)))
      || validateShape(definition).length || !validCatalogId(definition.novenaId) || definition.status !== 'draft'
      || definition.title.length > 200 || !Number.isSafeInteger(definition.durationDays) || definition.durationDays < 1
      || definition.durationDays > 31 || definition.days.length !== definition.durationDays) fail('novena-request-invalid');

    const uid = request.auth.uid;
    const id = definition.novenaId;
    const ids = [...new Set([id, ...[...definition.template, ...definition.days.flatMap((day) => day.blocks)]
      .filter((block) => block.type === 'prayer' || block.type === 'section').map((block) => block.prayerId)])];
    if (ids.length > 100 || ids.some((prayerId) => !validCatalogId(prayerId))) fail('novena-request-invalid');
    const ref = (collection, key) => db.collection(collection).doc(key);
    const draftRef = ref(NOVENA_DRAFTS_COLLECTION, id);
    const publishedRef = ref(NOVENA_COLLECTION, id);
    const publicRefs = ids.map((key) => ref('prayers', key));
    const privateRefs = ['protectedPrayers', 'priestProtectedPrayers'].flatMap((collection) => ids.map((key) => ref(collection, key)));

    diagnostic.mark('save', 'commit');
    const expected = await db.runTransaction(async (transaction) => {
      const admin = await transaction.get(ref('admins', uid));
      if (!resolveAdminRole(uid, admin.data())) fail('permission-denied');
      const [stored, current] = await transaction.getAll(draftRef, publishedRef);
      const original = stored.data();
      if (novenaDraftDigest(original) !== expectedDraftDigest) fail('draft-conflict');
      if (original?.blockers?.length) fail('novena-publication-blocked');

      const found = await transaction.getAll(...publicRefs, ...privateRefs);
      const categories = await transaction.get(db.collection('prayerCategories'));
      const legacyCategories = await transaction.get(db.collection('priestProtectedCategories'));
      const canonicalCategories = await transaction.get(db.collection('protectedCategories'));
      const { prayers } = publicPrayerRows({ prayers: rows(found.slice(0, publicRefs.length)),
        protectedPrayers: rows(found.slice(publicRefs.length)), categories: rows(categories.docs),
        protectedCategories: rows([...legacyCategories.docs, ...canonicalCategories.docs]) });
      const publicPrayers = new Map(prayers.map((prayer) => [prayer.id, prayer]));
      const edited = { ...definition, contentVersion: original?.contentVersion ?? 1, everPublished: original?.everPublished === true };
      const prior = current.data();
      const published = publicationDocument(edited, prior ?? null);
      if (!Number.isSafeInteger(published.contentVersion) || published.contentVersion < 1
        || ids.some((key) => !publicPrayers.has(key)) || publicationErrors(published, publicPrayers).length) fail('novena-publication-blocked');
      assertDocumentContent(NOVENA_COLLECTION, published, { stage: 'publish', policyVersion });
      const draft = { ...published, status: 'draft', everPublished: true, blockers: [], updatedBy: uid,
        ...(typeof original?.importHash === 'string' && { importHash: original.importHash }) };
      if (!prior || stableJson(prior) !== stableJson(published)) transaction.set(publishedRef, published);
      transaction.set(draftRef, { ...draft, updatedAt: serverTimestamp() });
      return { draft, published };
    });

    diagnostic.mark('save', 'readback');
    const [stored, publicSnapshot] = await db.getAll(draftRef, publishedRef);
    const { updatedAt, ...draft } = stored.data() ?? {};
    if (!updatedAt || stableJson(draft) !== stableJson(expected.draft)
      || stableJson(publicSnapshot.data()) !== stableJson(expected.published)) fail('novena-readback-unconfirmed');
    return { contentVersion: expected.published.contentVersion };
  };
}
