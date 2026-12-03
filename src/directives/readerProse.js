// Opt in only at reader surfaces whose content is ordinary prose. Hours and
// devotional offices never use this directive. No source content is rewritten.
const EXCLUDED = 'h1,h2,h3,h4,h5,h6,aside,blockquote,ul,ol,li,table,pre,figure,nav,button,a,'
  + '.prayer-rubric,.prayer-source,.reading-rubric,.reading-acclamation,.section-ref,'
  + '.psalmody-text,.psalm-strophe,.psalm-verse-text,.alleluia-verse,'
  + '.mass-rubric,.mass-comment,.mass-posture,.mass-alternative,.mass-response,.mass-heading,.mass-acclamation,.mass-invocation,.mass-option,'
  + '.devotional-office,[data-liturgical-heading],[data-liturgical-subheading],'
  + '[data-liturgical-reference],[data-office-source],[data-office-bibliography],[data-office-theme],[data-office-response],[data-psalm-strophe],[data-reader-structure]';
const STRUCTURED = 'br,.prayer-speaker,.mass-speaker,[data-office-speaker],.passion__role,.prayer-section-heading,a';

const sample = 'Умілаваныя, цяпер мы дзеці Божыя, але яшчэ не выявілася, чым будзем.';
const minimumChars = 28;
const observations = new WeakMap();

function hasLooseLines(paragraph, width, fontSize) {
  const doc = paragraph.ownerDocument;
  const text = doc.createTreeWalker(paragraph, window.NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  const lines = [];
  let words = 0;
  let truncated = false;
  scan: for (let node = text.nextNode(); node; node = text.nextNode()) {
    for (const word of node.data.matchAll(/\S+/gu)) {
      if (++words > 140) { truncated = true; break scan; }
      range.setStart(node, word.index);
      range.setEnd(node, word.index + word[0].length);
      for (const rect of range.getClientRects()) {
        if (!rect.width) continue;
        const center = (rect.top + rect.bottom) / 2;
        let line = lines.at(-1);
        if (!line || Math.abs(center - line.center) > fontSize * .45) {
          line = { center, left: rect.left, right: rect.right, parts: 0 };
          lines.push(line);
        }
        line.right = Math.max(line.right, rect.right);
        line.parts += 1;
      }
    }
  }
  // The final line never justifies, including the possibly incomplete end
  // of a bounded sample. A short paragraph can still have one loose line.
  const justifiedLines = lines.slice(0, -1);
  if (!justifiedLines.length) return truncated;
  const growth = justifiedLines.map(({ left, right, parts }) =>
    parts < 2 ? Number.POSITIVE_INFINITY : (width - (right - left)) / (parts - 1) / fontSize);
  return growth.some(value => value > .65)
    || growth.filter(value => value > .4).length / growth.length >= .25;
}

function adaptiveAlignment(paragraph, canvas) {
  if (!canvas) return '';
  const box = paragraph.getBoundingClientRect();
  const style = getComputedStyle(paragraph);
  const language = paragraph.closest('[lang]')?.lang || 'be';
  if (!box.width || !/^(?:be|ru)(?:-|$)/i.test(language)) return '';
  canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  if (box.width < canvas.measureText(sample).width / sample.length * minimumChars) return '';
  return hasLooseLines(paragraph, box.width, Number.parseFloat(style.fontSize)) ? '' : 'justify';
}

export function markReaderProse(root) {
  const canvas = root.ownerDocument?.createElement('canvas').getContext('2d');
  const eligible = [...root.querySelectorAll('[data-reader-verse]')];
  root.querySelectorAll('p').forEach(paragraph => {
    paragraph.removeAttribute('data-reader-prose');
    if (paragraph.closest(EXCLUDED) || paragraph.querySelector(STRUCTURED)) return;
    const children = [...paragraph.childNodes].filter(node => node.nodeType !== 3 || node.textContent.trim());
    if (children.length === 1 && ['EM', 'I', 'STRONG', 'B'].includes(children[0].tagName)) return;
    if (paragraph.querySelector('[style*="color"],font[color]')
      || /text-align\s*:\s*(?:center|right)/i.test(paragraph.getAttribute('style') || '')
      || /^(?:\d+\s*)?Ант\.|^[КСНДЛЦVR]\.|^(?:Рэфрэн|ККК)\s/iu.test(paragraph.textContent.trim())) return;
    if (paragraph.textContent.trim().length >= 40) eligible.push(paragraph);
  });
  // Batch reads after establishing the same native left/hyphenated layout
  // for every candidate. Running this again yields the same classification.
  eligible.forEach(p => p.setAttribute('data-reader-prose', ''));
  const alignment = eligible.map(p => p.textContent.trim().length >= 40 ? adaptiveAlignment(p, canvas) : '');
  eligible.forEach((p, index) => p.setAttribute('data-reader-prose', alignment[index]));
}

export const vReaderProse = {
  mounted(root, { value }) {
    if (value === false) return;
    const measure = () => markReaderProse(root);
    const resize = new window.ResizeObserver(measure);
    resize.observe(root);
    root.ownerDocument.fonts?.addEventListener('loadingdone', measure);
    observations.set(root, { resize, measure });
    measure();
  },
  updated(root, { value }) { if (value !== false) markReaderProse(root); },
  unmounted(root) {
    const observation = observations.get(root);
    if (!observation) return;
    observation.resize.disconnect();
    root.ownerDocument.fonts?.removeEventListener('loadingdone', observation.measure);
  },
};
