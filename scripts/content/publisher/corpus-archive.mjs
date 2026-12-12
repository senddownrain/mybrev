import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { canonical, digest, exactKeys, isSha, parseCanonical, PublisherError, requireCondition, same, sha256 } from './canonical.mjs';
import { archiveHeadroom, collectCorpusReadOnly, inspectRawStep } from './corpus-discovery.mjs';
import { checkPrivateDirectory, writePrivate, writePrivateJson } from './corpus-private.mjs';

const complete = 'RAW_COMPLETE.json';
const incomplete = 'INCOMPLETE.json';
const pageName = (index) => String(index).padStart(4, '0') + '.raw.json';
const rawComplete = 'raw-capture-complete';

export async function captureRawArchive(path, plan, planSha256, approvedSha, transport, { started } = {}) {
  requireCondition(isSha(approvedSha), 'A sealed approval is required');
  const directory = resolve(path);
  checkPrivateDirectory(dirname(directory));
  mkdirSync(directory, { mode: 0o700 });
  checkPrivateDirectory(directory);
  try {
    const raw = await collectCorpusReadOnly(plan, planSha256, transport, { started,
      save: (index, bytes) => writePrivate(join(directory, pageName(index)), bytes) });
    const manifest = { schemaVersion: 1, status: rawComplete, approvedSha, planSha256, plan, raw };
    const manifestBytes = Buffer.from(canonical(manifest));
    requireCondition(manifestBytes.length <= archiveHeadroom(plan), 'Raw manifest exceeds archive headroom', 'budget');
    writePrivate(join(directory, complete), manifestBytes);
    return { status: rawComplete, approvedSha, planSha256, rawSha256: sha256(manifestBytes), readTime: raw.readTime,
      reads: raw.reads, documents: raw.documents, pages: raw.pages, storedPrivateBytes: raw.storedPrivateBytes, elapsedMs: raw.elapsedMs };
  } catch (error) {
    const failure = { status: 'incomplete', approvedSha, code: error instanceof PublisherError ? error.code : 'archive-error',
      ...(error.evidence && { evidence: error.evidence }) };
    writePrivateJson(join(directory, incomplete), failure);
    return failure;
  }
}

function readRegular(directory, file, maxBytes) {
  const path = join(directory, file);
  const stat = lstatSync(path);
  requireCondition(stat.isFile() && stat.size <= maxBytes, 'Invalid raw archive file', 'raw-file');
  const bytes = readFileSync(path);
  requireCondition(bytes.length === stat.size, 'Raw archive file changed during read', 'raw-file');
  return bytes;
}

// Replay the same transport checks with local files only. The visitor sees
// decoded response framing but Firestore field values remain wire-typed here.
export async function replayRawArchive(path, expectedSha, visit) {
  const directory = checkPrivateDirectory(path);
  requireCondition(!existsSync(join(directory, incomplete)) && existsSync(join(directory, complete)),
    'Incomplete raw capture is quarantined', 'raw-incomplete');
  const bytes = readRegular(directory, complete, 64 * 1024);
  requireCondition(isSha(expectedSha) && sha256(bytes) === expectedSha, 'Raw manifest hash differs', 'raw-manifest-sha');
  const manifest = parseCanonical(bytes);
  requireCondition(exactKeys(manifest, ['schemaVersion', 'status', 'approvedSha', 'planSha256', 'plan', 'raw'])
    && manifest.schemaVersion === 1 && manifest.status === rawComplete && isSha(manifest.approvedSha),
  'Invalid raw manifest', 'raw-manifest');
  const { plan, raw } = manifest;
  requireCondition(exactKeys(raw, ['readTime', 'reads', 'documents', 'pages', 'storedPrivateBytes', 'elapsedMs', 'steps'])
    && Array.isArray(raw.steps) && raw.steps.length <= plan.limits.maxPages + 2 && raw.steps.length === raw.pages + 2
    && Number.isSafeInteger(raw.elapsedMs) && raw.elapsedMs >= 0 && raw.elapsedMs <= plan.limits.maxMilliseconds
    && bytes.length <= archiveHeadroom(plan), 'Invalid raw inventory', 'raw-inventory');
  const names = [complete, ...raw.steps.map((_, index) => pageName(index))].sort();
  requireCondition(same(readdirSync(directory).sort(), names) && digest(plan) === manifest.planSha256,
    'Raw archive inventory differs from the manifest', 'raw-inventory');
  let index = 0;
  const next = (step, request) => {
    const entry = raw.steps[index];
    requireCondition(entry, 'Raw archive ended before all terminal pages', 'raw-inventory');
    const { bytes, sha256: expected, ...identity } = entry;
    requireCondition(same(identity, step) && Number.isSafeInteger(bytes) && bytes > 0 && bytes <= request.maxBytes && isSha(expected),
      'Raw step differs from the requested page', 'raw-pagination');
    const original = readRegular(directory, pageName(index++), bytes);
    requireCondition(original.length === bytes && sha256(original) === expected, 'Raw page hash differs', 'raw-page-sha');
    return original;
  };
  const checked = await collectCorpusReadOnly(plan, manifest.planSha256, {
    target: plan.target,
    readControls: (paths, tick, request) => next({ kind: tick ? 'controls' : 'anchor' }, request),
    readPage: ({ collection }, cursor, tick, limit, request) => next({ kind: 'page', collection, cursor, limit }, request),
  }, { now: () => 0, save: () => {} });
  requireCondition(index === raw.steps.length && same({ ...checked, elapsedMs: raw.elapsedMs }, raw),
    'Raw archive totals differ', 'raw-inventory');
  // Only process application data after the entire archive has passed replay.
  for (const [index, step] of raw.steps.entries()) {
    const original = readRegular(directory, pageName(index), step.bytes);
    requireCondition(sha256(original) === step.sha256, 'Raw page hash differs', 'raw-page-sha');
    visit(step, inspectRawStep(plan, step, original, raw.readTime));
  }
  return manifest;
}
