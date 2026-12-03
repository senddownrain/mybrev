import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import { parse } from 'node-html-parser';
import { liturgicalText } from '../src/utils/liturgicalSourceHtml.js';

// The printed volumes attest different opening and closing forms here.
const pendingEditorialReview = [
  'church-dedication.vesper1Ps1',
  'martyr-one.vesper1Ps1',
  ...['doctors-of-church', 'pastors'].flatMap((id) => [
    `${id}.officeOfReadingsPs3`, `${id}._seasonalVariants.easter.officeOfReadingsPs3`,
  ]),
].sort();
const antiphonLabel = /^(?:[123]\s*)?ант\./iu;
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
          assert.equal(marked.length, 1, `${file} ${field}`);
          assert.equal(marked[0], paragraphs.at(-1), `${file} ${field}`);
          const id = file.slice(0, -5);
          findings.push(`${id}.${field}`);
        }
      }
    }
    assert.deepEqual(findings.sort(), pendingEditorialReview);
  });
}
