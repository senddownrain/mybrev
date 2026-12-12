import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';
import { digest, exactKeys, PublisherError, requireCondition, sha256 } from './canonical.mjs';
import { BARRIER_PATH } from './release-barrier.mjs';
import {
  compareDocumentIds, isCorpusTarget, isFirestoreReadTime, planCorpusReadOnly, sameFirestoreReadTime, writtenByReadTime,
} from './corpus-read-plan.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true });
async function jsonStream(response, accountBytes) {
  const reader = response.body?.getReader();
  requireCondition(reader, 'Firestore returned no response body');
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.byteLength;
      accountBytes(value.byteLength, total);
      chunks.push(Buffer.from(value));
    }
    return Buffer.concat(chunks, total);
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

const cloudOrigin = 'https://firestore.googleapis.com';
const emulator = /^http:\/\/127\.0\.0\.1:([1-9]\d{0,4})$/u;

export function firestoreReadTransport({ target, origin, bearer, maxResponseBytes = Infinity, request = globalThis.fetch }) {
  const local = emulator.exec(origin ?? '');
  // The host can never be redirected or supplied by the approved plan.
  requireCondition(isCorpusTarget(target) && ((origin === cloudOrigin && typeof bearer === 'string' && /^[A-Za-z0-9._~+/-]+=*$/u.test(bearer))
    || (local && Number(local[1]) <= 65535 && /^demo-c12b-[a-z0-9]{1,24}$/u.test(target.projectId) && bearer === undefined)),
  'Unexpected Firestore transport or target');
  const resource = `projects/${target.projectId}/databases/${target.databaseId}/documents`;
  const url = `${origin}/v1/${resource}`;
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + (local ? 'owner' : bearer) };
  const name = (path) => resource + '/' + path;
  let responseBytes = 0;
  async function send(method, body, { timeoutMs, maxBytes }) {
    requireCondition(responseBytes < maxResponseBytes, 'Discovery response byte budget exhausted', 'budget');
    try {
      const response = await request(url + ':' + method, { method: 'POST', headers, body: JSON.stringify(body),
        signal: globalThis.AbortSignal.timeout(timeoutMs), redirect: 'error' });
      if ([400, 401, 403, 404].includes(response?.status)) {
        await response.body?.cancel().catch(() => {});
        throw new PublisherError('read-refused', 'Firestore refused the read request');
      }
      requireCondition(response?.status === 200 && !response.redirected, 'Firestore read result is unknown');
      return await jsonStream(response, (bytes, total) => {
        responseBytes += bytes;
        requireCondition(total <= maxBytes && responseBytes <= maxResponseBytes, 'Firestore response exceeded the remaining byte budget', 'budget');
      });
    } catch (error) {
      if (error.code === 'read-refused' || error.code === 'budget') throw error;
      throw new PublisherError('unknown-read-result', 'Firestore read result is unknown. The attempt will not be retried.');
    }
  }
  return Object.freeze({
    target,
    readControls(paths, readTime, budget) {
      return send('batchGet', { documents: paths.map(name), ...(readTime && { readTime }) }, budget);
    },
    readPage(query, cursor, readTime, limit, budget) {
      const select = query.select === null ? {} : { select: { fields: ['__name__', ...query.select].map((fieldPath) => ({ fieldPath })) } };
      return send('runQuery', { readTime, structuredQuery: {
        from: [{ collectionId: query.collection }], orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }], limit,
        ...select,
        ...(cursor && { startAt: { values: [{ referenceValue: name(query.collection + '/' + cursor) }], before: false } }),
      } }, budget);
    },
  });
}

export const rawPaths = (plan, step) => step.kind === 'anchor' ? [BARRIER_PATH] : plan.controls.filter((path) => path !== BARRIER_PATH);

export function inspectRawStep(plan, step, bytes, expectedTime) {
  let messages;
  try {
    requireCondition(Buffer.isBuffer(bytes), 'Expected original Firestore response bytes');
    messages = JSON.parse(utf8.decode(bytes));
  } catch {
    throw new PublisherError('unknown-read-result', 'Invalid Firestore response framing');
  }
  requireCondition(Array.isArray(messages) && messages.length > 0
    && messages.every((entry) => entry && typeof entry === 'object' && !Array.isArray(entry) && !entry.error),
  'Unproven Firestore read response', 'unknown-read-result');
  const readTime = expectedTime ?? messages[0].readTime;
  requireCondition(isFirestoreReadTime(readTime) && messages.every((entry) => sameFirestoreReadTime(entry.readTime, readTime)),
    'Firestore did not prove the same readTime', 'snapshot-unproven');

  const { projectId, databaseId } = plan.target;
  const prefix = 'projects/' + projectId + '/databases/' + databaseId + '/documents/';
  const pathOf = (name) => {
    requireCondition(typeof name === 'string' && name.startsWith(prefix), 'Firestore response returned another database', 'snapshot-target');
    return name.slice(prefix.length);
  };
  const doc = (entry) => {
    requireCondition(entry && Object.keys(entry).every((key) => ['name', 'fields', 'createTime', 'updateTime'].includes(key))
      && writtenByReadTime(entry, readTime), 'Unproven document metadata', 'snapshot-unproven');
    const fields = entry.fields ?? {};
    requireCondition(Object.getPrototypeOf(fields) === Object.prototype, 'Invalid wire document fields', 'unknown-read-result');
    return { path: pathOf(entry.name), updateTime: entry.updateTime, fields, exists: true };
  };
  if (step.kind !== 'page') {
    const paths = rawPaths(plan, step);
    const rows = messages.map((message) => {
      requireCondition(exactKeys(message, ['readTime', 'found']) || exactKeys(message, ['readTime', 'missing']),
        'Unknown point read result', 'unknown-read-result');
      return Object.hasOwn(message, 'found') ? doc(message.found) : { path: pathOf(message.missing), exists: false };
    });
    requireCondition(rows.length === paths.length && exactKeys(Object.fromEntries(rows.map(({ path }) => [path, true])), paths),
      'Point reads omitted, duplicated or returned unexpected documents', 'unknown-read-result');
    return { readTime, rows };
  }

  const query = plan.queries.find(({ collection }) => collection === step.collection);
  const rows = messages.flatMap((message, index) => {
    requireCondition((message.skippedResults === undefined || message.skippedResults === 0)
      && (message.done === undefined || (typeof message.done === 'boolean' && (!message.done || index === messages.length - 1)))
      && Object.keys(message).every((key) => ['readTime', 'document', 'done', 'skippedResults'].includes(key)),
      'Unexpected query result', 'unknown-read-result');
    return Object.hasOwn(message, 'document') ? [doc(message.document)] : [];
  });
  requireCondition(rows.length <= step.limit, 'Query exceeded the requested page size', 'snapshot-pagination');
  let cursor = step.cursor;
  for (const row of rows) {
    const id = row.path.slice(query.collection.length + 1);
    requireCondition(row.path.startsWith(query.collection + '/') && id.length > 0 && id.isWellFormed()
      && !id.includes('/') && Buffer.byteLength(id) <= 1500 && (cursor === null || compareDocumentIds(cursor, id) < 0),
    'Query returned unordered or unexpected document names', 'snapshot-pagination');
    requireCondition(query.select === null || Object.keys(row.fields).every((key) => query.select.includes(key)),
      'Guard response exceeded the approved field mask', 'guard-field-mask');
    cursor = id;
  }
  return { readTime, rows, cursor };
}

