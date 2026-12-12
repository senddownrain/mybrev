import { performance } from 'node:perf_hooks';
import { TextDecoder } from 'node:util';
import { isId } from '../release-builder/format.mjs';
import { canonical, digest, exactKeys, PublisherError, requireCondition } from './canonical.mjs';
import { BARRIER_PATH } from './release-barrier.mjs';
import {
  compareDocumentIds, isCorpusTarget, isFirestoreReadTime, planCorpusReadOnly, sameFirestoreReadTime, verifyCorpusControls, verifyPrivateCorpusPayload,
} from './corpus-read-plan.mjs';

const utf8 = new TextDecoder('utf-8', { fatal: true });
const opaque = (kind, value) => ({ __firestoreType: kind, value });

function decodeValue(entry, depth) {
  requireCondition(depth <= 20 && entry && Object.keys(entry).length === 1, 'Invalid Firestore value');
  const [[type, value]] = Object.entries(entry);
  if (type === 'nullValue' && (value === null || value === 'NULL_VALUE')) return null;
  if (type === 'booleanValue' && typeof value === 'boolean') return value;
  if (type === 'stringValue' && typeof value === 'string' && value.isWellFormed()) return value;
  if (type === 'integerValue' && typeof value === 'string' && /^-?(?:0|[1-9]\d{0,18})$/u.test(value)) {
    const number = BigInt(value);
    requireCondition(number >= -(2n ** 63n) && number < 2n ** 63n, 'Invalid Firestore integer');
    return Number.isSafeInteger(Number(number)) ? Number(number) : opaque('integer', value);
  }
  if (type === 'doubleValue') {
    if (typeof value === 'number' && Number.isFinite(value)) {
      return Object.is(value, -0) ? opaque('double', '-0')
        : Number.isInteger(value) && !Number.isSafeInteger(value) ? opaque('double', String(value)) : value;
    }
    if (['NaN', 'Infinity', '-Infinity', '-0'].includes(value)) return opaque('double', value);
  }
  if (type === 'timestampValue' && typeof value === 'string') {
    const parts = /^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d)(?:\.(\d{1,9}))?Z$/u.exec(value);
    if (parts) {
      const seconds = Date.parse(parts[1] + 'Z') / 1000;
      if (Number.isSafeInteger(seconds) && new Date(seconds * 1000).toISOString().slice(0, 19) === parts[1]) {
        return { __firestoreType: 'timestamp', seconds, nanoseconds: Number((parts[2] ?? '').padEnd(9, '0')) };
      }
    }
  }
  if (type === 'arrayValue' && value && (exactKeys(value, []) || exactKeys(value, ['values']))
    && Array.isArray(value.values ?? [])) return (value.values ?? []).map((item) => decodeValue(item, depth + 1));
  if (type === 'mapValue' && value && (exactKeys(value, []) || exactKeys(value, ['fields']))) return decodeFields(value.fields, depth + 1);
  if (['bytesValue', 'referenceValue'].includes(type) && typeof value === 'string' && value.isWellFormed()) {
    return opaque(type === 'bytesValue' ? 'bytes' : 'reference', value);
  }
  if (type === 'geoPointValue' && exactKeys(value, ['latitude', 'longitude']) && Number.isFinite(value.latitude)
    && Number.isFinite(value.longitude) && Math.abs(value.latitude) <= 90 && Math.abs(value.longitude) <= 180) {
    return opaque('geopoint', value);
  }
  throw new PublisherError('unsupported-firestore-value', 'Unsupported Firestore data shape');
}

function decodeFields(fields = {}, depth = 0) {
  requireCondition(fields && Object.getPrototypeOf(fields) === Object.prototype && !Object.hasOwn(fields, '__firestoreType'),
    'Ambiguous Firestore fields');
  return Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, decodeValue(value, depth)]));
}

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
    const decoded = JSON.parse(utf8.decode(Buffer.concat(chunks, total)));
    requireCondition(Array.isArray(decoded) && decoded.length > 0, 'Firestore response does not prove a read result');
    return decoded;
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
  const pathOf = (value) => {
    requireCondition(typeof value === 'string' && value.startsWith(resource + '/'), 'Firestore response returned another database');
    return value.slice(resource.length + 1);
  };
  const snapshot = (entry) => {
    requireCondition(isFirestoreReadTime(entry?.updateTime), 'Firestore response is missing document updateTime');
    return { path: pathOf(entry.name), updateTime: entry.updateTime, data: decodeFields(entry.fields) };
  };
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
  const tickOf = (messages, required) => {
    const readTime = required ?? messages.find((message) => message?.readTime)?.readTime;
    requireCondition(isFirestoreReadTime(readTime) && messages.every((message) => sameFirestoreReadTime(message?.readTime, readTime)),
      'Firestore did not prove the same readTime', 'snapshot-unproven');
    return readTime;
  };
  return Object.freeze({
    target,
    async readControls(paths, readTime, budget) {
      const result = await send('batchGet', { documents: paths.map(name), ...(readTime && { readTime }) }, budget);
      const tick = tickOf(result, readTime);
      const controls = result.map(({ found, missing }) => {
        requireCondition(Boolean(found) !== Boolean(missing), 'Unknown point read result', 'unknown-read-result');
        return found ? { ...snapshot(found), exists: true } : { path: pathOf(missing), exists: false };
      });
      requireCondition(controls.length === paths.length && exactKeys(Object.fromEntries(controls.map((row) => [row.path, true])), paths),
        'Point reads omitted, duplicated or returned unexpected documents', 'unknown-read-result');
      return { readTime: tick, controls };
    },
    async readPage(query, cursor, readTime, limit, budget) {
      const select = query.select === null ? {} : { select: { fields: ['__name__', ...query.select].map((fieldPath) => ({ fieldPath })) } };
      const result = await send('runQuery', { readTime, structuredQuery: {
        from: [{ collectionId: query.collection }], orderBy: [{ field: { fieldPath: '__name__' }, direction: 'ASCENDING' }], limit,
        ...select,
        ...(cursor && { startAt: { values: [{ referenceValue: name(query.collection + '/' + cursor) }], before: false } }),
      } }, budget);
      const tick = tickOf(result, readTime);
      const rows = result.flatMap((message) => {
        requireCondition(!message.skippedResults && !message.transaction && !message.error, 'Unexpected query result', 'unknown-read-result');
        return message.document ? [snapshot(message.document)] : [];
      });
      return { readTime: tick, rows };
    },
  });
}

