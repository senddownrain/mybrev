import { assertDocumentContent, POLICY_VERSION } from '../../../src/utils/contentPolicy/documents.mjs';
import { validatePublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';

// Accept the public projection only. The caller establishes complete guards
// before projecting. This check grants eligibility to these exact bytes.
export function assertPublicPrayerCandidate(catalog) {
  validatePublicPrayerCatalog(catalog);
  let checkedFields = 0;
  for (const prayer of catalog.prayers) {
    checkedFields += assertDocumentContent('prayers', prayer, { stage: 'publish' }).checkedFields;
  }
  for (const comment of Object.values(catalog.categoryComments ?? {})) {
    checkedFields += assertDocumentContent('prayerCategories', { comment }, { stage: 'publish' }).checkedFields;
  }
  if (!checkedFields) throw new Error('Public content candidate has no checked fields');
  return { policyVersion: POLICY_VERSION, checkedFields };
}
