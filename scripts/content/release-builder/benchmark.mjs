import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { decodeCollection } from '../lib/app-content.mjs';
import moment from '../../../src/utils/moment-be.js';
import { fixedDateVariantsOf, periodPsalterFallbackId } from '../../../src/utils/daysResult.js';
import {
  getPeriodDayDocumentId, getSeasonalDateDocumentId, getSeasonalDateExceptionId, resolveDayAgainstPeriod,
} from '../../../src/utils/liturgicalDayResolution.js';
import { readingQueriesOfPlan } from '../../../src/utils/ordo/readingsPlan.js';
import { dynamicFeastCodesOf, extraFixedDatesOf, legacyContextOf, planReadings, resolveRuntimeDay } from '../../../src/utils/ordo/runtime.js';
import { collectionDigest, contentVersion, shardGroups } from './builder.mjs';
import { encodeShard } from './codec.mjs';
import { dependencyRoot } from './dependencies.mjs';
import { boundJson, budget, COLLECTIONS, LIMITS, partitionOf, PROFILES, REQUIRES, requireValid } from './format.mjs';
import { makeLookup } from './lookup.mjs';

const GZIP_LEVEL = 6;
const FOCUS = '2026-12-10';
const DIOCESE = 'minsk-mohilev';
const BASE_COLLECTIONS = [
  'liturgicalCalendarMeta', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides',
  'liturgicalTemplates', 'invitatoriums', 'completoriums',
];
const sum = (sizes, name) => sizes.reduce((total, size) => total + size[name], 0);
const measure = (raw) => ({ raw: Buffer.byteLength(raw), gzip: gzipSync(raw, { level: GZIP_LEVEL }).length });

function trackedBundle(repo, sha) {
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], { maxBuffer: LIMITS.total });
  const date = git('show', '-s', '--format=%as', sha).toString().trim();
  const records = {};
  const legacy = [];
  const spend = budget();
  let documents = 0;
  for (const collection of COLLECTIONS) {
    const compressed = git('show', `${sha}:assets/content/${collection}.json.gz`);
    const raw = gunzipSync(compressed, { maxOutputLength: LIMITS.total });
    spend(raw.length);
    const asset = JSON.parse(raw);
    requireValid(asset.schemaVersion === 1 && asset.collection === collection, 'Unexpected Flutter bundle schema');
    const decoded = Object.entries(decodeCollection(asset));
    documents += decoded.length;
    requireValid(documents <= LIMITS.documents, 'Bundle document budget exceeded');
    records[collection] = new Map(decoded);
    legacy.push({ collection, documents: decoded.length, assetGzip: compressed.length, ...measure(raw) });
  }
  return { date, records, legacy, documents };
}

