import assert from 'node:assert/strict';
import fs from 'node:fs';
import { DIOCESE_ORDER } from './lib/notes.mjs';
import { applyOrdo03, ORDO_03_REVISION } from './lib/ordo-03.mjs';
import { generateLiturgicalYear } from '../../src/utils/ordo/index.js';
import { groupOrdoNotes } from '../../src/utils/ordoScreen.js';
import { PUBLIC_FIELDS } from '../../src/utils/contentRelease/publicFields.mjs';

const load = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const base = load(process.argv[2]);
assert.equal(base.revision, 6);
const candidate = load('src/data/ordo/notes.json');
assert.equal(candidate.revision, ORDO_03_REVISION);
const { changes, notes } = applyOrdo03(base.notes);
assert.deepEqual(candidate.notes, notes);
const publicFields = PUBLIC_FIELDS.liturgicalOrdoNotes;
const projected = notes.map((note) => Object.fromEntries(
  Object.entries(note).filter(([field]) => publicFields.has(field)),
));
const canonical = ({ ordoNotes, books, booksForReadings, booksForFirstVespers, ...day }) => day;
const ids = (day, diocese) => {
  const grouped = groupOrdoNotes(day.ordoNotes, { date: day.date, diocese });
  return new Set([...grouped.periodNotes, ...grouped.groups.flatMap((group) => group.notes)].map((note) => note.id));
};
const stats = { days: 0, canonChanged: 0, addedDisplays: 0, mergedDisplays: 0, acceptedExclusions: 0,
  selectorCorrections: 0, reviewedReplacements: 0, unexplainedLosses: 0, movedToMergedId: 0 };
const lossByReason = {};
const mergedTargets = new Map();
for (const [id, reason] of changes) {
  if (!reason.startsWith('merged:')) continue;
  const target = reason.slice('merged:'.length);
  if (!mergedTargets.has(target)) mergedTargets.set(target, []);
  mergedTargets.get(target).push(id);
}
for (const diocese of DIOCESE_ORDER) {
  for (let year = 2026; year <= 2032; year += 1) {
    const before = generateLiturgicalYear(year, { diocese, notes: base.notes });
    const after = generateLiturgicalYear(year, { diocese, notes: projected });
    for (const [index, day] of after.entries()) {
      stats.days += 1;
      if (JSON.stringify(canonical(before[index])) !== JSON.stringify(canonical(day))) {
        stats.canonChanged += 1;
        console.error('Canonical difference', day.date, diocese);
      }
      const previous = ids(before[index], diocese);
      const current = ids(day, diocese);
      for (const id of current) {
        if (previous.has(id)) continue;
        if (mergedTargets.get(id)?.some((member) => previous.has(member))) stats.movedToMergedId += 1;
        else stats.addedDisplays += 1;
      }
      for (const id of previous) {
        if (current.has(id)) continue;
        const reason = changes.get(id);
        if (reason) lossByReason[reason] = (lossByReason[reason] ?? 0) + 1;
        if (reason?.startsWith('merged:')) {
          const target = reason.slice('merged:'.length);
          if (day.ordoNotes.some((note) => note.id === target)) stats.mergedDisplays += 1;
          else {
            stats.unexplainedLosses += 1;
            console.error('Missing merge target', day.date, diocese, id, target);
          }
        } else if (reason?.includes('duplicate')) stats.mergedDisplays += 1;
        else if (reason?.startsWith('excluded-')) stats.acceptedExclusions += 1;
        else if (reason?.startsWith('dispensation-') || reason?.startsWith('grodno-rorate-') || reason?.startsWith('year-only')) {
          stats.selectorCorrections += 1;
        } else if (reason) stats.reviewedReplacements += 1;
        else {
          // A shortened text can become identical to another card. The
          // selector still matches and the surviving card has that text.
          const selected = day.ordoNotes.find((note) => note.id === id);
          if (selected && day.ordoNotes.some((note) => current.has(note.id)
            && note.text === selected.text && note.category === selected.category)) {
            stats.mergedDisplays += 1;
          } else {
            stats.unexplainedLosses += 1;
            console.error('Unexplained loss', day.date, diocese, id);
          }
        }
      }
    }
  }
}
console.log(JSON.stringify({
  revision: [base.revision, candidate.revision], ...stats,
  removedDuplicateDisplays: stats.mergedDisplays - stats.movedToMergedId,
  lossByReason,
}, null, 2));
if (stats.canonChanged || stats.unexplainedLosses) process.exitCode = 1;
