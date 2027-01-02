import {buildPlanPackages} from '../../../shared/bible-plans/packages.mjs';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { BUNDLED_HISTORY, loadCorpus, VERIFIED_GAPS } from '../../../shared/bible-plans/edition.mjs';
import { resolvePlan } from '../../../shared/bible-plans/references.mjs';
import { canonical, utf8, VERSIONS, mapBook } from '../../../shared/bible-plans/profile.mjs';
import {planChange,validPlanChange} from '../../../src/utils/biblePlans/changes.mjs';
import {reviewFor,tidyPlan} from '../../../src/utils/biblePlans/editor.mjs';
import {inspectCatalog,prepareCatalogExport} from '../../../shared/bible-plans/index.mjs';

const file = path => new URL(path, import.meta.url);
const source = JSON.parse(readFileSync(file('sources.json')));
const base = JSON.parse(readFileSync(file('../../../shared/bible-plans/bundled-catalog.json')));
const corpus = await loadCorpus();
assert.equal(corpus.corpusSha256,source.corpusSha256);
const editorial=JSON.parse(readFileSync(file('editorial.json')));
const psalms = base.plans.find(p => p.id==='bible-365-malitounik').days.flatMap(d => d.readings).filter(r => r.book==='ps');
assert.equal(psalms.length,150);

