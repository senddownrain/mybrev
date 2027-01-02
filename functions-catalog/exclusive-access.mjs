import { createHash, hkdfSync, randomUUID, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import { ACCESS_V2, exclusiveRoot, exclusiveId as validId } from '../src/utils/accessSetsV2Paths.mjs';
import { generateAccessSetsV2Code, accessSetsV2CodeProof, parseAccessSetsV2Code } from '../src/utils/accessSetsV2Code.mjs';
import { assertDocumentContent } from '../src/utils/contentPolicy/documents.mjs';
import { PRAYER_TEXT_FORMAT } from '../src/utils/prayerMarkdown.js';
import { createCatalogAuthorization } from './authorization.mjs';
import { open, seal } from './access-codes.mjs';

const scope = 'superadmin_only';
const owner = 'senddownrain@gmail.com';
const kinds = ['prayers', 'categories'];
const validCode = id => typeof id === 'string' && /^[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]{16}$/.test(id);
const newId = () => 'sx-' + randomUUID().replaceAll('-', '');
const aad = ref => Buffer.from('mybrev/exclusive/v1/' + ref.path);
const dataOf = async (tx, ref) => (await tx.get(ref)).data();
const short = value => typeof value === 'string' && !!value.trim() && value.length <= 120;
const ids = list => Array.isArray(list) && list.every(validId) && new Set(list).size === list.length;

// The V2 owner projection doubles as a compact ID-only index. A change of
// membership also changes the set ID, so both offline clients prune old rows.
function projection(profile, rows) {
  const prayers = new Set(profile.prayers);
  const categories = profile.categories.filter(id => rows.categories.get(id)?.published);
  for (const id of categories) {
    for (const prayer of rows.categories.get(id).prayerIds) prayers.add(prayer);
  }
  return {
    revision: profile.revision, allowedSets: [profile.id + '-' + profile.revision],
    categories: categories.sort(), prayers: [...prayers].filter(id => rows.prayers.get(id)?.published).sort(),
  };
}

export function createExclusiveAccess({ db, auth, HttpsError, appId, readerAppIds = [appId], adminRole, timestamp, secret }) {
  const authorize = createCatalogAuthorization({ db, auth, appId, HttpsError, adminRole, validRequest: () => true });
  const col = name => db.collection(exclusiveRoot + ACCESS_V2[name]);
  const projectionRef = id => col('profiles').doc(id).collection('client').doc('entitlements');
  const deny = () => { throw new HttpsError('permission-denied', 'permission-denied'); };
  const require = condition => {
    if (!condition) throw new HttpsError('invalid-argument', 'invalid-exclusive-request');
  };
  const checkVersion = (before, input) => {
    if (Number(before?.revision ?? 0) !== input.revision || (!!input.id !== !!before)) {
      throw new HttpsError('aborted', 'edit-conflict');
    }
  };

  async function device(tx, key, uid, input) {
    const mode = await dataOf(tx, db.doc('priestContentControl/accessSetsV2'));
    if (mode?.mode !== 'canonical') deny();
    const ref = col('grants').doc(uid);
    const grant = await dataOf(tx, ref);
    const activating = input.action === 'activate';
    const codeId = activating ? input.codeId : grant?.codeId;
    if (!validCode(codeId)) deny();
    const codeRef = col('codes').doc(codeId);
    const code = await dataOf(tx, codeRef);
    if (code?.status !== 'active') deny();
    const profileId = code.profileId;
    const profile = await dataOf(tx, col('profiles').doc(profileId));
    if (profile?.status !== 'active') deny();
    if (activating) {
      const claim = db.collection(ACCESS_V2.claims).doc(uid);
      const proof = input.activationProof;
      const used = Number(code.activations);
      if (grant || typeof proof !== 'string' || !/^[a-f0-9]{64}$/.test(proof)
        || !timingSafeEqual(Buffer.from(proof), Buffer.from(code.codeProof))
        || (code.expiresAt && code.expiresAt.toMillis() <= Date.now())
        || (code.maxActivations && used >= Number(code.maxActivations))
        || (await tx.get(claim)).exists || (await tx.get(db.collection(ACCESS_V2.grants).doc(uid))).exists) deny();
      const { deviceName, client, platform } = input;
      require(short(deviceName) && short(platform) && ['Web', 'Flutter'].includes(client));
      // Shared V2 claim prevents a second registration through the ordinary batch.
      tx.create(claim, { uid, codeId, activationProof: proof, createdAt: timestamp() });
      tx.create(ref, { uid, codeId, profileId, deviceName, client, platform, label: '', status: 'active',
        activatedAt: timestamp(), lastActiveAt: timestamp(), revokedAt: null });
      tx.update(codeRef, { activations: used + 1 });
      return { codeId };
    }
    const { kind, id } = input;
    if (grant?.uid !== uid || grant.status !== 'active' || grant.profileId !== profileId
      || !validId(id) || !kinds.includes(kind)) deny();
    const index = await dataOf(tx, projectionRef(profileId));
    if (!index?.[kind].includes(id) || Number(index.revision) !== Number(profile.revision)) deny();
    const item = col(kind).doc(id);
    const record = await dataOf(tx, item);
    if (!record?.published) deny();
    const name = open(key, aad(item), record.name);
    const payload = kind === 'categories'
      ? { name, prayerIds: record.prayerIds.filter(value => index.prayers.includes(value)), order: 0 }
      : { title: name, text: await readText(tx, key, item), textFormat: PRAYER_TEXT_FORMAT, textFormatVersion: 1 };
    const sets = index.allowedSets;
    const row = { ...payload, id, tags: [], accessLevel: scope, accessSchemaVersion: 2,
      accessSets: sets, effectiveAccessSets: sets };
    return { ...row, contentHash: createHash('sha256').update(JSON.stringify(row)).digest('hex') };
  }

  async function readText(tx, key, item) {
    const ref = item.collection('private').doc('text');
    return open(key, aad(ref), await dataOf(tx, ref));
  }

  async function registry(tx, key, input) {
    if (input.action === 'issue') {
      const { profileId, expiresAt, maxActivations, label } = input;
      require(validId(profileId) && short(label)
        && (expiresAt === null || (Number.isSafeInteger(expiresAt) && expiresAt > Date.now() && expiresAt < 253402300800000))
        && (maxActivations === null || (Number.isSafeInteger(maxActivations) && maxActivations > 0)));
      require((await dataOf(tx, col('profiles').doc(profileId)))?.status === 'active');
      const { code, codeId } = generateAccessSetsV2Code('EXCLUSIVE');
      const codeProof = await accessSetsV2CodeProof(parseAccessSetsV2Code(code).canonical);
      const ref = col('codes').doc(codeId);
      const original = ref.collection('private').doc('original');
      tx.create(ref, { profileId, codeProof, label, status: 'active', issuedAt: timestamp(), disabledAt: null,
        expiresAt: expiresAt ? new Date(expiresAt) : null, maxActivations, activations: 0 });
      tx.create(original, seal(key, aad(original), code));
      return { codeId };
    }
    if (input.action === 'revokeDevice') {
      require(short(input.uid) && !input.uid.includes('/'));
      const ref = col('grants').doc(input.uid);
      require((await dataOf(tx, ref))?.status === 'active');
      tx.update(ref, { status: 'revoked', revokedAt: timestamp() });
      return { revoked: true };
    }
    require(validCode(input.codeId));
    const ref = col('codes').doc(input.codeId);
    const code = await dataOf(tx, ref);
    require(code?.status === 'active');
    if (input.action === 'disable') {
      tx.update(ref, { status: 'disabled', disabledAt: timestamp() });
      return { disabled: true };
    }
    require(input.action === 'copy' && (await dataOf(tx, col('profiles').doc(code.profileId)))?.status === 'active');
    const original = ref.collection('private').doc('original');
    return { code: open(key, aad(original), await dataOf(tx, original)) };
  }

  async function manage(tx, key, input) {
    const { action, kind } = input;
    if (action === 'editor') {
      require(validId(input.id));
      return { text: await readText(tx, key, col('prayers').doc(input.id)) };
    }
    if (!['list', 'save', 'delete'].includes(action)) return registry(tx, key, input);
    const rows = {};
    for (const name of [...kinds, 'profiles']) {
      const snapshot = await tx.get(col(name).limit(501));
      if (snapshot.size > (name === 'profiles' ? 200 : 500)) throw new HttpsError('resource-exhausted', 'catalog-limit');
      rows[name] = new Map(snapshot.docs.map(doc => {
        const data = doc.data();
        return [doc.id, { ...data, id: doc.id, revision: Number(data.revision), name: open(key, aad(doc.ref), data.name) }];
      }));
    }
    if (action === 'list') {
      const codes = await tx.get(col('codes'));
      const devices = await tx.get(col('grants'));
      return {
        prayers: [...rows.prayers.values()], categories: [...rows.categories.values()], profiles: [...rows.profiles.values()],
        codes: codes.docs.map(doc => {
          const data = doc.data();
          return { id: doc.id, label: data.label, profileId: data.profileId, status: data.status,
            expiresAt: data.expiresAt?.toMillis() ?? null, maxActivations: Number(data.maxActivations) || null,
            activations: Number(data.activations) };
        }),
        devices: devices.docs.map(doc => {
          const { uid, deviceName, codeId, status } = doc.data();
          return { uid, deviceName, codeId, status };
        }),
      };
    }
    require([...kinds, 'profiles'].includes(kind) && (!input.id || validId(input.id)));
    const id = input.id || newId();
    const before = rows[kind].get(id);
    checkVersion(before, input);
    const affectedBooks = new Set([...rows.categories.values()]
      .filter(book => book.prayerIds.includes(id)).map(book => book.id));
    const ref = col(kind).doc(id);
    const body = ref.collection('private').doc('text');
    if (action === 'delete') {
      require(before && kinds.includes(kind));
      rows[kind].delete(id);
      tx.delete(ref);
      if (kind === 'prayers') {
        tx.delete(body);
        for (const category of rows.categories.values()) {
          if (!category.prayerIds.includes(id)) continue;
          category.prayerIds = category.prayerIds.filter(value => value !== id);
          tx.update(col('categories').doc(category.id), { prayerIds: category.prayerIds, revision: category.revision + 1 });
        }
      }
    } else {
      require(short(input.name) && !/[<>]/.test(input.name) && input.accessLevel === scope);
      if (!before && rows[kind].size >= (kind === 'profiles' ? 200 : 500)) throw new HttpsError('resource-exhausted', 'catalog-limit');
      const row = { name: input.name.trim(), accessLevel: scope, revision: input.revision + 1 };
      if (kind === 'profiles') {
        require(before?.status !== 'revoked' && ['active', 'disabled', 'revoked'].includes(input.status));
        row.status = input.status;
        for (const k of kinds) {
          require(ids(input[k]) && input[k].every(value => rows[k].has(value)));
          row[k] = input[k];
        }
        require(row.status !== 'active' || row.prayers.length + row.categories.length > 0);
      } else {
        require(typeof input.published === 'boolean');
        row.published = input.published;
        if (kind === 'categories') {
          require(ids(input.prayerIds) && input.prayerIds.every(value => rows.prayers.has(value)));
          row.prayerIds = input.prayerIds;
        } else {
          require(typeof input.text === 'string' && input.text.trim() && Buffer.byteLength(input.text) <= 500000);
          const content = { text: input.text, textFormat: PRAYER_TEXT_FORMAT };
          if (!assertSafe(content, row.published)) throw new HttpsError('invalid-argument', 'invalid-content');
          tx.set(body, seal(key, aad(body), input.text));
        }
      }
      rows[kind].set(id, { ...row, id });
      tx.set(ref, { ...row, name: seal(key, aad(ref), row.name) });
    }
    for (const profile of rows.profiles.values()) {
      if (kind === 'profiles' && profile.id !== id) continue;
      if (kind !== 'profiles') {
        if (!profile[kind].includes(id)
          && !(kind === 'prayers' && profile.categories.some(book => affectedBooks.has(book)))) continue;
        if (action === 'delete') profile[kind] = profile[kind].filter(value => value !== id);
        profile.revision++;
        tx.update(col('profiles').doc(profile.id), { revision: profile.revision,
          prayers: profile.prayers, categories: profile.categories });
      }
      tx.set(projectionRef(profile.id), projection(profile, rows));
    }
    return { id };
  }

  return async request => {
    request.rawRequest?.res?.set('Cache-Control', 'private, no-store');
    try {
      const input = request.data;
      const uid = request.auth?.uid;
      const reader = ['activate', 'read'].includes(input?.action);
      if (!uid || !request.app?.appId || input?.scope !== scope) deny();
      if (reader) {
        if (!readerAppIds.includes(request.app.appId) || request.auth.token?.firebase?.sign_in_provider !== 'anonymous') deny();
      } else {
        const current = await authorize(request, { mark() {} });
        if (current.email_verified !== true || current.email?.toLowerCase() !== owner) deny();
        // An ID token can outlive an email change. Confirm the current Auth record as well.
        const user = await auth.getUser(uid);
        if (user.disabled || !user.emailVerified || user.email?.toLowerCase() !== owner) deny();
      }
      const value = secret();
      if (!/^[a-fA-F0-9]{64}$/.test(value)) throw new HttpsError('unavailable', 'key-unavailable');
      const key = Buffer.from(hkdfSync('sha256', Buffer.from(value, 'hex'), '', 'mybrev/access-exclusive/v1', 32));
      return await db.runTransaction(async tx => {
        if (reader) return device(tx, key, uid, input);
        const role = await dataOf(tx, db.collection('admins').doc(uid));
        if (!['admin', 'superadmin'].includes(role?.role)) deny();
        if (input.action === 'capability') return { authorized: true };
        return manage(tx, key, input);
      });
    } catch (error) {
      if (error instanceof HttpsError) throw new HttpsError(error.code, error.message);
      throw new HttpsError('internal', 'exclusive-access-failed');
    }
  };
}

function assertSafe(content, published) {
  try {
    assertDocumentContent('prayers', content, { stage: published ? 'publish' : 'write' });
    return true;
  } catch { return false; }
}
