// Offline comparison on the original PR #356 research inputs.
import { execFileSync } from 'node:child_process';
import { generateLiturgicalYear } from '../../src/utils/ordo/index.js';
import { groupNoteApplicability } from './lib/group-note-applicability.mjs';
import { DIOCESE_ORDER } from './lib/notes.mjs';

const ref = process.argv[2] || '14de3629';
const read = (file) => JSON.parse(execFileSync('git', [
  'show', `${ref}:reports/ordo-metadata-v2/${file}.json`,
], { encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 }));
const byId = new Map(read('diocesan-notes').notes.map((note) => [note.id, note]));
const groups = [...read('v2.1/diocesan-catalog').groups, ...read('v2.1/common-catalog').candidates];
const original = [];
const grouped = [];
const legacy = [];
for (const group of groups) {
  const members = group.memberIds.map((id) => ({ ...byId.get(id), id: group.id }));
  original.push(...members);
  grouped.push(...groupNoteApplicability(members).map(({ note }) => note));
  legacy.push({
    id: group.id, selector: group.selector,
    scope: { level: 'diocese', dioceseIds: group.dioceses },
  });
}

const counts = { days: 0, missing: 0, misattributed: 0, groupingRegressions: 0 };
for (const diocese of DIOCESE_ORDER) {
  for (let year = 2026; year <= 2032; year += 1) {
    const resolve = (notes) => generateLiturgicalYear(year, { diocese, notes });
    const before = resolve(original);
    const broken = resolve(legacy);
    const fixed = resolve(grouped);
    const ids = (day) => new Set(day.ordoNotes.map((note) => note.id));
    before.forEach((day, index) => {
      const expected = ids(day);
      const old = ids(broken[index]);
      const actual = ids(fixed[index]);
      counts.days += 1;
      counts.missing += [...expected].filter((id) => !old.has(id)).length;
      counts.misattributed += [...old].filter((id) => !expected.has(id)).length;
      counts.groupingRegressions += [...expected].filter((id) => !actual.has(id)).length
        + [...actual].filter((id) => !expected.has(id)).length;
    });
  }
}
console.log(JSON.stringify(counts));
if (counts.groupingRegressions) process.exitCode = 1;
