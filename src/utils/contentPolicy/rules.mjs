import { PRAYER_SPEAKERS } from '../prayerMarkdown.js';
import { validCatalogId } from '../accessSetsV2Policy.mjs';
import { anchorPattern } from '../prayerSectionAnchors.mjs';

export { anchorPattern };
export const POLICY_VERSION = 'c2.1-5';
export const profiles = new Set(['liturgical', 'reading', 'prayer', 'source', 'category-comment']);
export const tags = 'p div span br em i strong b u blockquote ul ol li h1 h2 h3 h4 h5 h6 a aside sup hr'.split(' ');
const inlineTags = new Set(['span', 'br', 'em', 'i', 'strong', 'b', 'u', 'a', 'sup']);
const profileTags = {
  source: new Set([...inlineTags, 'p']),
  'category-comment': new Set(tags.filter(tag => tag !== 'u')),
  prayer: new Set(tags.filter(tag => tag !== 'u')),
  liturgical: new Set(tags.filter(tag => tag !== 'aside')),
  reading: new Set(tags.filter(tag => tag !== 'aside')),
};
export const tagAllowed = (tag, context, attributeCount = 0) => tag === 'hr'
  ? context.mass === true || (context.generatedMarkdown === true && context.profile === 'prayer')
    || (attributeCount === 0 && (context.profile === 'liturgical' || context.profile === 'reading'))
  : profileTags[context.profile]?.has(tag);

const textTags = ['p', 'div', 'span', 'em', 'i', 'strong', 'b'];
const liturgical = ['liturgical', 'reading'];
const classRules = [
  [textTags, liturgical, 'rubric reading-rubric psalm-refrain liturgical-red'],
  [['p'], ['reading'], 'reading-acclamation'],
  [['span'], [...liturgical, 'prayer'], 'psalm-marker ora-antiphon-label psalm-antiphon-flexa'],
  [['p'], ['liturgical'], 'intercessions__intro intercessions__refrain intercessions__refrain--repeat intercessions__petition intercessions__response intercessions__conclusion'],
  [['span'], ['liturgical'], 'intercessions__marker'],
  [['aside'], ['prayer', 'category-comment'], 'prayer-rubric'],
  [['p'], ['prayer'], 'prayer-strophe'],
  [['span'], ['prayer', 'source'], 'prayer-speaker prayer-line-indent prayer-section-heading prayer-invitation prayer-name-slot prayer-blessing-cross'],
].map(([elements, allowedProfiles, names]) => [elements, allowedProfiles, names.split(' ')]);
const massClasses = {
  p: new Set(['mass-block', 'mass-rubric', 'mass-comment', 'mass-posture', 'mass-alternative', 'mass-spoken', 'mass-response']),
  h2: new Set(['mass-block', 'mass-major']),
  h3: new Set(['mass-block', 'mass-subsection']),
  h4: new Set(['mass-block', 'mass-heading']),
  span: new Set(['mass-alternative-inline', 'mass-cited', 'mass-speaker']),
  hr: new Set(['mass-separator']),
};
const massId = value => /^[a-z][a-z0-9-]{0,80}$/u.test(value);
const massSectionTags = new Set(['p', 'h2', 'h3', 'h4']);

export function classAllowed(tag, name, context) {
  if (context.mass && massClasses[tag]?.has(name)) return true;
  if (context.psalmody && tag === 'span'
    && ['psalm-opening-flexa', 'psalm-continuation', 'psalm-cadence-indent'].includes(name)) return true;
  return classRules.some(([elements, allowedProfiles, names]) =>
    elements.includes(tag) && allowedProfiles.includes(context.profile) && names.includes(name));
}

const markers = {
  p: new Set(['data-psalm-strophe', 'data-liturgical-heading', 'data-liturgical-subheading',
    'data-office-source', 'data-office-bibliography', 'data-office-theme', 'data-office-reference',
    'data-office-responsory-heading', 'data-office-after-reading', 'data-office-response', 'data-office-response-gap']),
  span: new Set(['data-liturgical-reference', 'data-office-label', 'data-office-reference', 'data-office-speaker']),
};
const officeBlockMarkers = new Set([...markers.p].filter(name => name !== 'data-psalm-strophe'));
const roles = new Set(Object.values(PRAYER_SPEAKERS));

function hasControls(value) {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code <= 31 || (code >= 127 && code <= 159)) return true;
  }
  return false;
}
export const boundedText = (value, limit) => value.length <= limit && !hasControls(value);

export function dataAllowed(tag, { name, value }, attrs, context) {
  if (context.mass && name === 'data-mass-section') return massSectionTags.has(tag) && massId(value) && attrs.get('id') === 'mass-' + value;
  if (context.mass && tag === 'p' && name === 'data-role') return roles.has(value);
  if (['prayer', 'source'].includes(context.profile) && name === 'data-role' && tag === 'span') {
    return roles.has(value) && attrs.get('class')?.split(/\s+/u).includes('prayer-speaker');
  }
  if (!liturgical.includes(context.profile) && context.profile !== 'prayer') return false;
  if (markers[tag]?.has(name) || (tag === 'div' && officeBlockMarkers.has(name))) return value === '';
  if (context.profile !== 'liturgical') return false;
  if (name === 'data-alternative-title') return tag === 'div' && Boolean(value.trim()) && boundedText(value, 160);
  if (name === 'data-alternative-suffix') return tag === 'div' && value === '';
  if (name === 'data-intercession-role') return tag === 'p' && ['response', 'petition'].includes(value);
  return context.psalmody && tag === 'p' && name === 'data-psalm-side' && ['A', 'B'].includes(value);
}

