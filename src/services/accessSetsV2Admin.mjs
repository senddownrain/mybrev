import { doc, runTransaction, serverTimestamp, setDoc, setLogLevel, updateDoc } from 'firebase/firestore/lite';
import { ACCESS_SET_ID } from '../utils/accessSetsV2Code.mjs';
import {
  ACCESS_V2, accessV2Error, accessV2ProfileProjection, revokeAccessV2Grant,
} from './accessSetsV2Gateway.mjs';

const codeIdPattern = /^[ABCDEFGHJKLMNPQRSTUVWXYZ2-9]{16}$/;
const codeDisabled = () => ({ status: 'disabled', disabledAt: serverTimestamp() });

function assertId(id, errorCode) {
  if (typeof id !== 'string' || !ACCESS_SET_ID.test(id)) throw accessV2Error(errorCode);
}

function expectName(name) {
  if (typeof name !== 'string' || !name.trim() || [...name].length > 120) {
    throw accessV2Error('invalid-name');
  }
}

// Keep plaintext out of reactive component state, even on clipboard failure.
export async function copyAccessCode(client, codeId, clipboard, isCurrent, Item = globalThis.ClipboardItem) {
  const pending = client.copyCode(codeId);
  const outcome = result => {
    if (!isCurrent()) return 'stale';
    if (result?.missing) return 'missing';
    if (!result?.code) throw accessV2Error('unavailable');
    return 'code';
  };
  const writePlain = async () => {
    const result = await pending;
    const state = outcome(result);
    if (state !== 'code') return state === 'stale' ? undefined : state;
    try {
      await clipboard.writeText(result.code);
      return 'copied';
    } catch {
      throw accessV2Error('clipboard-unavailable');
    }
  };
  if (typeof Item !== 'function' || typeof clipboard?.write !== 'function') {
    if (typeof clipboard?.writeText !== 'function') {
      await pending;
      throw accessV2Error('clipboard-unavailable');
    }
    return writePlain();
  }
  // Safari accepts a clipboard write only while the click lasts, and the code
  // arrives after it: the write starts now with the text still pending.
  let state;
  const text = pending.then(result => {
    state = outcome(result);
    if (state !== 'code') throw new Error(state);
    return new globalThis.Blob([result.code], { type: 'text/plain' });
  });
  text.catch(() => {});
  try {
    await clipboard.write([new Item({ 'text/plain': text })]);
    return 'copied';
  } catch {
    // A failed request or a missing original is the answer, not the clipboard.
    await pending;
    if (state === 'stale') return undefined;
    if (state === 'missing') return 'missing';
    if (typeof clipboard.writeText !== 'function') throw accessV2Error('clipboard-unavailable');
    return writePlain();
  }
}

// Use the primary admin app for both Lite and the App Check protected callable.
export function createAccessSetsV2Admin(db, invokeCode) {
  // Code proofs must also stay out of failed administrative write logs.
  setLogLevel('silent');

  async function saveSet(setId, { name }) {
    assertId(setId, 'invalid-set');
    expectName(name);
    return setDoc(doc(db, ACCESS_V2.sets, setId), { name, status: 'active', updatedAt: serverTimestamp() });
  }

  async function saveProfile(profileId, { name, allowedSets, status }, expectedRevision = 0) {
    assertId(profileId, 'invalid-profile');
    expectName(name);
    if (!['active', 'disabled', 'revoked'].includes(status)) throw accessV2Error('invalid-status');
    if (!Array.isArray(allowedSets) || new Set(allowedSets).size !== allowedSets.length) {
      throw accessV2Error('invalid-sets');
    }
    for (const id of allowedSets) assertId(id, 'invalid-set');
    const setIds = [...allowedSets].sort();

    const target = doc(db, ACCESS_V2.profiles, profileId);
    return runTransaction(db, async tx => {
      const current = (await tx.get(target)).data();
      if ((current?.revision ?? 0) !== expectedRevision) throw accessV2Error('stale-profile');
      if (current?.status === 'revoked') throw accessV2Error('profile-revoked');
      if (!current && status !== 'active') throw accessV2Error('invalid-status');
      const sets = await Promise.all(setIds.map(id => tx.get(doc(db, ACCESS_V2.sets, id))));
      if (sets.some(set => set.data()?.status !== 'active')) throw accessV2Error('unknown-set');

      const projection = { allowedSets: setIds, revision: expectedRevision + 1 };
      tx.set(target, { ...projection, name, status, updatedAt: serverTimestamp() });
      tx.set(accessV2ProfileProjection(db, profileId), projection);
      return projection.revision;
    });
  }

  async function issueCode({ profileId, prefix, label = '', replacesCodeId }) {
    assertId(profileId, 'invalid-profile');
    if (replacesCodeId !== undefined
      && (typeof replacesCodeId !== 'string' || !codeIdPattern.test(replacesCodeId))) {
      throw accessV2Error('invalid-code-id');
    }
    if (typeof label !== 'string' || [...label].length > 120) throw accessV2Error('invalid-label');

    return invokeCode({ action: 'issue', profileId, prefix, label, ...(replacesCodeId && { replacesCodeId }) });
  }

  async function disableCode(codeId) {
    if (typeof codeId !== 'string' || !codeIdPattern.test(codeId)) throw accessV2Error('invalid-code-id');
    await updateDoc(doc(db, ACCESS_V2.codes, codeId), codeDisabled());
  }

  return {
    saveSet, saveProfile, issueCode, disableCode,
    copyCode: codeId => invokeCode({ action: 'copy', codeId }),
    attachCode: (codeId, code) => invokeCode({ action: 'attach', codeId, code }),
    revokeDevice: uid => revokeAccessV2Grant(db, uid),
  };
}
