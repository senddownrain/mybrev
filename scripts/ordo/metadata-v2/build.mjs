#!/usr/bin/env node
/**
 * Ordo Metadata V2 — proposal data for editorial approval (stage 1).
 *
 *   python3 scripts/ordo/metadata-v2/extract.py --sources <unpacked archive>
 *   node scripts/ordo/metadata-v2/build.mjs
 *   node scripts/ordo/metadata-v2/render.mjs
 *
 * Writes only `reports/ordo-metadata-v2/*.json`. Nothing here is read by the
 * application, and nothing touches Firestore, `src/data/ordo` or the engine.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadFixedCatalog } from '../lib/identity.mjs';
import { normalizeSource } from '../lib/normalize.mjs';
import { DIOCESE_ORDER, buildNotes, selectorKey } from '../lib/notes.mjs';
import { extractGeneralNotes } from '../lib/general-notes.mjs';
import { properIds } from '../lib/differences.mjs';
import { monthOfText } from '../lib/note-guards.mjs';
import { clean, fingerprint, jaccard, wordSet } from '../lib/text.mjs';
import { resolveLiturgicalDate } from '../../../src/utils/ordo/index.js';
import { daysOfYear } from '../../../src/utils/ordo/dates.js';
import { booksFromNotes } from '../../../src/utils/ordo/notes.js';
import {
  BOOKS, MOVABLE_LECTIONARY, VOLUME_RULES, lectionaryVolumesIn, missalPagesIn, temporalVolumes, volumesForOption,
} from './books.mjs';
import { characterOf, normalizeText, privacyCategory, subcategoryOf, textFlags } from './text.mjs';
import { CURATED } from './curated.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const RAW = path.join(ROOT, '.ordo-sources', 'metadata-v2', 'raw');
const OUT = path.join(ROOT, 'reports', 'ordo-metadata-v2');
const YEAR_OF = { 'minsk-mohilev': '2026-2027', vitebsk: '2026-2027', grodno: '2027', pinsk: '2026' };
const ALL = [...DIOCESE_ORDER];
const YEARS = [2026, 2027, 2028, 2029, 2030, 2031, 2032];
const COLORS = { violet: 'violaceus', red: 'ruber', white: 'albus', green: 'viridis', rose: 'rosaceus', black: 'niger' };

const read = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const write = (name, value) => fs.writeFileSync(path.join(OUT, name), `${JSON.stringify(value, null, 1)}\n`);
const hash = (value) => crypto.createHash('sha256').update(value).digest('hex').slice(0, 10);
const count = (list, key) => Object.fromEntries(Object.entries(list.reduce((acc, item) => {
  const value = key(item); acc[value] = (acc[value] || 0) + 1; return acc;
}, {})).sort(([a], [b]) => a.localeCompare(b)));
const dioceseIdsOf = (note) => note.scope.dioceseIds || [note.scope.dioceseId];
const location = (evidence = {}) => ({
  file: evidence.file,
  ...(evidence.page ? { page: evidence.page } : {}),
  ...(evidence.paragraph !== undefined ? { paragraph: evidence.paragraph } : {}),
  ...(evidence.bbox ? { bbox: evidence.bbox.map((n) => Math.round(n)) } : {}),
});

const dayCache = new Map();
function engineDay(date, diocese) {
  const key = `${date}|${diocese}`;
  if (!dayCache.has(key)) dayCache.set(key, resolveLiturgicalDate(date, { country: 'BY', diocese }));
  return dayCache.get(key);
}
/** The notes the real engine selects for a day (same code as the application). */
function selected(notes, date, diocese) {
  const day = resolveLiturgicalDate(date, { country: 'BY', diocese, notes });
  return { day, ids: new Set(day.ordoNotes.map((note) => note.id)) };
}
const idsOf = (item) => [item.id, item.feastCode, String(item.feastCode || '').replace(/^feast-/, '')].filter(Boolean);
const optionsOf = (day) => [day.primary, ...day.alternatives, ...day.commemorations];

// --- sources ------------------------------------------------------------------

const inventory = read(path.join(RAW, 'inventory.json'));
const raws = ALL.map((diocese) => read(path.join(RAW, `${diocese}.json`)));
const catalog = loadFixedCatalog(ROOT);
const firstPass = raws.map((raw) => normalizeSource(raw, { catalog, properSet: new Set() }));
const properSets = Object.fromEntries(firstPass.map((s) => [s.diocese, properIds(s.rules, catalog, s.diocese)]));
const sources = raws.map((raw) => normalizeSource(raw, { catalog, properSet: properSets[raw.source.diocese] }));
const generalSkipped = [];
sources.forEach((source) => {
  const general = extractGeneralNotes(source);
  source.generalNotes = general.notes;
  generalSkipped.push(...general.skipped);
});
const built = buildNotes(sources, catalog);

/** itemId → evidence / printed date / announcement day. */
const items = new Map();
sources.forEach((source) => {
  source.days.forEach((day) => day.notes.forEach((n) => items.set(n.id, { evidence: n.evidence, date: day.date })));
  source.rules.forEach((r) => items.set(r.id, { evidence: r.evidence, date: r.anchorDate || null }));
  source.announcements.forEach((a) => items.set(a.id, { evidence: a.evidence, date: a.targetDate, announcedOn: a.anchorDate }));
});

