import { parseFragment } from 'parse5';
import { DAY_EDITOR_FIELDS } from '../../../src/constants/days.js';
import { officePresentationMarker, officePresentationStyleAllowed, styleAllowed } from '../../../src/utils/contentPolicy/rules.mjs';

const officeCollections = new Set(['days', 'liturgicalProperTexts', 'liturgicalTemplates', 'invitatoriums', 'completoriums']);
const officeFields = new Set([...DAY_EDITOR_FIELDS, 'comment', 'officeOfReadingsR',
  'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']);
const transparentOn = new Set(['span', 'em']);
const alignmentOn = new Set(['span', 'em', 'br']);
const emphasis = { 'font-style:italic': 'em', 'font-weight:bold': 'strong', 'text-decoration:underline': 'u' };
const inlineControl = String.fromCharCode(31);
const betweenLetters = new RegExp(`(?<=\\p{L})${inlineControl}(?=\\p{L})`, 'gu');

function visit(node, visitNode) {
  visitNode(node);
  for (const child of node.childNodes ?? []) visit(child, visitNode);
}

function signature(node) {
  const { nodeName, attrs, value, data, namespaceURI } = node;
  return [nodeName, attrs, value, data, namespaceURI, node.childNodes?.map(signature), node.content && signature(node.content)];
}

function visibleStructure(node) {
  const children = [];
  for (const child of node.childNodes ?? []) {
    const shape = visibleStructure(child);
    const transparent = (child.nodeName === 'span' || child.nodeName === 'span"') && child.attrs.length === 0;
    for (const item of transparent ? shape.at(-1) : [shape]) {
      if (typeof item === 'string' && typeof children.at(-1) === 'string') children[children.length - 1] += item;
      else children.push(item);
    }
  }
  return node.nodeName === '#text' ? node.value : [node.nodeName, node.attrs, node.data, node.namespaceURI, children];
}

function editSource(source, edits) {
  for (const { start, end, value } of edits.sort((a, b) => b.start - a.start || b.end - a.end)) {
    source = source.slice(0, start) + value + source.slice(end);
  }
  return source;
}

function repairInlineControl(source) {
  if (!source.includes(inlineControl)) return source;
  const before = parseFragment(source, { sourceCodeLocationInfo: true });
  const repairs = [];
  visit(before, (node) => {
    if (node.nodeName !== '#text' || !node.sourceCodeLocation) return;
    const { startOffset, endOffset } = node.sourceCodeLocation;
    const original = source.slice(startOffset, endOffset);
    for (const { index } of original.matchAll(betweenLetters)) {
      repairs.push({ start: startOffset + index, end: startOffset + index + 1, value: '' });
    }
    node.value = node.value.replace(betweenLetters, '');
  });
  const repaired = editSource(source, repairs);
  return repairs.length && JSON.stringify(signature(before)) === JSON.stringify(signature(parseFragment(repaired)))
    ? repaired : source;
}

