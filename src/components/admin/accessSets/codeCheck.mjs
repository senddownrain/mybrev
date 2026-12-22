import { accessSetsV2CodeProof, parseAccessSetsV2Code } from '../../../utils/accessSetsV2Code.mjs';
import { normalizeCode } from '../../../utils/priestCode.mjs';

// Local comparison of a saved code with the registry. It only reads the record
// named by the code ID; neither the code nor its proof is sent, stored or returned.
export async function checkSavedCode(input, readCode) {
  const parsed = parseAccessSetsV2Code(input);
  if (!parsed) return { result: normalizeCode(input) ? 'legacy' : 'invalid' };
  const record = await readCode(parsed.codeId);
  if (!record || record.codeProof !== await accessSetsV2CodeProof(parsed.canonical)) {
    return { result: 'mismatch' };
  }
  return { result: 'match', id: parsed.codeId, profileId: record.profileId, status: record.status };
}
