import MarkdownIt from 'markdown-it';
import TurndownService from 'turndown';
import { collectLegacyPrayerSpeakers, collectQuotedPrayerSpeakers, projectLegacyPrayerSpeakers, normalizePrayerLegacyMarkdown, prayerLegacyStructure } from './prayerLegacyFormatting.js';
import { attachPrayerSectionAnchors } from './prayerSectionAnchors.mjs';

export const PRAYER_TEXT_FORMAT = 'mybrev-markdown';
export const PRAYER_TEXT_FORMAT_VERSION = 1;

// Cyrillic labels are distinct from their Latin lookalikes. V/R describe
// versicle/response, not an inferred priest/cantor identity.
export const PRAYER_SPEAKERS = Object.freeze({
  'К.': 'cantor', 'С.': 'priest', 'Н.': 'people', 'Д.': 'deacon',
  'Л.': 'reader', 'Ц.': 'celebrant', 'V.': 'versicle', 'R.': 'response',
  'У.': 'all', 'Усе:': 'all', 'Усе.': 'all', 'Цэлебрант:': 'celebrant',
});

export const isInvitationPrefix = (value) => /^[*_]*(?:Мол[іi]мся|Памол[іi]мся)(?:[.:]|[*_]+[.:]?|$)/u.test(value);

export function prayerSpeakerPrefix(value, { pairedInvocation = false, displayRoles = false } = {}) {
  const match = displayRoles ? /^( {0,3})([КСНДЛЦУVR]\.:?|Усе[.:]|Цэлебрант:)(?=[ \t]+\S)/u.exec(value) : /^( {0,3})([КСНДЛЦУVR]\.:?|Усе:|Цэлебрант:)(?=[ \t]+\S)/u.exec(value);
  if (!match) return null;
  const rest = value.slice(match[0].length).trim();
  const invitation = displayRoles && isInvitationPrefix(rest);
  // Initials and an unpunctuated surname are ambiguous, so leave them alone.
  if (!invitation && match[2].includes('.') && (/^\p{Lu}\./u.test(rest)
    || (!pairedInvocation && /^\p{Lu}\p{Ll}+(?:\s+\p{Lu}\p{Ll}+)*$/u.test(rest)))) return null;
  if (/^[КСНДЛЦУ]/u.test(match[2]) && /^\p{Lu}[\p{Ll}\p{M}-]+(?:\s+\p{Lu}[\p{Ll}\p{M}-]+)*:/u.test(rest)
    && !invitation && !/^(?:Молімся|Памолімся):/u.test(rest)) return null;
  return { from: match[1].length, to: match[0].length, label: match[2], role: PRAYER_SPEAKERS[match[2].replace(/\.:$/, '.')] };
}

/** Source ranges shared by the reader and CodeMirror; never rewrites input. */
export function prayerSpeakerRanges(source = '') {
  return [...collectLegacyPrayerSpeakers(source, { displayRoles: true }).map(({ from, to, label, role, line, kind }) => ({ from, to, label, role, line, kind })),
    ...collectQuotedPrayerSpeakers(source)].sort((a, b) => a.from - b.from);
}

const RUBRIC_LINE_PATTERN = /^(?:Святар|Народ|Усе|Дыякан|Біскуп|Цэлебрант|Лектар|Псальміст|Кантар)\b[^.!?]*:$/i;
const RUBRIC_ACTOR_PATTERN = /(?:^|[^\p{L}])(?:святар|народ|усе|дыякан|біскуп|цэлебрант|лектар|псальміст|кантар|міністрант|пэнітэнт|вернікі|священник|диакон|епископ|чтец|псаломщик|верующие)(?=$|[^\p{L}])/iu;
const RUBRIC_ACTION_PATTERN = /(?:ўста(?:е|юць)|садзяц|кленчац|моляц|адказва|спява|прамаўля|чытае|каж[аыуе]|робіць|заахвочвае|просіць|акрапляе|уваходз|завяршае|маўчыць|пакланяецца|стаіць|бярэ|падае|благаслаўляе|садзіцца|стоят|садятся|кланяется|молится|отвечает|поет|говорит|читает|делает|призывает|просит|окропляет|благословляет)/iu;

