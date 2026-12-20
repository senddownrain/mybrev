import { parse } from 'node-html-parser';

// Display-only annotations. Database/source HTML and its editorial hashes stay intact.
const heading = /^(КАРОТКАЕ ЧЫТАННЕ|ПЕРШАЕ ЧЫТАННЕ|ДРУГОЕ ЧЫТАННЕ|КАРОТКІ РЭСПАНСОРЫЙ|РЭСПАНСОРЫЙ|ЧЫТАННЕ)(?:\s+(.+))?$/iu;
const textOf = (html) => parse(html).text.replace(/\u00a0/gu, ' ').replace(/\s+/gu, ' ').trim();
const escape = (text) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
const isReference = (text) => /^\(?\s*(?:пар\.\s*)?(?:[1-3]\s*)?\p{L}[\p{L}\s.]*\s+\d+[,:][\s\S]*\)?$/iu.test(text);

// Keep inline formatting balanced when a source stores several replies inside
// one coloured span or drops a line break between confirmed speaker labels.
function linesOf(node, splitOffsets, cursor = { position: 0 }) {
  if (node.nodeType === 3) {
    if (!splitOffsets) return [node.toString()];
    const value = node.text;
    const start = cursor.position;
    cursor.position += value.length;
    const stops = splitOffsets.filter(offset => offset >= start && offset < cursor.position);
    return [start, ...stops, cursor.position].slice(0, -1)
      .map((from, index) => escape(value.slice(from - start, (stops[index] ?? cursor.position) - start)));
  }
  if (node.rawTagName === 'br') return ['', ''];
  const lines = [''];
  for (const child of node.childNodes) {
    const parts = linesOf(child, splitOffsets, cursor);
    lines[lines.length - 1] += parts[0];
    lines.push(...parts.slice(1));
  }
  if (['p', 'div'].includes(node.rawTagName)) return lines;
  const attrs = node.rawAttrs ? ` ${node.rawAttrs}` : '';
  return lines.map(line => line && `<${node.rawTagName}${attrs}>${line}</${node.rawTagName}>`);
}

function compactReplies(node) {
  // A turn starts after its separator, which is captured instead of looked behind.
  const turns = [...node.text.matchAll(/(^|[\s*†])[ \t]*([КН]\.)(?=\s|$)/gu)]
    .map(match => ({ index: match.index + match[1].length, speaker: match[2] }));
  if (node.querySelector('br') || turns[0]?.index !== 0 || !turns.some(turn => turn.speaker !== turns[0].speaker)) return [];
  return linesOf(node, turns.slice(1).map(turn => turn.index));
}

const markSpeaker = html => html.replace(/(^|>)(\s*[КН]\.)(?=\s|<|&nbsp;)/u, '$1<span data-office-speaker>$2</span>');

const scripturalCitation = /^\(?\s*(?:(?:[1-3]\s*)?[\p{L}.]{1,12}(?:\s+[\p{L}.]{1,12})?\s+)?\d+\s*[,.:](?:\d+[\p{L}]?|[\s,;.:–—()-])+\)?$/u;
const bibliography = /^\s*\([^)]*(?:auctore|[12]\d{3}|\b(?:PL|PG|CCL|CCSL|SC)\s*\d)/iu;

function isItalicOpening(node) {
  if (node.nodeType === 3) return !node.textContent.trim();
  if (['em', 'i'].includes(node.rawTagName) || /font-style:\s*italic/i.test(node.getAttribute('style') || '')) return true;
  return node.childNodes.every(isItalicOpening);
}

function markOfficeRole(node, role) {
  node.removeAttribute('data-liturgical-subheading');
  node.setAttribute(role, '');
}