export async function collectCorpusReadOnly(plan, approvedSha, transport, { now = () => performance.now(), started = now() } = {}) {
  const { planSha256 } = planCorpusReadOnly(plan);
  requireCondition(digest(plan) === approvedSha && approvedSha === planSha256 && digest(transport.target) === digest(plan.target),
    'Read-only plan or transport target does not agree with approval');
  const limits = plan.limits;
  const capture = { target: plan.target, readTime: null, controlReads: {}, pages: [], elapsedMs: 0, storedPrivateBytes: 0 };
  const payload = { controls: {}, records: {} };
  let charged = 0;
  let reserved = 0;
  let documents = 0;
  let storedBytes = Buffer.byteLength(canonical(payload));
  let phase = 'controls';
  const elapsed = () => Math.ceil(now() - started);
  const budget = (units) => {
    const timeoutMs = limits.maxMilliseconds - elapsed();
    const maxBytes = limits.maxPrivateBytes - storedBytes;
    requireCondition(units > 0 && charged + units <= limits.maxReadUnits && timeoutMs > 0 && maxBytes > 0,
      'Discovery budget exhausted before the next request', 'budget');
    reserved = units;
    return { timeoutMs: Math.min(timeoutMs, 60000), maxBytes };
  };
  const spend = (units) => {
    charged += units;
    reserved = 0;
  };
  function remember(map, path, data) {
    storedBytes += Buffer.byteLength(canonical({ [path]: data })) - 1;
    requireCondition(storedBytes <= limits.maxPrivateBytes, 'Private discovery payload exceeds its byte budget', 'budget');
    map[path] = data;
  }
  async function controls(paths, tick) {
    requireCondition(documents + paths.length <= limits.maxDocuments, 'Insufficient document budget for required point reads', 'budget');
    const result = await transport.readControls(paths, tick, budget(paths.length));
    requireCondition(isFirestoreReadTime(result.readTime) && (!tick || sameFirestoreReadTime(result.readTime, tick))
      && result.controls.length === paths.length && exactKeys(Object.fromEntries(result.controls.map((row) => [row.path, true])), paths),
    'Unproven control read result', 'snapshot-unproven');
    spend(paths.length);
    for (const { path, exists, data, updateTime } of result.controls) {
      if (exists) {
        remember(payload.controls, path, data);
        documents++;
      }
      capture.controlReads[path] = { readTime: result.readTime, exists, ...(exists && { updateTime, sha256: digest(data) }),
        ...(exists && (path === BARRIER_PATH || path === 'contentManifest/current') && { data }) };
    }
    return result.readTime;
  }
  try {
    capture.readTime = await controls([BARRIER_PATH], null);
    await controls(plan.controls.filter((path) => path !== BARRIER_PATH), capture.readTime);
    verifyCorpusControls(plan, capture.readTime, capture.controlReads);
    phase = 'pages';
    for (const query of plan.queries) {
      let cursor = null;
      for (;;) {
        requireCondition(capture.pages.length < limits.maxPages && documents < limits.maxDocuments,
          'Page or document budget exhausted before proving completion', 'budget');
        const limit = Math.min(query.pageSize, limits.maxDocuments - documents, limits.maxReadUnits - charged);
        const result = await transport.readPage(query, cursor, capture.readTime, limit, budget(limit));
        requireCondition(sameFirestoreReadTime(result.readTime, capture.readTime) && result.rows.length <= limit,
          'Unproven query result', 'snapshot-unproven');
        spend(Math.max(1, result.rows.length));
        documents += result.rows.length;
        const page = { collection: query.collection, cursor, readTime: result.readTime, limit, rows: [] };
        for (const { path, data, updateTime } of result.rows) {
          const id = path.slice(query.collection.length + 1);
          requireCondition(path.startsWith(query.collection + '/') && isId(id)
            && (cursor === null || compareDocumentIds(cursor, id) < 0)
            && (query.select === null || Object.keys(data).every((field) => query.select.includes(field))),
          'Query returned unordered or unexpected document data', 'snapshot-unproven');
          remember(payload.records, path, data);
          page.rows.push({ id, updateTime, sha256: digest(data) });
          cursor = id;
        }
        capture.pages.push(page);
        if (result.rows.length < limit) break;
      }
    }
    phase = 'verification';
    capture.elapsedMs = elapsed();
    capture.storedPrivateBytes = Buffer.byteLength(canonical(payload));
    const report = verifyPrivateCorpusPayload(plan, approvedSha, capture, payload);
    const result = { capture, payload, report };
    requireCondition(Buffer.byteLength(canonical(result)) <= limits.maxPrivateBytes, 'Complete private artifact exceeds byte budget', 'budget');
    return result;
  } catch (error) {
    const failure = new PublisherError(error instanceof PublisherError ? error.code : 'unknown-read-result',
      'Discovery stopped without a complete capture');
    failure.evidence = { phase, charged, worstCaseUnconfirmed: reserved, documents, pages: capture.pages.length, elapsedMs: elapsed() };
    throw failure;
  }
}
