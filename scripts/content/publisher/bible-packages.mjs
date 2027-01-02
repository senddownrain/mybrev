// DEV Hosting uses this projection of the Publisher's validated release.
// No v1 pointer or object is written by the package exporter.
import { buildPlanPackages } from '../../../shared/bible-plans/packages.mjs';
import { loadCorpus } from '../../../shared/bible-plans/edition.mjs';
import { canonical, parseCanonical, requireCondition, sha256 } from './canonical.mjs';

export const packagePrefix = 'bible-plans/v2/';
export const packagePointer = packagePrefix + 'current.json';
export const packagePath = sha => packagePrefix+'objects/'+sha+'.json';
const fields = ['title','before','after','question','prayer'];

export function completePlan(plan) {
  return plan.days.length > 0 && plan.days.every(day =>
    fields.every(field => typeof day[field] === 'string' && day[field].trim()));
}

export async function buildDevPackages({project, catalog, previous, legacy=[]}) {
  requireCondition(project==='malitounik-dev','DEV packages only');
  // Publication is all-or-nothing for each selected plan.
  const plans = [...catalog.plans,...legacy];
  requireCondition(plans.every(completePlan),'Incomplete Bible plan');
  const {root,objects,index}=await buildPlanPackages({...catalog,plans},await loadCorpus());
  const parent = previous ? parseCanonical(previous) : null;
  if (parent) requireCondition(parent.format===2 && Number.isSafeInteger(parent.seq) &&
    parent.seq>0 && /^[a-f0-9]{64}$/.test(parent.root),'Invalid v2 parent');
  const seq = parent?.root===root ? parent.seq : (parent?.seq??0)+1;
  requireCondition(Number.isSafeInteger(seq),'Invalid v2 sequence');
  const files = {};
  for (const [hash,data] of objects) {
    const bytes=Buffer.from(data);
    requireCondition(sha256(bytes)===hash,'Corrupt package');
    files[packagePath(hash)]=bytes;
  }
  files[packagePointer]=Buffer.from(canonical({format:2,seq,root,corpus:index.corpus}));
  return files;
}