// Previous editions committed for the published build (Minsk and Vitebsk 2025-2026).
const previous = Object.fromEntries(['minsk-mohilev', 'vitebsk'].map((diocese) => {
  const evidence = read(path.join(ROOT, 'src/data/ordo/evidence', `${diocese}.json`));
  const texts = [...evidence.days.flatMap((d) => d.notes), ...evidence.rules, ...evidence.announcements];
  const index = new Map();
  texts.forEach((t) => index.set(fingerprint(t.text), index.get(fingerprint(t.text)) || []));
  evidence.days.forEach((d) => d.notes.forEach((n) => index.get(fingerprint(n.text)).push(d.date)));
  return [diocese, index];
}));

// --- notes --------------------------------------------------------------------

const excluded = [];
const exclude = (category, diocese, where) => excluded.push({ category, diocese, ...where });
raws.forEach((raw) => raw.excluded.forEach((item) => exclude(item.category, raw.source.diocese, location(item.evidence))));
generalSkipped.forEach((item) => exclude(`general:${item.reason}`, item.diocese, location(items.get(item.itemIds?.[0])?.evidence)));

function makeNote({ category, scopeDioceses, selector, originals, observations, basis, extra = {} }) {
  const lead = originals[0];
  const { text, edits } = normalizeText(lead.text, lead.diocese);
  const { character, parts } = characterOf(text, category);
  const id = `om2-${hash(`${selectorKey(selector)}|${category}|${fingerprint(lead.text) || lead.text}`)}`;
  const level = scopeDioceses.length === ALL.length ? 'belarus' : 'diocese';
  return {
    id,
    category,
    subcategory: subcategoryOf(text),
    character,
    ...(parts ? { characterParts: parts } : {}),
    scope: level === 'belarus' ? { level, dioceseIds: scopeDioceses }
      : (scopeDioceses.length === 1 ? { level, dioceseId: scopeDioceses[0] } : { level, dioceseIds: scopeDioceses }),
    selector,
    originalText: lead.text,
    ...(originals.length > 1 ? { originalVariants: originals.slice(1) } : {}),
    proposedText: text,
    edits,
    flags: textFlags(text, lead.text),
    sources: observations,
    basis,
    ...extra,
  };
}

const notes = [];
built.notes.filter((note) => note.category !== 'books').forEach((note) => {
  const dioceses = note.observed ? note.observed.map((o) => o.diocese) : (note.provenance?.observedIn || dioceseIdsOf(note));
  const originals = [{ diocese: dioceses[0], text: note.text }, ...(note.variants || [])];
  const observations = (note.observed || []).map((o) => {
    const info = items.get(o.itemIds[0]);
    return {
      diocese: o.diocese, year: YEAR_OF[o.diocese], ...location(o.evidence), dates: o.dates,
      ...(info?.announcedOn ? { announcedOn: info.announcedOn } : {}),
    };
  });
  const privacy = originals.map((o) => privacyCategory(o.text)).find(Boolean);
  if (privacy) {
    observations.forEach(({ diocese, file, page, paragraph }) => exclude(privacy, diocese, { file, page, paragraph }));
    return;
  }
  const isCanonical = note.basis === 'app-normalization';
  notes.push(makeNote({
    category: note.category,
    scopeDioceses: isCanonical ? ALL : dioceses,
    selector: note.selector,
    originals,
    observations: isCanonical ? dioceses.map((diocese) => ({ diocese, year: YEAR_OF[diocese] })) : observations,
    basis: note.basis,
    extra: {
      occurrences: note.occurrences || 0,
      ...(note.guard ? { guard: note.guard } : {}),
      ...(note.effect ? { effect: note.effect } : {}),
    },
  }));
});

// Minsk announcements have no printed event date: they belong to the Sunday
// that announces them (announcement day ≠ event day).
sources.forEach((source) => source.announcements.filter((a) => !a.targetDate).forEach((a) => {
  if (privacyCategory(a.text)) { exclude(privacyCategory(a.text), source.diocese, location(a.evidence)); return; }
  const day = engineDay(a.anchorDate, source.diocese);
  const selector = day.dayOfWeek === 1 && !['holyweek', 'christmas'].includes(day.period)
    ? { type: 'period-day', period: day.period, week: day.week, dayOfWeek: 1 }
    : { type: 'celebration', celebrationId: day.primary.id };
  notes.push(makeNote({
    category: 'announcement', scopeDioceses: [source.diocese], selector, originals: [{ diocese: source.diocese, text: a.text }],
    observations: [{ diocese: source.diocese, year: YEAR_OF[source.diocese], ...location(a.evidence), dates: [a.anchorDate], announcedOn: a.anchorDate }],
    basis: 'announcement-sunday', extra: { occurrences: 1 },
  }));
}));

