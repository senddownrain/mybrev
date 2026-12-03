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

function adaptiveAlignment(paragraph, canvas) {
  if (!canvas) return '';
  const box = paragraph.getBoundingClientRect();
  const style = getComputedStyle(paragraph);
  const language = paragraph.closest('[lang]')?.lang || 'be';
  if (!box.width || !/^(?:be|ru)(?:-|$)/i.test(language)) return '';
  canvas.font = `${style.fontWeight} ${style.fontSize} ${style.fontFamily}`;
  return box.width >= canvas.measureText(sample).width / sample.length * minimumChars ? 'justify' : '';
}

export function markReaderProse(root) {
  const canvas = root.ownerDocument?.createElement('canvas').getContext('2d');
  root.querySelectorAll('[data-reader-verse]').forEach(verse => {
    verse.setAttribute('data-reader-prose', verse.textContent.trim().length >= 40 ? adaptiveAlignment(verse, canvas) : '');
  });
  root.querySelectorAll('p').forEach(paragraph => {
    paragraph.removeAttribute('data-reader-prose');
    if (paragraph.closest(EXCLUDED) || paragraph.querySelector(STRUCTURED)) return;
    const children = [...paragraph.childNodes].filter(node => node.nodeType !== 3 || node.textContent.trim());
    if (children.length === 1 && ['EM', 'I', 'STRONG', 'B'].includes(children[0].tagName)) return;
    // Explicitly coloured/centred legacy paragraphs are captions or rubrics.
    if (paragraph.querySelector('[style*="color"],font[color]')
      || /text-align\s*:\s*(?:center|right)/i.test(paragraph.getAttribute('style') || '')
      || /^(?:\d+\s*)?Ант\.|^[КСНДЛЦVR]\.|^(?:Рэфрэн|ККК)\s/iu.test(paragraph.textContent.trim())) return;
    if (paragraph.textContent.trim().length >= 40) paragraph.setAttribute('data-reader-prose', adaptiveAlignment(paragraph, canvas));
  });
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
