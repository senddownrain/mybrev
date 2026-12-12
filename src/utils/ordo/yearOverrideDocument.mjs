/**
 * Stored body of a `liturgicalYearOverrides` document. Pure: shared by the Web
 * admin service and the trusted C2.3 candidate so both store the same fields.
 */
import { normalizeYearOverride, validateYearOverride } from './yearOverrides.js';

export const YEAR_OVERRIDE_STORED_FIELDS = Object.freeze(['year', 'scope', 'dioceseId', 'targetCelebrationId', 'action',
  'originalDate', 'computedDate', 'effectiveDate', 'from', 'to', 'rank', 'color', 'celebration', 'rule',
  'reason', 'sourceNote', 'source', 'status', 'transferRule', 'transferCase', 'rankEvidence', 'generator', 'enabled']);

/**
 * Document body of a draft: canonical fields only, no empty values. `from` /
 * `to` are written as mirrors of `originalDate` / `effectiveDate` for app
 * builds that predate the canonical schema.
 */
export function yearOverrideDocument(draft) {
  const canonical = normalizeYearOverride(draft);
  const data = {};
  YEAR_OVERRIDE_STORED_FIELDS.forEach((field) => {
    const value = canonical[field];
    if (value === undefined || value === null || value === '') return;
    data[field] = field === 'year' ? Number(value) : value;
  });
  if (data.scope !== 'diocese') delete data.dioceseId;
  data.enabled = draft.enabled !== false;
  return data;
}

/** Validation errors of a stored body, including the editor's required reason. */
export function yearOverrideErrors(data) {
  const errors = validateYearOverride(data);
  if (!String(data.reason || '').trim()) errors.push('reason is required');
  return errors;
}
