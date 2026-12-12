export const anchorPattern = /^content-[a-zA-Z0-9][a-zA-Z0-9_-]{0,119}$/u;
export const anchorScopePattern = /^c21-[a-zA-Z0-9-]{1,30}$/u;

// A standalone top-level paragraph declares the ID of the next existing block.
// The marker never creates a target of its own.
export function attachPrayerSectionAnchors(tokens, diagnose = () => {}) {
  const result = [];
  for (let i = 0; i < tokens.length; i++) {
    const opening = tokens[i];
    const marker = tokens[i + 1];
    if (opening.type !== 'paragraph_open' || marker?.type !== 'inline' || !marker.content.startsWith('{#content-')) {
      result.push(opening);
      continue;
    }
    const id = /^\{#([^\s{}]+)\}$/u.exec(marker.content)?.[1];
    const target = tokens[i + 3];
    const body = tokens[i + 4];
    const isSection = opening.level === 0 && target?.level === 0 && body?.type === 'inline'
      && ['paragraph_open', 'heading_open'].includes(target.type) && !body.content.startsWith('{#content-')
      && marker.map[1] < target.map[0] && body.content.trim();
    if (!id || !anchorPattern.test(id) || !isSection) {
      diagnose('anchor-invalid', { startLine: marker.map[0] + 1 });
      result.push(opening);
      continue;
    }
    target.attrSet('id', id);
    i += 2;
  }
  return result;
}

export function scrollPrayerSection(event, root, link, anchorScope) {
  const href = link.getAttribute('href');
  if (!root?.contains(link) || !href?.startsWith('#')) return false;
  const fragment = href.slice(1);
  const prefix = `content-${anchorScope}-`;
  const id = anchorScopePattern.test(anchorScope) && fragment.startsWith(prefix) ? `content-${fragment.slice(prefix.length)}` : fragment;
  if (!anchorPattern.test(id)) return false;
  event.preventDefault();
  const target = root.querySelector(`[id="${fragment}"]`);
  if (target) {
    target.scrollIntoView({ block: 'start' });
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
  }
  return true;
}
