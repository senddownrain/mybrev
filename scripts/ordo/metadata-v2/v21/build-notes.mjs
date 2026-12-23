#!/usr/bin/env node
/** V2.1 notes: decisions, disposition, catalogs, corrections, checks → reports/ordo-metadata-v2/v2.1 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLiturgicalDate } from '../../../../src/utils/ordo/index.js';
import { daysOfYear } from '../../../../src/utils/ordo/dates.js';
import { CURATED } from '../curated.mjs';
import { live, triage } from './triage.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const OUT = path.join(ROOT, 'reports', 'ordo-metadata-v2', 'v2.1');
const write = (n, v) => fs.writeFileSync(path.join(OUT, n), `${JSON.stringify(v, null, 1)}\n`);
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 10);
const DIOCESES = ['minsk-mohilev', 'vitebsk', 'pinsk', 'grodno'];
const YEARS = [2026, 2027, 2028, 2029, 2030, 2031, 2032];
const fp = (t) => t.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// --- common entries: curated + V2.1 additions ----------------------------------
const ADDITIONS = [
  { id: 'om2-cur-rogation-days', category: 'special-prayer-day', character: 'custom', dioceses: ['pinsk'], level: 'diocese',
    selector: { type: 'all', selectors: [{ type: 'period', period: 'easter' }, { type: 'any', selectors: [2, 3, 4].map((d) => ({ type: 'period-day', period: 'easter', week: 6, dayOfWeek: d })) }] },
    text: 'Дні малітваў аб ураджаі (Крыжовыя дні): панядзелак–серада VI тыдня Велікоднага перыяду перад Узнясеннем Пана.', source: 'Пінск 2026, с. 8, 86' },
  { id: 'om2-cur-kkbb-2019-octave', category: 'liturgical-rule', character: 'permission', dioceses: DIOCESES, level: 'belarus',
    selector: { type: 'all', selectors: [{ type: 'period-phase', period: 'christmas', phase: 'octave' }, { type: 'period', period: 'christmas', dayOfWeek: 6 }] },
    text: 'У пятніцу актавы Нараджэння Пана — дыспенсацыя ад устрымання ад мясных страваў (рашэнне ККББ, 08.03.2019, кан. 87 § 1). Хто карыстаецца дыспенсай, павінен памаліцца ў інтэнцыях Святога Айца.',
    source: 'Віцебск 2027, п. 567, 878', hold: 'Арыгінал рашэння не атрыманы; тэкст — па выданні Віцебска.' },
];
ADDITIONS.push({ id: 'om2-cur-rorate-17-24', category: 'liturgical-rule', character: 'permission', dioceses: ['grodno'], level: 'diocese',
  selector: { type: 'all', selectors: [{ type: 'any', selectors: [17, 18, 19, 20, 21, 22, 23, 24].map((day) => ({ type: 'fixed-date', month: 12, day })) }, { type: 'not', selector: { type: 'period', period: 'advent', dayOfWeek: 1 } }] },
  text: 'У будныя дні 17–24 снежня раратная Імша захоўвае раратны характар, але бярэцца з формуляраў і чытанняў дня.', source: 'Рашэнне ўладальніка 2026-12-09, п. 2; мясцовыя дазволы (белы колер, Gloria, прэфацыя, час) не выводзяцца' });
const held = new Set(['om2-cur-quarterly-youth']);
const common = [...CURATED.filter((c) => !c.missing), ...ADDITIONS].map((c) => ({
  id: c.id, category: c.category, character: c.character, level: c.level || (c.dioceses ? 'diocese' : 'belarus'),
  dioceses: c.dioceses || DIOCESES, selector: held.has(c.id) ? null : c.selector, text: c.text,
  status: held.has(c.id) ? 'held-owner-unknown' : (c.hold ? 'conditional' : 'ready-for-approval'),
  ...(held.has(c.id) ? { hold: 'Трэці тыдзень верасня: дакладных дат няма (адказ уладальніка: unknown). Селектар не публікуецца.', preservedSelector: c.selector } : {}),
  ...(c.hold ? { hold: c.hold } : {}), ...(c.source ? { source: c.source } : {}),
}));

// --- check selectors of common entries on 2026–2032 × dioceses ----------------
const matchCount = (entry) => {
  if (!entry.selector) return null;
  const probe = [{ id: entry.id, scope: { level: 'universal' }, selector: entry.selector, category: 'x', text: 'x' }];
  const totals = {};
  for (const d of entry.dioceses) for (const y of YEARS) {
    let n = 0;
    for (const date of daysOfYear(y)) {
      const day = resolveLiturgicalDate(date, { country: 'BY', diocese: d, notes: probe.map((p) => ({ ...p, scope: entry.level === 'diocese' ? { level: 'diocese', dioceseId: d } : { level: 'universal' } })) });
      if (day.ordoNotes.some((x) => x.id === entry.id)) n += 1;
    }
    totals[`${y}|${d}`] = n;
  }
  return totals;
};
common.forEach((e) => { e.checks = { perYear: (() => { const t = matchCount(e); if (!t) return null; return Object.fromEntries(YEARS.map((y) => [y, Math.max(...e.dioceses.map((d) => t[`${y}|${d}`]))])); })() }; e.checks.zeroYears = e.checks.perYear ? YEARS.filter((y) => !e.checks.perYear[y]) : null; });

// --- triage → dispositions and groups -------------------------------------------
const byId = new Map(live.map((n) => [n.id, n]));
const disposition = triage.map((t) => {
  const n = byId.get(t.id);
  const base = { id: t.id, v2Status: n.status, family: t.family, dioceses: t.dioceses };
  if (t.kind === 'derived') return { ...base, decision: 'derived-from-engine', verifiedOn: { days: t.days, ok: t.ok, year: 2027 }, authority: t.authority };
  if (t.kind === 'novena') return { ...base, decision: 'replaced-by-novena-entry', target: 'om2-cur-divine-mercy-novena | pentecost-novena | per-celebration novena entries' };
  if (t.kind === 'books') return { ...base, decision: 'moved-to-books-references', note: 'Нумары старонак не публікуюцца: выданне без пацверджанай тытульнай старонкі.' };
  if (t.kind === 'rule') return { ...base, decision: 'merged-into-common-rule', authority: t.authority };
  return { ...base, decision: t.derivationNotConfirmed ? 'kept-derivation-not-confirmed' : 'kept-as-printed' };
});

// group the kept notes by normalized text (merging identical meaning across dioceses)
const keptIds = new Set(disposition.filter((d) => d.decision.startsWith('kept')).map((d) => d.id));
const groups = new Map();
live.filter((n) => keptIds.has(n.id)).forEach((n) => {
  const t = triage.find((x) => x.id === n.id);
  const key = fp(n.proposedText);
  const g = groups.get(key) || { id: `om2v21-${hash(key)}`, family: t.family, category: n.category, text: n.proposedText, members: [], dioceses: new Set(), selectors: [], reasons: [] };
  g.members.push(n.id); dioceses(n).forEach((d) => g.dioceses.add(d));
  g.selectors.push(n.selector);
  if (n.status !== 'ready-for-approval') g.reasons.push(n.status);
  groups.set(key, g);
});
function dioceses(n) { return n.scope.dioceseIds || [n.scope.dioceseId].filter(Boolean); }
const AUTH = /кан\.\s*\d|ККП|СІС|Enchiridion|АУРІ|ККББ/u;
const catalogGroups = [...groups.values()].map((g) => {
  const ds = [...g.dioceses].filter((d) => DIOCESES.includes(d));
  const scope = AUTH.test(g.text) ? (ds.length >= 3 ? 'belarus-or-universal-candidate' : 'norm-with-reference') : ds.length >= 3 ? 'belarus-wide-candidate' : ds.length === 2 ? 'shared-two-dioceses' : 'diocese-specific';
  const sel = g.selectors[0];
  return { id: g.id, family: g.family, category: g.category, scope, dioceses: ds, text: g.text, selector: sel, mergedNotes: g.members.length, memberIds: g.members,
    status: g.reasons.length ? 'needs-colleague-check' : 'checked-by-automation', reasons: [...new Set(g.reasons)] };
});
const diocesanCatalog = catalogGroups.filter((g) => g.scope === 'diocese-specific' || g.scope === 'shared-two-dioceses');
const commonCandidates = catalogGroups.filter((g) => !['diocese-specific', 'shared-two-dioceses'].includes(g.scope));

// --- derived common rules (what the engine yields; verified) ---------------------
const derivedRules = Object.values(disposition.filter((d) => d.decision === 'derived-from-engine').reduce((acc, d) => {
  const e = acc[d.family] ||= { id: `om2v21-derived-${d.family}`, family: d.family, authority: d.authority, notes: 0, days: 0, ok: 0 };
  e.notes += 1; e.days += d.verifiedOn.days; e.ok += d.verifiedOn.ok; return acc;
}, {}));


// --- the canonical day must not change when these notes are added -------------------
const calendarOnly = (day) => JSON.stringify([day.primary.id, day.primary.rankKind, day.primary.color, day.alternatives.map((a) => a.id), day.commemorations.map((c) => c.id), day.suppressed.map((x) => x.id || x)]);
const allNotes = common.filter((c) => c.selector).map((c) => ({ id: c.id, category: c.category, text: c.text, selector: c.selector, scope: c.level === 'diocese' ? { level: 'diocese', dioceseId: c.dioceses[0] } : { level: 'universal' } }));
let canonicalDays = 0; let canonicalChanged = 0;
for (const d of DIOCESES) for (const y of YEARS) for (const date of daysOfYear(y)) {
  const own = allNotes.filter((n) => n.scope.level === 'universal' || n.scope.dioceseId === d);
  canonicalDays += 1;
  if (calendarOnly(resolveLiturgicalDate(date, { country: 'BY', diocese: d, notes: own })) !== calendarOnly(resolveLiturgicalDate(date, { country: 'BY', diocese: d }))) canonicalChanged += 1;
}
const count = (list, f) => list.reduce((a, x) => { const k = f(x); a[k] = (a[k] || 0) + 1; return a; }, {});
const summary = {
  liveV2Notes: live.length, dispositions: count(disposition, (d) => d.decision),
  derivedFamilies: derivedRules, keptGroups: catalogGroups.length, mergedAwayByIdenticalText: keptIds.size - catalogGroups.length,
  scopes: count(catalogGroups, (g) => g.scope), groupStatuses: count(catalogGroups, (g) => g.status), commonEntries: common.length,
  canonicalCheck: { days: canonicalDays, changed: canonicalChanged }, commonStatuses: count(common, (c) => c.status), commonZeroYears: common.filter((c) => c.checks.zeroYears?.length).map((c) => c.id),
};
write('common-catalog.json', { schemaVersion: 21, summary: { entries: common.length, derivedRules: derivedRules.length, candidates: commonCandidates.length }, entries: common, derivedRules, candidates: commonCandidates });
write('diocesan-catalog.json', { schemaVersion: 21, summary: { groups: diocesanCatalog.length, byDiocese: count(diocesanCatalog.flatMap((g) => g.dioceses), (d) => d) }, groups: diocesanCatalog });
write('disposition.json', { schemaVersion: 21, summary: summary.dispositions, items: disposition });
write('notes-summary.json', summary);
console.log(JSON.stringify(summary, null, 1));