function hoursAndReadingRequests(records, lookup, canonical) {
  const bySelector = new Map(lookup.entries.map(([selector, ids]) => [canonical(selector), ids]));
  const cold = new Map(BASE_COLLECTIONS.map((collection) => [collection, new Set(records[collection].keys())]));
  const window = new Map();
  for (let offset = -1; offset <= 7; offset++) {
    const date = moment(FOCUS, 'YYYY-MM-DD', true).add(offset, 'day');
    const resolved = resolveRuntimeDay(date.format('YYYY-MM-DD'), { diocese: DIOCESE });
    const { periodType, periodWeek, dayOfWeek } = legacyContextOf(resolved);
    const requested = new Map();
    const include = (collection, ids) => {
      if (!requested.has(collection)) requested.set(collection, new Set());
      ids.filter((id) => records[collection].has(id)).forEach((id) => requested.get(collection).add(id));
    };
    const collect = (selector) => include(selector[0], bySelector.get(canonical(selector)) ?? []);
    const dayId = getPeriodDayDocumentId(periodType, periodWeek, dayOfWeek);
    include('days', [dayId, 'office-for-dead']);
    for (const variant of [[String(periodWeek), String(dayOfWeek)], [Number(periodWeek), Number(dayOfWeek)]]) {
      collect(['days', 'period', periodType, ...variant]);
    }
    const fallbackId = periodPsalterFallbackId(resolveDayAgainstPeriod(records.days.get(dayId), null), periodType, periodWeek, dayOfWeek);
    include('days', [fallbackId]);
    if (['advent', 'christmas'].includes(periodType)) {
      include('days', [getSeasonalDateExceptionId(date, periodType) || getSeasonalDateDocumentId(date)]);
    }
    for (const fixed of [...fixedDateVariantsOf(date), ...extraFixedDatesOf(resolved, date.format('DD.MM'))]) {
      collect(['days', 'date', fixed]);
      collect(['liturgicalProperTexts', 'date', fixed]);
    }
    for (const code of dynamicFeastCodesOf(resolved)) {
      const bare = code.replace(/^feast-/u, '');
      collect(['days', 'feast', bare]);
      collect(['days', 'feast', `feast-${bare}`]);
    }
    if (offset === 0) requested.forEach((ids, collection) => cold.set(collection, new Set(ids)));
    const plan = planReadings(resolved, { dayId });
    for (const { field, value } of readingQueriesOfPlan(plan, { dayId })) {
      if (field === 'period') collect(['readings', field, value._periodType, value._periodWeekNumber, value._dayOfWeek]);
      else if (field === '_dayId' || field === '_dayIds') collect(['readings', 'dayId', value]);
      else collect(['readings', field.slice(1), value]);
    }
    for (const id of requested.get('readings') ?? []) {
      include('readings', [records.readings.get(id)._massReadingsRef?.doc]);
    }
    requested.forEach((ids, collection) => {
      if (!window.has(collection)) window.set(collection, new Set());
      ids.forEach((id) => window.get(collection).add(id));
    });
  }
  for (const collection of BASE_COLLECTIONS) window.set(collection, cold.get(collection));
  return { cold, window };
}

