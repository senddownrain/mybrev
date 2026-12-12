import { parsePrayerMarkdown, PRAYER_TEXT_FORMAT, renderPrayerMarkdown } from '../../../src/utils/prayerMarkdown.js';

const legacyTarget = /^#([1-9][0-9]?)$/u;
const legacyLink = /\]\(#([1-9][0-9]?)\)/gu;
const sectionId = (ordinal) => `content-section-${ordinal}`;
const labelKey = (text) => text.normalize('NFC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim();
const visible = (tokens) => tokens.map(({ type, content }) =>
  ['softbreak', 'hardbreak'].includes(type) ? ' ' : content).join('');

export function normalizeLegacyPrayerAnchors(value, options) {
  if (typeof value !== 'string' || !value.includes('](#') || value.includes('{#content-')) return value;
  const wireLinks = [...value.matchAll(legacyLink)];
  if (!wireLinks.length) return value;
  const tokens = parsePrayerMarkdown(value, PRAYER_TEXT_FORMAT);
  const labels = new Map();
  let afterContents = 0;
  const sections = [];
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'inline') continue;
    const children = token.children;
    for (const [offset, child] of children.entries()) {
      if (child.type !== 'link_open') continue;
      const ordinal = legacyTarget.exec(child.attrGet('href'))?.[1];
      if (!ordinal) continue;
      const end = children.findIndex((part, at) => at > offset && part.type === 'link_close');
      const label = labelKey(visible(children.slice(offset + 1, end)));
      if (end < 0 || !label || labels.has(ordinal)) return value;
      labels.set(ordinal, label);
      afterContents = Math.max(afterContents, token.map[1]);
    }
    const block = tokens[index - 1];
    if (block?.level !== 0 || !['heading_open', 'paragraph_open'].includes(block.type)) continue;
    const lineBreak = children.findIndex(({type}) => type === 'softbreak' || type === 'hardbreak');
    const firstLine = lineBreak < 0 ? children : children.slice(0, lineBreak);
    const firstStrongEnd = firstLine[0]?.type === 'strong_open' ? firstLine.findIndex(({type}) => type === 'strong_close') : -1;
    const keys = new Set([labelKey(visible(firstLine))]);
    if (firstStrongEnd > 0) keys.add(labelKey(visible(firstLine.slice(1, firstStrongEnd))));
    sections.push({ line: block.map[0], keys });
  }
  if (labels.size !== wireLinks.length || wireLinks.some(([, ordinal]) => !labels.has(ordinal))) return value;
  const marks = new Map();
  for (const [ordinal, label] of labels) {
    const matches = sections.filter(({line, keys}) => line >= afterContents && keys.has(label));
    if (matches.length !== 1 || marks.has(matches[0].line)) return value;
    marks.set(matches[0].line, sectionId(ordinal));
  }
  const lines = value.replace(legacyLink, (_, ordinal) => `](#${sectionId(ordinal)})`).split(/\r\n?|\n/u);
  for (const [line, id] of [...marks].sort(([a], [b]) => b - a)) lines.splice(line, 0, `{#${id}}`, '');
  const updated = lines.join('\n');

  // Only accept the normalization if the normal reader emits exactly the
  // original HTML after reversing the verified ID and href changes.
  let rendered = renderPrayerMarkdown(updated, PRAYER_TEXT_FORMAT, options);
  for (const ordinal of labels.keys()) {
    const id = sectionId(ordinal);
    if (rendered.split(` id="${id}"`).length !== 2 || rendered.split(`href="#${id}"`).length !== 2) return value;
    rendered = rendered.replace(` id="${id}"`, '').replace(`href="#${id}"`, `href="#${ordinal}"`);
  }
  return rendered === renderPrayerMarkdown(value, PRAYER_TEXT_FORMAT, options) ? updated : value;
}