function rubricPlugin(md) {
  md.block.ruler.before('fence', 'rubric', (state, startLine, endLine, silent) => {
    const start = state.bMarks[startLine] + state.tShift[startLine];
    const max = state.eMarks[startLine];
    if (state.src.slice(start, max).trim() !== ':::rubric') return false;

    let nextLine = startLine + 1;
    for (; nextLine < endLine; nextLine += 1) {
      const lineStart = state.bMarks[nextLine] + state.tShift[nextLine];
      const lineEnd = state.eMarks[nextLine];
      if (state.src.slice(lineStart, lineEnd).trim() === ':::') break;
    }

    if (nextLine >= endLine) return false;
    if (silent) return true;

    const open = state.push('rubric_open', 'aside', 1);
    open.block = true;
    open.map = [startLine, nextLine + 1];
    state.md.block.tokenize(state, startLine + 1, nextLine);
    const close = state.push('rubric_close', 'aside', -1);
    close.block = true;
    state.line = nextLine + 1;
    return true;
  });

  md.renderer.rules.rubric_open = () => '<aside class="prayer-rubric">\n';
  md.renderer.rules.rubric_close = () => '</aside>\n';
}

const markdownOptions = {
  html: false,
  linkify: false,
  typographer: false,
  // Prayer and litany sources use intentional single line breaks for
  // invocations and responses. CommonMark soft breaks would collapse them.
  breaks: true,
};
const markdown = new MarkdownIt(markdownOptions).use(rubricPlugin);
// Inspection only. Recognize rejected link destinations and raw HTML so the
// publication check can diagnose them before the normal renderer escapes them.
const policyMarkdown = new MarkdownIt({ ...markdownOptions, html: true }).use(rubricPlugin);
policyMarkdown.validateLink = () => true;
export function inspectPrayerMarkdown(source, diagnoseAnchors) {
  const tokens = policyMarkdown.parse(source, {});
  return diagnoseAnchors ? attachPrayerSectionAnchors(tokens, diagnoseAnchors) : tokens;
}

function createTurndown({ emphasisAsRubric = false } = {}) {
  const turndown = new TurndownService({
    headingStyle: 'atx',
    bulletListMarker: '-',
    codeBlockStyle: 'fenced',
    emDelimiter: '_',
    strongDelimiter: '**',
  });

  turndown.addRule('mybrev-rubric', {
    filter(node) {
      if (node.nodeName !== 'P') return false;
      let ancestor = node.parentNode;
      while (ancestor) {
        if (ancestor.nodeName === 'LI') return false;
        ancestor = ancestor.parentNode;
      }
      const className = node.getAttribute?.('class') || '';
      const text = (node.textContent || '').trim();
      const meaningfulChildren = Array.from(node.childNodes || [])
        .filter((child) => child.nodeType !== 3 || child.textContent.trim());
      const onlyEmphasis = meaningfulChildren.length === 1 && meaningfulChildren[0].nodeName === 'EM';
      return /(?:^|\s)(?:rubric|mass-rubric-line)(?:\s|$)/i.test(className)
        || (emphasisAsRubric && (onlyEmphasis || RUBRIC_LINE_PATTERN.test(text)));
    },
    replacement(content, node) {
      const text = emphasisAsRubric
        ? (node.textContent || content).trim().replace(/^[_*]+|[_*]+$/g, '').trim()
        : content.trim();
      return text ? `\n\n:::rubric\n${text}\n:::\n\n` : '';
    },
  });

  if (emphasisAsRubric) {
    turndown.addRule('mybrev-inline-rubric', {
      filter(node) {
        if (node.nodeName !== 'EM') return false;
        let ancestor = node.parentNode;
        while (ancestor) {
          if (ancestor.nodeName === 'LI') return false;
          ancestor = ancestor.parentNode;
        }
        return true;
      },
      replacement(content, node) {
        const text = (node.textContent || content).trim();
        return text ? `\n\n:::rubric\n${text}\n:::\n\n` : '';
      },
    });
  }

  turndown.remove(['script', 'style', 'iframe', 'object']);
  return turndown;
}

