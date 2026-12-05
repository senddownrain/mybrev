import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'node-html-parser';
import { liturgicalText } from '../src/utils/liturgicalSourceHtml.js';

const antiphonLabel = /^(?:[123]\s*)?ант\./iu;
const antiphon = (html) => liturgicalText(html).replace(antiphonLabel, '').trim();
const psalmFields = (document, path = '') => Object.entries(document).flatMap(([key, value]) => {
  const field = `${path}${key}`;
  if (value && typeof value === 'object') return psalmFields(value, `${field}.`);
  return typeof value === 'string' && /Ps[123]$/u.test(key) ? [[field, value]] : [];
});

for (const directory of ['feasts/common-texts', 'db-templates']) {
  test(`Common psalms have no extra embedded antiphons in ${directory}`, () => {
    const root = new URL(`../patchs/${directory}/`, import.meta.url);
    const findings = [];
    for (const file of readdirSync(root).filter((name) => name.endsWith('.json'))) {
      const doc = JSON.parse(readFileSync(new URL(file, root), 'utf8'));
      for (const [field, html] of psalmFields(doc)) {
        const paragraphs = parse(html).querySelectorAll('p');
        const marked = paragraphs.filter((p) => antiphonLabel.test(liturgicalText(p.toString())));
        if (file === 'office-for-dead.json' && field === 'laudesPs3') {
          const options = parse(html).querySelectorAll('[data-alternative-title]');
          assert.equal(options.length, 2);
          assert.equal(marked.length, 4);
          for (const option of options) {
            const antiphons = option.querySelectorAll('.ora-ant').map((p) => liturgicalText(p.toString()));
            assert.equal(antiphons.length, 2);
            assert.equal(antiphons[0].replace(antiphonLabel, ''), antiphons[1].replace(antiphonLabel, ''));
          }
        } else if (marked.length) {
          findings.push(`${file}.${field}`);
        }
      }
    }
    assert.deepEqual(findings, []);
  });

  test(`Approved antiphons keep their seasonal forms in ${directory}`, () => {
    const root = new URL(`../patchs/${directory}/`, import.meta.url);
    const load = (id) => JSON.parse(readFileSync(new URL(`${id}.json`, root), 'utf8'));
    const dedication = load('church-dedication');
    const jerusalem = 'Узрадуюцца плошчы Ерузалема, * і ўсе яго вуліцы заспяваюць з весялосцю: / Аллелюя.';
    assert.equal(antiphon(dedication.vesper1Ant1), jerusalem);
    assert.equal(antiphon(dedication._seasonalVariants.easter.vesper1Ant1), jerusalem);
    assert.equal(antiphon(dedication._seasonalVariants.lent.vesper1Ant1), 'У святыні Пана * ўсе абвесцяць хвалу Яго.');
    const martyr = load('martyr-one');
    const confession = 'Кожнага, хто вызнае Мяне перад людзьмі, * і Я прызнаю перад Айцом Маім';
    assert.equal(antiphon(martyr.vesper1Ant1), confession + '.');
    assert.equal(antiphon(martyr._seasonalVariants.easter.vesper1Ant1), confession + ', / аллелюя.');
    for (const id of ['pastors', 'doctors-of-church']) {
      const doc = load(id);
      const servant = 'Слуга добры і верны, * увайдзі ў радасць гаспадара твайго';
      assert.equal(antiphon(doc.officeOfReadingsAnt3), servant + '.');
      assert.equal(antiphon(doc._seasonalVariants.easter.officeOfReadingsAnt3), servant + ', / аллелюя.');
    }
  });
}
