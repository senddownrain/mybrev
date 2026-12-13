#!/usr/bin/env node
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { PRAYER_TEXT_FORMAT, renderPrayerMarkdown } from '../../../src/utils/prayerMarkdown.js';
import { formatPlainReadingHtml, isReadingHtml } from '../../../src/utils/readingPlainHtml.mjs';
import { buildPublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';
import { collectionDigest } from '../release-builder/builder.mjs';
import { budget, COLLECTIONS, isId, LIMITS, positive } from '../release-builder/format.mjs';
import { makeLookup } from '../release-builder/lookup.mjs';
import { validateCapturedProjection } from '../release-builder/projection.mjs';
import { canonical, digest, exactKeys, PublisherError, requireCondition, sha256 } from './canonical.mjs';
import { replayRawArchive } from './corpus-archive.mjs';
import { compareCorpusProfiles } from './corpus-comparison.mjs';
import { normalizeCapturedOffice } from './corpus-office-html.mjs';
import { checkPrivateDirectory, writePrivate, writePrivateJson } from './corpus-private.mjs';
import { verifyCorpusControls } from './corpus-read-plan.mjs';
import { BARRIER_PATH } from './release-barrier.mjs';
import { documentPolicy } from './v1-profile.mjs';

const opaque = (kind, value) => ({ __firestoreType: kind, value });
const LOCAL_PROJECTION_MILLISECONDS = 120_000;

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

export function decodeFields(fields = {}, depth = 0) {
  requireCondition(fields && Object.getPrototypeOf(fields) === Object.prototype && !Object.hasOwn(fields, '__firestoreType'),
    'Ambiguous Firestore fields');
  return Object.fromEntries(Object.entries(fields).map(([field, value]) => [field, decodeValue(value, depth)]));
}

function stage(code, action) {
  try {
    return action();
  } catch (error) {
    if (error instanceof PublisherError && error.code !== 'validation') throw error;
    throw new PublisherError(code, 'Local corpus validation failed');
  }
}

// These fields are absent from the existing public catalog allowlists. Keep
// access flags, membership, tags, attribution and prayer timestamps intact.
const importMetadata = {
  prayers: ['importKey', 'sourceDraftId', 'sourceKind', 'sourceSha256', 'sourceUrl', 'translationGroupId'],
  prayerCategories: ['addToNewPrayers', 'createdAt', 'updatedAt'],
};

// C2.2 verified the same parish and address at its new HTTPS home page.
// Only rewrite a real Markdown link to the old home page, preserving its label.
function parishHomePage(value, options) {
  const legacy = /\]\((http:\/\/brest\.catholic\.by\/?)\)/gu;
  if (typeof value !== 'string') return value;
  const links = [...value.matchAll(legacy)];
  if (links.length !== 1) return value;
  const https = 'https://brestcatholic.by/';
  const href = `href="${links[0][1]}"`;
  const original = renderPrayerMarkdown(value, PRAYER_TEXT_FORMAT, options);
  if (original.split(href).length !== 2) return value;
  const updated = value.replace(legacy, `](${https})`);
  return renderPrayerMarkdown(updated, PRAYER_TEXT_FORMAT, options) === original.replace(href, `href="${https}"`)
    ? updated : value;
}

export function capturedSourceRow(collection, id, fields) {
  return normalizeCapturedSource(collection, id, stage('firestore-type', () => decodeFields(fields)));
}

