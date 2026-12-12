import DOMPurify from 'dompurify';
import { checkContent as checkInert, POLICY_VERSION } from './node.mjs';
import { attributes, tags } from './rules.mjs';
import { isPrayerLegacyHtml } from '../prayerMarkdown.js';

export { POLICY_VERSION };
const unavailable = 'Тэкст гэтага блока недаступны.';
const config = {
  // DOMPurify walks its scratch document's body even in fragment mode.
  // The inert check has already rejected body in editorial input.
  ALLOWED_TAGS: ['body', ...tags],
  ALLOWED_ATTR: attributes,
  ALLOW_DATA_ATTR: false,
  ALLOW_ARIA_ATTR: false,
};

export function checkContent(input, context) {
  const failure = code => ({
    ok: false, policyVersion: POLICY_VERSION,
    diagnostics: [{ code, path: typeof input?.path === 'string' ? input.path : '', level: 'error' }],
  });
  if (!DOMPurify.isSupported) return failure('validator-unavailable');
  const result = checkInert(input, context);
  if (result.checkedHtml === undefined) return result;
  try {
    const checkedHtml = DOMPurify.sanitize(result.checkedHtml, config);
    if (DOMPurify.removed.length !== 0) return failure('browser-policy-mismatch');
    return { ...result, checkedHtml };
  } catch {
    return failure('validator-failed');
  }
}

export function readerHtml(value, profile, options = {}) {
  const result = checkContent({ type: 'html', value: value ?? '', path: '' }, { ...options, profile, stage: 'render' });
  return result.checkedHtml || (value ? unavailable : '');
}

export function prayerHtml(value, profile, markdownFormat = '', markdownOptions, anchorScope) {
  const result = checkContent({ type: 'markdown', value: value ?? '', path: '' }, {
    profile, stage: 'render', markdownFormat, markdownOptions, anchorScope,
  });
  return result.checkedHtml || (value ? unavailable : '');
}

// Some reader adapters call Turndown before splitting the document into
// semantic blocks. Guard the conversion input as well as their HTML output.
export function legacyPrayerInput(value, format) {
  return isPrayerLegacyHtml(value ?? '', format) ? readerHtml(value, 'prayer') : value;
}
