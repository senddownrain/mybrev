import { createCipheriv, createDecipheriv, randomBytes, timingSafeEqual } from 'node:crypto';
import { Buffer } from 'node:buffer';
import {
  ACCESS_SET_ID, accessSetsV2CodeProof, generateAccessSetsV2Code, parseAccessSetsV2Code,
} from '../src/utils/accessSetsV2Code.mjs';
import { ACCESS_V2 } from '../src/utils/accessSetsV2Paths.mjs';
import { resolveAdminRole } from '../src/utils/adminAccess.js';
import { createCatalogAuthorization } from './authorization.mjs';

const validId = id => typeof id === 'string' && /^[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]{16}$/.test(id);
function validRequest(data) {
  if (data?.action === 'issue') {
    return typeof data.profileId === 'string' && ACCESS_SET_ID.test(data.profileId)
      && typeof data.prefix === 'string' && /^[a-zA-Z]{3,10}$/.test(data.prefix)
      && typeof data.label === 'string' && [...data.label].length <= 120
      && (data.replacesCodeId === undefined || validId(data.replacesCodeId));
  }
  return validId(data?.codeId) && (data.action === 'copy'
    || (data.action === 'attach' && typeof data.code === 'string' && data.code.length <= 128));
}

export function seal(key, aad, code) {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(code, 'utf8'), cipher.final()]);
  return { iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64'), tag: cipher.getAuthTag().toString('base64') };
}

export function open(key, aad, { iv, ciphertext, tag }) {
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64'), { authTagLength: 16 });
  decipher.setAAD(aad);
  decipher.setAuthTag(Buffer.from(tag, 'base64'));
  return Buffer.concat([decipher.update(ciphertext, 'base64'), decipher.final()]).toString('utf8');
}

// Neither the registry nor the activation projection contains encrypted material.
const context = (codeId, proof) => Buffer.from(`mybrev/access-original/v1/${codeId}/${proof}`);

export function createAccessCodes({ db, auth, HttpsError, appId, adminRole = resolveAdminRole, timestamp, secret }) {
  const authorize = createCatalogAuthorization({ db, auth, HttpsError, appId, adminRole, validRequest });
  const inactive = () => new HttpsError('failed-precondition', 'inactive-code');

  async function issue(tx, key, { profileId, prefix, label, replacesCodeId }) {
    const profile = await tx.get(db.collection(ACCESS_V2.profiles).doc(profileId));
    if (profile.data()?.status !== 'active') throw new HttpsError('failed-precondition', 'inactive-profile');
    const codes = db.collection(ACCESS_V2.codes);
    const previous = replacesCodeId && codes.doc(replacesCodeId);
    if (previous) {
      const old = (await tx.get(previous)).data();
      if (old?.status !== 'active' || old.profileId !== profileId) throw inactive();
    }
    const { codeId, code } = generateAccessSetsV2Code(prefix);
    const codeProof = await accessSetsV2CodeProof(parseAccessSetsV2Code(code).canonical);
    const target = codes.doc(codeId);
    // create() also prevents a collision from overwriting an existing code.
    tx.create(target, { profileId, codeProof, label, status: 'active', issuedAt: timestamp(), disabledAt: null });
    tx.create(target.collection('client').doc('profile'), { profileId });
    tx.create(target.collection('private').doc('original'), seal(key, context(codeId, codeProof), code));
    if (previous) tx.update(previous, { status: 'disabled', disabledAt: timestamp() });
    return { codeId };
  }

  async function original(tx, key, { action, codeId, code }) {
    const target = db.collection(ACCESS_V2.codes).doc(codeId);
    const record = (await tx.get(target)).data();
    if (record?.status !== 'active') throw inactive();
    const profile = await tx.get(db.collection(ACCESS_V2.profiles).doc(record.profileId));
    if (profile.data()?.status !== 'active') throw inactive();
    const ref = target.collection('private').doc('original');
    const saved = await tx.get(ref);
    const aad = context(codeId, record.codeProof);
    if (action === 'copy') {
      if (!saved.exists) return { missing: true };
      return { code: open(key, aad, saved.data()) };
    }
    const parsed = parseAccessSetsV2Code(code);
    if (parsed?.codeId !== codeId || !timingSafeEqual(
      Buffer.from(await accessSetsV2CodeProof(parsed.canonical)), Buffer.from(record.codeProof),
    )) throw new HttpsError('invalid-argument', 'code-mismatch');
    if (!saved.exists) tx.create(ref, seal(key, aad, code.trim()));
    return { attached: true };
  }

  return async request => {
    request.rawRequest?.res?.set('Cache-Control', 'private, no-store');
    try {
      await authorize(request, { mark() {} });
      const value = secret();
      if (!/^[a-fA-F0-9]{64}$/.test(value)) throw new HttpsError('unavailable', 'key-unavailable');
      const key = Buffer.from(value, 'hex');
      const { uid } = request.auth;
      return await db.runTransaction(async tx => {
        const role = (await tx.get(db.collection('admins').doc(uid))).data();
        if (!adminRole(uid, role)) throw new HttpsError('permission-denied', 'permission-denied');
        return request.data.action === 'issue' ? issue(tx, key, request.data) : original(tx, key, request.data);
      });
    } catch (error) {
      // Do not propagate SDK errors, causes, request data or cryptographic diagnostics.
      if (error instanceof HttpsError) throw new HttpsError(error.code, error.message);
      throw new HttpsError('internal', 'access-code-failed');
    }
  };
}
