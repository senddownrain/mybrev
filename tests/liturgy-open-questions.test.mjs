/**
 * Regressions for the open editorial questions of
 * ibreviarybyapp docs/liturgical-open-questions.md. Offline.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { expandOfficeCollectConclusion, FULL_OFFICE_COLLECT_CONCLUSION } from '../src/utils/officeCollectConclusion.js';
import { resolveRuntimeDay } from '../src/utils/ordo/runtime.js';
import { resolveLiturgicalDate } from '../src/utils/ordo/index.js';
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

const idsOn = (date) => {
  const day = resolveLiturgicalDate(date, { country: 'BY', diocese: 'minsk-mohilev' });
  return [day.primary, ...day.alternatives].map((item) => item.id);
};

test('24 June 2033: Sacred Heart stays, the Nativity of John the Baptist is kept once', () => {
  assert.equal(idsOn('2033-06-24')[0], 'sacred-heart');
  const kept = ['2033-06-23', '2033-06-25'].filter((date) => idsOn(date).includes('nativity-john-baptist'));
  assert.equal(kept.length, 1);
});

test('24 June 2033: the proposed year override (not published) follows the 2022 arrangement', () => {
  setCalendarDefinitions({
    yearOverrides: [...getBundledCalendarDefinitions().yearOverrides, {
      year: 2033,
      scope: 'belarus',
      targetCelebrationId: 'nativity-john-baptist',
      action: 'move',
      originalDate: '2033-06-24',
      effectiveDate: '2033-06-23',
      from: '2033-06-24',
      to: '2033-06-23',
      reason: 'Proposal: as the Holy See arranged for 2022',
      source: 'manual',
      status: 'confirmed',
      enabled: true,
    }],
  });
  try {
    assert.equal(idsOn('2033-06-23')[0], 'nativity-john-baptist');
    assert.equal(idsOn('2033-06-24')[0], 'sacred-heart');
    assert.ok(idsOn('2033-06-25').includes('immaculate-heart'));
  } finally {
    setCalendarDefinitions(null);
  }
});

// Current Web behaviour, kept until the owner decides about the label.
test('Gospel antiphon cycle options keep the printed «Год X:» label', () => {
  const options = getLiturgicalAlternatives(
    '<p>Год A: Антыфона A.</p><p>Год B: Антыфона B.</p><p>Год C: Антыфона C.</p>',
    'gospel-antiphon',
  );
  assert.deepEqual(options.map((item) => item.title), ['Год A', 'Год B', 'Год C']);
  assert.match(options[1].html, /Год B: Антыфона B\./);
});
