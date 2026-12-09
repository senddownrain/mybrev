#!/usr/bin/env node
/** V2.1 books proposal → reports/ordo-metadata-v2/v2.1/liturgical-books.json (+ resolver checks). */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLiturgicalDate } from '../../../../src/utils/ordo/index.js';
import { daysOfYear, addDays } from '../../../../src/utils/ordo/dates.js';
import { BOOKS, lectionaryVolumesIn } from '../books.mjs';
import { EDITIONS, PROVENANCE_NOTE, READING_REFERENCES, VOLUME_RULES, resolveBooks } from './books.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const OUT = path.join(ROOT, 'reports', 'ordo-metadata-v2', 'v2.1');
const RAW = path.join(ROOT, '.ordo-sources', 'metadata-v2', 'raw');
const DIOCESES = ['minsk-mohilev', 'vitebsk', 'pinsk', 'grodno'];
const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const v2 = read(path.join(ROOT, 'reports', 'ordo-metadata-v2', 'liturgical-books.json'));
const pinsk = read(path.join(RAW, 'pinsk.json'));

// --- supplement 2017 (Pinsk 2026) -------------------------------------------------
const SUPPLEMENT_IDS = { '2026-06-13': 'immaculate-heart', '2026-10-25': 'dedication-own-church' };
const supplement = [];
pinsk.days.forEach((printed) => printed.lines.forEach((line) => {
  const match = line.text.match(/Дадатак\s*2017[^0-9]{0,8}(\d+)/u);
  if (!match) return;
  const day = resolveLiturgicalDate(printed.date, { country: 'BY', diocese: 'pinsk' });
  const alternative = /чыт\.\s*V[IІ]?[IІ]?\s+або\s+Дадатак|чыт\.\s*VІ?\s*або/u.test(line.text);
  const celebrationId = SUPPLEMENT_IDS[printed.date] || day.primary.id;
  const codes = [celebrationId, day.primary.feastCode, String(day.primary.feastCode || '').replace(/^feast-/, '')].filter(Boolean);
  supplement.push({
    date: printed.date, celebrationId, codes, title: SUPPLEMENT_IDS[printed.date] ? printed.celebrations?.[0]?.title || celebrationId : day.primary.title, page: Number(match[1]),
    relation: /на\s+пол\.\s*мове\s+VI/u.test(line.text) || /на\s+бел\.\s*мове/u.test(line.text) ? 'belarusian-language-readings' : (alternative ? 'alternative-to-volume-VI' : 'readings-in-supplement'),
    text: line.text.slice(0, 220), page_pdf: line.evidence.page,
  });
}));

const references = READING_REFERENCES.map((entry) => ({ ...entry, references: entry.references.map((r) => ({ ...r })) }));
const supplementOnly = [];
supplement.forEach((item) => {
  const known = references.find((r) => item.codes.includes(r.celebrationId));
  if (known) return;
  supplementOnly.push({
    celebrationId: item.celebrationId, title: item.title, readingsOf: 'proper',
    references: [{ edition: 'lectionary-supplement-2017', page: item.page, language: 'be', relation: item.relation, scope: { level: 'diocese', dioceseId: 'pinsk' },
      source: { diocese: 'pinsk', year: '2026', page: item.page_pdf, date: item.date }, status: 'single-source' }],
    publishPages: false, hold: 'Только Пинск 2026; страницы не публиковать без названия издания.',
  });
});
const supplementCheck = READING_REFERENCES.map((entry) => {
  const found = supplement.find((s) => s.codes.includes(entry.celebrationId));
  const printed = entry.references.find((r) => r.edition === 'lectionary-supplement-2017').page;
  return { celebrationId: entry.celebrationId, expected: printed, extracted: found?.page ?? null, agree: found?.page === printed };
});

