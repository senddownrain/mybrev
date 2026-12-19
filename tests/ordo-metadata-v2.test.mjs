import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';

import { VOLUME_RULES, temporalVolumes, volumesForOption } from '../scripts/ordo/metadata-v2/books.mjs';
import { privacyCategory } from '../scripts/ordo/metadata-v2/text.mjs';
import { resolveLiturgicalDate } from '../src/utils/ordo/index.js';
import { daysOfYear } from '../src/utils/ordo/dates.js';

const report = (name) => JSON.parse(fs.readFileSync(new URL(`../reports/ordo-metadata-v2/${name}`, import.meta.url), 'utf8'));
const DIOCESES = ['minsk-mohilev', 'vitebsk', 'pinsk', 'grodno'];
const notes = [...report('common-notes.json').notes, ...report('diocesan-notes.json').notes];
const offered = notes.filter((note) => ['needs-approval', 'ready-for-approval', 'needs-review', 'year-instance'].includes(note.status));
const day = (date, diocese = 'minsk-mohilev', extra = {}) => resolveLiturgicalDate(date, { country: 'BY', diocese, ...extra });

test('every day of 2026-2032 has exactly one temporal volume of each book', () => {
  for (let year = 2026; year <= 2032; year += 1) {
    for (const date of daysOfYear(year)) {
      const resolved = day(date);
      for (const book of ['lectionary', 'liturgy-of-hours']) {
        const hits = new Set(VOLUME_RULES.filter((rule) => rule.book === book
          && (rule.selector.type === 'period' ? rule.selector.period === resolved.period
            : rule.selector.selectors.some((s) => s.period === resolved.period && s.week === resolved.week))).map((rule) => rule.volume));
        assert.equal(hits.size, 1, `${date} ${book}: ${[...hits]}`);
      }
    }
  }
});

test('volume boundaries of Ordinary Time (printed in the sources)', () => {
  const ordinary = (week) => temporalVolumes({ period: 'ordinary', week });
  assert.deepEqual([9, 10, 21, 22].map((w) => ordinary(w).lectionaryVolume), ['III', 'IV', 'IV', 'V']);
  assert.deepEqual([17, 18].map((w) => ordinary(w).hoursVolume), ['III', 'IV']);
});

test('regression: weeks the published data gets wrong', () => {
  // XII week 2027: the published notes show Lectionary III.
  const published = JSON.parse(fs.readFileSync(new URL('../src/data/ordo/notes.json', import.meta.url), 'utf8')).notes;
  const shown = day('2027-06-22', 'vitebsk', { notes: published });
  assert.equal(shown.week, 12);
  assert.equal(shown.books.lectionaryVolume, 'III', 'update this test when the published volumes are fixed');
  assert.equal(temporalVolumes(shown).lectionaryVolume, 'IV');
});

test('Lectionary VI belongs to the chosen option only', () => {
  const resolved = { period: 'ordinary', week: 12, primary: { id: 'temporal' } };
  const sanctoral = new Map([['saint', 'optional'], ['feast', 'proper']]);
  assert.equal(volumesForOption(resolved, 'temporal', sanctoral).lectionaryVolume, 'IV');
  assert.deepEqual(volumesForOption(resolved, 'saint', sanctoral), { lectionaryVolume: 'IV', hoursVolume: 'III', lectionaryAlternativeVolume: 'VI' });
  assert.equal(volumesForOption(resolved, 'feast', sanctoral).lectionaryVolume, 'VI');
});

test('notes: unique stable ids and complete review fields', () => {
  assert.equal(new Set(notes.map((n) => n.id)).size, notes.length);
  for (const note of notes) {
    for (const field of ['category', 'character', 'scope', 'selector', 'proposedText', 'sources', 'confidence', 'status', 'rationale']) {
      assert.ok(note[field] !== undefined && note[field] !== '', `${note.id}: ${field}`);
    }
    assert.ok(!(note.scope.level === 'belarus' && note.scope.dioceseIds.length < 4), note.id);
  }
});

test('no personal or administrative data in the reports', () => {
  for (const note of notes) {
    assert.equal(privacyCategory(note.proposedText), null, note.id);
    if (note.originalText) assert.equal(privacyCategory(note.originalText), null, note.id);
  }
  report('excluded-items.json').items.forEach((item) => assert.ok(!('text' in item) && !('rawText' in item)));
});

test('Pinsk 2026 year instances are not offered', () => {
  for (const note of offered) {
    const dioceses = note.scope.dioceseIds || [note.scope.dioceseId];
    if (dioceses.length === 1 && dioceses[0] === 'pinsk') assert.notEqual(note.selector.type, 'exact-date', note.id);
  }
});

test('new metadata does not change the approved calendar', () => {
  const probe = offered.map((n) => ({ id: n.id, scope: n.scope, selector: n.selector, category: 'liturgical-rule', text: n.proposedText }));
  const calendar = (d) => [d.primary.id, d.color, d.alternatives.map((a) => a.id), d.commemorations.map((a) => a.id)];
  for (const diocese of DIOCESES) {
    for (const date of ['2026-12-17', '2027-02-10', '2027-03-26', '2027-04-01', '2027-06-06', '2027-08-29', '2027-12-04']) {
      assert.deepEqual(calendar(day(date, diocese, { notes: probe })), calendar(day(date, diocese)), `${diocese} ${date}`);
    }
  }
});

test('curated rules follow movable days in later years', () => {
  const rules = notes.filter((n) => ['om2-cur-pentecost-novena', 'om2-cur-divine-mercy-novena'].includes(n.id))
    .map((n) => ({ id: n.id, scope: { level: 'universal' }, selector: n.selector, category: 'devotion', text: n.proposedText }));
  assert.equal(rules.length, 2);
  // Pentecost 2030 is 9 June, Good Friday 2030 is 19 April.
  assert.ok(day('2030-05-31', 'grodno', { notes: rules }).ordoNotes.some((n) => n.id === 'om2-cur-pentecost-novena'));
  assert.ok(day('2030-04-19', 'grodno', { notes: rules }).ordoNotes.some((n) => n.id === 'om2-cur-divine-mercy-novena'));
});

test('Pinsk Triduum prose is anchored by its printed heading', () => {
  const find = (start) => notes.find((note) => note.originalText.startsWith(start) && JSON.stringify(note.scope).includes('pinsk'));
  const shown = (start, date) => day(date, 'pinsk', { notes: offered.map((n) => ({ ...n, text: n.proposedText })) })
    .ordoNotes.some((note) => note.id === find(start).id);
  // 2027: Holy Thursday 25.03, Good Friday 26.03, Holy Saturday 27.03, Easter 28.03.
  assert.ok(shown('1. Сёння найважнейшы дзень', '2027-03-28'));
  assert.ok(!shown('1. Сёння найважнейшы дзень', '2027-03-21'));
  assert.ok(shown('Прыняцце святых алеяў', '2027-03-25'));
  assert.ok(shown('Тыя, хто ўдзельнічаў у Імшы Вячэры', '2027-03-25'));
  assert.ok(shown('Сёння Касцёл прабывае каля Грабніцы', '2027-03-27'));
  assert.ok(!shown('Сёння Касцёл прабывае каля Грабніцы', '2027-03-26'));
  assert.ok(shown('У суботу асабліва рэкамендуецца', '2027-06-12'));
  // Corpus Christi 27.05.2027: the printed eight days of processions.
  assert.ok(shown('На працягу наступных васьмі дзён', '2027-06-03'));
  assert.ok(!shown('На працягу наступных васьмі дзён', '2027-06-04'));
});
