// B6 — Hosting immutable bytes / pointer / alias / pins check, separate from the
// Firestore backup. Pure functions: callers pass the previous published tree and
// the candidate deploy tree as { relPath: Buffer }. Nothing is ever deleted
// here; garbage collection is a dry-run list only.

import { createHash } from 'node:crypto';

export const CDN_ROOT = 'content-release/v1';
export const ALIAS_PATH = 'public-prayers-v1.json';
export const V1_ALIAS_PATH = `${CDN_ROOT}/${ALIAS_PATH}`;
const POINTER_PATH = `${CDN_ROOT}/current.json`;
/** Bible plans: their own catalog with its own pointer and sequence, outside Content Release V1. */
export const PLANS_ROOT = 'bible-plans/v1';
export const PLANS_POINTER = `${PLANS_ROOT}/current.json`;
export const plansObject = (sha) => `${PLANS_ROOT}/objects/${sha}.json`;
const inPlans = (path) => path === 'bible-plans' || path.startsWith('bible-plans/');
const DAY_MS = 86_400_000;

const hashBytes = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * Retention union: last `lastN` releases ∪ releases published within `days`
 * of `now` ∪ explicit pins ∪ the current pointer's release.
 * @param {{ releases: {seq:number, sha256:string, publishedAt:string, objects:string[]}[], pins?: number[], currentSeq: number, now: Date, lastN?: number, days?: number }} input
 */
export function retainedSet({ releases, pins = [], currentSeq, now, lastN = 30, days = 90 }) {
  const bySeq = [...releases].sort((a, b) => b.seq - a.seq);
  const keep = new Set(bySeq.slice(0, lastN).map((r) => r.seq));
  for (const r of bySeq) if (now.getTime() - Date.parse(r.publishedAt) <= days * DAY_MS) keep.add(r.seq);
  for (const seq of pins) keep.add(seq);
  keep.add(currentSeq);
  const kept = bySeq.filter((r) => keep.has(r.seq));
  const objects = new Set(kept.flatMap((r) => r.objects));
  const gcCandidates = bySeq.filter((r) => !keep.has(r.seq)).flatMap((r) => r.objects).filter((o) => !objects.has(o));
  return { seqs: kept.map((r) => r.seq).sort((a, b) => a - b), objects, gcDryRun: [...new Set(gcCandidates)].sort() };
}

/** Only a plan release changes the plan namespace: one new object, or a newer pointer to an object already published. */
function verifyPlans(previous, candidate, mode, violations) {
  const same = (path) => Buffer.isBuffer(candidate[path]) && previous[path].equals(candidate[path]);
  if (mode !== 'bible-plans') {
    const paths = Object.keys(previous).filter(inPlans);
    if (paths.some((path) => !same(path)) || Object.keys(candidate).filter(inPlans).length !== paths.length) {
      violations.push('release must preserve the published Bible plans byte-for-byte');
    }
    return;
  }
  for (const path of Object.keys(previous)) if (path !== PLANS_POINTER && !same(path)) violations.push(`plan release changed ${path}`);
  const changed = Object.keys(candidate).filter((path) => !Object.hasOwn(previous, path) || !same(path));
  const [path] = changed;
  if (changed.length !== 1 || !Buffer.isBuffer(candidate[path])) { violations.push('plan release must change exactly one file'); return; }
  if (path !== PLANS_POINTER) {
    if (path !== plansObject(hashBytes(candidate[path]))) violations.push(`unexpected plan file ${path}`);
    return;
  }
  try {
    const [before, after] = [previous[path], candidate[path]].map((bytes) => (bytes ? JSON.parse(bytes.toString('utf8')) : null));
    const object = previous[plansObject(after.sha256)];
    if (!object || object.length !== after.bytes) violations.push('plan pointer must name an already published object');
    if (!Number.isSafeInteger(after.releaseSeq) || after.releaseSeq <= (before?.releaseSeq ?? 0)) violations.push('plan release requires a newer sequence');
  } catch { violations.push('plan pointer is invalid'); }
}

/**
 * Verify a candidate deploy (code-only or content) preserves every retained
 * immutable object and release byte-for-byte, keeps a monotonic pointer and
 * preserves the prayer aliases according to the release. Publisher verifies
 * the approved V1 projection for each new sequence separately.
 * Code-only deploys require the previous pointer and keep it byte-for-byte.
 */