// Invert r3's Psalm partition. Intersections stop at the part boundary,
// including the two different splits of Russian Psalm 9.
function translate(r) {
  if (r.book!=='ps' || r.chapter===151) return [r];
  const parts=[];
  for (const ps of psalms) {
    let offset=0;
    for (const address of ps.byVersion?.ru ?? [ps]) {
      const start=address.firstVerse??1;
      const end=address.lastVerse??corpus.index.ru.books.ps[address.chapter-1].numbers.at(-1);
      if (address.chapter===r.chapter) {
        const first=Math.max(start,r.firstVerse??start);
        const last=Math.min(end,r.lastVerse??end);
        if(first<=last) {
          const whole=first===start && last===end;
          const range=(a,b)=>({firstVerse:a,lastVerse:b});
          const ru={book:'ps',chapter:r.chapter,...(whole && !address.firstVerse?{}:range(first,last))};
          const bel={book:'ps',chapter:ps.chapter,...(whole && (ps.byVersion?.ru.length??1)===1?{}:range(offset+first-start+1,offset+last-start+1))};
          if(canonical(bel)!==canonical(ru)) bel.byVersion={ru:[ru]};
          parts.push(bel);
        }
      }
      offset+=end-start+1;
    }
  }
  assert(parts.length);
  return parts;
}
const repairs=JSON.parse(readFileSync(file('repairs.json')));
const results=[];
const ready=[];
for (const {id,title,description,revision,positions} of source.plans) {
  const days=positions.map(d=>({...d,readings:d.readings.flatMap(translate)}));
  if(id==='legacy-bible-beginners') days[223].readings=[{book:'2kgs',chapter:25}];
  if(id==='legacy-bible-year-classic'){
    days[349].readings[1]={book:'jl',chapter:2,firstVerse:1,lastVerse:27};
    days[350].readings.splice(0,2,{book:'jl',chapter:2,firstVerse:28,lastVerse:32},{book:'jl',chapter:3});
  }
  if(id==='legacy-eight-bookmarks') {
    const index=days.findIndex(d=>d.id==='g5-p0151');
    assert.equal(days[index].readings[0].chapter,151);
    days.splice(index,1);
    for(const row of days.filter(d=>d.id.startsWith('g5-') && d.readings.length===2)){
      const bel=row.readings.map(({book,chapter})=>({book,chapter}));
      row.readings=[{...bel[0],byVersion:{bel,ru:[{book:'ps',chapter:Number(row.id.slice(4))}]}}];
    }
  }
  if(id==='legacy-bible-two-years') {
    // Mark 11:26 is an attested gap in bel, but is present in ru.
    const mk=days[546].readings[1];
    assert.equal(mk.lastVerse,26);
    days[546].readings[1]={...mk,lastVerse:25,byVersion:{ru:[mk]}};
  }
  if(id==='legacy-bible-three-years'){
    assert.equal(days[1057].readings.at(-1).chapter,151);
    days[1057].readings.pop();
  }
  if(id==='legacy-bible-two-years'){
    const range=(book,chapter,firstVerse,lastVerse)=>({book,chapter,firstVerse,lastVerse});
    days[277].readings[2]=range('is',24,23,23);
    days[434].readings[1]=range('ez',21,28,30);
    days[434].readings[3]=range('ez',21,30,32);
    days[478].readings.splice(2,12,range('ne',10,29,39));
    days[487].readings[2]=range('is',59,19,20);
    assert.equal(days[641].readings[2].chapter,29);
    days[641].readings.splice(2,1);
  }
  const limits=[];
  if (['legacy-bible-two-years','legacy-bible-three-years'].includes(id)){
    for(const day of days) day.readings=day.readings.map(r=>{
      if(!r.lastVerse || r.byVersion) return r;
      const adjusted=VERSIONS.map(v=>{
        const numbers=corpus.index[v].books[mapBook(r.book,v)][r.chapter-1].numbers;
        if(!numbers.includes(r.firstVerse) || r.lastVerse<=numbers.at(-1)) return r;
        const lastVerse=numbers.at(-1);
        limits.push({day:day.id,version:v,...r,correctedEnd:lastVerse});
        return {...r,lastVerse};
      });
      const [bel,ru]=adjusted;
      return bel.lastVerse===ru.lastVerse ? bel : {...bel,byVersion:{ru:[ru]}};
    });
  }
  for(const [key,readings] of Object.entries(repairs[id]??{})){
    const day=days.find(entry=>entry.id===key);
    assert(day && !day.rest && readings.length);
    day.readings=readings;
  }
  const cycle=id==='legacy-eight-bookmarks';
  const plan={id,title,description:cycle?'Штодня чытай па адным урыўку з кожнай з васьмі груп. Калі скончыш адну з іх, пачні яе спачатку. Пасля перапынку працягвай з таго месца, дзе спыніўся.':description,revision,kind:cycle?'cyclic':'sequential',days};
  const copy=editorial[id]??{};
  for(const [key,fields] of Object.entries(copy)){
    assert(fields[3].endsWith('?') && fields[4].endsWith('Амэн.'),id+' '+key);
    const day=days.find(d=>d.id===key);
    assert(day && fields.length===5 && fields.every(s=>typeof s==='string' && s.trim()));
    const [title,before,after,question,prayer]=fields;
    Object.assign(day,{title,before,after,question,prayer});
  }
  assert.equal(new Set(Object.values(copy).map(fields=>fields[2].trim())).size,Object.keys(copy).length,id+' repeated reflection');
  const {issues,days:resolved}=resolvePlan(plan,corpus,'/plans/0');
  const pending=issues.filter(i=>!(i.code==='NUMBER_GAP' && i.version==='bel' && i.firstVerse===i.lastVerse && VERIFIED_GAPS.includes([i.bookId,i.chapter,i.firstVerse].join('/'))));
  const summary={id,planBytes:utf8(canonical(plan)).length,editorialEntries:Object.keys(copy).length,limits,positions:positions.length,retained:days.length,rest:days.filter(d=>d.rest).length,sourceRefs:positions.flatMap(d=>d.readings).length,
    invalid:[...new Set(pending.map(i=>i.dayId))],coverage:{}};
  const detail={};
  for(const v of VERSIONS){
    const hits=new Map();
    for(const day of resolved) for(const reading of day.readings) for(const part of reading[v]){
      if(!part) continue;
      for(const n of part.numbers){
        const key=[part.bookId,part.chapter,n].join('/');
        if(!hits.has(key)) hits.set(key,[]);
        hits.get(key).push(day.id);
      }
    }
    const repeats=[...hits].filter(([,ids])=>ids.length>1);
    const missing={};
    for(const [book,chapters] of Object.entries(corpus.index[v].books)){
      for(const [i,ch] of chapters.entries()) for(const n of ch.numbers){
        if(!hits.has([book,i+1,n].join('/'))) (missing[book]??=[]).push([i+1,n]);
      }
    }
    assert(![...hits.keys()].some(k=>k.startsWith('ps/151/')));
    if(!['legacy-nt-chronological-92','legacy-bible-beginners'].includes(id)){
      for(const [book,numbers] of Object.entries(missing)){
        if(book==='ps' && id==='legacy-bible-two-years') continue;
        assert(book==='ps' && numbers.every(([ch])=>ch===151),id+' '+v+' '+book);
      }
      if(id==='legacy-bible-two-years') assert(![...hits.keys()].some(k=>k.startsWith('ps/')));
    }
    summary.coverage[v]={distinct:hits.size,repeated:repeats.length};
    detail[v]={repeats,missing};
    if(id.startsWith('legacy-nt')) {
      assert.equal(hits.size,source.ntCoverage[v]);
      assert.equal(repeats.length,54);
    }
  }
  const check=summary.planBytes>524288 ? {issues} : await inspectCatalog(utf8(canonical({...base,plans:[plan]})),{corpus,requireCanonical:true});
  summary.diagnostics=[...new Set(check.issues.map(i=>i.code))];
  if (!pending.length){
    assert.equal(canonical(tidyPlan(plan)),canonical(plan));
    ready.push(plan);
  }
  results.push(summary);
  console.log(id,summary.invalid.join(','),summary.coverage,summary.diagnostics);
  if(process.argv[2]) {
    const root=new URL(process.argv[2]);
    writeFileSync(new URL(id+'.json',root),JSON.stringify({plan,pending,detail}));
  }
}
// Dry run only. Computed review data is never saved as editorial sign-off.
assert.equal(ready.length,6);
const candidate={...base,plans:[...base.plans,...ready]};
const v1Fits = candidate.plans.every(plan=>utf8(canonical(plan)).length<=524288) &&
  utf8(canonical(candidate)).length<=2097152;
