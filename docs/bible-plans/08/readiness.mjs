import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
const file = name => new URL(name,import.meta.url);
const read = name => JSON.parse(readFileSync(file(name)));
const copy = read('editorial.json');
const rows = ['plan_id\tday_id\tstatus\treading_and_copy_sha256'];
const plans = read('dev-plans.json');
assert.deepEqual(Object.keys(copy),plans.map(p=>p.id));
let count = 0;
for(const {id,days} of plans){
  const entries = copy[id];
  const seen = new Set();
  const ids = new Set(days.map(d=>d.id));
  for(const key of Object.keys(entries)) assert(ids.has(key),key);
  for(const day of days){
    const value = entries[day.id];
    const label = id+'/'+day.id;
    if(value){
      assert(value.length===5 && value.every(s=>typeof s==='string' && s===s.trim() &&
        s.length>0 && !/[ыэё][ъ]|[ъщѣ�]|  /iu.test(s)),label);
      assert(value[3].endsWith('?') && value[4].endsWith('Амэн.'),label);
      assert(!seen.has(value[2]),label);
      seen.add(value[2]);
      count++;
    }
    const hash = createHash('sha256').update(JSON.stringify([day.readings,day.rest===true,value??null])).digest('hex');
    rows.push([id,day.id,value?'draft':'missing',hash].join('\t'));
  }
}
assert.equal(rows.length-1,3968);
console.log(count,'drafts,',3968-count,'missing');
writeFileSync(file('readiness.tsv'),rows.join('\n')+'\n');
