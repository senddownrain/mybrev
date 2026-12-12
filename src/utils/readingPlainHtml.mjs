export const isReadingHtml = (text) => /<[a-z][\s\S]*>/iu.test(text);

const escapeHtml = (value) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;')
  .replaceAll('>', '&gt;').replaceAll('"', '&quot;').replaceAll("'", '&#039;');

// Match the existing Web plain-text renderer, including the final acclamation.
export function formatPlainReadingHtml(text, italicLines = []) {
  return String(text).split(/\n{2,}/u).map((paragraph) => {
    const lines = paragraph.split('\n').map((line) => {
      const escaped = escapeHtml(line);
      return italicLines.includes(line) ? `<em>${escaped}</em>` : escaped;
    });
    const className = /^Гэта слова (?:Пана|Божае)\.?$/iu.test(paragraph.trim()) ? ' class="reading-acclamation"' : '';
    return `<p${className}>${lines.join('<br>')}</p>`;
  }).join('');
}