// Pinsk prose around the day tables (see pinsk_prose.py): the printed heading
// gives the day, so no selector is guessed from the neighbouring day band.
const easter = (offsetDays, throughOffsetDays) => ({
  type: 'relative', celebrationId: 'eastersunday', offsetDays, ...(throughOffsetDays === undefined ? {} : { throughOffsetDays }),
});
const PINSK_BLOCKS = {
  ash: { selector: { type: 'celebration', celebrationId: 'ash' }, date: '2026-02-18' },
  'holy-thursday-chrism': { selector: easter(-3), date: '2026-04-02' },
  triduum: { selector: easter(-3, 0), date: '2026-04-02' },
  'triduum-three-days': { selector: easter(-3, -1), date: '2026-04-02' },
  'holy-thursday': { selector: easter(-3), date: '2026-04-02' },
  'announce-for-friday': { selector: easter(-3), date: '2026-04-02', announcement: true },
  'good-friday': { selector: easter(-2), date: '2026-04-03' },
  'announce-for-saturday': { selector: easter(-2), date: '2026-04-03', announcement: true },
  'holy-saturday': { selector: easter(-1), date: '2026-04-04' },
  vigil: { selector: easter(-1, 0), date: '2026-04-04' },
  'easter-sunday': { selector: easter(0), date: '2026-04-05', announcement: true },
  'ordinary-time': { selector: { type: 'period', period: 'ordinary' } },
  'corpus-christi': { selector: { type: 'celebration', celebrationId: 'corpuschristi' } },
};
const proseCategory = (text, announcement) => {
  if (announcement) return 'announcement';
  if (/адпуст/iu.test(text)) return 'indulgence';
  if (/благаслаўл|асвячэнн/iu.test(text)) return 'blessing';
  if (/працэсі/iu.test(text)) return 'procession';
  if (/Імш|Камуні/u.test(text)) return 'mass';
  if (/ЛГ|Нешпар|Ютран/u.test(text)) return 'office';
  return 'liturgical-rule';
};
raws.forEach((raw) => (raw.prose || []).forEach((item) => {
  const diocese = raw.source.diocese;
  const rule = PINSK_BLOCKS[item.block];
  if (!rule) throw new Error(`Unknown prose block ${item.block}`);
  const privacy = /^\d\.\s*Ахвяраванні/u.test(item.text) ? 'collection' : privacyCategory(item.text);
  if (privacy) { exclude(privacy, diocese, location(item.evidence)); return; }
  // An announcement that names a civil date belongs to that year only.
  const dated = rule.announcement && /\d{1,2}\s+(?:студзеня|лютага|сакавіка|красавіка|мая|чэрвеня)/u.test(item.text);
  notes.push(makeNote({
    category: proseCategory(item.text, rule.announcement),
    scopeDioceses: [diocese],
    selector: dated ? { type: 'exact-date', date: rule.date }
      : /^На працягу наступных васьмі дзён/u.test(item.text)
        ? { type: 'relative', celebrationId: 'corpuschristi', offsetDays: 0, throughOffsetDays: 7 } : rule.selector,
    originals: [{ diocese, text: item.text }],
    observations: [{ diocese, year: YEAR_OF[diocese], ...location(item.evidence), dates: rule.date ? [rule.date] : [] }],
    basis: 'rubric-section',
    extra: { occurrences: 1, heading: item.block },
  }));
}));

// Hidden by the semantic guards of the generalization: kept for the editor.
const heldBack = built.review.filter((item) => !privacyCategory(item.text)).map((item) => ({
  reason: item.reason, dioceses: dioceseIdsOf(item), selector: item.selector, text: clean(item.text), dates: item.dates,
}));

// Front-matter norms without a day selector: reference material, never day notes.
const SKIP_SECTIONS = /скарачэнн|табліца|рухомыя|літургічны каляндар|у віцебскай дыяцэзіі|апекуны|^page \d+|^в 1|благаслаўленні|каляндар$/iu;
const used = new Set(sources.flatMap((s) => (s.generalNotes || []).flatMap((n) => n.itemIds)));
const reference = [];
sources.forEach((source) => {
  const sections = new Map();
  source.rules.filter((rule) => !rule.selector && !used.has(rule.id)).forEach((rule) => {
    if (SKIP_SECTIONS.test(rule.section)) return;
    const privacy = privacyCategory(rule.text);
    if (privacy) { exclude(privacy, source.diocese, location(rule.evidence)); return; }
    if (!sections.has(rule.section)) sections.set(rule.section, []);
    sections.get(rule.section).push(rule);
  });
  sections.forEach((rules, section) => {
    const text = clean(rules.map((r) => r.text).join(' '));
    if (text.length < 80) return;
    reference.push({
      id: `om2-ref-${hash(`${source.diocese}|${section}|${fingerprint(text)}`)}`, diocese: source.diocese, section,
      paragraphs: rules.map((r) => ({ text: r.text, ...location(r.evidence) })),
    });
  });
});

// Duplicate ids = the same text under the same selector in two groups: merge.
const byId = new Map();
notes.forEach((note) => {
  const seen = byId.get(note.id);
  if (!seen) { byId.set(note.id, note); return; }
  const dioceses = ALL.filter((d) => [...dioceseIdsOf(seen), ...dioceseIdsOf(note)].includes(d));
  seen.scope = dioceses.length === ALL.length ? { level: 'belarus', dioceseIds: dioceses }
    : (dioceses.length === 1 ? { level: 'diocese', dioceseId: dioceses[0] } : { level: 'diocese', dioceseIds: dioceses });
  seen.sources.push(...note.sources);
  seen.occurrences += note.occurrences;
});
let proposal = [...byId.values()];

