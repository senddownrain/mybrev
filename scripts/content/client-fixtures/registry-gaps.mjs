#!/usr/bin/env node
// G1 · C3.1 Wave 2. Counts what the C3 registry rejects (schema,
// then strict lookup); disabled calendar definitions are skipped, as in the projection. Prints field
// names and counts only: no document IDs, values or texts leave this module.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { gunzipSync } from 'node:zlib';
import { decodeCollection } from '../lib/app-content.mjs';
import { canonical } from '../publisher/canonical.mjs';
import { COLLECTIONS } from '../release-builder/format.mjs';
import { makeLookup } from '../release-builder/lookup.mjs';
import { isDisabledCalendarDefinition, projectRecord } from '../release-builder/schema.mjs';
import { diagnoseSource } from './edge-semantics.mjs';

const REQUIRED = {
  liturgicalYearOverrides: ['year', 'scope', 'action'], prayerCategories: ['name'], liturgicalTemplates: ['_kind', 'title'],
  liturgicalProperTexts: ['_schema', '_celebrationId', '_date'], completoriums: ['_periodType'],
  liturgicalCalendarMeta: ['revision', 'schemaVersion'], liturgicalCelebrations: ['scope', 'dateRule', 'title', 'rank'],
  liturgicalDioceseOverrides: ['dioceseId', 'celebrationId', 'action'], liturgicalOrdoNotes: ['selector', 'scope'],
};
const UNREGISTERED = 'Unregistered fields or missing required fields at ';

function failure(collection, row) {
  try {
    projectRecord(collection, row, () => {});
    return null;
  } catch (error) {
    return error.message;
  }
}

// The same strict lookup rule for one record on its own.
function lookupFailure(collection, row) {
  if (!['days', 'liturgicalProperTexts', 'readings'].includes(collection)) return null;
  try {
    makeLookup({ [collection]: new Map([[row.id, projectRecord(collection, row, () => {})]]) }, canonical);
    return null;
  } catch (error) {
    return error.message;
  }
}

// Map keys (versions, rules) and IDs may be content, so only schema-level names survive.
function publicPath(message, collection, id) {
  const path = message.split(` ${collection}/${id}`)[1];
  if (path === undefined) return '(record)';
  return path.split('/').filter(Boolean).slice(0, 2).map((part) => (/^[_a-z][_a-zA-Z]{0,31}$/u.test(part) ? part : '*')).join('/') || '(record)';
}

export function registryGaps(records) {
  const gaps = {};
  const rejected = {};
  const skipped = {};
  const bump = (target, key) => { target[key] = (target[key] ?? 0) + 1; };
  for (const [collection, rows] of Object.entries(records)) {
    for (const [id, data] of Object.entries(rows)) {
      const row = { ...data, id };
      if (isDisabledCalendarDefinition(collection, row)) {
        bump(skipped, collection);
        continue;
      }
      const message = failure(collection, row);
      if (!message) {
        const blocked = lookupFailure(collection, row);
        if (blocked) {
          bump(rejected, collection);
          bump(gaps, `${collection} · lookup · ${blocked}`);
        }
        continue;
      }
      bump(rejected, collection);
      if (message !== `${UNREGISTERED}${collection}/${id}`) {
        bump(gaps, `${collection} · ${message.split(' at ')[0]} · ${publicPath(message, collection, id)}`);
        continue;
      }
      const required = ['id', ...(REQUIRED[collection] ?? [])];
      for (const key of required.filter((name) => !Object.hasOwn(row, name))) bump(gaps, `${collection} · missing required · ${key}`);
      const core = Object.fromEntries(required.filter((name) => Object.hasOwn(row, name)).map((name) => [name, row[name]]));
      if (Object.keys(core).length !== required.length) continue;
      for (const key of Object.keys(row).filter((name) => !required.includes(name))) {
        if (failure(collection, { ...core, [key]: row[key] }) === message) bump(gaps, `${collection} · unregistered field · ${key}`);
      }
    }
  }
  return { rejected, skipped, gaps: Object.fromEntries(Object.entries(gaps).sort(([a], [b]) => (a < b ? -1 : 1))) };
}

export function edgeCounts(records) {
  const documents = Object.fromEntries(Object.entries(records).flatMap(([collection, rows]) =>
    Object.entries(rows).map(([id, data]) => [`${collection}/${id}`, { ...data, id }])));
  const counts = {};
  for (const { path, rule, status } of diagnoseSource(documents).findings) {
    const key = `${path.split('/')[0]} · ${rule} · ${status}`;
    counts[key] = (counts[key] ?? 0) + 1;
  }
  return counts;
}

// The tracked, already shipped Flutter bundle at an explicit commit (as the C3 benchmark).
export function trackedBundle(repo, sha) {
  if (!/^[a-f0-9]{40}$/u.test(sha)) throw new Error('An exact 40-character bundle commit is required');
  return Object.fromEntries(COLLECTIONS.map((collection) => [collection, decodeCollection(JSON.parse(gunzipSync(
    execFileSync('git', ['-C', repo, 'show', `${sha}:assets/content/${collection}.json.gz`], { maxBuffer: 128 * 1024 * 1024 }),
    { maxOutputLength: 128 * 1024 * 1024 },
  )))]));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [repo, sha] = process.argv.slice(2);
  const records = trackedBundle(repo, sha);
  const documents = Object.fromEntries(Object.entries(records).map(([name, rows]) => [name, Object.keys(rows).length]));
  console.log(JSON.stringify({ bundle: sha, documents, ...registryGaps(records), edgeShapes: edgeCounts(records) }, null, 2));
}