if(v1Fits){
const reviews={};
for(const plan of candidate.plans) {
  const review=await reviewFor(plan,corpus);
  assert(validPlanChange(await planChange(null,plan,review)),plan.id+' change exceeds limits');
  reviews[plan.id]=review;
}
const output=await prepareCatalogExport(utf8(canonical(candidate)),{
  corpus,history:BUNDLED_HISTORY,reviews,requireCanonical:true,
});
assert(output.ok,JSON.stringify(output.issues.filter(i=>i.severity==='blocker').slice(0,4)));
if(process.argv[2]) writeFileSync(new URL('catalog.json',process.argv[2]),output.bytes);
console.log('Technical catalog',output.sha256,output.byteLength);
} else console.log('v2 packages only. Legacy export unavailable.');
const legacy=canonical(ready);
writeFileSync(file('dev-plans.json'),legacy);
const {root,objects,index}=await buildPlanPackages(candidate,corpus);
console.log('Package index',root,objects.get(root).length,'objects',objects.size);
writeFileSync(file('package-index.json'),canonical(index));
if(process.argv[2]) for(const [sha,data] of objects){
  writeFileSync(new URL(sha+'.json',process.argv[2]),data);
}
if(process.argv[3]){
  const lines = ['// Generated DEV package objects. See docs/bible-plans/08/audit.mjs.',
    "const legacyRoot = '"+root+"';", "const legacyObjects = <String,String>{"];
  for(const [sha,data] of objects){
    const value=new TextDecoder().decode(data);
    assert(!value.includes("'''"));
    lines.push("'"+sha+"':r'''"+value+"''',");
  }
  lines.push('};','');
  writeFileSync(new URL('lib/bible_plans/asset/legacy_dev.dart',process.argv[3]),lines.join('\n'));
}

assert.equal(results.reduce((n,r)=>n+r.positions,0),3969);
writeFileSync(file('coverage.json'),JSON.stringify(results,null,2)+'\n');