export function normalizePrayerMarkdown(value = '') {
  return String(value)
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+$/gm, '')
    .replace(/^#{1,6}\s*$/gm, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function repairStandaloneStrongMarkers(lines) {
  const repaired = [];
  let changed = false;
  let index = 0;

  while (index < lines.length) {
    if (lines[index].trim() !== '**') {
      repaired.push(lines[index]);
      index += 1;
      continue;
    }

    const closingIndex = lines.findIndex((line, candidateIndex) => (
      candidateIndex > index && line.trim() === '**'
    ));
    const content = closingIndex > index ? lines.slice(index + 1, closingIndex) : [];
    const hasText = content.some((line) => line.trim());
    const containsList = content.some((line) => /^\s*(?:[-+*]|\d+[.)])\s+/.test(line));

    if (closingIndex === -1 || !hasText || containsList) {
      repaired.push(lines[index]);
      index += 1;
      continue;
    }

    let paragraphStart = -1;
    content.forEach((line, contentIndex) => {
      if (line.trim() && paragraphStart === -1) paragraphStart = contentIndex;
      const paragraphEnds = paragraphStart !== -1
        && (!line.trim() || contentIndex === content.length - 1);
      if (!paragraphEnds) return;

      const paragraphEnd = line.trim() ? contentIndex : contentIndex - 1;
      content[paragraphStart] = content[paragraphStart].replace(/^(\s*)/, '$1**');
      content[paragraphEnd] = `${content[paragraphEnd]}**`;
      paragraphStart = -1;
    });

    repaired.push(...content);
    changed = true;
    index = closingIndex + 1;
  }

  return { lines: repaired, changed };
}

export function autoFixPrayerMarkdown(value = '') {
  const original = String(value ?? '');
  if (parsePrayerMarkdown(original, PRAYER_TEXT_FORMAT).some((token) => ['fence', 'code_block'].includes(token.type))) {
    return { markdown: original, changed: false, fixes: [] };
  }
  const fixes = [];
  let source = original;

  if (looksLikeHtml(source)) {
    source = htmlToPrayerMarkdown(source);
    fixes.push('HTML пераўтвораны ў Markdown');
  }

  const cleaned = source
    .replace(/\r\n?/g, '\n')
    .replace(/\u00a0/g, ' ')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/[ \t]+$/gm, '');
  if (cleaned !== source) fixes.push('прыбраны службовыя прабелы і сімвалы');
  source = cleaned;

  const normalizedLines = source.split('\n').map((line) => {
    const trimmed = line.trim();

    if (/^:{2,3}\s*rubric\s*$/i.test(trimmed)) return ':::rubric';
    if (/^:{2,3}\s*$/.test(trimmed)) return ':::';

    return line
      .replace(/^(\s{0,3})(#{1,6})([^\s#])/, '$1$2 $3')
      .replace(/^(\s*)[•●▪◦]\s*/, '$1- ')
      .replace(/^(\s*)(\d+)[.)]\s*(?=\S)/, '$1$2. ');
  });
  if (normalizedLines.join('\n') !== source) fixes.push('выпраўлены загалоўкі, спісы і маркеры рубрык');

  const strongRepair = repairStandaloneStrongMarkers(normalizedLines);
  if (strongRepair.changed) fixes.push('выпраўлены парныя маркеры тлустага тэксту');

  const balancedLines = [];
  let rubricOpen = false;
  let rubricPairsFixed = false;

  strongRepair.lines.forEach((line) => {
    const marker = line.trim();
    if (marker === ':::rubric') {
      if (rubricOpen) {
        balancedLines.push(':::');
        rubricPairsFixed = true;
      }
      balancedLines.push(':::rubric');
      rubricOpen = true;
      return;
    }

    if (marker === ':::') {
      if (!rubricOpen) {
        rubricPairsFixed = true;
        return;
      }
      balancedLines.push(':::');
      rubricOpen = false;
      return;
    }

    balancedLines.push(line);
  });

  if (rubricOpen) {
    balancedLines.push(':::');
    rubricPairsFixed = true;
  }
  if (rubricPairsFixed) fixes.push('адноўлены пары рубрык');

  const markdown = normalizePrayerMarkdown(balancedLines.join('\n'));
  if (markdown !== balancedLines.join('\n')) fixes.push('нармалізаваны пустыя радкі');

  return {
    markdown,
    changed: markdown !== original,
    fixes: [...new Set(fixes)],
  };
}

