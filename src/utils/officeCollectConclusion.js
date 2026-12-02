import { parse } from 'node-html-parser';

/**
 * Display-only conclusion of the concluding prayer, chosen by the Hour:
 *   'full'  — Office of Readings, Lauds, Vespers;
 *   'short' — daytime Hours and Compline.
 * One stored prayer serves several Hours, so the data are never rewritten.
 * Every formula below is the approved Belarusian text already used in the
 * corpus; nothing is composed. Twin: ibreviarybyapp office_collect_conclusion.dart.
 */
export const FULL_OFFICE_COLLECT_CONCLUSION =
  'Праз Пана нашага Езуса Хрыста, Твайго Сына, які з Табою жыве і валадарыць у еднасці Духа Святога, Бог, праз усе вякі вечныя. Амэн.';
export const COLLECT_CONCLUSIONS = Object.freeze({
  // Prayer addressed to the Father.
  father: {
    full: FULL_OFFICE_COLLECT_CONCLUSION,
    short: 'Праз Хрыста, Пана нашага. Амэн.',
  },
  // The Son is named at the end.
  son: {
    full: 'Які з Табою жыве і валадарыць у еднасці Духа Святога, Бог, праз усе вякі вечныя. Амэн.',
    short: 'Які жыве і валадарыць праз усе вякі вечныя. Амэн.',
  },
  // Prayer addressed to the Son.
  toSon: {
    full: 'Які жывеш і валадарыш з Богам Айцом у еднасці Духа Святога, Бог, праз усе вякі вечныя. Амэн.',
    short: 'Які жывеш і валадарыш праз усе вякі вечныя. Амэн.',
  },
});

// Case matters: a lowercase «які з Табою…» is part of the prayer's sentence.
const pattern = (text) => new RegExp(`${text.replace(/ /gu, '\\s+')}\\s*$`, 'u');
const AMEN = '(?:\\s+Амэн\\.?)?';
const FOREVER_ANY = '(?:(?:праз усе )?(?:на )?(?:вякі|векі) вечныя)';

// `to` lists the forms of the Hour in which the stored text is replaced.
const RULES = [
  // Stored short forms (one with the doubled word that occurs in a source).
  { kind: 'father', to: ['full', 'short'], re: pattern('Праз Пана нашага(?: нашага)?\\.?') },
  { kind: 'son', to: ['full', 'short'], re: pattern('Які з Табою жыве(?: і валадарыць)?\\.?') },
  // Stored full forms: shortened only where the Hour takes the short one.
  { kind: 'father', to: ['short'], re: pattern(`Праз Пана нашага Езуса Хрыста, Твайго Сына, які з Табою жыве і валадарыць у еднасці Духа Святога, Бог, праз усе вякі вечныя\\.?${AMEN}`) },
  { kind: 'son', to: ['short'], re: pattern(`Які з Табою жыве і валадарыць у еднасці Духа Святога, Бог, праз усе вякі вечныя\\.?${AMEN}`) },
  { kind: 'toSon', to: ['short'], re: pattern(`Які жывеш і валадарыш з Богам Айцом у еднасці Духа Святога, Бог, праз усе вякі вечныя\\.?${AMEN}`) },
  // The short form of a prayer to the Son, stored for the daytime.
  { kind: 'toSon', to: ['full'], re: pattern(`Які жывеш і валадарыш ${FOREVER_ANY}\\.?${AMEN}`) },
];

// Letters typed in the sources as Latin look-alikes; same length, so offsets hold.
const lookalikes = (text) => text.replace(/i/gu, 'і').replace(/I/gu, 'І');

/** `[start, replacement]` for the end of one prayer segment, or null. */
function conclusionAt(segment, form) {
  const text = lookalikes(segment);
  for (const rule of RULES) {
    if (!rule.to.includes(form)) continue;
    const match = rule.re.exec(text);
    if (match) return [match.index, COLLECT_CONCLUSIONS[rule.kind][form]];
  }
  return null;
}

const BOUNDARIES = new Set(['P', 'DIV', 'BR', 'HR', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6']);
const escapeText = (text) => text.replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;');

export function formatOfficeCollectConclusion(value, form) {
  const source = String(value || '');
  if (!/Праз|Які/u.test(lookalikes(source))) return source;
  if (!source.includes('<')) {
    return source.split('\n').map((line) => {
      const hit = conclusionAt(line, form);
      return hit ? line.slice(0, hit[0]) + hit[1] : line;
    }).join('\n');
  }

  const root = parse(source);
  let run = [];
  let changed = false;
  // A formula split by inline markup is left as stored.
  const flush = () => {
    const last = [...run].reverse().find((node) => node.text.trim() !== '');
    run = [];
    if (!last) return;
    const text = last.text;
    const hit = conclusionAt(text, form);
    if (!hit) return;
    last.rawText = escapeText(text.slice(0, hit[0]) + hit[1]);
    changed = true;
  };
  const visit = (node) => {
    if (node.nodeType === 3) { run.push(node); return; }
    const boundary = BOUNDARIES.has(node.rawTagName?.toUpperCase());
    if (boundary) flush();
    node.childNodes.forEach(visit);
    if (boundary) flush();
  };
  visit(root);
  flush();
  return changed ? root.toString() : source;
}

/** The long conclusion (Office of Readings, Lauds, Vespers). */
export const expandOfficeCollectConclusion = (value) => formatOfficeCollectConclusion(value, 'full');
