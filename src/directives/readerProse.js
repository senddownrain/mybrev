// Opt in only at reader surfaces whose content is ordinary prose. Hours and
// devotional offices never use this directive. No source content is rewritten.
const EXCLUDED = 'h1,h2,h3,h4,h5,h6,aside,blockquote,ul,ol,li,table,pre,figure,nav,button,a,'
  + '.prayer-rubric,.prayer-source,.reading-rubric,.reading-acclamation,.section-ref,'
  + '.psalmody-text,.psalm-strophe,.psalm-verse-text,.alleluia-verse,'
  + '.mass-rubric,.mass-comment,.mass-posture,.mass-alternative,.mass-response,.mass-heading,.mass-acclamation,.mass-invocation,.mass-option,'
  + '.devotional-office,[data-liturgical-heading],[data-liturgical-subheading],'
  + '[data-liturgical-reference],[data-office-source],[data-office-bibliography],[data-office-theme],[data-office-response],[data-psalm-strophe],[data-reader-structure]';
const STRUCTURED = 'br,.prayer-speaker,.mass-speaker,[data-office-speaker],.passion__role,.prayer-section-heading,a';

const observations = new WeakMap();

// Measure native justification. One em is already a conspicuously wide
// word space in reader body fonts. The CSS leaves the final line unstretched.
function hasLooseWordSpacing(paragraph) {
  const view = paragraph.ownerDocument?.defaultView;
  if (!view || !paragraph.getBoundingClientRect().width) return false;
  const fontSize = Number.parseFloat(view.getComputedStyle(paragraph).fontSize);
  const text = paragraph.ownerDocument.createTreeWalker(paragraph, view.NodeFilter.SHOW_TEXT);
  const range = paragraph.ownerDocument.createRange();
  for (let node = text.nextNode(); node; node = text.nextNode()) {
    for (const space of node.data.matchAll(/[ \t\n\r]+/gu)) {
      range.setStart(node, space.index);
      range.setEnd(node, space.index + space[0].length);
      if ([...range.getClientRects()].some(rect => rect.width > fontSize)) return true;
    }
  }
  return false;
}

export function markReaderProse(root) {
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
  // Batch geometry reads after activating native justification for candidates.
  eligible.forEach(p => p.setAttribute('data-reader-prose', 'justify'));
  const alignment = eligible.map(p => hasLooseWordSpacing(p) ? '' : 'justify');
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
