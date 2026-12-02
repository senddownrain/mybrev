import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { getBundledCalendarDefinitions, setCalendarDefinitions } from '../src/utils/ordo/definitions.js';
import { resolveRuntimeDay } from '../src/utils/ordo/runtime.js';
import { RANK_LABEL_MAP } from '../src/constants/liturgical.js';

const TITLE = 'Святой Сям’і: Езуса, Марыі і Юзафа';
const DIOCESES = ['minsk-mohilev', 'grodno', 'pinsk', 'vitebsk'];

test('Holy Family uses the genitive title in the calendar for every diocese', () => {
  assert.equal(getBundledCalendarDefinitions().celebrations.find(c => c.id === 'holy-family')?.title, TITLE);
  for (const date of ['2026-12-27', '2027-12-26']) {
    for (const diocese of DIOCESES) {
      const day = resolveRuntimeDay(date, { diocese });
      assert.equal(day.primary.id, 'holy-family', `${date}/${diocese}`);
      assert.equal(day.primary.title, TITLE, `${date}/${diocese}`);
    }
  }
});

test('an older Firestore publication cannot restore the nominative Holy Family title', () => {
  const bundled = getBundledCalendarDefinitions();
  try {
    setCalendarDefinitions({
      ...bundled,
      revision: bundled.revision + 1,
      celebrations: bundled.celebrations.map(c => c.id === 'holy-family'
        ? { ...c, title: 'Святая Сям’я: Езус, Марыя і Юзаф' }
        : c),
    });
    assert.equal(resolveRuntimeDay('2026-12-27', { diocese: 'vitebsk' }).primary.title, TITLE);
  } finally {
    setCalendarDefinitions(null);
  }
});

test('Advent 17–24 December and Lent keep commemoration role, but the calendar shows a single optional memorial label', () => {
  for (const date of ['2026-12-21', '2027-03-17']) {
    const day = resolveRuntimeDay(date, { diocese: 'minsk-mohilev' });
    assert.ok(day.commemorations.length > 0, `expected an optional memorial on ${date}`);
    assert.ok(day.commemorations.every(c => c.role === 'commemoration'), date);
  }
  const month = readFileSync(new URL('../src/components/ordo/OrdoMonth.vue', import.meta.url), 'utf8');
  const day = readFileSync(new URL('../src/components/ordo/OrdoDay.vue', import.meta.url), 'utf8');
  assert.match(month, /commemoration: 'Неабавязковы ўспамін'/);
  assert.match(day, /commemoration: 'Неабавязковы ўспамін'/);
  assert.doesNotMatch(month + day, /успамін \(commemoratio\)/);
  assert.match(month, /row\.role === 'commemoration' \? ''/);
  assert.match(day, /row\.role === 'commemoration' \? ''/);
});

test('21 and 23 December: commemoration remains a weekday-only option in all dioceses', () => {
  for (const [date, id] of [['2026-12-21', 'sv-peter-canisius'], ['2026-12-23', 'sv-john-kenty']]) {
    for (const diocese of DIOCESES) {
      const day = resolveRuntimeDay(date, { diocese });
      assert.equal(day.primary.kind, 'temporal', `${date}/${diocese}`);
      assert.equal(day.commemorations.find(c => c.id === id)?.role, 'commemoration', `${date}/${diocese}`);
      assert.ok(!day.officeOptions.some(c => c.id === id), `${date}/${diocese}`);
    }
  }
});

test('Hours metadata localizes commemoration without changing canonical ranks', () => {
  const hours = readFileSync(new URL('../src/components/ItemsList.vue', import.meta.url), 'utf8');
  assert.match(hours, /Неабавязковы ўспамін: /);
  assert.doesNotMatch(hours, /Успамін \(commemoratio\)/i);
  for (const alias of ['commemoration', 'commemoratio', 'memoria-ad-libitum']) {
    assert.equal(RANK_LABEL_MAP[alias], 'Неабавязковы ўспамін');
  }
  assert.equal(RANK_LABEL_MAP['commemoratio-defunctorum'], 'Успамін усіх памерлых вернікаў');
});