export function normalizeCapturedSource(collection, id, data) {
  requireCondition(isId(id) && (!Object.hasOwn(data, 'id') || data.id === id),
    'The source ID does not meet the application contract', 'source-id');
  stage('firestore-type', () => canonical(data));
  const row = { ...data, id };
  if (collection === 'days' && Object.hasOwn(row, '_id')) {
    requireCondition(row._id === id, 'Conflicting legacy day ID', 'legacy-day-id');
    delete row._id;
  }
  if (collection === 'days' && row._feast === '') delete row._feast;
  for (const field of importMetadata[collection] ?? []) delete row[field];
  if (collection === 'prayers' && row.textFormat === PRAYER_TEXT_FORMAT) {
    const options = { verse: Array.isArray(row.tags) && row.tags.includes('Спевы') };
    if (Object.hasOwn(row, 'text')) row.text = parishHomePage(row.text, options);
    if (row.textVersions && Object.getPrototypeOf(row.textVersions) === Object.prototype) {
      row.textVersions = Object.fromEntries(Object.entries(row.textVersions).map(([language, text]) =>
        [language, parishHomePage(text, options)]));
    }
  }
  if (collection === 'liturgicalCalendarMeta') {
    delete row.counts;
    delete row.sourceSha256;
  }
  if (collection === 'readings') {
    const gospel = row.gospel;
    if (typeof gospel?.text === 'string' && !isReadingHtml(gospel.text) && Array.isArray(gospel.italicLines)) {
      const { text, italicLines } = gospel;
      const lines = text.split('\n');
      if (italicLines.length && new Set(italicLines).size === italicLines.length
        && italicLines.every((line) => typeof line === 'string' && line.length
          && lines.indexOf(line) !== -1 && lines.indexOf(line) === lines.lastIndexOf(line))) {
        row.gospel = { ...gospel, text: formatPlainReadingHtml(text, italicLines) };
        delete row.gospel.italicLines;
      }
    }
    for (const field of ['psalm', 'alleluia']) {
      // Both readers treat null as no prose and keep the verses or verse.
      if (row[field]?.text !== null) continue;
      const section = { ...row[field] };
      delete section.text;
      row[field] = section;
    }
  }
  if (collection === 'readings' && typeof row._calendarDate === 'string') {
    const legacy = /^(\d\d)\.(\d\d)\.(\d{4})$/u.exec(row._calendarDate);
    if (legacy) {
      const iso = [legacy[3], legacy[2], legacy[1]].join('-');
      requireCondition(Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().slice(0, 10) === iso,
        'Invalid legacy reading calendar date', 'legacy-reading-date');
      row._calendarDate = iso;
    }
  }
  return normalizeCapturedOffice(collection, row);
}

