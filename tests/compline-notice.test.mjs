import test from 'node:test';
import assert from 'node:assert/strict';
import { complineNotice } from '../src/utils/triduumCompline.js';

test('Compline of 24 December carries the night rubric; neighbouring dates do not', () => {
  assert.match(complineNotice({ _calendarDate: '2026-12-24' }), /ў Гадзіне чытанняў і ў Імшы ўначы/u);
  for (const date of ['2026-12-23', '2026-12-25', '2027-01-24']) assert.equal(complineNotice({ _calendarDate: date }), '');
  assert.match(complineNotice({ _dayOfWeek: 7, _ordo: { officeKind: 'triduum' } }), /Пасхальнай вігіліі/u);
});