export function verifyDeployPreserves({ previous, candidate, retained, releases, codeOnly = false,
  mode = codeOnly ? 'code-only' : 'retain', approvedLegacySha }) {
  const violations = [];
  const inV1 = (path) => path.startsWith(CDN_ROOT + '/') || path === CDN_ROOT;
  const oldV1 = Object.keys(previous).filter(inV1);
  const newV1 = Object.keys(candidate).filter(inV1);
  if (!['code-only', 'app-rollback', 'legacy-refresh', 'bootstrap', 'content', 'retain', 'bible-plans'].includes(mode)) {
    return ['unknown release mode'];
  }
  verifyPlans(previous, candidate, mode, violations);
  const preserveV1 = ['code-only', 'app-rollback', 'legacy-refresh', 'bible-plans'].includes(mode);
  if (mode === 'legacy-refresh') {
    if (!Buffer.isBuffer(candidate[ALIAS_PATH]) || hashBytes(candidate[ALIAS_PATH]) !== approvedLegacySha) {
      violations.push('legacy refresh differs from separately approved bytes');
    }
    const unchanged = Object.keys(previous).filter(path => path !== ALIAS_PATH);
    if (Object.keys(candidate).filter(path => path !== ALIAS_PATH).length !== unchanged.length
      || unchanged.some(path => !Buffer.isBuffer(candidate[path]) || !previous[path].equals(candidate[path]))) {
      violations.push('legacy refresh must preserve all other site files');
    }
  } else {
    verifyAlias(ALIAS_PATH, previous, candidate, true, violations);
  }
  if (preserveV1) {
    if (newV1.length !== oldV1.length || oldV1.some(path =>
      !Buffer.isBuffer(candidate[path]) || !previous[path].equals(candidate[path]))) {
      violations.push('release must preserve the complete V1 namespace byte-for-byte');
    }
    if (!oldV1.length) return violations;
  }
  if (mode === 'bootstrap') {
    if (oldV1.length) violations.push('bootstrap requires an empty previous V1 namespace');
    for (const [path, bytes] of Object.entries(previous)) {
      if (!Buffer.isBuffer(candidate[path]) || !bytes.equals(candidate[path])) violations.push(`bootstrap changed site file ${path}`);
    }
    if (Object.keys(candidate).some(path => !inV1(path) && !Object.hasOwn(previous, path))) {
      violations.push('bootstrap added a file outside V1');
    }
  }
  if (mode === 'content' && !oldV1.length) violations.push('content release requires an existing V1 namespace');
  for (const path of oldV1.filter(path => /^content-release\/v1\/(?:objects|releases)\//u.test(path))) {
    if (!Buffer.isBuffer(candidate[path]) || !previous[path].equals(candidate[path])) {
      violations.push(`published immutable path differs ${path}`);
    }
  }
  const relObject = (sha) => `${CDN_ROOT}/objects/${sha}.json`;
  for (const sha of retained.objects) {
    const path = relObject(sha);
    const bytes = candidate[path];
    if (!bytes) { violations.push(`missing retained object ${path}`); continue; }
    if (hashBytes(bytes) !== sha) violations.push(`object bytes changed ${path}`);
    if (previous[path] && !Buffer.from(previous[path]).equals(Buffer.from(bytes))) violations.push(`object differs from published ${path}`);
  }
  for (const r of releases.filter((x) => retained.seqs.includes(x.seq))) {
    const path = `${CDN_ROOT}/releases/${r.seq}-${r.sha256}.json`;
    const bytes = candidate[path];
    if (!bytes) violations.push(`missing retained release ${path}`);
    else if (hashBytes(bytes) !== r.sha256) violations.push(`release bytes changed ${path}`);
  }
  const prevPtr = readPointer(previous, 'previous', violations);
  const nextPtr = readPointer(candidate, 'candidate', violations);
  if (!candidate[POINTER_PATH]) violations.push('candidate has no current.json pointer');
  if (nextPtr && prevPtr && nextPtr.seq < prevPtr.seq) violations.push(`pointer seq regressed ${prevPtr.seq} -> ${nextPtr.seq}`);
  const sameSeq = nextPtr && prevPtr && nextPtr.seq === prevPtr.seq;
  if (sameSeq && !previous[POINTER_PATH].equals(candidate[POINTER_PATH])) {
    violations.push(`same seq ${nextPtr.seq} with different pointer bytes`);
  }
  if (preserveV1 && !sameSeq) violations.push(mode === 'code-only'
    ? 'code-only deploy must preserve the previous pointer sequence' : 'release must preserve the previous pointer sequence');
  if (mode === 'bootstrap' && nextPtr?.seq !== 1) violations.push('bootstrap requires sequence 1');
  if (mode === 'content' && prevPtr && nextPtr && nextPtr.seq <= prevPtr.seq) {
    violations.push('content release requires a newer sequence');
  }
  verifyAlias(V1_ALIAS_PATH, previous, candidate, sameSeq, violations);
  return violations;
}

function verifyAlias(path, previous, candidate, preserve, violations) {
  const bytes = candidate[path];
  if (!Buffer.isBuffer(bytes) || !bytes.length) violations.push(`alias /${path} missing`);
  else if (preserve && (!Buffer.isBuffer(previous[path]) || !previous[path].equals(bytes))) {
    violations.push(`alias /${path} differs from published bytes`);
  }
}

function readPointer(tree, label, violations) {
  const bytes = tree[POINTER_PATH];
  if (!bytes) return null;
  try {
    const ptr = Buffer.isBuffer(bytes) && JSON.parse(bytes.toString('utf8'));
    if (ptr?.schemaVersion === 1 && Number.isSafeInteger(ptr.releaseSeq) && ptr.releaseSeq > 0
      && typeof ptr.manifest?.sha256 === 'string' && /^[a-f0-9]{64}$/u.test(ptr.manifest.sha256)
      && Number.isSafeInteger(ptr.manifest.bytes) && ptr.manifest.bytes > 0) {
      const release = tree[`${CDN_ROOT}/releases/${ptr.releaseSeq}-${ptr.manifest.sha256}.json`];
      if (Buffer.isBuffer(release) && release.length === ptr.manifest.bytes && hashBytes(release) === ptr.manifest.sha256) {
        return { seq: ptr.releaseSeq };
      }
    }
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
  }
  violations.push(`${label} current.json or its manifest is invalid`);
  return null;
}