// Hand-written editions of the main recurring rules.
const curated = [];
CURATED.forEach((entry) => {
  const matched = proposal.filter((note) => entry.match.test(note.originalText) && dioceseIdsOf(note).some((d) => (entry.dioceses || ALL).includes(d)));
  const sourcesOf = matched.flatMap((n) => n.sources);
  const dioceses = ALL.filter((d) => sourcesOf.some((s) => s.diocese === d) && (entry.dioceses || ALL).includes(d));
  if (!dioceses.length) { curated.push({ id: entry.id, missing: true }); return; }
  const level = entry.level || (dioceses.length === ALL.length ? 'belarus' : 'diocese');
  curated.push({
    id: entry.id,
    category: entry.category,
    subcategory: entry.subcategory || null,
    character: entry.character,
    scope: level === 'diocese' ? { level, dioceseIds: dioceses } : { level, ...(level === 'belarus' ? { dioceseIds: ALL } : {}) },
    observedDioceses: dioceses,
    selector: entry.selector,
    originalText: matched[0]?.originalText || null,
    proposedText: entry.text,
    edits: ['hand-written'],
    flags: [],
    sources: sourcesOf.filter((s) => dioceses.includes(s.diocese)).slice(0, 12),
    relatedNoteIds: matched.map((n) => n.id),
    basis: 'curated',
    confidence: dioceses.length >= 3 ? 'multi-diocese' : dioceses.length === 2 ? 'two-dioceses' : 'single-source',
    status: 'needs-approval',
    rationale: entry.rationale,
  });
  // A short extracted note that says nothing more is merged into the edition.
  matched.forEach((note) => {
    if (note.proposedText.length <= entry.text.length * 1.3 && selectorKey(note.selector) === selectorKey(entry.selector)) note.mergedInto = entry.id;
    else note.relatedEditionId = entry.id;
  });
});
const curatedMissing = curated.filter((c) => c.missing).map((c) => c.id);

// --- verification against the approved engine -----------------------------------

const probe = [...proposal.filter((n) => !n.mergedInto), ...curated.filter((c) => !c.missing)]
  .map((n) => ({ id: n.id, scope: n.scope, selector: n.selector, category: 'liturgical-rule', text: n.proposedText }));
const matches = new Map(probe.map((n) => [n.id, {}]));
const seasonsOf = new Map(probe.map((n) => [n.id, new Set()]));
YEARS.forEach((year) => {
  ALL.forEach((diocese) => {
    daysOfYear(year).forEach((date) => {
      const { day, ids } = selected(probe, date, diocese);
      ids.forEach((id) => {
        const entry = matches.get(id);
        const key = `${year}|${diocese}`;
        entry[key] = (entry[key] || 0) + 1;
        if (year === 2027) seasonsOf.get(id).add(`${day.period}/${day.periodPhase}`);
      });
    });
  });
});

const sourceMisses = (note) => note.sources.flatMap((source) => (source.dates || [])
  .filter((date) => !selected([{ id: note.id, scope: note.scope, selector: note.selector, category: 'x', text: 'x' }], date, source.diocese).ids.has(note.id))
  .map((date) => ({ diocese: source.diocese, date, engine: engineDay(date, source.diocese).primary.id })));

const conflicts = [];
const conflict = (kind, data) => conflicts.push({ id: `om2-c-${hash(`${kind}|${JSON.stringify(data)}`)}`, kind, ...data });

