/** Pure operations of the plan editor. The rules themselves live in shared/bible-plans. */
import { CORPUS_SHA256, VERIFIED_GAPS } from '../../../shared/bible-plans/edition.mjs';
import { inspectCatalog } from '../../../shared/bible-plans/index.mjs';
import { canonical, mapBook, utf8, VERSIONS } from '../../../shared/bible-plans/profile.mjs';
import { emptyCatalog, planSha } from './changes.mjs';

export const PLAN_TEXTS = ['title', 'before', 'after', 'question', 'prayer'];
const clone = (value) => JSON.parse(JSON.stringify(value));
export const samePlan = (a, b) => canonical(a ?? null) === canonical(b ?? null);

/** Empty optional fields are left out: the contract has no empty blocks. */
export function tidyPlan(plan) {
  const text = (value) => (typeof value === 'string' ? value.replace(/\r\n?/gu, '\n').trim() : value);
  const address = ({ book, chapter, firstVerse, lastVerse }) => ({ book, chapter: Number(chapter),
    ...(firstVerse || lastVerse ? { firstVerse: Number(firstVerse || lastVerse), lastVerse: Number(lastVerse || firstVerse) } : {}) });
  return {
    id: plan.id, revision: plan.revision, kind: plan.kind, title: text(plan.title), description: text(plan.description),
    days: plan.days.map((day) => {
      const next = { id: day.id, readings: day.readings.map((reading) => {
        const parts = Object.entries(reading.byVersion ?? {}).filter(([, rows]) => rows?.length).map(([version, rows]) => [version, rows.map(address)]);
        return { ...address(reading), ...(parts.length && { byVersion: Object.fromEntries(parts) }) };
      }) };
      if (day.rest) next.rest = true;
      if (day.groups?.length) next.groups = day.groups.map(({ kind, count }) => ({ kind, count: Number(count) }));
      for (const field of PLAN_TEXTS) if (text(day[field])) next[field] = text(day[field]);
      return next;
    }),
  };
}

/** Everything except the revision, which the editor does not type. */
export const samePlanContent = (a, b) => Boolean(a && b) && samePlan({ ...a, revision: 1 }, { ...b, revision: 1 });

/** The revision the next publication needs: an unchanged plan keeps its own, any other gets a new one. */
export function nextRevision(plan, published, history) {
  if (samePlanContent(plan, published)) return published.revision;
  return Math.max(0, ...history.filter(({ planId }) => planId === plan.id).map(({ revision }) => revision), published?.revision ?? 0) + 1;
}

export function newPlan(id) {
  return { id, revision: 1, kind: 'thematic', title: '', description: '', days: [newDay([])] };
}
/** A day keeps its ID when it moves: finished days of readers are stored under it. */
export function newDay(days) {
  const used = new Set(days.map(({ id }) => id));
  let number = days.length + 1;
  while (used.has(`day-${number}`)) number += 1;
  return { id: `day-${number}`, readings: [newReading()] };
}
export const newReading = () => ({ book: 'mt', chapter: 1 });

