import { openFirestoreSnapshot } from './lib/firestore-snapshot.mjs';
import { parse } from 'node-html-parser';

const [snapshotPath] = process.argv.slice(2);
if (!snapshotPath) throw new Error('Provide a local snapshot directory');
const snapshot = await openFirestoreSnapshot(snapshotPath);
const candidates = [];
const counts = {};
const found = (collection, name, id, field, before, after, reason, confidence) => {
  counts[reason] = (counts[reason] || 0) + 1;
  if (after != null) candidates.push({ collection, name, id, field, before, after, reason, confidence });
};

for (const collection of ['days', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums', 'prayers', 'novenaDefinitions']) {
  for (const document of await snapshot.collection(collection) || []) {
    const name = document.title || document.name || document.id;
    function inspect(value, field) {
      if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) inspect(child, field ? field + '.' + key : key);
        return;
      }
      if (typeof value !== 'string') return;
      const add = (before, after, reason, confidence) => found(collection, name, document.id, field, before, after, reason, confidence);
      if (/<p\b/i.test(value) && /(?:Ps\d|Psalm|compPs|^invitatoriumPs)/i.test(field)) {
        counts.psalmFields = (counts.psalmFields || 0) + 1;
        for (const p of parse(value).querySelectorAll('p')) {
          const lines = p.innerHTML.split(/<br\s*\/?>/iu);
          const visible = lines.map(line => parse(line).text.trim());
          if (!p.text.trim()) add('', null, 'emptyPsalmParagraph', 'review');
          if (visible.some(line => /^[*†]$/u.test(line))) add('', null, 'isolatedCadenceSource', 'review');
          for (let index = 1; index < visible.length; index += 1) {
            const previous = visible[index - 1], current = visible[index];
            if (/(?:^|\s)(?:тых|таго|той|тыя),$/iu.test(previous) &&
                /^(?:хто|што|які|якая|якія|каго|каму)\s/u.test(current)) {
              add(previous + '<br>' + current, previous + ' ' + current, 'relativeClauseWrap', 'context');
            } else if (index >= 2 && /[*,;†]$/u.test(previous) === false &&
                !/[.!?]$/u.test(previous) && /^\p{Ll}/u.test(current) &&
                !/[*†]/u.test(current)) add('', null, 'possibleInteriorWrap', 'review');
          }
        }
      }
      if (/officeOfReadingsR[12]$/u.test(field) && /Tursellini/u.test(value)) {
        const before = value.match(/[HН]\.[\s\u00a0]*Tursellini/u)?.[0];
        if (before) add(before, 'H. Tursellini', 'authorInitial', 'verify printed source');
      }
      if (collection === 'prayers' || collection === 'novenaDefinitions') {
        for (const line of value.split(/\r?\n/u)) {
          const dialogue = /^\*(С\.) ([^*]+[,.!?])\*\*(Усе:) ([^*]+[.!?])\*$/u.exec(line);
          if (dialogue) add(line, `${dialogue[1]} _${dialogue[2]}_\n${dialogue[3]} _${dialogue[4]}_`, 'joinedPrayerTurns', 'context');
          if (/<h[1-6]\b[^>]*text-align:\s*justify/ui.test(line)) add('', null, 'legacyJustifiedHeading', 'review');
          if (/^(?:#{1,6}\s|\*\*Стацыя)/u.test(line) && /\S {3,}\S/u.test(line)) add('', null, 'multipleHeadingSpaces', 'review');
          if (/^(?:[КСНДЛЦУ]\.|Усе:)\*{1,2}/u.test(line)) add('', null, 'visiblePrayerMarkup', 'review');
        }
      }
    }
    inspect(document, '');
  }
}
console.log(JSON.stringify({ counts, candidates }, null, 2));
