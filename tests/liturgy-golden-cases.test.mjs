/**
 * Independent reference cases (tests/fixtures/parity/golden_cases.json) against
 * the Web Ordo engine. The expectations come from the general norms, not from
 * an engine: Web ↔ Flutter parity alone would accept a shared mistake.
 * The Flutter twin is ibreviarybyapp test/golden_cases_test.dart.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolveLiturgicalDate } from '../src/utils/ordo/index.js';
import notes from '../src/data/ordo/notes.json' with { type: 'json' };

const golden = JSON.parse(fs.readFileSync(new URL('./fixtures/parity/golden_cases.json', import.meta.url), 'utf8'));

function actualOf(day, key) {
  switch (key) {
    case 'cycle': return [day.readingCycle.sunday, day.readingCycle.weekday];
    case 'primary': return day.primary.id;
    case 'hoursVolume': return day.books?.hoursVolume ?? null;
    case 'eveningType': return day.officeResolution.evening.vespers.type;
    case 'eveningOf': return day.officeResolution.evening.vespers.celebrationId ?? null;
    default: return day[key];
  }
}

for (const rule of Object.keys(golden.rules)) {
  test(`golden: ${rule}, 2025–2035 × four dioceses`, () => {
    const failures = [];
    const cases = golden.cases.filter((item) => item.rule === rule);
    assert.ok(cases.length, `no cases for ${rule}`);
    for (const diocese of golden.dioceses) {
      for (const { date, expect } of cases) {
        const day = resolveLiturgicalDate(date, { country: 'BY', diocese, notes: notes.notes });
        for (const [key, expected] of Object.entries(expect)) {
          if (key === 'offers') {
            const ids = [day.primary, ...day.alternatives, ...day.commemorations].map((item) => item.id);
            if (!ids.includes(expected)) failures.push(`${date} ${diocese} offers: expected ${expected}, Web ${ids.join(', ')}`);
            continue;
          }
          const actual = actualOf(day, key);
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            failures.push(`${date} ${diocese} ${key}: expected ${JSON.stringify(expected)}, Web ${JSON.stringify(actual)}`);
          }
        }
      }
    }
    assert.deepEqual(failures.slice(0, 12), [], `${failures.length} differences. Rule: ${golden.rules[rule]}`);
  });
}
