import { Parser, serialize, defaultTreeAdapter } from 'parse5';
import {
  inspectPrayerMarkdown, isPrayerLegacyHtml, renderPrayerMarkdown, PRAYER_TEXT_FORMAT,
} from '../prayerMarkdown.js';
import { anchorScopePattern } from '../prayerSectionAnchors.mjs';
import {
  anchorPattern, boundedText, classAllowed, dataAllowed, officePresentationMarker, officePresentationStyleAllowed, POLICY_VERSION, profiles,
  styleAllowed, tagAllowed, uiAttributeAllowed, urlProblem,
} from './rules.mjs';

export { POLICY_VERSION };
const HTML_NAMESPACE = 'http://www.w3.org/1999/xhtml';
const idElements = new Set(['p', 'div', 'span', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6']);
const stages = new Set(['render', 'write', 'publish']);
const inputTypes = new Set(['plain', 'html', 'markdown']);
const parseContext = defaultTreeAdapter.createElement('div', HTML_NAMESPACE, []);
const escapeText = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Observe tokens that the HTML5 fragment tree builder may otherwise discard
// silently (for example document-level elements in a div fragment).
class ContentFragmentParser extends Parser {
  inspectStartTag;
  onStartTag(token) {
    this.inspectStartTag(token);
    super.onStartTag(token);
  }
}

function projectHtml(source, context, diagnose) {
  let malformed = false;
  const parser = ContentFragmentParser.getFragmentParser(parseContext, {
    sourceCodeLocationInfo: true,
    onParseError(error) {
      malformed = true;
      diagnose('html-parse-error', error);
    },
  });
  parser.inspectStartTag = token => {
    if (!tagAllowed(token.tagName, context, token.attrs.length)) diagnose('element-disallowed', token.location);
  };
  parser.tokenizer.write(source, true);
  if (malformed) return undefined;
  const tree = parser.getFragment();
  const targets = new Map();
  const links = [];
  const inspect = parent => {
    parent.childNodes = parent.childNodes.filter(node => {
      const location = node.sourceCodeLocation;
      if (node.nodeName === '#text') return true;
      if (node.namespaceURI !== HTML_NAMESPACE || !tagAllowed(node.tagName, context, node.attrs?.length)) {
        diagnose(node.nodeName === '#comment' ? 'html-comment' : 'element-disallowed', location);
        return false;
      }
      const tag = node.tagName;
      const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
      const inlineSpace = context.profile === 'liturgical' && tag === 'span' && attrs.size === 2
        && attrs.get('class') === 'liturgical-inline-space' && attrs.get('style') === 'white-space:pre'
        && node.childNodes.length === 1 && node.childNodes[0].nodeName === '#text' && node.childNodes[0].value === ' ';
      const officePresentation = context.profile === 'liturgical' && context.stage !== 'write'
        && attrs.get(officePresentationMarker) === '' && attrs.has('style')
        && officePresentationStyleAllowed(tag, attrs.get('style'));
      const psalmodyBlock = context.profile === 'liturgical' && context.stage !== 'write' && tag === 'div'
        && ['ora-ant', 'ora-psalm'].includes(attrs.get('class'));
      if (tag === 'aside' && attrs.get('class') !== 'prayer-rubric') {
        diagnose('class-disallowed', location);
        return false;
      }
      node.attrs = node.attrs.filter(attr => {
        const { name, value } = attr;
        const attributeLocation = location?.attrs?.[name] ?? location;
        let code = 'attribute-disallowed';
        if (attr.namespace || attr.prefix) {
          diagnose(code, attributeLocation);
          return false;
        }
        if (inlineSpace && (name === 'class' || name === 'style')) return true;
        if (officePresentation && (name === 'style' || name === officePresentationMarker)) return true;
        if (psalmodyBlock && name === 'class') return true;
        if (name === 'class') {
          const names = value.trim().split(/\s+/u);
          const allowed = names.filter(token => classAllowed(tag, token, context));
          if (allowed.length !== names.length) diagnose('class-disallowed', attributeLocation);
          attr.value = allowed.join(' ');
          return Boolean(attr.value);
        }
        if (name === 'style') {
          if (styleAllowed(tag, value)) return true;
          code = 'style-disallowed';
        }
        if (name === 'href' && tag === 'a') {
          code = urlProblem(value);
          if (!code && value.startsWith('#')) links.push({ node, attr, location: attributeLocation });
          if (!code) return true;
        }
        if (name === 'id') {
          code = 'anchor-invalid';
          if (idElements.has(tag) && anchorPattern.test(value)) {
            const occurrences = targets.get(value) ?? [];
            occurrences.push({ node, attr, location: attributeLocation });
            targets.set(value, occurrences);
            return true;
          }
        }
        if (name === 'title' && tag === 'a' && boundedText(value, 160)) return true;
        if (name === 'start' && tag === 'ol' && /^\d{1,4}$/u.test(value)) return true;
        if (name.startsWith('data-') && dataAllowed(tag, attr, attrs, context)) return true;
        if (uiAttributeAllowed(tag, attr, attrs, context)) return true;
        diagnose(code, attributeLocation);
        return false;
      });
      inspect(node);
      return true;
    });
  };
  inspect(tree);

  const remove = ({ node, attr }) => { node.attrs = node.attrs.filter(item => item !== attr); };
  const targetNames = new Map();
  for (const [id, occurrences] of targets) {
    const [target] = occurrences;
    if (occurrences.length > 1) {
      diagnose('anchor-duplicate', target.location);
      occurrences.forEach(remove);
      continue;
    }
    if (context.anchorScope) {
      const prefix = `content-${context.anchorScope}-`;
      if (!id.startsWith(prefix)) target.attr.value = prefix + id.slice('content-'.length);
    }
    targetNames.set(id, target.attr.value);
  }
  // Avoid collisions even when a source ID already looks like a scoped ID.
  const emitted = new Set();
  for (const [id, scoped] of targetNames) {
    if (emitted.has(scoped)) {
      diagnose('anchor-duplicate', targets.get(id)[0].location);
      return undefined;
    }
    emitted.add(scoped);
  }
  for (const link of links) {
    const target = targetNames.get(link.attr.value.slice(1));
    if (target) link.attr.value = '#' + target;
    else {
      diagnose('anchor-missing', link.location);
      remove(link);
    }
  }
  return serialize(tree);
}

function inspectMarkdown(source, diagnose, sectionAnchors) {
  const visit = (tokens, parentLine) => {
    for (const token of tokens) {
      const startLine = token.map ? token.map[0] + 1 : parentLine;
      if (token.type === 'html_block' || token.type === 'html_inline') diagnose('markdown-raw-html', { startLine });
      if (token.type === 'image') diagnose('markdown-image', { startLine });
      if (token.type === 'link_open') {
        const problem = urlProblem(token.attrGet('href'));
        if (problem) diagnose(problem, { startLine });
      }
      if (token.children) visit(token.children, startLine);
    }
  };
  visit(inspectPrayerMarkdown(source, sectionAnchors ? diagnose : undefined));
}

// Node and Web use the same inert parser and decisions. The browser adapter
// adds a second check immediately before a fragment is handed to the DOM.
export function checkContent(input, context) {
  const diagnostics = [];
  const reported = new Set();
  const path = typeof input?.path === 'string' ? input.path : '';
  const diagnose = (code, location) => {
    const position = location?.startLine ? { line: location.startLine, column: location.startCol } : undefined;
    const key = `${code}:${position?.line ?? ''}:${position?.column ?? ''}`;
    if (reported.has(key) || diagnostics.length >= 100) return;
    reported.add(key);
    diagnostics.push({ code, path, level: 'error', ...(position && { position }) });
  };
  let checkedHtml;
  if (!inputTypes.has(input?.type) || typeof input.value !== 'string' || typeof input.path !== 'string'
    || input.value.length > 1_000_000) {
    diagnose('input-invalid');
  } else if (!profiles.has(context?.profile) || !stages.has(context.stage)
    || (context.policyVersion !== undefined && context.policyVersion !== POLICY_VERSION)
    || (context.psalmody && (context.stage !== 'render' || context.profile !== 'liturgical'))
    || (context.mass && (input.type !== 'html' || context.stage !== 'render' || context.profile !== 'prayer'))
    || context.generatedMarkdown !== undefined
    || (context.anchorScope !== undefined && !anchorScopePattern.test(context.anchorScope))) {
    diagnose('context-invalid');
  } else {
    try {
      if (input.type === 'plain') checkedHtml = escapeText(input.value).replace(/\r\n?|\n/gu, '<br>');
      if (input.type === 'html') checkedHtml = projectHtml(input.value, context, diagnose);
      if (input.type === 'markdown') {
        const format = context.markdownFormat ?? PRAYER_TEXT_FORMAT;
        const legacyHtml = isPrayerLegacyHtml(input.value, format);
        const source = legacyHtml ? projectHtml(input.value, { ...context, anchorScope: undefined }, diagnose) : input.value;
        if (source !== undefined) {
          if (!legacyHtml) inspectMarkdown(source, diagnose, format === PRAYER_TEXT_FORMAT && context.profile === 'prayer');
          const options = { ...context.markdownOptions, sectionAnchors: context.profile === 'prayer' };
          checkedHtml = projectHtml(renderPrayerMarkdown(source, format, options),
            { ...context, generatedMarkdown: true }, diagnose);
        }
      }
    } catch {
      diagnose('validator-failed');
    }
  }
  const ok = diagnostics.length === 0;
  return {
    ok, policyVersion: POLICY_VERSION, diagnostics,
    ...(checkedHtml !== undefined && (ok || context?.stage === 'render') && { checkedHtml }),
  };
}
