/**
 * Regressions for the open editorial questions of
 * ibreviarybyapp docs/liturgical-open-questions.md. Offline.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandOfficeCollectConclusion, FULL_OFFICE_COLLECT_CONCLUSION } from '../src/utils/officeCollectConclusion.js';
import { resolveRuntimeDay } from '../src/utils/ordo/runtime.js';
import {
  getBundledCalendarDefinitions, setCalendarDefinitions,
} from '../src/utils/ordo/definitions.js';
import { buildOrdoDayOptions } from '../src/utils/ordoDayOptions.js';
import { getLiturgicalAlternatives } from '../src/utils/liturgicalAlternatives.js';
import { daysFixture, templatesFixture } from './helpers/ordo-days-fixture.mjs';

test('a short collect ending without its full stop is still expanded', () => {
  for (const source of [
    'Учыні так. Праз Пана нашага',
    '<p>Учыні так. Праз Пана нашага</p>',
    '<p><span>Учыні так. Праз Пана нашага</span></p>',
    '<p>Учыні так. Праз Пана нашага.</p>',
  ]) {
    const result = expandOfficeCollectConclusion(source);
    assert.ok(result.includes(FULL_OFFICE_COLLECT_CONCLUSION), source);
    assert.equal(expandOfficeCollectConclusion(result), result, 'idempotent');
  }
  for (const untouched of [
    '<p>Праз Пана нашага Езуса Хрыста, Твайго Сына.</p>',
    '<p>Праз Пана нашага, які жыве.</p>',
  ]) assert.equal(expandOfficeCollectConclusion(untouched), untouched);
});

test('Immaculate Heart offers the Marian Common without published templates', () => {
  const bundled = getBundledCalendarDefinitions();
  setCalendarDefinitions({
    celebrations: bundled.celebrations.map((item) => {
      if (item.id !== 'immaculate-heart') return item;
      const published = { ...item };
      delete published.templates;
      delete published.defaultTemplate;
      return published;
    }),
  });
  try {
    for (const diocese of ['minsk-mohilev', 'grodno', 'pinsk', 'vitebsk']) {
      const date = '2027-06-05';
      const resolved = resolveRuntimeDay(date, { diocese });
      const { context, daysResult } = daysFixture(resolved);
      const { dayOptions } = buildOrdoDayOptions({
        resolved, daysResult, context, date, diocese, templates: templatesFixture(),
      });
      const heart = dayOptions.find((item) => item.ordo.optionId === 'immaculate-heart');
      assert.ok(heart, diocese);
      assert.ok(heart.templates.some((item) => item.choice === 'blessed-virgin-mary'), diocese);
    }
  } finally {
    setCalendarDefinitions(null);
  }
});

test('the prayed Gospel antiphon carries no «Год X:», the choice and the source keep it', () => {
  const source = '<p><span style="color:#ff0000">Год A:</span> Антыфона A.</p>'
    + '<p><span style="color:#ff0000">Год B:</span> Антыфона B.</p><p>Год C: Антыфона B.</p>';
  const options = getLiturgicalAlternatives(source, 'gospel-antiphon');
  assert.deepEqual(options.map((item) => item.title), ['Год A', 'Год B', 'Год C']);
  assert.match(options[1].html, /Антыфона B\./);
  options.forEach((item) => assert.doesNotMatch(item.html, /Год/));
  const single = getLiturgicalAlternatives('<p>Год B: Адна антыфона.</p>', 'gospel-antiphon');
  assert.doesNotMatch(single[0].html, /Год/);
  assert.match(single[0].html, /Адна антыфона/);
  assert.match(source, /Год A:/);
});
