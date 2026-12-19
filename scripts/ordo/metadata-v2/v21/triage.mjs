#!/usr/bin/env node
/** Classify every live V2 note into a V2.1 family and verify derivable ones against the engine. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveLiturgicalDate } from '../../../../src/utils/ordo/index.js';
import { addDays, daysOfYear } from '../../../../src/utils/ordo/dates.js';
import { familyOf } from './families.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const R = path.join(ROOT, 'reports', 'ordo-metadata-v2');
const read = (f) => JSON.parse(fs.readFileSync(path.join(R, f), 'utf8'));
const LIVE = new Set(['ready-for-approval', 'needs-review', 'year-instance', 'conflict']);
const notes = [...read('common-notes.json').notes, ...read('diocesan-notes.json').notes].filter((n) => LIVE.has(n.status));
const dio = (n) => n.scope.dioceseIds || [n.scope.dioceseId].filter(Boolean);
const YEAR = 2027;
const dates = daysOfYear(YEAR);
const cache = new Map();
const base = (date, d) => { const k = `${date}|${d}`; if (!cache.has(k)) cache.set(k, resolveLiturgicalDate(date, { country: 'BY', diocese: d })); return cache.get(k); };

export const live = notes;
export const triage = notes.map((n) => {
  const fam = familyOf(n.proposedText);
  const diocesesOf = dio(n).filter((d) => d && d !== 'common');
  const probe = [{ id: n.id, scope: n.scope, selector: n.selector, category: 'x', text: 'x' }];
  let days = 0; let ok = 0; const bad = [];
  if (fam.verify) {
    for (const d of (diocesesOf.length ? diocesesOf : ['minsk-mohilev'])) {
      for (const date of dates) {
        const day = resolveLiturgicalDate(date, { country: 'BY', diocese: d, notes: probe });
        if (!day.ordoNotes.some((x) => x.id === n.id)) continue;
        days += 1;
        if (fam.verify(base(date, d), base(addDays(date, 1), d))) ok += 1; else if (bad.length < 3) bad.push({ date, diocese: d, engine: base(date, d).primary.id, rank: base(date, d).primary.rankKind });
      }
    }
  }
  const confirmed = fam.kind !== 'derived' || (days > 0 && ok === days);
  return { id: n.id, family: fam.id, kind: confirmed ? fam.kind : 'keep', derivationNotConfirmed: !confirmed, authority: fam.authority, days, ok, bad, dioceses: diocesesOf, text: n.proposedText.slice(0, 120) };
});