// --- sanctoral volume VI by diocese ------------------------------------------------
const sanctoral = v2.sanctoralLectionary.map((entry) => {
  const byDiocese = {};
  entry.observations.forEach((o) => { byDiocese[o.diocese] = o.use; });
  const uses = new Set(Object.values(byDiocese));
  return {
    celebrationId: entry.celebrationId, title: entry.title, rank: entry.rank, volume: 'VI',
    use: uses.size === 1 ? [...uses][0] : null, byDiocese,
    dioceses: entry.dioceses, confidence: entry.confidence,
    status: entry.confidence === 'confirmed' ? 'proposed-two-sources' : 'proposed-single-source',
    differsBetweenDioceses: uses.size > 1,
  };
});
const sanctMap = new Map(sanctoral.map((s) => [s.celebrationId, { use: s.use || 'optional', byDiocese: s.byDiocese }]));
const data = { sanctoral: sanctMap, references: [...references, ...supplementOnly] };

// --- reference classification (РІ, Аг, АНЛГ, АУРІ, volumes) ---------------------------
const texts = [];
DIOCESES.forEach((d) => {
  const raw = read(path.join(RAW, `${d}.json`));
  raw.days.forEach((day) => day.lines.forEach((l) => texts.push({ diocese: d, text: l.text })));
  raw.sections.forEach((s) => s.items.forEach((i) => texts.push({ diocese: d, text: i.text })));
  (raw.prose || []).forEach((i) => texts.push({ diocese: d, text: i.text }));
});
const REF = { 'Рымскі Імшал (РІ)': /(?<!\p{L})[РP][ІI]\s*\d/gu, 'Агенда (Аг)': /(?<!\p{L})Аг\.?\s*\d/gu, 'АНЛГ': /АНЛГ\s*\d/gu, 'АУРІ': /АУРІ\s*\d/gu, 'ОВЛЧ/ОЛЧ': /ОВЛЧ|ОЛЧ\s*\d/gu, 'Дадатак 2017': /Дадатак\s*2017/gu };
const referenceKinds = Object.fromEntries(Object.entries(REF).map(([name, re]) => [name, Object.fromEntries(DIOCESES.map((d) => [d, texts.filter((t) => t.diocese === d && t.text.match(re)).length]))]));
// A volume number must never be a cycle year, a preface number or a page.
const volumeMisreads = texts.filter((t) => lectionaryVolumesIn(t.text).some((v) => !['I', 'II', 'III', 'IV', 'V', 'VI'].includes(v)));
const readingsCharacter = {};
pinsk.days.forEach((day) => day.lines.forEach((line) => {
  const m = line.text.match(/чыт\.[^,;.]*/u);
  if (!m) return;
  const kind = /Дадатак/u.test(m[0]) ? 'supplement-2017' : /на\s+пол|на\s+бел/u.test(m[0]) ? 'language-specific' : /з\s+дня\s+або/u.test(m[0]) ? 'day-or-other' : /з\s+дня/u.test(m[0]) ? 'of-the-day' : /V[IІ]/u.test(m[0]) && !/ІІ/u.test(m[0]) ? 'volume-VI' : 'volume-of-period';
  readingsCharacter[kind] = (readingsCharacter[kind] || 0) + 1;
}));

// --- resolver checks: 4 dioceses × 2026–2032 ---------------------------------------
const checks = { days: 0, noTemporalVolume: 0, commemorationGivesVI: 0, goodFridayLink: 0, vigilChanges: [], differsFromPublished2027: {} };
const published = read(path.join(ROOT, 'src', 'data', 'ordo', 'notes.json'));
const publishedNotes = Array.isArray(published) ? published : (published.notes || []);
const dayOf = (date, diocese) => resolveLiturgicalDate(date, { country: 'BY', diocese, notes: publishedNotes });
for (const diocese of DIOCESES) {
  let differs = 0;
  let lectDiffers = 0;
  for (let year = 2026; year <= 2032; year += 1) {
    for (const date of daysOfYear(year)) {
      const day = dayOf(date, diocese);
      const nextDay = dayOf(addDays(date, 1), diocese);
      const result = resolveBooks({ day, nextDay, diocese }, data);
      checks.days += 1;
      if (!result.lectionary.temporalVolume || !result.hours.volume) checks.noTemporalVolume += 1;
      day.commemorations.forEach((c) => {
        if (resolveBooks({ day, nextDay, diocese, optionId: c.id }, data).lectionary.sanctoralVolume) checks.commemorationGivesVI += 1;
      });
      if (day.period === 'holyweek' && day.dayOfWeek === 6 && result.missalFormulary.link) checks.goodFridayLink += 1;
      if (result.flags.includes('first-vespers-changes-volume') && year === 2027) checks.vigilChanges.push({ diocese, date, hours: result.hours });
      if (year === 2027) {
        const printed = day.books || {};
        if ((printed.hoursVolume || null) !== result.hours.volume) differs += 1;
        if ((printed.lectionaryVolume || null) !== result.lectionary.volume) lectDiffers += 1;
      }
    }
  }
  checks.differsFromPublished2027[diocese] = { lectionaryDays: lectDiffers, hoursDays: differs };
}
checks.vigilChanges = checks.vigilChanges.length ? { count: checks.vigilChanges.length, examples: checks.vigilChanges.slice(0, 6) } : { count: 0 };