function stripStandaloneEmphasis(value) {
  let result = value.trim();
  let changed = true;
  while (changed) {
    changed = false;
    if (result.startsWith('**') && result.endsWith('**') && result.length > 4) {
      result = result.slice(2, -2).trim();
      changed = true;
    } else if (result.startsWith('_') && result.endsWith('_') && result.length > 2) {
      result = result.slice(1, -1).trim();
      changed = true;
    }
  }
  return result;
}

function isRubricInstruction(line) {
  const text = stripStandaloneEmphasis(line);
  if (!text || text.length > 650 || /[«»]/u.test(text)) return false;
  // Abbreviated speaker labels introduce spoken text. They are styled inline
  // by the prayer view and must not turn an entire spoken line into a rubric.
  if (/^[КСНДЛЦVRC]\.:?\s/u.test(text)) return false;
  if (!RUBRIC_ACTOR_PATTERN.test(text)) return false;

  return RUBRIC_ACTION_PATTERN.test(text);
}

/**
 * Promotes only high-confidence liturgical directions to MyBrev rubric blocks.
 * Biblical quotations, prayers, litany responses, and abbreviated speaker lines
 * are deliberately preserved as authored text.
 */
export function promotePrayerRubrics(value = '') {
  const tokens = parsePrayerMarkdown(value, PRAYER_TEXT_FORMAT);
  if (tokens.some((token) => ['fence', 'code_block'].includes(token.type))) {
    return { markdown: String(value), changed: false, rubricsAdded: 0 };
  }
  const excluded = new Set();
  for (const token of tokens) {
    if (['blockquote_open', 'heading_open', 'list_item_open'].includes(token.type) && token.map) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) excluded.add(line);
    }
  }
  const source = String(value).replace(/\r\n?/g, '\n');
  const lines = source.split('\n');
  const result = [];
  let rubricOpen = false;
  let rubricsAdded = 0;

  lines.forEach((line, index) => {
    const marker = line.trim();
    if (marker === ':::rubric') {
      rubricOpen = true;
      result.push(line);
      return;
    }
    if (marker === ':::') {
      rubricOpen = false;
      result.push(line);
      return;
    }
    if (rubricOpen || excluded.has(index) || !isRubricInstruction(line)) {
      result.push(line);
      return;
    }

    if (result.length && result.at(-1).trim()) result.push('');
    result.push(':::rubric', stripStandaloneEmphasis(line), ':::');
    if (index < lines.length - 1 && lines[index + 1].trim()) result.push('');
    rubricsAdded += 1;
  });

  const markdown = rubricsAdded ? normalizePrayerMarkdown(result.join('\n')) : source;
  return { markdown, changed: markdown !== source, rubricsAdded };
}

export function looksLikeHtml(value = '') {
  return /<\/?[a-z][\s\S]*?>/i.test(String(value));
}

export function htmlToPrayerMarkdown(value = '', options = {}) {
  if (!value) return '';
  return normalizePrayerMarkdown(createTurndown(options).turndown(String(value)));
}

export function isPrayerLegacyHtml(source, format = '', options = {}) {
  if (format === PRAYER_TEXT_FORMAT || !looksLikeHtml(source)) return false;
  const knownHtml = format === 'html' || format === 'legacy-html' || options.emphasisAsRubric;
  const richRoot = /^\s*</.test(source) && markdown.parse(source, {})[0]?.type !== 'code_block';
  return Boolean(knownHtml || richRoot);
}

