import assert from 'node:assert/strict';
import test from 'node:test';
import { groupNoteApplicability } from '../scripts/ordo/lib/group-note-applicability.mjs';
import { selectOrdoNotes } from '../src/utils/ordo/notes.js';

test('equivalent notes keep each date paired with its own diocese and validity', () => {
  const note = (dioceseId, day, validUntil) => ({
    text: 'Набажэнства', scope: { level: 'diocese', dioceseId },
    selector: { type: 'fixed-date', month: 5, day }, validUntil,
  });
  const input = [note('pinsk', 1), note('pinsk', 2), note('grodno', 3, '2026-12-31')];
  const brokenGroup = [{ ...input[0], scope: { level: 'diocese', dioceseIds: ['pinsk', 'grodno'] } }];
  const fixedGroups = groupNoteApplicability(input).map(({ note: grouped }) => grouped);
  const matches = (notes, diocese, date) => selectOrdoNotes(notes, { date }, { context: { diocese } }).length;
  assert.equal(matches(brokenGroup, 'pinsk', '2026-05-02'), 0);
  assert.equal(matches(brokenGroup, 'grodno', '2026-05-01'), 1);
  assert.equal(fixedGroups.length, 2);
  for (const diocese of ['pinsk', 'grodno']) {
    for (const date of ['2026-05-01', '2026-05-02', '2026-05-03', '2027-05-03']) {
      assert.equal(matches(fixedGroups, diocese, date), matches(input, diocese, date), `${diocese} ${date}`);
    }
  }
});