proposal.forEach((note) => {
  const dioceses = dioceseIdsOf(note);
  const yearInstance = note.selector.type === 'exact-date' || (note.selector.type === 'any' && note.selector.selectors.every((s) => s.type === 'exact-date'));
  const pinskOnly = dioceses.length === 1 && dioceses[0] === 'pinsk';
  const fp = fingerprint(note.originalText);
  // The same text in the previous edition counts only if the selector also
  // covers the days it was printed on there.
  const earlier = dioceses.filter((d) => previous[d]?.has(fp));
  const earlierMisses = earlier.flatMap((diocese) => previous[diocese].get(fp)
    .filter((date) => !selected([{ id: note.id, scope: note.scope, selector: note.selector, category: 'x', text: 'x' }], date, diocese).ids.has(note.id))
    .map((date) => ({ diocese, date })));
  const twoEditions = earlier.length > 0 && !earlierMisses.length;
  note.confidence = dioceses.length >= 3 ? 'multi-diocese'
    : dioceses.length === 2 ? 'two-dioceses'
      : twoEditions ? 'two-editions'
        : (note.occurrences >= 3 ? 'repeated-in-source' : 'single-occurrence');
  const totals = matches.get(note.id) || {};
  const per2027 = Math.max(0, ...dioceses.map((d) => totals[`2027|${d}`] || 0));
  const misses = note.mergedInto ? [] : sourceMisses(note);
  const reasons = [];
  let status;
  if (note.mergedInto) {
    status = 'merged';
    reasons.push(`Повторяет редакцию ${note.mergedInto}.`);
  } else if (yearInstance && pinskOnly) {
    status = 'not-carried-over';
    reasons.push('Пинский календарь 2026: дата конкретного года не переносится на 2027.');
  } else if (misses.length) {
    status = 'conflict';
    reasons.push('По утверждённому Ordo селектор не срабатывает в день, где заметка напечатана.');
    conflict('note-not-applicable-on-source-day', { noteId: note.id, text: note.proposedText, selector: note.selector, misses: misses.slice(0, 6) });
  } else if (yearInstance) {
    status = 'year-instance';
    const dates = note.selector.type === 'exact-date' ? [note.selector.date] : note.selector.selectors.map((s) => s.date);
    note.validFrom = dates.reduce((a, b) => (a < b ? a : b));
    note.validUntil = dates.reduce((a, b) => (a > b ? a : b));
    reasons.push('Привязана к дате конкретного года; в следующие годы не показывается.');
  } else {
    if (!per2027) reasons.push('Селектор ни разу не срабатывает в 2027.');
    if (note.occurrences <= 1 && per2027 > 60 && !['general-notes', 'period-section'].includes(note.basis)) reasons.push(`Напечатано один раз, а селектор даёт ${per2027} дней в году.`);
    if (earlierMisses.length && !yearInstance) reasons.push(`В издании 2025–2026 тот же текст напечатан в день, который селектор не покрывает (${earlierMisses.slice(0, 2).map((m) => m.date).join(', ')}).`);
    if (note.basis === 'period-day' && !twoEditions) reasons.push('Привязка к неделе и дню периода выведена из одного года: возможно, заметка относится к святому или к дате.');
    if (/^гадавін/iu.test(note.proposedText) && note.selector.type !== 'fixed-date') reasons.push('Годовщина должна привязываться к дате.');
    if (note.relatedEditionId && note.proposedText.length < 120) reasons.push(`Возможно, дублирует редакцию ${note.relatedEditionId}.`);
    if (note.flags.length) reasons.push(`Текст требует редактора: ${note.flags.join(', ')}.`);
    if (note.character === 'mixed') reasons.push('В тексте несколько видов предписаний.');
    if (note.confidence === 'single-occurrence' && !['general-notes', 'period-section', 'rubric-section', 'blessing-rite-heading'].includes(note.basis)) reasons.push('Встречено один раз: повторяемость не доказана.');
    if (pinskOnly && !['general-notes', 'period-section'].includes(note.basis)) reasons.push('Только Пинск 2026: нужно подтвердить календарём 2027.');
    status = reasons.length ? 'needs-review' : 'ready-for-approval';
    if (!reasons.length) reasons.push(`Повторяемость: ${note.confidence}; селектор проверен на 2027.`);
  }
  note.status = status;
  note.rationale = reasons.join(' ');
  note.matchesPerYear = Object.fromEntries(YEARS.map((y) => [y, Math.max(0, ...dioceses.map((d) => totals[`${y}|${d}`] || 0))]));
});

// --- day-level differences between the printed calendars and the engine ----------

sources.forEach((source) => {
  source.days.filter((d) => !d.preview).forEach((printed) => {
    const day = engineDay(printed.date, source.diocese);
    const raw = raws[ALL.indexOf(source.diocese)].days.find((d) => d.date === printed.date);
    const color = COLORS[raw?.color];
    const allowed = new Set([day.color, ...day.colorAlternatives, ...optionsOf(day).flatMap((o) => [o.color, ...(o.colorAlternatives || [])])]);
    if (color && !allowed.has(color)) {
      conflict('day-colour', { diocese: source.diocese, date: printed.date, printed: color, engine: day.color, engineCelebration: day.primary.id, ...location(printed.evidence) });
    }
    const primary = printed.celebrations.find((c) => c.role === 'primary' && ['fixed', 'dynamic'].includes(c.identity?.kind));
    if (primary) {
      const ids = new Set(optionsOf(day).flatMap(idsOf));
      const nativity = /nativity|naradzhenne/.test(primary.identity.id) && (/nativity-lord/.test([...ids].join(' ')) || printed.date.endsWith('-12-24'));
      if (!ids.has(primary.identity.id) && !nativity) {
        const title = privacyCategory(primary.title) ? '(исключено)' : primary.title;
        conflict('day-celebration', { diocese: source.diocese, date: printed.date, printed: title, printedId: primary.identity.id, engine: day.primary.id, suppressedByEngine: day.suppressed.some((s) => s.id === primary.identity.id), ...location(printed.evidence) });
      }
    }
  });
});

// --- books ------------------------------------------------------------------------

