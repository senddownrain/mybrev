import { ref } from 'vue';
import { doc as activationDoc, serverTimestamp as activationTimestamp, updateDoc as activationUpdate, runTransaction, getDoc as activationGet } from 'firebase/firestore/lite';
import { getPriestEditorWriteDb } from '@/plugins/priestFirebase';
import { assertFirestoreQuotaAvailable, firestoreActionError, onFirestoreQuotaBlocked, resetFirestoreQuota } from '@/utils/firestoreErrors.mjs';
import { quotaSafeTransaction } from '@/utils/retry';
import { loadS2Help, publicDevice, s2Session, startS2Access } from './s2AccessFirebase';

export { publicDevice };
export const accessSetsSession = s2Session.access;
export const clearPrivateSession = s2Session.clearPrivateSession;
export const activatePriestAccess = s2Session.activate;
export const disablePriestAccess = s2Session.disable;
export async function checkPriestAccess() {
  const { active, device } = await s2Session.check();
  return { active, ...(device && { device }) };
}
export function startPriestAccess() {
  startS2Access();
  return checkPriestAccess();
}
onFirestoreQuotaBlocked(clearPrivateSession);

const helpText = ref('');
export const priestAccess = Object.freeze({
  get active() { return accessSetsSession.legacyActive; },
  get checked() { return accessSetsSession.checked; },
  get revision() { return accessSetsSession.revision; },
  get helpText() { return helpText.value; },
});
export async function loadPriestHelp() { helpText.value = await loadS2Help(); }

async function guardedRead(read, operation) {
  try { assertFirestoreQuotaAvailable(); return await read(); }
  catch (error) { throw firestoreActionError(error, operation); }
}
export async function getPriestHelpText() {
  const db = await getPriestEditorWriteDb();
  return (await guardedRead(() => activationGet(activationDoc(db, 'priestAccess', 'settings')), 'settings-read')).data()?.helpText || '';
}
export async function savePriestHelp(helpText) {
  resetFirestoreQuota();
  const db = await getPriestEditorWriteDb();
  const reference = activationDoc(db, 'priestAccess', 'settings');
  const text = String(helpText || '').trim().slice(0, 1000);
  try { return await quotaSafeTransaction(runTransaction, db, async (transaction) => {
    const previous = (await transaction.get(reference)).data();
    if (previous) transaction.update(reference, { helpText: text });
    else transaction.set(reference, { activeCodeProof: '', changedAt: null, helpText: text });
    // Public projection contains only the administrator's contact/instruction.
    transaction.set(activationDoc(db, 'priestAccessPublic', 'help'), { helpText: text });
    return { helpText: text };
  }); } catch (error) { throw firestoreActionError(error, 'help-transaction'); }
}
export async function updatePriestDevice(id, input) {
  resetFirestoreQuota();
  const db = await getPriestEditorWriteDb();
  try { await activationUpdate(activationDoc(db, 'priestDeviceGrants', id), input.revoke ? { status: 'revoked', revokedAt: activationTimestamp() } : { label: String(input.label || '').trim().slice(0, 120) }); }
  catch (error) { throw firestoreActionError(error, 'device-update'); }
}
