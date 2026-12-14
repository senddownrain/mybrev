import { DAY_EDITOR_FIELDS } from '../../constants/days.js';
import { CatalogError } from '../accessSetsV2Policy.mjs';
import { validPrayerCategoryCommentFields } from '../prayerCategoryComment.mjs';
import { PRAYER_TEXT_FORMAT } from '../prayerMarkdown.js';
import { isValidFieldRule } from '../ordo/fieldRules.js';
import { checkContent, POLICY_VERSION } from './node.mjs';

export { POLICY_VERSION };
const prayerFormats = new Set(['', 'html', 'legacy-html', PRAYER_TEXT_FORMAT]);
const liturgicalKinds = new Set(['days', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums']);
const officeFields = new Set([...DAY_EDITOR_FIELDS.filter(field => !field.startsWith('_')
  && !['allowedAlleluia', 'officeOfReadingsTeDeum'].includes(field)), 'comment']);
const seasons = new Set(['advent', 'christmas', 'lent', 'easter']);
const objectValue = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

// For release patch paths, unknown fields must be registered before they can
// be included. This registry is independent of the public projection/schema.
function officeField(path) {
  const parts = path.split('.');
  if (parts.length === 1) return officeFields.has(parts[0]);
  if (parts.length === 2) return parts[0] === '_mainSection' && officeFields.has(parts[1]);
  return parts.length === 3 && parts[0] === '_seasonalVariants' && seasons.has(parts[1]) && officeFields.has(parts[2]);
}

export function checkDocumentContent(kind, record, { stage, policyVersion = POLICY_VERSION, fields, verifiedProperInheritance = false } = {}) {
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
  const checkOffice = (path, value) => {
    // The projected Office schema preserves explicit empty slots for inheritance.
    if (stage === 'publish' && value === null) { checkedFields++; return; }
    if (path.startsWith('_seasonalVariants.') && (value === null || (objectValue(value)
      && Object.keys(value).length === 1 && isValidFieldRule(value.rule)))) return;
    if (Array.isArray(value)) value.forEach((text, index) => check(`${path}[${index}]`, text, 'liturgical'));
    else check(path, value, 'liturgical');
  };
  const checkReading = (path, section) => {
    if (!objectValue(section)) { deny('input-invalid', path); return; }
    for (const field of ['text', 'verse']) if (Object.hasOwn(section, field)) {
      check(`${path}.${field}`, section[field], 'reading');
    }
    for (const field of ['verses', 'alternatives', 'rubrics']) {
      if (section[field] === undefined) continue;
      const base = `${path}.${field}`;
      if (!Array.isArray(section[field])) { deny('input-invalid', base); continue; }
      section[field].forEach((value, index) => {
        const key = `${base}[${index}]`;
        if (field === 'alternatives') checkReading(key, value);
        else if (field === 'rubrics') check(key, value, 'reading', 'plain');
        else check(key, objectValue(value) ? value.text : value, 'reading');
      });
    }
  };
  const checkNovenaBlocks = (path, blocks) => {
    if (!Array.isArray(blocks)) { deny('input-invalid', path); return; }
    blocks.forEach((block, index) => {
      if (block?.type === 'inline') check(`${path}[${index}].text`, block.text, 'prayer', 'markdown');
      else if (!['prayer', 'section', 'daySection'].includes(block?.type)) deny('field-unregistered', `${path}[${index}]`);
    });
  };
  if (!objectValue(record) || !['write', 'publish'].includes(stage) || policyVersion !== POLICY_VERSION) {
    deny('context-invalid', '');
  } else if (liturgicalKinds.has(kind)) {
    if (fields !== undefined && (!Array.isArray(fields) || fields.some(path => typeof path !== 'string'))) {
      return { ok: false, policyVersion: POLICY_VERSION, checkedFields, diagnostics: [{ code: 'context-invalid', path: '', level: 'error' }] };
    }
    const registered = fields ?? [...officeFields].filter(path => Object.hasOwn(record, path));
    for (const path of registered) {
      if (!officeField(path)) deny('field-unregistered', '');
      else checkOffice(path, path.split('.').reduce((value, part) => value?.[part], record));
    }
    if (!fields && record._seasonalVariants !== undefined) {
      if (!objectValue(record._seasonalVariants)) deny('input-invalid', '_seasonalVariants');
      else for (const [season, variant] of Object.entries(record._seasonalVariants)) {
        if (!seasons.has(season) || !objectValue(variant)) deny('input-invalid', '_seasonalVariants');
        else for (const [field, value] of Object.entries(variant)) {
          if (field === 'officeOfReadingsTeDeum') continue; // Structured flag, checked by the template schema.
          if (!officeFields.has(field)) deny('field-unregistered', '_seasonalVariants');
          else checkOffice(`_seasonalVariants.${season}.${field}`, value);
        }
      }
    }
    if (!fields && record._mainSection !== undefined) {
      if (!objectValue(record._mainSection)) deny('input-invalid', '_mainSection');
      else for (const [field, value] of Object.entries(record._mainSection)) {
        if (!officeFields.has(field)) deny('field-unregistered', '_mainSection');
        else checkOffice(`_mainSection.${field}`, value);
      }
    }
    const referenceOnly = verifiedProperInheritance === true && stage === 'publish' && kind === 'liturgicalProperTexts'
      && fields === undefined && record._schema === 2 && ['common-only', 'day-fallback'].includes(record._contentStatus?.hours);
    if (!checkedFields && !diagnostics.length && !referenceOnly) deny('field-unregistered', '');
  } else if (fields !== undefined) {
    // A prayer or category must be validated as a complete final record.
    deny('context-invalid', '');
  } else if (kind === 'readings') {
    const readingFields = Object.keys(record).filter(field => /^(?:reading\d*|psalm|alleluia|gospel|sequence)$/u.test(field));
    for (const field of readingFields) checkReading(field, record[field]);
    if (record.massReadings !== undefined) {
      if (!Array.isArray(record.massReadings?.sets) || !record.massReadings.sets.length) deny('input-invalid', 'massReadings.sets');
      else record.massReadings.sets.forEach((set, index) => {
        const path = `massReadings.sets[${index}].sections`;
        if (!Array.isArray(set?.sections) || !set.sections.length) deny('input-invalid', path);
        else set.sections.forEach((section, offset) => checkReading(`${path}[${offset}]`, section));
      });
    }
    if (!readingFields.length && record.massReadings === undefined && !objectValue(record._massReadingsRef)) {
      deny('field-unregistered', 'massReadings');
    }
  } else if (kind === 'novenaDefinitions') {
    checkNovenaBlocks('template', record.template);
    if (!Array.isArray(record.days)) deny('input-invalid', 'days');
    else record.days.forEach((day, index) => checkNovenaBlocks(`days[${index}].blocks`, day?.blocks));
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
    const versions = objectValue(record.textVersions) ? Object.values(record.textVersions) : [];
    if (![record.text, ...versions].some(value => typeof value === 'string' && value.trim())) deny('input-invalid', 'text');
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
