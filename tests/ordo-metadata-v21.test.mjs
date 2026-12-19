import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import { resolveLiturgicalDate } from '../src/utils/ordo/index.js';
import { resolveBooks } from '../scripts/ordo/metadata-v2/v21/books.mjs';

const dir = new URL('../reports/ordo-metadata-v2/v2.1/', import.meta.url);
const json = (name) => JSON.parse(fs.readFileSync(new URL(name, dir), 'utf8'));
const books = json('liturgical-books.json');
const common = json('common-catalog.json');
const disposition = json('disposition.json');
const summary = json('notes-summary.json');

test('books: resolver invariants over 4 dioceses × 2026–2032', () => {
  const c = books.checks;
  assert.equal(c.noTemporalVolume, 0);
  assert.equal(c.commemorationGivesVI, 0);
  assert.equal(c.goodFridayLink, 0);
  assert.ok(c.supplementPagesAgree.every((x) => x.agree));
  assert.equal(c.volumeMisreads, 0);
});

test('books: no page numbers are published without confirmed editions', () => {
  assert.ok(books.editions.every((e) => e.status === 'title-page-needed'));
  assert.match(books.status, /not published/);
  const refs = books.readingReferences.flatMap((r) => r.references);
  assert.ok(refs.length > 0 && refs.every((r) => r.status === 'single-source'));
});

test('books: Saturday before Advent changes the Liturgy of Hours volume (first Vespers)', () => {
  const day = resolveLiturgicalDate('2027-11-27', { country: 'BY', diocese: 'minsk-mohilev' });
  const next = resolveLiturgicalDate('2027-11-28', { country: 'BY', diocese: 'minsk-mohilev' });
  const result = resolveBooks({ day, nextDay: next, diocese: 'minsk-mohilev' }, { sanctoral: new Map(), references: books.readingReferences });
  assert.equal(result.hours.firstVespers.volume, 'I');
});

test('notes: every common entry selector fires in every year, except documented cases', () => {
  const zero = common.entries.filter((e) => e.checks.zeroYears?.length).map((e) => e.id);
  assert.deepEqual(zero, ['om2-cur-saint-blaise']);
});

test('notes: held entries publish no selector; the third week of September is not generated', () => {
  const held = common.entries.filter((e) => e.status === 'held-owner-unknown');
  assert.equal(held.length, 1);
  assert.equal(held[0].selector, null);
});

test('notes: canonical days are unchanged by the common entries', () => {
  assert.equal(summary.canonicalCheck.changed, 0);
  assert.ok(summary.canonicalCheck.days >= 10000);
});

test('notes: every live V2 note has exactly one disposition, none is marked approved', () => {
  const ids = disposition.items.map((d) => d.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(ids.length, summary.liveV2Notes);
  assert.ok(!JSON.stringify(disposition).includes('"approved"'));
});

test('notes: derived families were verified on every day', () => {
  disposition.items.filter((d) => d.decision === 'derived-from-engine').forEach((d) => {
    assert.ok(d.verifiedOn.days > 0 && d.verifiedOn.days === d.verifiedOn.ok);
  });
});

test('privacy: V2.1 reports contain no e-mails or phone numbers', () => {
  const text = fs.readdirSync(dir).map((f) => fs.readFileSync(new URL(f, dir), 'utf8')).join('\n');
  assert.ok(!/[\w.-]+@[\w-]+\.[a-z]{2,}/i.test(text));
  assert.ok(!/(?:\+375|(?<!\d)80\d{2})[\s\d()-]{7,}/.test(text));
});