export function uiAttributeAllowed(tag, { name, value }, attrs, context) {
  if (context.mass) {
    const section = attrs.get('data-mass-section');
    if (massSectionTags.has(tag) && section && massId(section) && attrs.get('id') === 'mass-' + section) {
      if (name === 'id') return value === 'mass-' + section;
      if (name === 'tabindex') return value === '-1';
    }
    if (tag === 'span' && attrs.get('class') === 'mass-speaker' && name === 'aria-hidden') return value === 'true';
  }
  if (!context.psalmody || tag !== 'p' || !attrs.has('data-psalm-strophe')
    || !['A', 'B'].includes(attrs.get('data-psalm-side'))) return false;
  switch (name) {
    case 'role': return value === 'button';
    case 'tabindex': return value === '0';
    case 'aria-pressed': return value === 'true' || value === 'false';
    case 'aria-label': return value.startsWith(`Частка ${attrs.get('data-psalm-side')}: `) && boundedText(value, 8192);
    case 'aria-description': return value === 'Націсніце, каб зацямніць гэтую частку ва ўсёй гадзіне або аднавіць яе.';
    default: return false;
  }
}

const baselineStyles = { p: { 'text-align': ['center', 'justify'] }, span: { color: ['#ff0000'] } };
export const officePresentationMarker = 'data-liturgical-presentation';
const officeStyles = {
  p: {
    'text-align': ['center', 'justify', 'right'],
    'text-indent': '-14.15pt 9pt 11.35pt 14.2pt 17.1pt 17.85pt 18pt 19.95pt 20.85pt 21.3pt 25pt 26.95pt 27pt 28.35pt 32pt 35.4pt'.split(' '),
    'margin-left': ['30px', '-14px'], margin: ['0px', '0pt -2.85pt 0pt -2px'],
    padding: ['0pt 0pt 0pt 14.15pt'], 'line-height': ['normal'], 'font-size': ['13px'], 'font-family': ["'helvetica neue'"],
  },
  span: {
    color: ['#ff0000', '#000000', '#ff00ff', '#ff6600', 'rgb(255, 0, 0)'],
    'font-size': ['15px', '11pt', '0.6em', '13.999999999999998pt'],
    'font-family': ['calibri, sans-serif', "'times new roman'"],
    'vertical-align': ['super'], 'text-indent': ['18pt'],
    'text-decoration': ['line-through'],
  },
};

// Keep the legacy renderer's exact value for a finite set of Office styles.
// The tables contain literals, including the single supported RGB spelling.
function matchesStyle(style, allowed) {
  if (!allowed) return false;
  const seen = new Set();
  for (const raw of style.split(';')) {
    if (!raw.trim()) continue;
    const [property, value, extra] = raw.trim().toLowerCase().split(':').map(part => part.trim());
    if (extra !== undefined || seen.has(property) || !Object.hasOwn(allowed, property)
      || !allowed[property].includes(value)) return false;
    seen.add(property);
  }
  return seen.size > 0;
}

export const styleAllowed = (tag, style) => matchesStyle(style, Object.hasOwn(baselineStyles, tag) && baselineStyles[tag]);
export const officePresentationStyleAllowed = (tag, style) =>
  matchesStyle(style, Object.hasOwn(officeStyles, tag) && officeStyles[tag]);

const base = 'https://content.invalid/';
const prayerPath = /^\/prayer\/((?:[A-Za-z0-9._~-]|%[\da-f]{2})+)$/iu;
export function urlProblem(value) {
  if (!value || value !== value.trim() || hasControls(value) || value.includes('\\')) return 'url-disallowed';
  if (value === 'http://brest.catholic.by/' || value === 'http://brest.catholic.by') return 'url-legacy-http';
  if (value.startsWith('#')) return anchorPattern.test(value.slice(1)) ? null : 'anchor-invalid';
  const prayer = value.startsWith('/prayer/') && prayerPath.exec(value);
  if (prayer) {
    try {
      const id = decodeURIComponent(prayer[1]);
      if (validCatalogId(id) && !hasControls(id) && !/\\|%[\da-f]{2}/iu.test(id)
        && !['add', 'edit'].includes(id.toLowerCase())) return null;
    } catch {
      return 'url-disallowed';
    }
    return 'url-disallowed';
  }
  if (!/^https:\/\/[^/]/iu.test(value)) return 'url-disallowed';
  try {
    const decoded = decodeURIComponent(value);
    if (hasControls(decoded) || /%[\da-f]{2}|\\/iu.test(decoded)) return 'url-disallowed';
    const url = new URL(value, base);
    if (url.protocol === 'https:' && url.hostname && !url.username && !url.password) return null;
  } catch {
    return 'url-disallowed';
  }
  return 'url-disallowed';
}

export const attributes = [
  'class', 'style', 'id', 'href', 'title', 'start', 'data-role', 'data-alternative-title',
  'data-alternative-suffix', 'data-intercession-role', 'data-psalm-side',
  'data-mass-section', 'role', 'tabindex', 'aria-pressed', 'aria-label', 'aria-description', 'aria-hidden',
  officePresentationMarker, ...new Set(Object.values(markers).flatMap(names => [...names])),
];
