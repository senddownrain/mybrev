export const PSALMODY_MODES = ['left-break', 'left-break-indent', 'alternating-stanzas'];
export const normalizePsalmodyMode = (value) => PSALMODY_MODES.includes(value) ? value : 'left-break';

// Missing legacy keys had effective defaults alternatingIndent + inline.
// With neither key present this is a new install, whose default is left-break.
export function loadPsalmodyMode(storage) {
  const saved = storage.getItem('psalmodyMode');
  if (PSALMODY_MODES.includes(saved)) return saved;
  const layout = storage.getItem('psalmVerseLayout');
  const breaks = storage.getItem('psalmMarkerBreakMode');
  if (layout === null && breaks === null) return 'left-break';
  if (layout !== 'alignedLeft') return 'alternating-stanzas';
  return breaks === 'breakAfterMarker' ? 'left-break-indent' : 'left-break';
}

/** Decorate only the selected psalm's strophes, keeping inline markup intact. */
export function decoratePsalmody(root, { mode = 'left-break', dimmedSide = null, interactive = true } = {}) {
  const strophes = [...root.querySelectorAll('p[data-psalm-strophe]')]
    .filter((p) => !p.hasAttribute('data-liturgical-subheading')
      && !p.hasAttribute('data-liturgical-heading')
      && !/^(?:\d+\s*)?Ант\./iu.test(p.textContent.trim()));
  strophes.forEach((p, index) => {
    p.dataset.psalmSide = index % 2 ? 'B' : 'A';
    if (interactive) {
      p.setAttribute('role', 'button');
      p.setAttribute('tabindex', '0');
      p.setAttribute('aria-pressed', String(p.dataset.psalmSide === dimmedSide));
      p.setAttribute('aria-label', `Частка ${p.dataset.psalmSide}: ${p.textContent.replace(/\s+/gu, ' ').trim()}`);
      p.setAttribute('aria-description', 'Націсніце, каб зацямніць гэтую частку ва ўсёй гадзіне або аднавіць яе.');
    }
    const first = p.querySelector('.psalm-marker');
    if (first?.textContent.trim() === '†') {
      const before = root.ownerDocument.createRange();
      before.selectNodeContents(p);
      before.setEndBefore(first);
      // An existing strophe-initial dagger already cues the following word,
      // including when the selected antiphon does not echo the opening.
      if (!before.toString().trim()) first.classList.add('psalm-opening-flexa');
    }
    // The renderer owns breaks after a cadence. Remove source copies even
    // when a break and its sign sit under different inline elements. The
    // alternating mode also joins legacy lines within each strophe.
    for (const br of p.querySelectorAll('br')) {
      const before = root.ownerDocument.createRange();
      before.selectNodeContents(p);
      before.setEndBefore(br);
      if (mode === 'alternating-stanzas' || /[*†]$/u.test(before.toString().trimEnd())) {
        br.replaceWith(root.ownerDocument.createTextNode(' '));
      }
    }

    const breaksAfter = (marker) => mode !== 'alternating-stanzas'
      && !marker.classList.contains('psalm-opening-flexa')
      && (mode === 'left-break' || marker.textContent.trim() === '*');
    // Extract the lines backwards, then append them as siblings to keep
    // a line starting with † independent of any earlier asterisk indent.
    const markers = [...p.querySelectorAll('.psalm-marker')];
    const lines = [];
    for (let i = markers.length - 1; i >= 0; i--) {
      const marker = markers[i];
      const range = root.ownerDocument.createRange();
      if (marker.classList.contains('psalm-opening-flexa')) {
        const previous = markers[i - 1];
        range.selectNodeContents(p);
        range.setEndBefore(marker);
        if (previous && breaksAfter(previous)) range.setStartAfter(previous);
        // An existing strophe start or cadence break already owns this line.
        if (!range.toString().trim()) continue;
        range.setStartBefore(marker);
      } else if (breaksAfter(marker)) {
        range.setStartAfter(marker);
      } else {
        continue;
      }
      range.setEnd(p, p.childNodes.length);
      if (!range.toString().trim()) continue;
      const continuation = root.ownerDocument.createElement('span');
      continuation.className = 'psalm-continuation';
      if (mode === 'left-break-indent' && marker.textContent.trim() === '*') {
        continuation.classList.add('psalm-cadence-indent');
      }
      continuation.append(range.extractContents());
      lines.unshift(continuation);
    }
    p.append(...lines);
  });
  keepCadenceWithWord(root);
  return root;
}

/** Render-only, across inline styling boundaries; never join across a line. */
export function cadenceBindingEdits(plain, continuationOffsets = new Set()) {
  const edits = new Map();
  for (const match of plain.matchAll(/([ \t\r\n\u00a0]*)([*†])/gu)) {
    const gap = match[1];
    const marker = match.index + gap.length;
    const previous = plain[match.index - 1];
    if (!previous || /[\s\u2060]/u.test(previous)) continue;
    const continuation = continuationOffsets.has(marker);
    if (gap) {
      edits.set(match.index, continuation ? ' ' : '\u00a0');
      for (let i = match.index + 1; i < marker; i++) edits.set(i, '');
    }
    if (!continuation) edits.set(marker, '\u2060' + plain[marker]);
    else if (!gap) edits.set(marker, ' †');
  }
  for (const match of plain.matchAll(/†[ \t\r\n\u00a0]*(?=[^\s\u2060])/gu)) {
    if (!continuationOffsets.has(match.index)) continue;
    const join = '\u2060\u00a0\u2060';
    if (match[0].length === 1) {
      edits.set(match.index, (edits.get(match.index) ?? '†') + join);
    } else {
      edits.set(match.index + 1, join);
      for (let i = match.index + 2; i < match.index + match[0].length; i++) edits.set(i, '');
    }
  }
  return edits;
}

export function keepCadenceWithWord(root) {
  const run = [];
  const flush = () => {
    if (!run.length) return;
    let plain = '';
    const offsets = new Set();
    for (const node of run) {
      if (node.parentElement?.closest('.psalm-opening-flexa')) {
        const i = node.data.indexOf('†');
        if (i >= 0) offsets.add(plain.length + i);
      }
      plain += node.data;
    }
    const edits = cadenceBindingEdits(plain, offsets);
    let offset = 0;
    for (const node of run) {
      const original = node.data;
      let result = '';
      for (let i = 0; i < original.length; i++) result += edits.get(offset + i) ?? original[i];
      node.data = result;
      offset += original.length;
    }
    run.length = 0;
  };
  const walk = (node) => {
    if (node.nodeType === 3) {
      run.push(node);
      return;
    }
    const boundary = node.nodeType === 1 && (node.matches('p, div, br, hr, li, h1, h2, h3, h4, h5, h6, .psalm-continuation'));
    if (boundary) flush();
    for (const child of node.childNodes) walk(child);
    if (boundary) flush();
  };
  walk(root);
  flush();
  return root;
}