export async function validateArchivedCorpus(directory, rawSha256, { outputDirectory } = {}) {
  const output = outputDirectory === undefined ? undefined : checkPrivateDirectory(outputDirectory);
  if (output) {
    const subpath = relative(resolve(directory), output);
    requireCondition(isAbsolute(subpath) || subpath === '..' || subpath.startsWith(`..${sep}`),
      'Output must be outside the immutable archive', 'private-output');
  }
  const controlReads = {};
  const records = Object.fromEntries(COLLECTIONS.map((collection) => [collection, new Map()]));
  const exclusions = {};
  const legacyRows = output && { prayers: [], prayerCategories: [] };
  const manifest = await replayRawArchive(directory, rawSha256, (step, { readTime, rows }) => {
    if (step.kind !== 'page') {
      for (const { path, exists, updateTime, fields } of rows) {
        const data = exists ? stage('firestore-type', () => decodeFields(fields)) : null;
        controlReads[path] = { readTime, exists, ...(exists && { data, updateTime, sha256: stage('firestore-type', () => digest(data)) }) };
      }
      return;
    }
    const isSource = Object.hasOwn(records, step.collection);
    const guards = isSource ? null : exclusions[step.collection] ??= [];
    for (const { path, fields } of rows) {
      const id = path.slice(step.collection.length + 1);
      if (legacyRows && Object.hasOwn(legacyRows, step.collection)) {
        legacyRows[step.collection].push({ ...stage('firestore-type', () => decodeFields(fields)), id });
      }
      const row = capturedSourceRow(step.collection, id, fields);
      if (isSource) records[step.collection].set(id, row);
      else guards.push(row);
    }
  });
  const controls = verifyCorpusControls(manifest.plan, manifest.raw.readTime, controlReads);
  const get = (path) => controlReads[path]?.data;
  const access = get('priestContentControl/state');
  const rollout = get('priestContentControl/accessSetsV2');
  const publicTags = get('priestContentControl/publicPrayerTags');
  const legacyTags = get('priestContentControl/legacyPrayerTags');
  requireCondition(positive(access?.version) && access.lockUid === '' && (!rollout || ['canonical', 'legacy', 'suspended'].includes(rollout.mode))
    && positive(publicTags?.revision) && (!legacyTags || positive(legacyTags.revision)) && get('contentManifest/current')?.schemaVersion === 1,
  'Invalid grouped control document', 'control-schema');
  requireCondition(!get(BARRIER_PATH)?.directWritesFrozen, 'Source barrier is frozen', 'barrier-frozen');

  const inputInventory = Object.fromEntries(COLLECTIONS.map((collection) => [collection, records[collection].size]));
  const { POLICY_VERSION, checkContent, checkDocument } = documentPolicy;
  const projectionBudget = budget(LOCAL_PROJECTION_MILLISECONDS);
  const spend = () => stage('projection-budget', projectionBudget);
  const check = (input, profile, options) => stage('content-policy', () => {
    spend();
    const result = checkContent(input, { ...options, profile, stage: 'publish', policyVersion: POLICY_VERSION });
    requireCondition(result?.ok && result.policyVersion === POLICY_VERSION, 'The C2 policy rejected a projected field', 'content-policy');
    return result.checkedHtml;
  });
  const release = { catalogTagRevision: publicTags.revision, publishedAt: new Date(manifest.raw.readTime).toISOString() };
  const projected = validateCapturedProjection(records, exclusions, release, check, spend, checkDocument, stage);
  const lookupSha256 = stage('lookup-compatibility', () => digest(makeLookup(projected.records, canonical)));
  const projection = Object.fromEntries(Object.entries(projected.records).map(([collection, rows]) =>
    [collection, { documents: rows.size, sha256: stage('projection-hash', () => collectionDigest(rows, digest)) }]));
  const receipt = { status: 'verified-corpus', publishable: false, rawSha256, approvedSha: manifest.approvedSha,
    readTime: manifest.raw.readTime, policyVersion: POLICY_VERSION, inputInventory, ...controls,
    guardInventory: Object.fromEntries(Object.entries(exclusions).map(([collection, rows]) => [collection, rows.length])),
    projection, lookupSha256, legacyTagMarkerPresent: Boolean(legacyTags) };
  if (!output) return receipt;
  const comparison = stage('profile-comparison', () => compareCorpusProfiles(projected, release));
  const legacyAlias = stage('legacy-prayer-catalog', () => buildPublicPrayerCatalog({
    prayers: legacyRows.prayers, categories: legacyRows.prayerCategories,
    protectedPrayers: [...exclusions.priestProtectedPrayers, ...exclusions.protectedPrayers],
    protectedCategories: [...exclusions.priestProtectedCategories, ...exclusions.protectedCategories],
    tagRevision: release.catalogTagRevision,
  }, release.publishedAt));
  const legacyBytes = Buffer.from(JSON.stringify(legacyAlias) + '\n');
  const v1Bytes = Buffer.from(canonical(projected.alias) + '\n');
  requireCondition(legacyBytes.length <= LIMITS.alias && v1Bytes.length <= LIMITS.alias,
    'Prayer catalog exceeds the output budget', 'prayer-catalog-budget');
  const catalogs = {
    legacy: { prayers: legacyAlias.prayers.length, bytes: legacyBytes.length, sha256: sha256(legacyBytes) },
    v1: { prayers: projected.alias.prayers.length, bytes: v1Bytes.length, sha256: sha256(v1Bytes) },
  };
  const publicProjection = { schemaVersion: 1, policyVersion: POLICY_VERSION, publishedAt: release.publishedAt,
    collections: Object.fromEntries(Object.entries(projected.records).map(([collection, rows]) => [collection, Object.fromEntries(rows)])) };
  const report = { ...receipt, ...comparison, catalogs, publicProjectionSha256: stage('projection-hash', () => digest(publicProjection)) };
  stage('private-output', () => {
    writePrivateJson(join(output, 'verified-public-projection.json'), publicProjection);
    writePrivate(join(output, 'legacy-public-prayers-v1.json'), legacyBytes);
    writePrivate(join(output, 'v1-public-prayers-v1.json'), v1Bytes);
    writePrivateJson(join(output, 'corpus-comparison.json'), report);
  });
  return report;
}

async function main() {
  const { values } = parseArgs({ options: { archive: { type: 'string' }, 'raw-sha': { type: 'string' }, 'output-directory': { type: 'string' } } });
  requireCondition(values.archive && values['raw-sha'], 'Supply an archive and its exact SHA', 'local-arguments');
  console.log(JSON.stringify(await validateArchivedCorpus(values.archive, values['raw-sha'], { outputDirectory: values['output-directory'] })));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(JSON.stringify({ status: 'local-validation-failed', code: error instanceof PublisherError ? error.code : 'local-archive-error' }));
    process.exitCode = 1;
  });
}