const volumeAgreement = {};
const sanctoralSeen = new Map();
const missal = [];
const agenda = [];
raws.forEach((raw) => {
  const diocese = raw.source.diocese;
  raw.days.filter((d) => !d.preview).forEach((printed) => {
    const day = engineDay(printed.date, diocese);
    const lines = [...printed.lines, ...printed.readings];
    const volumes = lines.flatMap((line) => lectionaryVolumesIn(line.text).map((volume) => ({ volume, line })));
    const expected = temporalVolumes(day).lectionaryVolume;
    const movable = volumesForOption(day).lectionaryPage ? volumesForOption(day).lectionaryVolume : null;
    const temporal = volumes.filter((v) => v.volume !== 'VI');
    if (temporal.length) {
      volumeAgreement[diocese] ||= { days: 0, agree: 0 };
      volumeAgreement[diocese].days += 1;
      if (temporal.some((v) => v.volume === expected || v.volume === movable)) volumeAgreement[diocese].agree += 1;
      else conflict('lectionary-volume', { diocese, date: printed.date, week: `${day.period} ${day.week}`, printed: temporal.map((v) => v.volume), model: expected, ...location(temporal[0].line.evidence) });
    }
    if (volumes.some((v) => v.volume === 'VI')) {
      const saints = optionsOf(day).filter((o) => !o.temporal);
      if (saints.length === 1) {
        const entry = sanctoralSeen.get(saints[0].id) || { celebrationId: saints[0].id, title: saints[0].title, rank: saints[0].rank, observations: [] };
        const line = volumes.find((v) => v.volume === 'VI').line;
        const optional = temporal.length > 0 || /^\s*(?:альбо|або)/iu.test(line.text) || line.for === 'alternative';
        entry.observations.push({ diocese, date: printed.date, use: optional ? 'optional' : 'proper', ...location(line.evidence) });
        sanctoralSeen.set(saints[0].id, entry);
      }
    }
    lines.forEach((line) => {
      missalPagesIn(line.text).forEach((pages) => missal.push({ pages, diocese, date: printed.date, celebrationId: day.primary.id, ...location(line.evidence) }));
      if (/Аг\.?\s*\d|Агенд/u.test(line.text)) agenda.push({ diocese, date: printed.date, celebrationId: day.primary.id, ...location(line.evidence) });
    });
  });
  [...raw.sections, { title: 'Pinsk prose around day tables', items: raw.prose || [] }].forEach((section) => section.items.forEach((item) => {
    missalPagesIn(item.text).forEach((pages) => missal.push({ pages, diocese, section: section.title, ...location(item.evidence) }));
    if (/Аг\.?\s*\d|Агенд/u.test(item.text)) agenda.push({ diocese, section: section.title, ...location(item.evidence) });
  }));
});

const sanctoral = [...sanctoralSeen.values()].map((entry) => {
  const dioceses = ALL.filter((d) => entry.observations.some((o) => o.diocese === d));
  return {
    id: `books-v2:lectionary:VI:${entry.celebrationId}`, book: 'lectionary', volume: 'VI', ...entry,
    dioceses,
    use: entry.observations.filter((o) => o.use === 'proper').length * 2 > entry.observations.length ? 'proper' : 'optional',
    selector: { type: 'celebration', celebrationId: entry.celebrationId },
    appliesWhen: 'the celebration is the chosen option',
    confidence: dioceses.length >= 2 ? 'confirmed' : 'single-source',
    status: dioceses.length >= 2 ? 'needs-approval' : 'needs-review',
  };
}).sort((a, b) => a.celebrationId.localeCompare(b.celebrationId));

const formularies = new Map();
missal.filter((m) => m.date).forEach((m) => {
  const key = `${m.celebrationId}|${m.pages.split(/[–,]/)[0]}`;
  const entry = formularies.get(key) || { celebrationId: m.celebrationId, firstPage: m.pages.split(/[–,]/)[0], pages: new Set(), dioceses: new Set(), observations: [] };
  entry.pages.add(m.pages); entry.dioceses.add(m.diocese);
  if (entry.observations.length < 4) entry.observations.push({ diocese: m.diocese, date: m.date, file: m.file, page: m.page, paragraph: m.paragraph });
  formularies.set(key, entry);
});
const missalConfirmed = [...formularies.values()].filter((e) => e.dioceses.size >= 2)
  .map((e) => ({ id: `books-v2:missal:${e.celebrationId}:${e.firstPage}`, book: 'roman-missal', celebrationId: e.celebrationId, pages: [...e.pages].sort(), dioceses: [...e.dioceses].sort(), observations: e.observations, confidence: 'same-page-in-two-sources', status: 'needs-review' }))
  .sort((a, b) => a.id.localeCompare(b.id));

// --- audit of the published data -----------------------------------------------

const published = read(path.join(ROOT, 'src/data/ordo/notes.json'));
const sanctoralIds = new Map(sanctoral.filter((s) => s.confidence === 'confirmed').map((s) => [s.celebrationId, s.use]));
const booksAudit = { year: 2027, byDiocese: {}, samples: [] };
ALL.forEach((diocese) => {
  const stats = { days: 0, lectionaryDiffers: 0, hoursDiffers: 0, lectionaryByWeek: {} };
  daysOfYear(2027).forEach((date) => {
    const day = resolveLiturgicalDate(date, { country: 'BY', diocese, notes: published.notes });
    const shown = day.books || booksFromNotes([]) || {};
    const proposed = volumesForOption(day, day.primary.id, sanctoralIds);
    stats.days += 1;
    if (shown.lectionaryVolume !== proposed.lectionaryVolume) {
      stats.lectionaryDiffers += 1;
      const key = `${shown.lectionaryVolume || '—'}→${proposed.lectionaryVolume || '—'}`;
      stats.lectionaryByWeek[key] = (stats.lectionaryByWeek[key] || 0) + 1;
    }
    if (shown.hoursVolume !== proposed.hoursVolume) {
      stats.hoursDiffers += 1;
      booksAudit.samples.push({ diocese, date, field: 'hours', shown: shown.hoursVolume || null, proposed: proposed.hoursVolume });
    }
    // A volume of an option that is only offered must not replace the day's volume.
    if (shown.lectionaryVolume === 'VI' && day.primary.temporal && day.alternatives.length) {
      booksAudit.samples.push({ diocese, date, field: 'optional-memorial-overrides-day', shown: 'VI', proposed: proposed.lectionaryVolume });
    }
  });
  booksAudit.byDiocese[diocese] = stats;
});