export const archiveHeadroom = (plan) => Math.min(64 * 1024, Math.floor(plan.limits.maxPrivateBytes / 16));

export async function collectCorpusReadOnly(plan, approvedSha, transport, { save, now = () => performance.now(), started = now() } = {}) {
  const { planSha256 } = planCorpusReadOnly(plan);
  requireCondition(digest(plan) === approvedSha && approvedSha === planSha256 && digest(transport.target) === digest(plan.target)
    && typeof save === 'function', 'Read-only plan, transport or archive does not agree with approval');
  const { limits } = plan;
  const steps = [];
  let readTime = null;
  let charged = 0;
  let reserved = 0;
  let documents = 0;
  let pages = 0;
  let storedPrivateBytes = 0;
  let phase = 'controls';
  const elapsed = () => Math.ceil(now() - started);
  const budget = (units) => {
    const timeoutMs = limits.maxMilliseconds - elapsed();
    const maxBytes = limits.maxPrivateBytes - archiveHeadroom(plan) - storedPrivateBytes;
    requireCondition(units > 0 && charged + units <= limits.maxReadUnits && timeoutMs > 0 && maxBytes > 0,
      'Discovery budget exhausted before the next request', 'budget');
    reserved = units;
    return { timeoutMs: Math.min(timeoutMs, 60000), maxBytes };
  };
  function accept(step, bytes, byteLimit, units) {
    charged += units;
    reserved = 0;
    const receipt = { ...step, bytes: bytes.length, sha256: sha256(bytes) };
    requireCondition(bytes.length <= byteLimit && elapsed() <= limits.maxMilliseconds, 'Raw capture budget exceeded', 'budget');
    save(steps.length, bytes);
    steps.push(receipt);
    storedPrivateBytes += bytes.length;
  }
  async function controls(kind) {
    const step = { kind };
    const paths = rawPaths(plan, step);
    requireCondition(documents + paths.length <= limits.maxDocuments, 'Insufficient document budget for required point reads', 'budget');
    const request = budget(paths.length);
    const bytes = await transport.readControls(paths, readTime, request);
    const inspected = inspectRawStep(plan, step, bytes, readTime);
    readTime = inspected.readTime;
    documents += inspected.rows.filter(({ exists }) => exists).length;
    accept(step, bytes, request.maxBytes, paths.length);
  }
  try {
    await controls('anchor');
    await controls('controls');
    phase = 'pages';
    for (const query of plan.queries) {
      let cursor = null;
      for (;;) {
        requireCondition(pages < limits.maxPages && documents < limits.maxDocuments,
          'Page or document budget exhausted before proving completion', 'budget');
        const limit = Math.min(query.pageSize, limits.maxDocuments - documents, limits.maxReadUnits - charged);
        const step = { kind: 'page', collection: query.collection, cursor, limit };
        const request = budget(limit);
        const bytes = await transport.readPage(query, cursor, readTime, limit, request);
        const inspected = inspectRawStep(plan, step, bytes, readTime);
        documents += inspected.rows.length;
        accept(step, bytes, request.maxBytes, Math.max(1, inspected.rows.length));
        pages++;
        if (inspected.rows.length < limit) break;
        cursor = inspected.cursor;
      }
    }
    const elapsedMs = elapsed();
    requireCondition(elapsedMs <= limits.maxMilliseconds, 'Raw capture deadline exceeded', 'budget');
    return { readTime, reads: charged, documents, pages, storedPrivateBytes, elapsedMs, steps };
  } catch (error) {
    const failure = new PublisherError(error instanceof PublisherError ? error.code : 'archive-or-transport-error',
      'Discovery stopped without a complete raw capture');
    failure.evidence = { phase, charged, worstCaseUnconfirmed: reserved, documents, pages, storedPrivateBytes, elapsedMs: elapsed(), files: steps.length };
    throw failure;
  }
}
