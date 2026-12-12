// B6 — Hosting immutable bytes / pointer / alias / pins check, separate from the
// Firestore backup. Pure functions: callers pass the previous published tree and
// the candidate deploy tree as { relPath: Buffer }. Nothing is ever deleted
// here; garbage collection is a dry-run list only.

import { createHash } from 'node:crypto';

export const CDN_ROOT = 'content-release/v1';
export const ALIAS_PATH = 'public-prayers-v1.json';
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

/**
 * Verify a candidate deploy (code-only or content) preserves every retained
 * immutable object and release byte-for-byte, keeps a monotonic pointer and
 * the legacy alias. Returns a list of violations (empty = pass).
 */
export function verifyDeployPreserves({ previous, candidate, retained, releases }) {
  const violations = [];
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
  const prevPtr = readPointer(previous);
  const nextPtr = readPointer(candidate);
  if (!nextPtr) violations.push('candidate has no current.json pointer');
  else if (prevPtr && nextPtr.seq < prevPtr.seq) violations.push(`pointer seq regressed ${prevPtr.seq} -> ${nextPtr.seq}`);
  else if (prevPtr && nextPtr.seq === prevPtr.seq && nextPtr.sha256 !== prevPtr.sha256) violations.push(`same seq ${nextPtr.seq} with different sha`);
  if (!candidate[ALIAS_PATH]) violations.push(`legacy alias /${ALIAS_PATH} missing`);
  return violations;
}

function readPointer(tree) {
  const bytes = tree[`${CDN_ROOT}/current.json`];
  if (!bytes) return null;
  const ptr = JSON.parse(Buffer.from(bytes).toString('utf8'));
  // A1 contract pointer: { releaseSeq, manifest: { sha256, bytes }, schemaVersion }.
  return { seq: Number(ptr.releaseSeq), sha256: ptr.manifest?.sha256 };
}
