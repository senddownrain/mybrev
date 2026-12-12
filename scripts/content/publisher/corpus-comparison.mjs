import { gzipSync } from 'node:zlib';
import { matchesSnapshotFilters } from '../../lib/firestore-snapshot.mjs';
import { packProjection } from '../release-builder/builder.mjs';
import { budget, objectPath, PROFILES } from '../release-builder/format.mjs';
import { makeLookup } from '../release-builder/lookup.mjs';
import { verifyCandidateSync } from '../release-builder/verify.mjs';
import * as canonicalApi from './canonical.mjs';
import { getPeriodDayDocumentId } from '../../../src/utils/liturgicalDayResolution.js';

const { canonical, digest, requireCondition, sha256 } = canonicalApi;

function matchesSelector(row, [collection, kind, value, week, day]) {
  if (row._obsolete === true) return false;
  if (kind === 'dayId') {
    return matchesSnapshotFilters(row, [{ field: '_dayId', value }])
      || matchesSnapshotFilters(row, [{ field: '_dayIds', op: 'array-contains', value }]);
  }
  if (kind !== 'period') return matchesSnapshotFilters(row, [{ field: `_${kind}`, value }]);
  return (collection !== 'days' || !row._feast)
    && matchesSnapshotFilters(row, [{ field: '_periodType', value }, { field: '_periodWeekNumber', value: week },
      { field: '_dayOfWeek', value: day }]);
}

function verifyLookupParity(records, lookup) {
  const found = new Map(lookup.entries.map(([selector, ids]) => [canonical(selector), ids]));
  const get = (...selector) => found.get(canonical(selector)) ?? [];
  let periodSlots = 0;
  let edges = 0;
  for (const [selector, ids] of lookup.entries) {
    const rows = records[selector[0]];
    const expected = [...rows.values()].filter(row => matchesSelector(row, selector)).map(row => row.id).sort();
    requireCondition(canonical(expected) === canonical(ids), 'Lookup differs from typed client queries');
    edges += ids.length;
    if (selector[0] !== 'days' || selector[1] !== 'period') continue;
    const [, , period, week, day] = selector;
    const id = getPeriodDayDocumentId(period, week, day);
    const web = rows.get(id)?.id ?? [
      ...get('days', 'period', period, String(week), String(day)),
      ...get('days', 'period', period, Number(week), Number(day)),
    ][0];
    const flutter = rows.get(id)?.id ?? [...rows.values()].find(row => row._obsolete !== true && !row._feast
      && row._periodType === period && String(row._periodWeekNumber) === String(week)
      && String(row._dayOfWeek) === String(day))?.id;
    requireCondition(web === flutter && web !== undefined, 'Web and Flutter period lookup select different documents');
    periodSlots++;
  }
  let expectedEdges = 0;
  for (const collection of ['days', 'liturgicalProperTexts', 'readings']) {
    for (const row of records[collection].values()) {
      if (row._obsolete === true) continue;
      if (row._date != null) expectedEdges++;
      if (collection === 'liturgicalProperTexts') continue;
      if (row._feast != null) expectedEdges++;
      if (collection === 'readings') expectedEdges += new Set([row._dayId, ...(row._dayIds ?? [])]
        .filter(id => id !== undefined)).size;
      if (row._periodType != null && row._dayOfWeek != null
        && (collection === 'days' ? row._periodWeekNumber != null : Object.hasOwn(row, '_periodWeekNumber'))) expectedEdges++;
    }
  }
  requireCondition(edges === expectedEdges, 'Lookup does not cover every client selector');
  return { selectors: found.size, edges, periodSlots, sha256: digest(lookup) };
}

export function compareCorpusProfiles({ records, alias }, release) {
  const lookup = makeLookup(records, canonical);
  const lookupParity = verifyLookupParity(records, lookup);
  const aliasBytes = Buffer.from(canonical(alias) + '\n');
  const comparison = {};
  for (const [partitionProfile, profile] of Object.entries(PROFILES)) {
    const bundle = packProjection(records, { ...release, parent: null, releaseSeq: 1 }, profile, canonicalApi, budget());
    const verified = verifyCandidateSync({ canonicalApi, partitionProfile, head: null, aliasBytes,
      pointerBytes: Buffer.from(bundle.pointer),
      read: path => Buffer.from(path === bundle.manifestPath ? bundle.manifest : bundle.objects[path] ?? '') });
    requireCondition(verified.manifest.lookup.sha256 === lookupParity.sha256, 'Encoded lookup differs across partitions');
    const objects = Object.entries(bundle.objects).filter(([path]) => path !== objectPath(lookupParity.sha256)).map(([, bytes]) => bytes);
    const bytes = [...Object.values(bundle.objects), bundle.pointer, bundle.manifest, aliasBytes];
    comparison[partitionProfile] = {
      shards: objects.length,
      bytes: bytes.reduce((sum, value) => sum + Buffer.byteLength(value), 0),
      gzipBytes: bytes.reduce((sum, value) => sum + gzipSync(value, { level: 6 }).length, 0),
      manifestSha256: sha256(bundle.manifest), contentVersion: verified.manifest.contentVersion,
    };
  }
  requireCondition(comparison.A.contentVersion === comparison.B.contentVersion, 'Partition profiles differ in content');
  return { lookupParity, comparison };
}