const proposalWords = proposal.map((n) => ({ note: n, words: wordSet(n.originalText) }));
const matchedNew = new Set();
const audit = published.notes.filter((n) => n.category !== 'books').map((current) => {
  const dioceses = current.scope.level === 'belarus' && !current.scope.dioceseIds ? ALL : dioceseIdsOf(current);
  const words = wordSet(current.text);
  let best = null;
  proposalWords.forEach(({ note, words: other }) => {
    if (!dioceseIdsOf(note).some((d) => dioceses.includes(d))) return;
    const score = fingerprint(note.originalText) === fingerprint(current.text) ? 1 : jaccard(words, other);
    const same = selectorKey(note.selector) === selectorKey(current.selector) ? 0.05 : 0;
    if (score >= 0.6 && (!best || score + same > best.score)) best = { note, score: score + same };
  });
  if (best) matchedNew.add(best.note.id);
  const privacy = privacyCategory(current.text);
  let verdict;
  if (privacy) verdict = 'remove-not-liturgical';
  else if (current.selector.type === 'exact-date' && current.selector.date < '2026-11-29') verdict = 'remove-past-year';
  else if (!best) verdict = 'not-found-in-new-editions';
  else if (['conflict', 'not-carried-over'].includes(best.note.status)) verdict = 'remove-or-fix-conflict';
  else if (selectorKey(best.note.selector) !== selectorKey(current.selector)) verdict = 'fix-selector';
  else if (current.scope.level === 'belarus' && dioceseIdsOf(best.note).length < ALL.length && !current.basis?.startsWith('app')) verdict = 'wrongly-common';
  else if (current.scope.level === 'diocese' && best.note.scope.level === 'belarus') verdict = 'wrongly-diocesan';
  else if (best.note.proposedText !== current.text) verdict = 'fix-text';
  else verdict = 'correct';
  return {
    currentId: current.id, verdict, dioceses, selector: current.selector, category: current.category,
    ...(privacy ? { privacyCategory: privacy } : { text: current.text }),
    ...(best ? { proposedId: best.note.id } : {}),
  };
});

const claimedCommon = published.notes.filter((n) => n.category !== 'books' && n.scope.level === 'belarus' && n.scope.dioceseIds?.length < ALL.length);
// Notes naming several months or «from tomorrow» are announcements, not leaks.
const monthLeaks = published.notes.filter((n) => n.category !== 'books' && !/заўтра/iu.test(n.text) && (n.text.match(/маёв|чэрвен|ружанц|кастрычніц/giu) || []).length < 2).map((n) => ({ n, month: monthOfText(n.text) })).filter((x) => x.month).map(({ n, month }) => {
  const leaked = [];
  dioceseIdsOf(n).filter(Boolean).slice(0, 1).forEach((diocese) => daysOfYear(2027).forEach((date) => {
    if (Number(date.slice(5, 7)) !== month && selected([n], date, diocese).ids.has(n.id)) leaked.push(date);
  }));
  return leaked.length ? { currentId: n.id, month, outsideDays: leaked.length, first: leaked[0], text: n.text } : null;
}).filter((x) => x && !privacyCategory(x.text));

// --- the calendar itself is untouched --------------------------------------------

const calendarOnly = (day) => JSON.stringify([day.primary.id, day.primary.title, day.primary.rank, day.color, day.alternatives.map((a) => a.id), day.commemorations.map((a) => a.id)]);
let calendarChecked = 0;
let calendarChanged = 0;
ALL.forEach((diocese) => daysOfYear(2027).forEach((date) => {
  calendarChecked += 1;
  if (calendarOnly(resolveLiturgicalDate(date, { country: 'BY', diocese, notes: probe })) !== calendarOnly(engineDay(date, diocese))) calendarChanged += 1;
}));

// --- output ------------------------------------------------------------------------

proposal = proposal.sort((a, b) => a.id.localeCompare(b.id));
const editions = curated.filter((c) => !c.missing).map((c) => ({ ...c, matchesPerYear: Object.fromEntries(YEARS.map((y) => [y, Math.max(0, ...ALL.map((d) => matches.get(c.id)?.[`${y}|${d}`] || 0))])) }));
const all = [...editions, ...proposal];
const common = all.filter((n) => ['universal', 'belarus'].includes(n.scope.level));
const diocesan = all.filter((n) => n.scope.level === 'diocese');
const summary = (list) => ({
  total: list.length,
  byStatus: count(list, (n) => n.status),
  byCategory: count(list, (n) => n.category),
  byScope: count(list, (n) => (n.scope.level === 'diocese' ? `diocese:${(n.scope.dioceseIds || [n.scope.dioceseId]).join('+')}` : n.scope.level)),
  byCharacter: count(list, (n) => n.character),
  byConfidence: count(list, (n) => n.confidence),
  bySource: count(list.flatMap((n) => [...new Set(n.sources.map((s) => s.diocese))]), (d) => d),
});
const SEASONS = [
  ['advent-before-dec17', (k) => k.startsWith('advent/') && !k.includes('dec17')], ['advent-dec17-24', (k) => k === 'advent/dec17-24'],
  ['christmas-octave', (k) => k === 'christmas/octave'], ['christmas-after-octave', (k) => k.startsWith('christmas/') && k !== 'christmas/octave'],
  ['lent', (k) => k.startsWith('lent/')], ['holy-week-and-triduum', (k) => k.startsWith('holyweek/')],
  ['easter-octave', (k) => k === 'easter/octave'], ['easter-after-octave', (k) => k.startsWith('easter/') && k !== 'easter/octave'],
  ['ordinary', (k) => k.startsWith('ordinary/')],
];
const periodSelector = (s) => ['period', 'period-phase', 'period-day'].includes(s.type) || (s.selectors || (s.selector ? [s.selector] : [])).some(periodSelector);
const seasonal = Object.fromEntries(SEASONS.map(([name, test]) => [name, all.filter((n) => periodSelector(n.selector) && !['merged', 'conflict', 'not-carried-over', 'year-instance'].includes(n.status) && [...(seasonsOf.get(n.id) || [])].some(test)).map((n) => n.id).sort()]));