function repairMarkup(source, repairOfficeSpans) {
  const paragraph = '<p style=”text-align: justify;”>';
  const missingStyle = /^<p {1,2}text-align: (center|justify);">$/u;
  if (!source.includes(paragraph) && !/<p {1,2}text-align:/u.test(source)
    && (!repairOfficeSpans || !/<span">/iu.test(source))) return source;
  const before = parseFragment(source, { sourceCodeLocationInfo: true });
  const repairs = [];
  let repairedSpans = false;
  visit(before, (node) => {
    const loc = node.sourceCodeLocation?.startTag;
    if (!loc) return;
    const tag = source.slice(loc.startOffset, loc.endOffset);
    const align = node.nodeName === 'p' && (tag === paragraph ? 'justify' : missingStyle.exec(tag)?.[1]);
    if (align) {
      const style = `text-align:${align}`;
      repairs.push({ start: loc.startOffset, end: loc.endOffset, value: `<p style="${style}">` });
      node.attrs = [{ name: 'style', value: style }];
    }
    if (repairOfficeSpans && node.nodeName === 'span"' && /^<span">$/iu.test(tag)) {
      repairs.push({ start: loc.endOffset - 2, end: loc.endOffset - 1, value: '' });
      repairedSpans = true;
    }
  });
  const repaired = editSource(source, repairs);
  const compare = repairedSpans ? visibleStructure : signature;
  return repairs.length && JSON.stringify(compare(before)) === JSON.stringify(compare(parseFragment(repaired)))
    ? repaired : source;
}

function styleEdits(node, edits) {
  const styleAttr = node.attrs?.find(attr => attr.name === 'style');
  const style = styleAttr?.value;
  const loc = node.sourceCodeLocation;
  const attr = loc?.attrs?.style;
  if (!style || !attr || node.namespaceURI !== 'http://www.w3.org/1999/xhtml') return;
  const hasPresentation = node.attrs.some(attribute => attribute.name === officePresentationMarker);
  if (/\bfont-family\s*:/iu.test(style) && officePresentationStyleAllowed(node.tagName, style)) {
    // Keep family spelling and quoting exactly as supplied to each renderer.
    if (!hasPresentation) {
      edits.push({ start: attr.endOffset, end: attr.endOffset, value: ` ${officePresentationMarker}=""` });
      node.attrs.splice(node.attrs.indexOf(styleAttr) + 1, 0, { name: officePresentationMarker, value: '' });
    }
    return;
  }
  const legacySpace = node.attrs.find(({ name, value }) => name === 'class' && value === 'Apple-tab-span');
  if (node.tagName === 'span' && node.attrs.length === 2 && legacySpace && loc.attrs.class
    && /^\s*white-space\s*:\s*pre\s*;?\s*$/iu.test(style)
    && node.childNodes.length === 1 && node.childNodes[0].nodeName === '#text' && node.childNodes[0].value === ' ') {
    const cls = loc.attrs.class;
    edits.push({ start: cls.startOffset, end: cls.endOffset, value: 'class="liturgical-inline-space"' },
      { start: attr.startOffset, end: attr.endOffset, value: 'style="white-space:pre"' });
    legacySpace.value = 'liturgical-inline-space';
    styleAttr.value = 'white-space:pre';
    return;
  }
  const declarations = style.toLowerCase().split(';').map(part => part.trim()).filter(Boolean)
    .map(part => /^([a-z-]+)\s*:\s*([a-z0-9#.,% -]+|rgb\(255, 0, 0\))$/u.exec(part));
  if (declarations.some(part => !part) || new Set(declarations.map(part => part[1])).size !== declarations.length) return;
  const retained = [];
  const wrappers = [];
  const tag = node.tagName;
  for (const [, property, value] of declarations) {
    const key = `${property}:${value}`;
    if ((alignmentOn.has(tag) && key === 'text-align:justify')
      || (transparentOn.has(tag) && key === 'background-color:transparent')) continue;
    if (tag === 'span' && loc.endTag && Object.hasOwn(emphasis, key)) {
      wrappers.push(emphasis[key]);
    } else {
      retained.push(tag === 'span' && key === 'color:red' ? 'color:#ff0000' : key);
    }
  }
  const retainedStyle = retained.join(';');
  const addPresentation = !hasPresentation
    && !styleAllowed(tag, retainedStyle) && officePresentationStyleAllowed(tag, retainedStyle);
  if (!addPresentation && !wrappers.length && retained.length === declarations.length && retained.every((part, i) =>
    part === `${declarations[i][1]}:${declarations[i][2]}`)) return;
  const presentation = addPresentation ? ` ${officePresentationMarker}=""` : '';
  edits.push({ start: attr.startOffset, end: attr.endOffset, value: retainedStyle ? `style="${retainedStyle}"${presentation}` : '' });
  if (retainedStyle) styleAttr.value = retainedStyle;
  else node.attrs = node.attrs.filter(attribute => attribute !== styleAttr);
  if (addPresentation) node.attrs.splice(node.attrs.indexOf(styleAttr) + 1, 0, { name: officePresentationMarker, value: '' });
  if (wrappers.length && loc.startTag.endOffset < loc.endTag.startOffset) {
    edits.push({ start: loc.startTag.endOffset, end: loc.startTag.endOffset, value: wrappers.map(tag => `<${tag}>`).join('') });
    edits.push({ start: loc.endTag.startOffset, end: loc.endTag.startOffset, value: wrappers.reverse().map(tag => `</${tag}>`).join('') });
    for (const wrapper of wrappers) {
      node.childNodes = [{ nodeName: wrapper, attrs: [], namespaceURI: node.namespaceURI, childNodes: node.childNodes }];
    }
  }
}

export function normalizeOfficeHtml(source, { repairOfficeSpans = false } = {}) {
  if (typeof source !== 'string'
    || (!source.includes(inlineControl) && !(source.includes('<') && /<span">|<p {1,2}text-align:|\bstyle\s*=/iu.test(source)))) return source;
  const repaired = repairMarkup(repairInlineControl(source), repairOfficeSpans);
  let malformed = false;
  const root = parseFragment(repaired, { sourceCodeLocationInfo: true, onParseError: () => { malformed = true; } });
  if (malformed) return repaired;
  const edits = [];
  visit(root, node => styleEdits(node, edits));
  if (!edits.length) return repaired;
  const updated = editSource(repaired, edits);
  return JSON.stringify(signature(root)) === JSON.stringify(signature(parseFragment(updated))) ? updated : repaired;
}

export function normalizeCapturedOffice(collection, row) {
  if (!officeCollections.has(collection)) return row;
  const normalize = (section) => Object.fromEntries(Object.entries(section).map(([field, value]) => {
    if (!officeFields.has(field)) return [field, value];
    const repairOfficeSpans = field === 'laudesAntBen' || field === 'laudesInter';
    const format = (text) => normalizeOfficeHtml(text, { repairOfficeSpans });
    return [field, Array.isArray(value) ? value.map(format) : format(value)];
  }));
  const result = normalize(row);
  if (collection === 'liturgicalTemplates') {
    if (row._mainSection && Object.getPrototypeOf(row._mainSection) === Object.prototype) {
      result._mainSection = normalize(row._mainSection);
    }
    if (row._seasonalVariants && Object.getPrototypeOf(row._seasonalVariants) === Object.prototype) {
      result._seasonalVariants = Object.fromEntries(Object.entries(row._seasonalVariants).map(([season, section]) =>
        [season, section && Object.getPrototypeOf(section) === Object.prototype ? normalize(section) : section]));
    }
  }
  return result;
}