const output = {
  schemaVersion: '2.1',
  status: 'proposal; not published',
  decisions: ['editorial-review-2026-12-08.md §A', 'owner-decisions-2026-12-09.md §1'],
  books: BOOKS.map((b) => ({ ...b, editions: EDITIONS.filter((e) => e.book === b.id).map((e) => e.id) })),
  editions: EDITIONS,
  volumeRules: VOLUME_RULES.map((rule) => ({
    ...rule, status: 'accepted-by-editorial-review',
    sources: rule.sources.map((s) => (s.diocese === 'pinsk' ? { diocese: 'pinsk', year: '2026', pages: [23, 86, 89, 93, 94, 95], what: 'ежедневные пометки тома на страницах дней' } : s)),
  })),
  provenanceNote: PROVENANCE_NOTE,
  editorialReviewRefs: {
    minskParagraphs1based: [9, 10, 449, 450, 734, 735, 1634, 1635, 2323], vitebskParagraphs: [607, 890, 1143, 1493, 1955, 2121, 2681, 3558],
    grodnoPages: [42, 50, 78, 84, 108, 134, 141], pinskPages: [23, 86, 89, 93, 94, 95],
    note: 'Нумерация абзацев сверена с рецензией; в evidence.paragraph экстрактора номера на единицу отличаются.',
  },
  rules: [
    'Временной том зависит только от периода и недели.',
    'Наличие альтернативы не заменяет временной том.',
    'Том VI — только для выбранного варианта и только как напечатано в источнике (proper / optional); коммеморация тома VI не даёт.',
    'Вечерняя Месса вигилии и I Нешпары берут том того дня, к которому относятся; гражданская дата не меняется.',
    'Великая пятница и Пасхальная вигилия: ссылка на формуляр обычной Мессы не показывается.',
    'Дадатак 2017 — ссылка на издание тех же чтений, не том; показывается рядом, без настройки издания.',
    'Диоцезиальная запись не заменяет том общей даты.',
  ],
  readingReferences: data.references,
  supplement2017: supplement.map(({ codes, ...rest }) => rest),
  sanctoral,
  missal: { confirmedByTwoSources: v2.missalPages, hold: 'Страницы не публиковать без названия издания и совпадения изданий (Минск/Витебск и Пинск).' },
  agenda: { count: v2.agendaReferences.length, hold: 'Только Пинск; для отображения нужна привязка к дню и издание.' },
  referenceKinds, readingsCharacter,
  checks: { ...checks, supplementPagesAgree: supplementCheck, volumeMisreads: volumeMisreads.length, printedVolumeAgreement: v2.printedVolumeAgreement },
};
fs.mkdirSync(OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, 'liturgical-books.json'), `${JSON.stringify(output, null, 1)}\n`);
console.log('days', checks.days, 'noTemporal', checks.noTemporalVolume, 'commVI', checks.commemorationGivesVI, 'GFlink', checks.goodFridayLink, 'vigil', checks.vigilChanges.count);
console.log('differs vs published 2027', checks.differsFromPublished2027);
console.log('supplement', supplement.length, supplementOnly.length, supplementCheck.every((c) => c.agree), 'misreads', volumeMisreads.length);
console.log(referenceKinds, readingsCharacter);
