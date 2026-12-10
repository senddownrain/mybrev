import { DAY_EDITOR_FIELDS } from '../../constants/days.js';
import { CatalogError } from '../accessSetsV2Policy.mjs';
import { validPrayerCategoryCommentFields } from '../prayerCategoryComment.mjs';
import { PRAYER_TEXT_FORMAT } from '../prayerMarkdown.js';
import { checkContent, POLICY_VERSION } from './node.mjs';

export { POLICY_VERSION };
const prayerFormats = new Set(['', 'html', 'legacy-html', PRAYER_TEXT_FORMAT]);
const liturgicalKinds = new Set(['days', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums']);
const officeFields = new Set([...DAY_EDITOR_FIELDS.filter(field => !field.startsWith('_') && field !== 'allowedAlleluia'), 'comment']);
const objectValue = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

// For release patch paths, unknown fields must be registered before they can
// be included. This registry is independent of the public projection/schema.
function officeField(path) {
  const parts = path.split('.');
  if (parts.length === 1) return officeFields.has(parts[0]);
  return parts.length === 3 && parts[0] === 'seasonalVariants'
    && /^[A-Za-z0-9_-]+$/u.test(parts[1]) && officeFields.has(parts[2]);
}

export function checkDocumentContent(kind, record, { stage, policyVersion = POLICY_VERSION, fields } = {}) {
  const diagnostics = [];
  const deny = (code, path) => diagnostics.push({ code, path, level: 'error' });
  let checkedFields = 0;
  const check = (path, value, profile, type = 'html', options) => {
    checkedFields++;
    const result = checkContent({ type, value, path }, { stage, profile, policyVersion, ...options });
    if (result?.ok !== true || result.policyVersion !== policyVersion) {
      if (result?.policyVersion === policyVersion && result.diagnostics?.length) diagnostics.push(...result.diagnostics);
      else deny('validator-failed', path);
    }
  };
  if (!objectValue(record) || !['write', 'publish'].includes(stage) || policyVersion !== POLICY_VERSION) {
    deny('context-invalid', '');
  } else if (liturgicalKinds.has(kind)) {
    const registered = fields ?? [...officeFields].filter(path => Object.hasOwn(record, path));
    for (const path of registered) {
      if (!officeField(path)) deny('field-unregistered', '');
      else check(path, path.split('.').reduce((value, part) => value?.[part], record), 'liturgical');
    }
    if (!fields && record.seasonalVariants !== undefined) {
      if (!objectValue(record.seasonalVariants)) deny('input-invalid', 'seasonalVariants');
      else for (const [season, variant] of Object.entries(record.seasonalVariants)) {
        if (!/^[A-Za-z0-9_-]+$/u.test(season) || !objectValue(variant)) deny('input-invalid', 'seasonalVariants');
        else for (const field of officeFields) if (Object.hasOwn(variant, field)) {
          check(`seasonalVariants.${season}.${field}`, variant[field], 'liturgical');
        }
      }
    }
    if (!checkedFields && !diagnostics.length) deny('field-unregistered', '');
  } else if (fields !== undefined) {
    // A prayer or category must be validated as a complete final record.
    deny('context-invalid', '');
  } else if (kind === 'prayers') {
    const markdownFormat = record.textFormat ?? '';
    const version = record.textFormatVersion;
    if (!prayerFormats.has(markdownFormat)) deny('format-unsupported', 'textFormat');
    if (version != null && version !== 1 && version !== 1n) deny('format-unsupported', 'textFormatVersion');
    const options = { markdownFormat, markdownOptions: { verse: Array.isArray(record.tags) && record.tags.includes('Спевы') } };
    if (Object.hasOwn(record, 'text')) check('text', record.text, 'prayer', 'markdown', options);
    if (record.textVersions !== undefined) {
      if (!objectValue(record.textVersions)) deny('input-invalid', 'textVersions');
      else for (const [language, value] of Object.entries(record.textVersions)) {
        if (!/^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8}){0,3}$/u.test(language)) deny('input-invalid', 'textVersions');
        else check(`textVersions.${language}`, value, 'prayer', 'markdown', options);
      }
    }
    if (!checkedFields) deny('input-invalid', 'text');
    for (const field of ['source', 'sourceBook']) if (Object.hasOwn(record, field)) {
      check(field, record[field], 'source', 'markdown', { markdownFormat: '' });
    }
  } else if (kind === 'prayerCategories') {
    if (!validPrayerCategoryCommentFields(record.comment)) deny('input-invalid', 'comment');
    else if (typeof record.comment?.content === 'string') {
      check('comment.content', record.comment.content, 'category-comment', 'markdown', {
        markdownOptions: { normalizeLegacy: false },
      });
    }
  } else {
    deny('document-unregistered', '');
  }
  return { ok: diagnostics.length === 0, policyVersion: POLICY_VERSION, checkedFields, diagnostics };
}

export function assertDocumentContent(kind, record, options) {
  const result = checkDocumentContent(kind, record, options);
  if (!result.ok) {
    const error = new CatalogError('content-policy-rejected');
    error.diagnostics = result.diagnostics.slice(0, 10);
    throw error;
  }
  return result;
}
