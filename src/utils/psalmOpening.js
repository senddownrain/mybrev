import { parse } from 'node-html-parser';
import { liturgicalText } from './liturgicalSourceHtml.js';

const antiphonLabel = /^(?:[1-9]\s*)?ант\.\s*/iu;
const verseNumber = /^\s*\d+[.)]\s*/u;
const leadingSpace = /^(?:\s|&nbsp;|&#0*160;|&#x0*a0;)+/iu;
const visibleText = (html) => liturgicalText(String(html || '').replace(/<br\b[^>]*>/giu, ' '));
const words = (text) => text.replace(/[\u00ad\u2060]/gu, '')
  .replace(/[^\p{L}\p{N}]+/gu, ' ').trim().toLocaleLowerCase('be');
const textOf = (node) => visibleText(node?.innerHTML);
const psalmWords = (text) => words(text.replace(verseNumber, ''));
const isPsalmParagraph = (node) => node?.rawTagName === 'p'
  && !node.hasAttribute('data-liturgical-heading')
  && !node.hasAttribute('data-liturgical-subheading')
  && !/^(?:Хвала Айцу|Хвала Отцу|Як была спрадвеку)(?:\s|[,.]|$)/iu.test(textOf(node))
  && !antiphonLabel.test(textOf(node));

function precedingText(paragraph, marker) {
  let html = '';
  for (let node = marker; node !== paragraph; node = node.parentNode) {
    const siblings = node.parentNode.childNodes;
    html = siblings.slice(0, siblings.indexOf(node)).join('') + html;
  }
  return visibleText(html);
}

function followingParagraph(paragraph) {
  let next = paragraph.nextElementSibling;
  while (next?.rawTagName === 'p' && !textOf(next)) next = next.nextElementSibling;
  return next;
}

function trimLeadingSpace(nodes) {
  for (const node of nodes) {
    if (node.nodeType === 3) {
      node.rawText = node.rawText.replace(leadingSpace, '');
      if (node.text.trim()) return true;
    } else if (node.rawTagName !== 'br' && trimLeadingSpace([...node.childNodes])) {
      return true;
    }
    node.remove();
  }
  return false;
}

function attachFollowingWord(paragraph, marker) {
  marker.classList.add('psalm-opening-flexa');
  // Trim source breaks and spaces even when the sign is inside inline markup.
  for (let node = marker; node !== paragraph; node = node.parentNode) {
    const siblings = node.parentNode.childNodes;
    if (trimLeadingSpace(siblings.slice(siblings.indexOf(node) + 1))) break;
  }
  marker.insertAdjacentHTML('afterend', '&nbsp;');
}

function markParagraphStart(paragraph) {
  let marker = paragraph.querySelector('.psalm-marker');
  if (marker?.text.trim() !== '†' || precedingText(paragraph, marker)) {
    trimLeadingSpace([...paragraph.childNodes]);
    paragraph.insertAdjacentHTML('afterbegin', '<span class="psalm-marker">†</span>');
    marker = paragraph.firstChild;
  }
  attachFollowingWord(paragraph, marker);
}

/** Keep the full psalm and mark where reading can resume. */
export function formatPsalmOpening(psalmHtml, selectedAntiphonHtml) {
  const antiphon = words(visibleText(selectedAntiphonHtml).replace(antiphonLabel, ''));
  if (!antiphon) return psalmHtml;

  const root = parse(String(psalmHtml || ''));
  let paragraph = root.querySelectorAll('p[data-psalm-strophe]').find(isPsalmParagraph);
  if (!paragraph || root.querySelector('.psalm-opening-flexa')) return psalmHtml;

  // A legacy opening can end at a dagger in a separate paragraph without an
  // asterisk. It still belongs before the first normal strophe.
  let previous = paragraph.previousElementSibling;
  while (previous?.rawTagName === 'p' && !textOf(previous)) previous = previous.previousElementSibling;
  if (isPsalmParagraph(previous) && psalmWords(textOf(previous))
      && /†$/u.test(textOf(previous)) && previous.querySelector('.psalm-marker')) {
    paragraph = previous;
  }

  const opening = psalmWords(textOf(paragraph));
  const next = followingParagraph(paragraph);
  // A source can split a verse at its first cadence into two paragraphs.
  const tail = /[*†]$/u.test(textOf(paragraph)) && isPsalmParagraph(next)
    && psalmWords(textOf(next)) && !next.querySelector('.psalm-marker') ? next : null;
  if (antiphon === opening || (tail && antiphon === opening + ' ' + psalmWords(textOf(tail)))) {
    let continuation = tail && antiphon !== opening ? followingParagraph(tail) : next;
    const isolated = textOf(continuation) === '†' ? continuation : null;
    if (isolated) continuation = followingParagraph(isolated);
    if (!isPsalmParagraph(continuation) || !psalmWords(textOf(continuation))) return psalmHtml;
    markParagraphStart(continuation);
    isolated?.remove();
    return root.innerHTML;
  }

  const markers = paragraph.querySelectorAll('.psalm-marker');
  const index = markers.findIndex((marker) => psalmWords(precedingText(paragraph, marker)) === antiphon);
  if (index < 0) return psalmHtml;
  const cadence = markers[index];
  let marker = markers[index + 1];
  if (marker?.text.trim() !== '†' || psalmWords(precedingText(paragraph, marker)) !== antiphon) {
    cadence.insertAdjacentHTML('afterend', ' <span class="psalm-marker">†</span>');
    marker = paragraph.querySelectorAll('.psalm-marker')[index + 1];
  }
  attachFollowingWord(paragraph, marker);
  return root.innerHTML;
}

/** Add a trailing dagger to the verified opening antiphon only. */
export function addOpeningAntiphonFlexa(html) {
  if (!html) return html;
  const root = parse(String(html));
  const target = root.querySelectorAll('p').findLast((p) => textOf(p)) || root;
  const visible = textOf(target);
  if (!visible || /†$/u.test(visible)) return html;
  target.insertAdjacentHTML('beforeend', ' <span class="psalm-antiphon-flexa">†</span>');
  return root.innerHTML;
}