function measureProfile(profile, { records, lookupJson, requests, focusId, canonicalApi }) {
  const { canonical, sha256, digest } = canonicalApi;
  const spend = budget();
  const shards = [];
  const refused = [];
  const collections = {};
  let patch;
  const candidateSizes = (raw) => {
    const bytes = Buffer.byteLength(raw);
    spend(bytes);
    return { sha256: sha256(raw), bytes, ...measure(raw) };
  };
  for (const [collection, rows] of Object.entries(records)) {
    const objects = [];
    for (const [partition, group] of shardGroups(collection, rows, profile, sha256)) {
      spend();
      const decoded = boundJson(Object.fromEntries(group), LIMITS.total);
      if (decoded > LIMITS.decoded) {
        refused.push({ collection, partition, reason: 'decoded object budget exceeded', bytes: decoded });
        continue;
      }
      const metric = candidateSizes(canonical(encodeShard(collection, partition, group)));
      if (metric.bytes > LIMITS.object) refused.push({ collection, partition, reason: 'encoded object budget exceeded', bytes: metric.bytes });
      objects.push({ partition, sha256: metric.sha256, bytes: metric.bytes, count: group.length });
      shards.push({ collection, partition, decoded, ...metric });
      if (collection === 'days' && group.some(([id]) => id === focusId)) {
        const changed = group.map(([id, row]) => [id, id === focusId ? { ...row, laudesAnt1: '<p>C3 synthetic measurement edit.</p>' } : row]);
        patch = candidateSizes(canonical(encodeShard(collection, partition, changed)));
      }
    }
    collections[collection] = { count: rows.size, digest: collectionDigest(rows, digest), objects };
  }
  const lookup = candidateSizes(lookupJson);
  if (lookup.bytes > LIMITS.object) refused.push({ reason: 'lookup budget exceeded', bytes: lookup.bytes });
  const manifest = candidateSizes(canonical({
    schemaVersion: 1, releaseSeq: 1, parent: null, publishedAt: `${FOCUS}T00:00:00.000Z`,
    requires: REQUIRES, collections, lookup: { sha256: lookup.sha256, bytes: lookup.bytes },
    contentVersion: contentVersion(collections, undefined, digest),
  }));
  if (manifest.bytes > LIMITS.manifest) refused.push({ reason: 'manifest budget exceeded', bytes: manifest.bytes });
  const pointer = measure(canonical({
    schemaVersion: 1, releaseSeq: 1, manifest: { sha256: manifest.sha256, bytes: manifest.bytes },
  }));
  const transport = (files) => ({ gets: files.length, raw: sum(files, 'raw'), gzip: sum(files, 'gzip') });
  const estimate = (wanted) => {
    const partitions = new Set([...wanted].flatMap(([collection, ids]) =>
      [...ids].map((id) => `${collection}/${partitionOf(id, profile[collection], sha256)}`)));
    return transport([pointer, manifest, lookup, ...shards.filter(({ collection, partition }) => partitions.has(`${collection}/${partition}`))]);
  };
  const summarize = (files) => ({
    count: files.length, raw: sum(files, 'raw'), gzip: sum(files, 'gzip'),
    gzipAboveWarning: files.filter(({ gzip }) => gzip > LIMITS.gzipWarning).length,
    ...Object.fromEntries(['raw', 'gzip', 'decoded'].map((key) => {
      const sizes = files.map((item) => item[key]).sort((a, b) => a - b);
      const mid = Math.floor(sizes.length / 2);
      return [`${key}Range`, [sizes[0], (sizes[mid] + sizes[Math.floor((sizes.length - 1) / 2)]) / 2, sizes.at(-1)]];
    })),
  });
  const delta = patch ? transport([pointer, manifest, patch]) : null;
  return {
    refused, allShards: summarize(shards), days: summarize(shards.filter(({ collection }) => collection === 'days')),
    lookup: { raw: lookup.raw, gzip: lookup.gzip }, manifest: { raw: manifest.raw, gzip: manifest.gzip }, pointer,
    full: refused.length ? null : transport([pointer, manifest, lookup, ...shards]),
    patch: patch ? { raw: patch.raw, gzip: patch.gzip } : null,
    patchTransportEstimated: refused.length ? null : delta,
    openingHoursEstimated: refused.length ? null : estimate(requests.cold),
    offlineWindowEstimated: refused.length ? null : estimate(requests.window),
  };
}

async function main([repo, sha, ...more]) {
  requireValid(repo && sha && /^[a-f0-9]{40}$/u.test(sha) && more.length === 0,
    'Usage: node scripts/content/release-builder/benchmark.mjs <local Flutter checkout> <tracked commit SHA>');
  const canonicalApi = await import(pathToFileURL(path.join(dependencyRoot(), 'scripts/content/publisher/canonical.mjs')).href);
  const { date, records, legacy, documents } = trackedBundle(repo, sha);
  const lookup = makeLookup(records, canonicalApi.canonical, { strict: false });
  const requests = hoursAndReadingRequests(records, lookup, canonicalApi.canonical);
  const focusId = [...requests.cold.get('days')].find((id) => id !== 'office-for-dead' && typeof records.days.get(id)?.laudesAnt1 === 'string');
  requireValid(focusId, 'No suitable days antiphon found for the measurement');
  const context = { records, lookupJson: canonicalApi.canonical(lookup), requests, focusId, canonicalApi };
  console.log(JSON.stringify({
    source: { sha, date, documents, scope: 'size-only tracked Flutter bundle without snapshot proofs or guards' },
    gzipLevel: GZIP_LEVEL, focusDate: FOCUS, diocese: DIOCESE, focusId, lookupSelectors: lookup.entries.length,
    legacy, profiles: Object.fromEntries(Object.entries(PROFILES).map(([name, profile]) => [name, measureProfile(profile, context)])),
  }, null, 2));
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
