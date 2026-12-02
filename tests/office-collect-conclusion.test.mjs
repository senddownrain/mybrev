import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { parse } from 'node-html-parser';
import {
  COLLECT_CONCLUSIONS as forms, expandOfficeCollectConclusion as expand, formatOfficeCollectConclusion as format,
  FULL_OFFICE_COLLECT_CONCLUSION as full,
} from '../src/utils/officeCollectConclusion.js';

const text = html => parse(html).text.replace(/\s+/gu, ' ').trim();
test('18 November basilicas Lauds collect receives the full liturgical ending', () => {
  const source = JSON.parse(fs.readFileSync(new URL('../patchs/feasts/18-11-dedication-basilicas-peter-paul.json', import.meta.url), 'utf8')).laudesPr;
  assert.equal(text(source).endsWith('Праз Пана нашага.'), true);
  const formatted = expand(source);
  assert.ok(text(formatted).endsWith(full));
  assert.match(formatted, /захавай Твой Касцёл пад апекаю/);
  assert.equal(expand(formatted), formatted);
});
test('the chosen alternative is independent and each short ending is complete', () => {
  const short = '<p>Першы тэкст. Праз Пана нашага.</p><hr><p>Другі тэкст. Праз Пана нашага.</p>';
  const formatted = parse(expand(short));
  assert.equal(formatted.querySelectorAll('p').length, 2);
  for (const paragraph of formatted.querySelectorAll('p')) assert.ok(paragraph.text.endsWith(full));
  assert.equal((formatted.toString().match(/<hr/gu)||[]).length, 1);
});
test('preserves inline typography and rejects non-terminal or different formulas', () => {
  const source = '<p><em>Малітва.</em> Праз <span>Пана нашага.</span></p>';
  // A split-at-inline-tag formula is not reconstructed without source approval.
  assert.equal(expand(source), source);
  const styled = '<p><em>Малітва.</em> <span>Праз Пана нашага.</span></p>';
  assert.ok(text(expand(styled)).endsWith(full));
  for (const unchanged of [
    '<p>Малітва. Праз Хрыста, Пана нашага. Амэн.</p>',
    '<p>Малітва. Праз Пана нашага Езуса Хрыста, Твайго Сына, які з Табою жыве і валадарыць у еднасці Духа Святога, Бог, праз усе вякі вечныя. Амэн.</p>',
    '<p>Цытата: Праз Пана нашага. А цяпер працяг.</p>',
    '<p>Малітва. Праз Пана нашага. Амэн.</p>',
    '<p>Малітва. Які з Табою жыве і валадарыць. Амэн.</p>',
    '<p>Малітва, які з Табою жыве і валадарыць.</p>',
  ]) assert.equal(expand(unchanged), unchanged);
});
test('plain text and a single html div work without repeating Amen', () => {
  const plain = 'Прымi, Пане, нашыя малітвы. Праз Пана нашага.';
  assert.equal(expand(plain), 'Прымi, Пане, нашыя малітвы. '+full);
  const wrapped = '<div>Прымi, Пане, нашыя малітвы. Праз Пана нашага.</div>';
  assert.ok(text(expand(wrapped)).endsWith(full));
});

// Every stored form of the corpus, for both kinds of Hour.
const { father, son, toSon } = forms;
const MATRIX = [
  ['Праз Пана нашага.', father.full, father.short],
  ['Праз Пана нашага', father.full, father.short],
  ['Праз Пана нашага нашага.', father.full, father.short],
  [father.full, father.full, father.short],
  [father.short, father.short, father.short],
  ['Які з Табою жыве і валадарыць.', son.full, son.short],
  ['Які з Табою жыве.', son.full, son.short],
  ['Якi з Табою жыве і валадарыць.', son.full, son.short],
  [son.full, son.full, son.short],
  [toSon.full, toSon.full, toSon.short],
  [toSon.short, toSon.full, toSon.short],
  ['Які жывеш і валадарыш на векі вечныя. Амэн.', toSon.full, 'Які жывеш і валадарыш на векі вечныя. Амэн.'],
  ['Які жыве і валадарыць на векі вечныя. Амэн.', 'Які жыве і валадарыць на векі вечныя. Амэн.', 'Які жыве і валадарыць на векі вечныя. Амэн.'],
];

test('Office of Readings, Lauds, Vespers take the full form; daytime and Compline the short', () => {
  for (const [stored, long, brief] of MATRIX) {
    for (const [form, expected] of [['full', long], ['short', brief]]) {
      for (const wrap of [(t) => t, (t) => `<p>${t}</p>`, (t) => `<p><span>${t}</span></p><hr>`]) {
        const result = format(wrap(`Учыні так. ${stored}`), form);
        assert.equal(text(result), `Учыні так. ${expected}`, `${form}: ${stored}`);
        assert.equal(format(result, form), result, 'no double conclusion');
      }
    }
  }
});

test('every Hour passes its form to the prayer', () => {
  const read = (name) => fs.readFileSync(new URL(`../src/components/oras/${name}.vue`, import.meta.url), 'utf8');
  for (const name of ['Lectionis', 'Laudes', 'Morning', 'Vesper']) assert.match(read(name), /<last-prayer [^>]*full-conclusion/, name);
  for (const name of ['Terz', 'Sext', 'Non', 'Completorium']) assert.doesNotMatch(read(name), /full-conclusion/, name);
});