function markLectionOpening(root, title) {
  const opening = root.querySelectorAll('p').slice(0, 5);
  let reference = '';
  for (const paragraph of opening.slice(0, 2)) {
    if (scripturalCitation.test(textOf(paragraph.innerHTML))) {
      reference = textOf(paragraph.innerHTML); paragraph.remove(); break;
    }
    const citation = paragraph.querySelectorAll('span, font').find(node =>
      scripturalCitation.test(textOf(node.innerHTML)) && /(?:red|#ff0000)/iu.test(node.rawAttrs));
    if (citation) { reference = textOf(citation.innerHTML); citation.remove(); break; }
  }
  for (const [index, paragraph] of opening.entries()) {
    if (!paragraph.parentNode || paragraph.text.trim().length > 420) break;
    const lines = linesOf(paragraph);
    const bibliographyLine = lines.findIndex(line => bibliography.test(textOf(line)));
    if (bibliographyLine !== -1) {
      const readingSource = lines.slice(0, bibliographyLine).join('<br>');
      const entry = lines.slice(bibliographyLine).join(' ');
      paragraph.replaceWith(`${readingSource ? `<p data-office-source>${readingSource}</p>` : ''}<p data-office-bibliography>${escape(textOf(entry))}</p>`);
      continue;
    }
    if (index && paragraph.text.trim() && isItalicOpening(paragraph)) {
      markOfficeRole(paragraph, 'data-office-theme');
      const previous = opening[index - 1];
      if (previous.parentNode && previous.text.length < 160 && !bibliography.test(previous.text)) markOfficeRole(previous, 'data-office-source');
      break;
    }
  }
  return `<p data-liturgical-heading><span data-office-label>${escape(title)}</span>${reference ? ` <span data-office-reference>${escape(reference)}</span>` : ''}</p>`;
}

export function formatOfficeReadingPresentation(html, { sectionTitle = '' } = {}) {
  let source = String(html || '');
  let root = parse(source);
  if (root.childNodes.some(node => node.rawTagName === 'br')) {
    source = `<div>${source}</div>`;
    root = parse(source);
  }
  const edits = [];
  for (const node of root.querySelectorAll('p, div')) {
    if (node.querySelector('p, div') || !node.querySelector('br')) continue;
    const lines = linesOf(node);
    if (!lines.some(line => heading.test(textOf(line)) || /^[КН]\.\s/u.test(textOf(line)))) continue;
    edits.push({ start: node.range[0], end: node.range[1], value: lines.filter(line => textOf(line))
      .map(line => `<${node.rawTagName}${node.rawAttrs ? ` ${node.rawAttrs}` : ''}>${line}</${node.rawTagName}>`).join('\n') });
  }
  source = edits.sort((a,b) => b.start-a.start).reduce((value, edit) => value.slice(0,edit.start)+edit.value+value.slice(edit.end),source);
  root = parse(source);
  const lectionHeading = sectionTitle ? markLectionOpening(root, sectionTitle) : '';
  let responsory = false;
  let readingBody = false;
  for (const node of root.querySelectorAll('p, div')) {
    if (node.querySelector('p, div')) continue;
    const text = textOf(node.innerHTML);
    const match = heading.exec(text);
    if (match && (!match[2] || isReference(match[2]))) {
      node.removeAttribute('data-liturgical-subheading');
      node.setAttribute('data-liturgical-heading', '');
      node.innerHTML = `<span data-office-label>${escape(match[1])}</span>${match[2] ? ` <span data-office-reference>${escape(match[2])}</span>` : ''}`;
      responsory = /РЭСПАНСОРЫЙ/iu.test(match[1]);
      if (responsory) {
        node.setAttribute('data-office-responsory-heading', '');
        if (readingBody) node.setAttribute('data-office-after-reading', '');
      }
      readingBody = false;
      continue;
    }
    const previous = node.previousElementSibling;
    if (isReference(text) && previous?.hasAttribute('data-liturgical-heading') && !previous.querySelector('[data-office-reference]')) {
      previous.innerHTML += ` <span data-office-reference>${escape(text)}</span>`;
      node.remove();
      continue;
    }
    if (isReference(text) && (responsory || node.hasAttribute('data-liturgical-subheading'))) {
      node.setAttribute('data-office-reference', '');
      continue;
    }
    if (/^[КН]\.\s/u.test(text) || (responsory && /^(?:Хвала Айцу|Хвала Отцу|І цяпер|Як было)/iu.test(text))) {
      responsory = true;
      node.setAttribute('data-office-response', '');
      // Source colour/font wrappers remain; the speaker colour follows the theme.
      if (!node.querySelector('[data-office-speaker]')) {
        const replies = compactReplies(node);
        if (replies.length) node.replaceWith(replies.map(reply => `<p data-office-response>${markSpeaker(reply)}</p>`).join(''));
        else node.innerHTML = markSpeaker(node.innerHTML);
      }
    } else if (text) {
      if (!node.hasAttribute('data-office-source') && !node.hasAttribute('data-office-bibliography') && !node.hasAttribute('data-office-theme')) readingBody = true;
      responsory = false;
    } else if (responsory) {
      node.setAttribute('data-office-response-gap', '');
    }
  }
  return lectionHeading + root.toString();
}