export function moveItem(list, from, to) {
  if (to < 0 || to >= list.length) return list;
  const next = [...list];
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

/** Groups count readings, so a changed number of readings makes the old split meaningless. */
export function setReadings(day, readings) {
  const { groups, ...rest } = day;
  return { ...rest, readings, ...(groups && readings.length === day.readings.length && { groups }) };
}

/**
 * Whole chapters of the chosen books, `perDay` a day. Existing days keep their IDs and texts in order;
 * `lost` lists days with texts that would disappear.
 */
export function generateDays(books, perDay, corpus, existing = []) {
  const chapters = books.flatMap((book) => corpus.index.bel.books[book].map((_, index) => ({ book, chapter: index + 1 })));
  const days = [];
  for (let start = 0; start < chapters.length; start += perDay) {
    const readings = chapters.slice(start, start + perDay);
    const old = existing[days.length];
    if (old) {
      const { groups: _groups, readings: _readings, rest: _rest, ...kept } = old;
      days.push({ ...clone(kept), readings });
    } else days.push({ ...newDay([...existing, ...days]), readings });
  }
  return { days, lost: existing.slice(days.length).filter((day) => PLAN_TEXTS.some((field) => day[field])).map(({ id }) => id) };
}

/** What an editor sees before replacing or publishing a plan. Days are matched by ID, not by place. */
export function diffPlans(before, after) {
  if (!before || !after) return { fields: [], added: after?.days.map(({ id }) => id) ?? [], removed: before?.days.map(({ id }) => id) ?? [], changed: [], moved: false };
  const old = new Map(before.days.map((day) => [day.id, day]));
  const next = new Set(after.days.map(({ id }) => id));
  const kept = after.days.filter(({ id }) => old.has(id));
  return {
    fields: ['title', 'description', 'kind'].filter((field) => before[field] !== after[field]),
    added: after.days.filter(({ id }) => !old.has(id)).map(({ id }) => id),
    removed: before.days.filter(({ id }) => !next.has(id)).map(({ id }) => id),
    changed: kept.filter((day) => !samePlan(day, old.get(day.id))).map(({ id }) => id),
    moved: canonical(before.days.filter(({ id }) => next.has(id)).map(({ id }) => id)) !== canonical(kept.map(({ id }) => id)),
  };
}
const daysCount = (count) => {
  const [last, teen] = [count % 10, count % 100 > 10 && count % 100 < 20];
  return `${count} ${!teen && last === 1 ? 'дзень' : !teen && last > 1 && last < 5 ? 'дні' : 'дзён'}`;
};
export { daysCount };
export function diffText(before, after) {
  if (!before && after.kind === 'cyclic') return 'Новы бестэрміновы план.';
  if (!before) return `Новы план, ${daysCount(after.days.length)}.`;
  const { fields, added, removed, changed, moved } = diffPlans(before, after);
  const parts = [fields.length && `змененыя агульныя звесткі: ${fields.map((field) => FIELDS[field]).join(', ')}`, changed.length && `выпраўлена: ${daysCount(changed.length)}`,
    added.length && `дададзена: ${daysCount(added.length)}`, removed.length && `прыбрана: ${daysCount(removed.length)}`, moved && 'зменены парадак дзён'].filter(Boolean);
  return parts.length ? `${parts.join('; ').replace(/^./u, (char) => char.toUpperCase())}.` : 'Адрозненняў няма.';
}

/** Plans of an exported file: a whole catalog or one plan. Throws nothing: `null` is not a plan file. */
export function plansFromFile(text) {
  try {
    const value = JSON.parse(text);
    const plans = Array.isArray(value?.plans) ? value.plans : Array.isArray(value?.days) ? [value] : [];
    return plans.length && plans.every((plan) => typeof plan?.id === 'string' && Array.isArray(plan.days)
      && plan.days.every((day) => typeof day?.id === 'string' && Array.isArray(day.readings))) ? plans.map(tidyPlan) : null;
  } catch { return null; }
}

const catalogOf = (plan) => utf8(canonical({ ...emptyCatalog(), plans: [plan] }));
const gapKey = ({ bookId, chapter, firstVerse }) => [bookId, chapter, firstVerse].join('/');
const isVerified = (gap) => gap.version === 'bel' && gap.firstVerse === gap.lastVerse && VERIFIED_GAPS.includes(gapKey(gap));
const bookVerses = (books, skip = () => false) => Object.entries(books).reduce((sum, [id, chapters]) => sum
  + chapters.reduce((count, { numbers }, index) => count + (skip(id, index + 1) ? 0 : numbers.length), 0), 0);

/** Check of one plan. `gaps` are the omitted verse numbers an editor has to compare with the printed book. */
export async function checkPlan(plan, corpus) {
  const report = await inspectCatalog(catalogOf(plan), { corpus });
  const numbering = report.issues.filter(({ code }) => code === 'NUMBER_GAP');
  return { report, gaps: numbering.filter((gap) => !isVerified(gap)), verified: numbering.filter(isVerified),
    issues: report.issues.filter(({ code }) => code !== 'NUMBER_GAP') };
}

/**
 * Private report the publication requires: an editor has read exactly these bytes. A plan that covers the whole
 * Bible once is checked as such; any other sequential plan is bound to its schedule.
 */
export async function reviewFor(plan, corpus) {
  const { report, gaps, verified } = await checkPlan(plan, corpus);
  const coverage = report.plans?.[0].coverage;
  const { bel, ru } = corpus.index;
  const whole = coverage && !coverage.repeats.length && coverage.distinctVerses.bel === bookVerses(bel.books)
    && coverage.distinctVerses.ru === bookVerses(ru.books, (id, chapter) => id === 'ps' && chapter === 151);
  return {
    planId: plan.id, revision: plan.revision, planSha256: await planSha(plan), corpusSha256: CORPUS_SHA256,
    approvedGaps: [...verified, ...gaps].map(({ version, bookId, chapter, firstVerse, lastVerse }) => ({ version, bookId, chapter, firstVerse, lastVerse })),
    ...(plan.kind === 'thematic' ? { profile: 'thematic' }
      : whole ? { profile: 'full', scope: { bel: { include: 'all' }, ru: { include: 'all', exclude: [{ bookId: 'ps', chapter: 151 }] } } }
        : { profile: 'selected', schedule: plan.days.map(({ id, readings }) => ({ id, readings })), approvedRepeats: coverage?.repeats ?? [] }),
  };
}

/** What is read in each translation, with the book IDs of that translation. */
export function readingParts(reading) {
  return Object.fromEntries(VERSIONS.map((version) => [version, (reading.byVersion?.[version] ?? [reading])
    .map(({ book, ...rest }) => ({ ...rest, book: mapBook(book, version) }))]));
}
export const verseRange = ({ chapter, firstVerse, lastVerse }) => (firstVerse === undefined ? `${chapter}`
  : `${chapter}, ${firstVerse}${lastVerse === firstVerse ? '' : `–${lastVerse}`}`);

const ISSUES = {
  BOOK: 'няма такой кнігі', CHAPTER: 'няма такога раздзела', MISSING_BOUNDARY: 'няма такога верша', VERSE_PAIR: 'патрэбны першы і апошні верш',
  VERSE_NUMBER: 'няправільны нумар верша', VERSE_ORDER: 'першы верш большы за апошні', EMPTY_VERSE: 'пусты верш у гэтым перакладзе',
  TEXT: 'поле пустое, мае разметку або недазволеныя знакі', LIMIT: 'занадта вялікі памер', ID: 'няправільны ідэнтыфікатар',
  DUPLICATE_ID: 'ідэнтыфікатар паўтараецца', DAYS: 'патрэбны хаця б адзін дзень', READINGS: 'патрэбна хаця б адно чытанне',
  GROUPS: 'няправільныя групы чытанняў', GROUP_KIND: 'невядомая група', GROUP_COUNT: 'групы не супадаюць з колькасцю чытанняў',
  PARTS: 'няправільныя часткі перакладу', FIELD: 'лішняе або адсутнае поле', TYPE: 'няправільны файл плана', KIND: 'невядомы від плана',
  REVISION: 'няправільны нумар рэдакцыі', REVISION_REUSE: 'гэтая рэдакцыя ўжо апублікаваная з іншым зместам', REVIEW_REQUIRED: 'план не вычытаны',
  COVERAGE_REPEAT: 'урывак паўтараецца', DATE: 'няправільная дата', RECOMMENDATION_PLAN: 'рэкамендацыя для невядомага плана',
  JSON: 'файл не з’яўляецца JSON', DUPLICATE_KEY: 'поле паўтараецца ў файле', SCHEMA_VERSION: 'невядомая версія файла', NUMBER_GAP: 'прапушчаны нумар верша',
};
const FIELDS = { kind: 'від плана', title: 'назва', description: 'апісанне', before: 'уступ', after: 'разважанне', question: 'пытанне', prayer: 'малітва', id: 'ідэнтыфікатар' };

/** One line for an editor: where and what. */
export function issueText(issue, plan) {
  const [, day, , reading] = /\/days\/(\d+)(\/readings\/(\d+))?/u.exec(issue.path) ?? [];
  const field = FIELDS[issue.path.split('/').at(-1)];
  const title = day !== undefined && plan?.days?.[day]?.title;
  return [day !== undefined && `Дзень ${Number(day) + 1}${title ? ` «${title}»` : ''}`, reading !== undefined && `чытанне ${Number(reading) + 1}`,
    issue.version && (issue.version === 'ru' ? 'рускі пераклад' : 'беларускі пераклад'), field]
    .filter(Boolean).join(', ').replace(/^(.)/u, (char) => char.toUpperCase()).concat(day !== undefined || field || issue.version ? ': ' : '',
      ISSUES[issue.code] ?? issue.code);
}

export function downloadJson(name, value) {
  const url = URL.createObjectURL(new globalThis.Blob([canonical(value)], { type: 'application/json' }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
