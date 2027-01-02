import { canonical, utf8, digest, LIMITS } from './profile.mjs';
import { inspectSchema } from './schema.mjs';
import { resolvePlan } from './references.mjs';
import { VERIFIED_GAPS } from './edition.mjs';

const fields = ['title', 'before', 'after', 'question', 'prayer'];
const bytes = value => utf8(canonical(value));
const check = ok => { if (!ok) throw new Error('Invalid Bible plan package'); };

// v2 distributes a validated schedule and ordered, non-structural day fields.
// The index digest is pinned outside the mutable object store.
export async function buildPlanPackages(catalog, corpus) {
  const objects = new Map();
  async function put(value, limit) {
    const data = bytes(value);
    check(data.length <= limit);
    const sha = await digest(data);
    objects.set(sha, data);
    return sha;
  }
  const {plans, recommendations, ...header} = catalog;
  check(plans.length <= LIMITS.plans && new Set(plans.map(p=>p.id)).size === plans.length);
  const index = {format:2, corpus:corpus.corpusSha256, plans:[]};
  for (const plan of plans) {
    const schedule = structuredClone(plan);
    const rows = schedule.days.map(day => {
      const row = {id:day.id};
      for (const field of fields) if (Object.hasOwn(day,field)) {
        row[field] = day[field];
        delete day[field];
      }
      return row;
    });
    const envelope = p => ({...header,plans:[p]});
    check(!inspectSchema(envelope(schedule),false).issues.length);
    // Each full day must also satisfy the original field and byte rules.
    for (const day of plan.days) {
      const sample = {...schedule,kind:'sequential',days:[day]};
      if (day.rest) sample.days.push(schedule.days.find(d=>!d.rest));
      check(!inspectSchema(envelope(sample),false).issues.length);
    }
    const {issues} = resolvePlan(schedule,corpus,'/plans/0');
    check(issues.every(i => i.code==='NUMBER_GAP' && i.version==='bel' &&
      i.firstVerse===i.lastVerse && VERIFIED_GAPS.includes([i.bookId,i.chapter,i.firstVerse].join('/'))));
    const parts = [];
    let chunk = [], size = 2;
    for (const row of rows) {
      const length = bytes(row).length;
      if (size + length + 1 > 65536) {
        parts.push(await put(chunk,65536));
        chunk = []; size = 2;
      }
      chunk.push(row);
      size += length + 1;
    }
    if (chunk.length) parts.push(await put(chunk,65536));
    check(parts.length > 0 && parts.length <= 32);
    const {id,revision,title} = plan;
    const manifest = {format:2,id,revision,corpus:index.corpus,
      schedule:await put(schedule,LIMITS.planBytes),parts};
    index.plans.push({id,revision,title,manifest:await put(manifest,8192)});
  }
  return {root:await put(index,65536), objects,index};
}