export function toPrayerMarkdown(value = '', format = '', options = {}) {
  if (!value) return '';
  const source = String(value).replace(/\r\n?/g, '\n');
  return isPrayerLegacyHtml(source, format, options) ? htmlToPrayerMarkdown(source, options) : source;
}

// Markdown-it retains the physical line number but trims indentation from
// paragraph tokens. Keep authored insets in the render tree, outside lists
// and code blocks where indentation already carries Markdown semantics.
const prayerLineIndent = /^(?:[ \t\u00a0]|&nbsp;|&#160;|&#x[aA]0;)+/u;

function prayerLineRole(text) {
  const heading = /^\s*(Малітва[.:]?)\s*$/u.exec(text);
  if (heading) return { role: 'prayer-section-heading', label: heading[1] };
  const invitation = /^\s*((?:Мол[іi]мся|Памол[іi]мся)([.:]?))(?=\s|$)/u.exec(text);
  if (invitation && (invitation[2] || !text.slice(invitation[0].length).trim())) {
    return { role: 'prayer-invitation', label: invitation[1] };
  }
  return null;
}

const nameSlotToken = /(?<![\p{L}\p{N}.])N\.(?![\p{L}\p{N}])/gu;

// A name slot requires a source-confirmed formula or an explicit name cue.
function prayerNameSlots(text) {
  const cue = /^\s*\((?:імя|называецца імя|апякун памерлага|маю дачку)/iu;
  const formula = /(?:да[её]м імя|ад імя|слуг[а-яіўё]* (?:Тва[а-яіўё]+(?: \(Тва[а-яіўё]+\))?)|(?:тва[а-яіўё]+|сва[а-яіўё]+) слуг[а-яіўё]*|(?:сына|дачку|біскупа|мітрапаліта|папам нашым|біскупам нашым|душу|паводле|secundum|Papa nostro|Episcopo nostro))\s+$/iu;
  return [...text.matchAll(nameSlotToken)]
    .filter(({ index }) => {
      const after = text.slice(index + 2);
      return cue.test(after) || formula.test(text.slice(0, index)) && !/^\s+\p{Lu}/u.test(after);
    }).map(({ index }) => ({ start: index, end: index + 2, role: 'prayer-name-slot' }));
}

const blessingCrossToken = /✠/gu;

function prayerBlessingCrosses(text) {
  return [...text.matchAll(blessingCrossToken)].filter(({ index }) => {
    const before = text.slice(0, index);
    const after = text.slice(index + 1);
    return /(?:^|[\s\p{P}])благасла[ўв][а-яіўё]*[\s,;:]*$/iu.test(before)
      || (/(?:айца\s+і\s+сына|айцец,?\s+і\s+сын)[\s,]*$/iu.test(before)
        && /^\s+і (?:духа святога|дух святы)(?=[\s\p{P}]|$)/iu.test(after))
      || (/гэты шкаплер\s*$/iu.test(before) && /^\s+у гонар\s/iu.test(after))
      || (/гэтага малітоўніка\s*$/iu.test(before) && /^\s+будзе ўзносіць\s/iu.test(after));
  }).map(({ index }) => ({ start: index, end: index + 1, role: 'prayer-blessing-cross' }));
}

// Visible runs exclude code, links and syntax markers. Keep the boundaries
// of emphasis so the role can be applied without rewriting author formatting.
function prayerLineRuns(children) {
  const lines = [{ text: '', runs: [] }];
  let linked = false;
  for (const token of children) {
    const line = lines.at(-1);
    if (['hardbreak', 'softbreak'].includes(token.type)) lines.push({ text: '', runs: [] });
    else if (token.type === 'text' && !linked) {
      line.runs.push({ token, from: line.text.length });
      line.text += token.content;
    } else if (token.type === 'link_open') {
      linked = true;
      line.text += '\uffff';
    } else if (token.type === 'link_close') linked = false;
    else if (['code_inline', 'image'].includes(token.type)) line.text += '\uffff';
  }
  return lines;
}

/** Semantic decoration ranges for the original CodeMirror document. */
export function prayerTextRoleRanges(value = '', speakers = prayerSpeakerRanges(value)) {
  const { lines, paragraphs } = prayerLegacyStructure(value);
  const speakersByLine = new Map(speakers.map((speaker) => [speaker.line - 1, speaker]));
  let offset = 0;
  const offsets = lines.map((line) => {
    const start = offset;
    offset += line.length + 1;
    return start;
  });
  const result = [];
  for (const paragraph of paragraphs) {
    for (const [index, { text }] of prayerLineRuns(paragraph.children).entries()) {
      const row = paragraph.from + index;
      const speaker = speakersByLine.get(row);
      const role = prayerLineRole(speaker ? text.trimStart().slice(speaker.label.length) : text);
      const raw = lines[row];
      for (const [pattern, roles] of [[nameSlotToken, prayerNameSlots(text)], [blessingCrossToken, prayerBlessingCrosses(text)]]) {
        if (!roles.length) continue;
        const rawMarks = [...raw.matchAll(pattern)];
        const visibleMarks = [...text.matchAll(pattern)];
        if (rawMarks.length !== visibleMarks.length) continue;
        const byStart = new Map(roles.map(mark => [mark.start, mark]));
        for (const [index, visible] of visibleMarks.entries()) {
          const mark = byStart.get(visible.index);
          if (!mark) continue;
          const from = offsets[row] + rawMarks[index].index;
          result.push({ from, to: from + mark.end - mark.start, role: mark.role });
        }
      }
      if (!role) continue;
      const start = speaker ? speaker.to - offsets[row] : 0;
      const label = role.label.replace(/[.:]$/u, '');
      const position = raw.indexOf(label, start);
      if (position < 0 || !/^[\s*_]*$/u.test(raw.slice(start, position))) continue;
      const end = position + label.length;
      result.push({ from: offsets[row] + position, to: offsets[row] + end, role: role.role });
      if (role.label.length > label.length) {
        const punctuation = raw.slice(end).match(/^[*_]*[.:]/u)?.[0];
        if (punctuation) result.push({ from: offsets[row] + end + punctuation.length - 1,
          to: offsets[row] + end + punctuation.length, role: role.role });
      }
    }
  }
  return result;
}

function inlineHtml(token, content) {
  const generated = new token.constructor('html_inline', '', 0);
  generated.content = content;
  return generated;
}

function markPrayerTextRoles(token, before, after, verse, hasSpeaker) {
  const lines = prayerLineRuns(token.children);
  const inline = token.children.filter(child => child.type !== 'text' || child.content.trim());
  const station = inline[0]?.type === 'strong_open' && inline.at(-1)?.type === 'strong_close'
    && /^Стацыя\s+[IVXLCDMІ0-9]+[.:]\s+\S/u.test(lines[0].text.trim());
  if (!hasSpeaker && lines.length === 1 && (station || prayerLineRole(lines[0].text)?.role === 'prayer-section-heading')) {
    before.tag = after.tag = 'h2';
    before.type = 'heading_open';
    after.type = 'heading_close';
    return;
  }
  const replacements = new Map();
  let hasRole = false;
  for (const { text, runs } of lines) {
    const role = prayerLineRole(text);
    const ranges = [...prayerNameSlots(text), ...prayerBlessingCrosses(text)];
    if (role) {
      hasRole = true;
      const start = text.indexOf(role.label);
      ranges.push({ start, end: start + role.label.length, role: role.role });
    }
    ranges.sort((left, right) => left.start - right.start);
    for (const { token: child, from } of runs) {
      const value = child.content;
      const pieces = [];
      let written = 0;
      const piece = (content) => {
        const part = new child.constructor('text', '', 0);
        part.content = content;
        return part;
      };
      for (const range of ranges) {
        const left = Math.max(0, range.start - from);
        const right = Math.min(value.length, range.end - from);
        if (left >= right) continue;
        pieces.push(piece(value.slice(written, left)), inlineHtml(child, `<span class="${range.role}">`),
          piece(value.slice(left, right)), inlineHtml(child, '</span>'));
        written = right;
      }
      if (written) replacements.set(child, [...pieces, piece(value.slice(written))]);
    }
  }
  if (replacements.size) token.children = token.children.flatMap((child) => replacements.get(child) || [child]);
  if (verse && lines.length > 1 && !hasSpeaker && !hasRole) before.attrJoin('class', 'prayer-strophe');
}

export function renderPrayerMarkdown(value = '', format = '', { normalizeLegacy = true, verse = false, sectionAnchors = true } = {}) {
  const markdownSource = toPrayerMarkdown(value, format);
  const parse = (source) => parsePrayerTokens(source, format === PRAYER_TEXT_FORMAT && sectionAnchors);
  if (!normalizeLegacy) return markdown.renderer.render(parse(markdownSource), markdown.options, {});
  const source = projectLegacyPrayerSpeakers(markdownSource);
  const eligible = new Map(prayerSpeakerRanges(source).map((range) => [range.line, range]));
  const tokens = parse(source);
  const sourceLines = source.split('\n');
  for (const [index, token] of tokens.entries()) {
    if (token.type !== 'inline') continue;
    const block = tokens[index - 1];
    const isPrayerParagraph = block?.type === 'paragraph_open' && token.level === 1;
    let line = token.map[0] + 1;
    let start = true;
    let hasSpeaker = false;
    const children = [];
    for (const child of token.children || []) {
      const prefix = start && child.type === 'text' ? eligible.get(line) : null;
      if (start && isPrayerParagraph) {
        const raw = sourceLines[line - 1] || '';
        const indent = prayerLineIndent.exec(raw)?.[0];
        if (indent && raw.slice(indent.length).trim()) {
          const width = indent.replace(/&nbsp;|&#160;|&#x[aA]0;/gu, ' ').replace(/\t/gu, '    ').length;
          children.push(inlineHtml(child, `<span class="prayer-line-indent">${'&nbsp;'.repeat(width)}</span>`));
          if (child.type === 'text') child.content = child.content.replace(/^[ \t\u00a0]+/u, '');
        }
      }
      if (prefix && child.content.trimStart().startsWith(prefix.label)) {
        children.push(inlineHtml(child, `<span class="prayer-speaker" data-role="${prefix.role}">${markdown.utils.escapeHtml(prefix.label)}</span>`));
        child.content = child.content.trimStart().slice(prefix.label.length);
        hasSpeaker = true;
      }
      children.push(child);
      start = child.type === 'softbreak' || child.type === 'hardbreak';
      if (start) line += 1;
    }
    token.children = children;
    if (isPrayerParagraph) markPrayerTextRoles(token, block, tokens[index + 1], verse, hasSpeaker);
  }
  return markdown.renderer.render(tokens, markdown.options, {});
}

function parsePrayerTokens(source, sectionAnchors) {
  const tokens = markdown.parse(source, {});
  return sectionAnchors ? attachPrayerSectionAnchors(tokens) : tokens;
}

/** Block tokens of a prayer text, for readers that map blocks to semantics. */
export function parsePrayerMarkdown(value = '', format = '', options = {}) {
  return parsePrayerTokens(toPrayerMarkdown(value, format, options), format === PRAYER_TEXT_FORMAT);
}

/** Renders one inline Markdown fragment (no paragraph wrapper). */
export function renderPrayerInline(value = '') {
  return markdown.renderInline(String(value));
}

export function prayerMarkdownToPlainText(value = '', format = '') {
  const inlineText = (tokens) => tokens.map((token) => {
    if (['softbreak', 'hardbreak'].includes(token.type)) return '\n';
    if (token.type === 'image') return inlineText(token.children || []);
    return token.nesting === 0 ? token.content : '';
  }).join('');
  return parsePrayerMarkdown(value, format)
    .filter((token) => ['inline', 'fence', 'code_block'].includes(token.type))
    .map((token) => token.type === 'inline' ? inlineText(token.children || []) : token.content.trimEnd())
    .join('\n\n').trim();
}

export function validatePrayerMarkdown(value = '') {
  const source = String(value).replace(/\r\n?/g, '\n');
  const errors = [];
  let rubricOpen = false;
  const protectedLines = new Set();
  for (const token of markdown.parse(source, {})) {
    if (['fence', 'code_block'].includes(token.type)) {
      for (let line = token.map[0]; line < token.map[1]; line += 1) protectedLines.add(line);
    }
  }

  source.split('\n').forEach((line, index) => {
    if (protectedLines.has(index)) return;
    const marker = line.trim();
    if (marker === ':::rubric') {
      if (rubricOpen) errors.push({ line: index + 1, message: 'Рубрыка ўжо адкрыта.' });
      rubricOpen = true;
    } else if (marker === ':::') {
      if (!rubricOpen) errors.push({ line: index + 1, message: 'Лішняе закрыццё рубрыкі.' });
      rubricOpen = false;
    }
  });

  if (rubricOpen) errors.push({ line: source.split('\n').length, message: 'Закрыйце рубрыку радком :::.' });
  return errors;
}

/** Warnings do not block saving an intentional quotation or legacy spelling. */
export function diagnosePrayerMarkdown(value = '') {
  const source = String(value);
  const findings = validatePrayerMarkdown(source).map((issue) => ({ ...issue, severity: 'manual', code: 'rubric-balance' }));
  const protectedLines = new Set();
  const tokens = markdown.parse(source, {});
  for (const token of tokens) {
    if (['fence', 'code_block'].includes(token.type)) {
      findings.push({ line: token.map[0] + 1, severity: 'manual', code: 'code', message: 'Код патрабуе ручной праверкі; аўтавыпраўленне адключана.' });
      for (let n = token.map[0]; n < token.map[1]; n += 1) protectedLines.add(n);
    }
  }
  const seen = new Set();
  source.split('\n').forEach((line, index) => {
    if (protectedLines.has(index)) return;
    const add = (code, message, severity = 'review') => findings.push({ line: index + 1, code, message, severity });
    if (/^\s*>/.test(line)) add('quotation', 'Цытата: праверце намер аўтара; знак > захоўваецца.');
    if (/^\s*[КСНДЛЦУVR]\.:\s/u.test(line)) add('legacy-label', 'Спадчынная метка з двукроп’ем чытаецца без змены тэксту.');
    if (/^\s*[CKHNP]\.[ :]?/u.test(line)) add('ambiguous-label', 'Неадназначная лацінская літара або ініцыял; праверце ўдзельніка.', 'manual');
    if (looksLikeHtml(line)) add('html', 'HTML: праверце пераўтварэнне і захаванне зместу.');
    if (/^\s*[_*].+[_*]\s*$/.test(line)) add('emphasis', 'Вылучэнне не азначае рубрыку або адказ народу.');
    if (isRubricInstruction(line)) add('possible-rubric', 'Магчымая рубрыка: патрабуе праверкі па сэнсе.');
    if (/^\s*(?:#{1,6}\S|\*\*\s*$|:{2,3}\s+rubric)/.test(line)) add('markdown-marker', 'Праверце службовыя знакі Markdown.');
    if (/\]\(\s*(?:javascript|data):/i.test(line)) add('unsafe-link', 'Небяспечны адрас спасылкі заблакаваны чытачом.', 'manual');
    if (/\]\(\/prayer\/\s*\)/.test(line)) add('empty-link', 'У спасылцы няма ідэнтыфікатара малітвы.', 'manual');
    if (line.trim().length > 30 && seen.has(line.trim())) add('duplicate-line', 'Паўтор можа быць літургічнай формулай; не выдаляйце аўтаматычна.');
    seen.add(line.trim());
  });
  if (!source.trim()) findings.push({ line: 1, code: 'empty-text', severity: 'manual', message: 'Пустая моўная версія.' });
  return findings;
}

export function prayerTextFields(markdownText, { normalizeLegacy = true } = {}) {
  const source = String(markdownText).replace(/\r\n?/g, '\n');
  return {
    text: normalizeLegacy ? normalizePrayerLegacyMarkdown(source).markdown : source,
    textFormat: PRAYER_TEXT_FORMAT,
    textFormatVersion: PRAYER_TEXT_FORMAT_VERSION,
  };
}