fs.mkdirSync(OUT, { recursive: true });
write('source-inventory.json', {
  ...inventory,
  privateArchive: { repository: 'senddownrain/ordo-sources', accessibleDuringBuild: false, used: 'ordo-sources-2026-2027.zip (SHA256SUMS verified)' },
  previousEditions: ['minsk-mohilev 2025-2026', 'vitebsk 2025-2026'].map((e) => ({ edition: e, use: 'проверка повторяемости заметок' })),
});
write('common-notes.json', { schemaVersion: 2, summary: summary(common), notes: common });
write('diocesan-notes.json', { schemaVersion: 2, summary: summary(diocesan), notes: diocesan });
write('seasonal-notes.json', { schemaVersion: 2, viewOf: ['common-notes.json', 'diocesan-notes.json'], seasons: seasonal });
write('liturgical-books.json', { schemaVersion: 2, books: BOOKS, volumeRules: VOLUME_RULES, movableLectionary: MOVABLE_LECTIONARY, sanctoralLectionary: sanctoral, missalPages: missalConfirmed, missalReferences: missal, agendaReferences: agenda, printedVolumeAgreement: volumeAgreement });
write('conflicts.json', { schemaVersion: 2, summary: count(conflicts, (c) => c.kind), corrections: inventory.corrections, conflicts });
write('excluded-items.json', { schemaVersion: 2, note: 'Только категория и расположение; текст не сохраняется.', summary: count(excluded, (e) => `${e.diocese} · ${e.category}`), items: excluded });
write('unresolved.json', {
  schemaVersion: 2,
  summary: { heldBack: count(heldBack, (h) => h.reason.replace(/\s*\(.*\)/, '')), referenceSections: count(reference, (r) => r.diocese), curatedWithoutSource: curatedMissing.length },
  heldBackByGuards: heldBack,
  referenceNorms: reference,
  curatedWithoutSource: curatedMissing,
  openQuestions: [
    'Раратняя Імша: гродзенская редакция разрешает её во все дни Адвента, кроме воскресений и торжеств; витебские предписания с 17 декабря требуют формуляр дня. Распространяется ли разрешение на 17–24 декабря?',
    'Издание Лекционария и Рымскага Імшала ни в одном источнике не названо: номера страниц нельзя публиковать без подтверждения издания.',
    'Том IV Лекционария для торжеств Господних в обычное время (Тройца, Тело и Кровь, Сердце Иисуса, Христос Первосвященник) с номерами страниц назван только гродзенским календарём.',
    'Годовщина посвящения гродненского кафедрального собора: в печатном календаре 2027 — 6 декабря, в утверждённом Ordo — 4 декабря. Ordo не изменялся.',
    '«Трэці тыдзень верасня» (пинские квартальные дни) принят как 15–21 сентября.',
    'Минский календарь 2027 не печатает заголовков томов IV и V Лекционария: подтвердить, что в диоцезии используется то же деление, что в Гродно и Пинске.',
  ],
});
write('current-audit.json', {
  schemaVersion: 2,
  published: { revision: published.revision, productionMetaNotesRevision: 6, productionContentRead: false, notes: published.notes.length },
  summary: count(audit, (a) => a.verdict),
  byDiocese: count(audit, (a) => `${a.dioceses.join('+')} · ${a.verdict}`),
  commonWithFewerThanFourDioceses: claimedCommon.length,
  missing: proposal.filter((n) => !matchedNew.has(n.id) && ['ready-for-approval', 'needs-review'].includes(n.status)).map((n) => n.id),
  monthLeaks,
  books: booksAudit,
  calendarInvariance: { year: 2027, resolutionsChecked: calendarChecked, changed: calendarChanged },
  notes: audit,
});
console.log('notes', summary(all));
console.log('conflicts', count(conflicts, (c) => c.kind), 'excluded', excluded.length, 'reference', reference.length, 'held', heldBack.length);
console.log('volume agreement', volumeAgreement, 'sanctoral', sanctoral.length, count(sanctoral, (s) => s.confidence), 'missal', missal.length, missalConfirmed.length);
console.log('books audit', JSON.stringify(booksAudit.byDiocese), booksAudit.samples.length);
console.log('audit', count(audit, (a) => a.verdict), 'leaks', monthLeaks.length, 'calendar changed', calendarChanged, 'curated missing', curatedMissing);
