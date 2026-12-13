import { parseFragment } from 'parse5';
import { V2_CONTENT_FIELDS } from '../../../src/utils/accessSetsV2Policy.mjs';
import { buildPublicPrayerCatalog, publicPrayerRows, validatePublicPrayerCatalog } from '../../../src/utils/publicPrayerCatalog.mjs';
import { isPublishedPrayerContent } from '../../../src/utils/prayerCategoryComment.mjs';
import { MAX_CATEGORY_DEPTH } from '../../../src/utils/prayerCategoryMembership.mjs';
import { prayerTagNameKey } from '../../../src/utils/prayerTags.mjs';
import { PRAYER_EXPORT_GUARDS } from '../lib/app-content.mjs';
import { boundJson, COLLECTIONS, FIXTURE_PROFILE, isId, isObject, isTimestamp, keys, LIMITS, positive, requireValid } from './format.mjs';
import { accessFields, isDisabledCalendarDefinition, projectRecord, validateDependencies } from './schema.mjs';
import { validatePeriodDayIdentities } from './lookup.mjs';

const knownStatus = new Set(['', 'published', 'draft', 'pending', 'review', 'rejected', 'archived']);
// Editorial deferral for V1 only. Keep the legacy catalog and source untouched.
const deferredV1PrayerIds = new Set([
  'catholicby-yearcycle-100107',
  'catholicby-yearcycle-100108',
  'catholicby-yearcycle-100109',
]);
// Owner-approved Ordo backlog, scoped to this collection and to V1.
const lahishynProperId = '22-08-our-lady-lahishyn-pinsk';
const deferredV1ProperIds = new Set([
  '01-09-bl-bronislawa-grodno',
  '02-08-our-lady-of-angels-grodno',
  '04-05-sv-florian-pinsk',
  '04-12-sv-barbara-grodno',
  '04-12-sv-barbara-pinsk',
  '05-07-our-lady-trakai-sanctuary',
  '08-06-sv-jadwiga-queen-grodno',
  '12-12-our-lady-guadalupe',
  '13-10-bl-honorat-kozminski-grodno',
  '13-10-bl-honorat-kozminski-pinsk',
  '13-11-five-martyred-brothers-grodno',
  '17-06-sv-albert-chmielowski-grodno',
  '17-08-sv-hyacinth-pinsk',
  '18-08-bl-sancja-szymkowiak-grodno',
  '18-11-bl-karolina-kozka-grodno',
  '19-11-bl-salomea-grodno',
  '20-07-bl-czeslaw-pinsk',
  lahishynProperId,
  '23-01-bl-vincent-lewoniuk-companions-grodno',
  '24-05-our-lady-help-of-christians-grodno',
  '25-09-bl-ladislaus-gielniow-grodno',
  '25-11-bl-maria-jesus-good-shepherd-grodno',
  '26-03-sv-dismas-pinsk',
  '27-06-our-lady-perpetual-help-pinsk',
]);
const missingBobolaDay = '16-05-sv-andrei-bobola-vitebsk';
const retainedBobolaDay = '16-05-sv-andrei-bobola-minsk-mohilev';
const vitebskBobolaProper = retainedBobolaDay + '--vitebsk';
const byId = (rows) => new Map(rows.map((row) => [row.id, row]));
const isIds = (value) => Array.isArray(value) && value.every(isId);
const isTags = (value) => Array.isArray(value) && value.every((tag) => typeof tag === 'string' && tag.isWellFormed());

function validateV1PrayerLinks(html) {
  if (!html?.includes('/prayer/')) return;
  const pending = [parseFragment(html)];
  while (pending.length) {
    const node = pending.pop();
    const href = node.tagName === 'a' && node.attrs.find(({ name }) => name === 'href')?.value;
    if (href && href.startsWith('/prayer/')) {
      // The C2 check has already validated the local URL and its escape sequences.
      requireValid(!deferredV1PrayerIds.has(decodeURIComponent(href.slice('/prayer/'.length))),
        'V1 content links to a deferred prayer');
    }
    if (node.childNodes) pending.push(...node.childNodes);
  }
}

function guardRows(snapshot) {
  const { guards } = snapshot;
  requireValid(keys(guards, ['version', 'accessRevision', 'tagRevision', 'exclusions'])
    && guards.version === 'v1-fixture-guards' && positive(guards.accessRevision) && positive(guards.tagRevision)
    && keys(guards.exclusions, PRAYER_EXPORT_GUARDS), 'Required fixture guards are missing or invalid');
  return readGuardExclusions(guards.exclusions);
}

function readGuardExclusions(exclusions) {
  requireValid(keys(exclusions, PRAYER_EXPORT_GUARDS), 'Required guard collections are missing');
  const protectedCategories = new Map();
  const protectedPrayers = new Set();
  for (const [source, rows] of Object.entries(exclusions)) {
    const category = source.endsWith('Categories');
    requireValid(Array.isArray(rows) && new Set(rows.map((row) => row?.id)).size === rows.length, 'Invalid guard inventory');
    for (const row of rows) {
      requireValid(keys(row, ['id'], category ? ['tags', 'prayerIds'] : []) && isId(row.id)
        && (row.tags === undefined || isTags(row.tags)) && (row.prayerIds === undefined || isIds(row.prayerIds)), 'Invalid guard row');
      if (category) {
        const previous = protectedCategories.get(row.id);
        protectedCategories.set(row.id, {
          id: row.id, tags: [...new Set([...(previous?.tags ?? []), ...(row.tags ?? [])])],
          prayerIds: [...new Set([...(previous?.prayerIds ?? []), ...(row.prayerIds ?? [])])],
        });
      } else {
        protectedPrayers.add(row.id);
      }
    }
  }
  return { protectedCategories: [...protectedCategories.values()], protectedPrayers: [...protectedPrayers].map((id) => ({ id })) };
}

function validatePrayerAccess(rows, categories) {
  for (const row of rows) {
    const refs = categories ? ['parentId'] : ['categoryId'];
    const lists = categories ? ['prayerIds'] : ['categoryIds'];
    requireValid(['priestOnly', 'effectivePriestOnly', 'published']
      .every((field) => row[field] === undefined || typeof row[field] === 'boolean')
      && (row.status === undefined || (typeof row.status === 'string' && knownStatus.has(row.status.trim().toLowerCase())))
      && (row.tags === undefined || isTags(row.tags))
      && refs.every((key) => row[key] == null || isId(row[key]))
      && lists.every((key) => row[key] === undefined || isIds(row[key])), 'Invalid prayer access metadata');
  }
}

function projectPrayers(records, guards, release, check) {
  const prayers = [...records.prayers.values()];
  const categories = [...records.prayerCategories.values()];
  validatePrayerAccess(prayers, false);
  validatePrayerAccess(categories, true);
  const knownCategories = new Set([...categories, ...guards.protectedCategories].map((row) => row.id));
  const knownPrayers = new Set([...prayers, ...guards.protectedPrayers].map((row) => row.id));
  const guardedIds = new Set(guards.protectedCategories.map((row) => row.id));
  for (const row of categories) {
    requireValid((row.parentId == null || knownCategories.has(row.parentId))
      && (row.prayerIds ?? []).every((id) => knownPrayers.has(id)), 'Incomplete prayer category relationships');
    let node = row;
    const seen = new Set();
    while (node && !guardedIds.has(node.id)) {
      requireValid(!seen.has(node.id) && seen.size < MAX_CATEGORY_DEPTH, 'Invalid prayer category inheritance');
      seen.add(node.id);
      node = records.prayerCategories.get(node.parentId);
    }
  }
  for (const row of prayers) {
    requireValid([row.categoryId, ...(row.categoryIds ?? [])].every((id) => id == null || knownCategories.has(id)),
      'Incomplete prayer category relationships');
  }
  // Physical guard IDs take precedence over the public copy. Retain the union
  // of known restrictions when legacy, canonical and public mirrors overlap.
  for (const guarded of guards.protectedCategories) {
    const mirror = records.prayerCategories.get(guarded.id);
    if (mirror) {
      guarded.tags.push(...(mirror.tags ?? []));
      guarded.prayerIds.push(...(mirror.prayerIds ?? []));
    }
  }
  const publicRows = publicPrayerRows({ prayers, categories, ...guards });
  const allowedPrayers = publicRows.prayers.filter(({ id }) => !deferredV1PrayerIds.has(id))
    .map((row) => projectRecord('prayers', row, check));
  const allowedCategories = publicRows.categories.map((row) => projectRecord('prayerCategories', row.prayerIds
    ? { ...row, prayerIds: row.prayerIds.filter((id) => !deferredV1PrayerIds.has(id)) } : row, check));
  const publicCategoryIds = new Set(allowedCategories.map(({ id }) => id));
  const restrictedTags = new Set([...guards.protectedCategories, ...categories.filter(({ id }) => !publicCategoryIds.has(id))]
    .flatMap(({ tags }) => (tags ?? []).map(prayerTagNameKey)).filter(Boolean));
  // The legacy association check covers prayer.tags. V1 also serializes tag
  // references and aliases, so reject an excluded tag on either surface.
  for (const row of [...allowedCategories, ...allowedPrayers]) {
    const tagNames = [...(row.tags ?? []), ...(row.prayerTagRefs ?? []).flatMap(({ id, name, aliases }) => [id, name, ...aliases])];
    requireValid(!tagNames.some((tag) => restrictedTags.has(prayerTagNameKey(tag))), 'Public row contains a restricted tag reference');
  }
  const alias = buildPublicPrayerCatalog({
    prayers: allowedPrayers, categories: allowedCategories, tagRevision: release.catalogTagRevision,
  }, release.publishedAt);
  const validated = validatePublicPrayerCatalog(alias);
  for (const [before, after] of [[allowedPrayers, validated.prayers], [allowedCategories, validated.categories]]) {
    requireValid(before.length === after.length && before.every((row, index) => row.id === after[index].id
      && row.prayerTagRefs?.length === after[index].prayerTagRefs?.length), 'Catalog projection lost a public row or tag reference');
  }
  return { alias, prayers: byId(validated.prayers), prayerCategories: byId(validated.categories) };
}

export function projectSnapshot({ documents, snapshot, release }, check, spend, checkDocument) {
  requireValid(snapshot?.profile === FIXTURE_PROFILE, 'Full V1 requires the trusted C1.2 snapshot loader and approved public schemas');
  requireValid(keys(snapshot, ['profile', 'schemaVersion', 'provenance', 'readTime', 'revision', 'inventory', 'guards'])
    && snapshot.schemaVersion === 1 && snapshot.provenance === 'c3-synthetic'
    && isTimestamp(snapshot.readTime) && positive(snapshot.revision) && keys(snapshot.inventory, COLLECTIONS)
    && isObject(documents), 'Invalid synthetic snapshot metadata or inventory');
  spend(boundJson(snapshot, LIMITS.manifest));
  spend(boundJson(documents, LIMITS.total));
  const entries = Object.entries(documents);
  requireValid(entries.length <= LIMITS.documents, 'Snapshot document budget exceeded');
  const guards = guardRows(snapshot);
  requireValid(release.catalogTagRevision === snapshot.guards.tagRevision, 'Catalog tag revision differs from snapshot guards');
  const records = Object.fromEntries(COLLECTIONS.map((collection) => [collection, new Map()]));
  for (const [path, entry] of entries.sort(([a], [b]) => (a < b ? -1 : Number(a > b)))) {
    spend();
    const [collection, id, ...extra] = path.split('/');
    requireValid(isId(id) && extra.length === 0 && Object.hasOwn(records, collection), 'Unregistered snapshot document path');
    requireValid(keys(entry, ['revision', 'data']) && positive(entry.revision) && isObject(entry.data)
      && Object.hasOwn(entry.data, 'id') && entry.data.id === id, 'Invalid snapshot document revision or ID');
    // Exclusion decisions use the input rows; projection copies only named schema fields.
    records[collection].set(id, entry.data);
  }
  for (const collection of COLLECTIONS) {
    requireValid(records[collection].size === snapshot.inventory[collection], 'Snapshot collection inventory differs');
  }
  return projectRecords(records, guards, release, check, spend, checkDocument);
}

export function validateCapturedProjection(records, exclusions, release, check, spend, checkDocument, stage) {
  const guards = stage('guard-inventory', () => readGuardExclusions(exclusions));
  return projectRecords(records, guards, release, check, spend, checkDocument, stage);
}

function projectRecords(records, guards, release, check, spend, checkDocument, stage = (code, run) => run()) {
  const checkProjectedField = (input, profile, options) => {
    const html = check(input, profile, options);
    stage('prayer-links', () => validateV1PrayerLinks(html));
  };
  for (const collection of COLLECTIONS) {
    if (['prayers', 'prayerCategories'].includes(collection)) continue;
    for (const [id, row] of records[collection]) {
      const withAccess = [...accessFields, ...V2_CONTENT_FIELDS]
        .some((field) => !(collection === 'liturgicalYearOverrides' && field === 'status') && Object.hasOwn(row, field));
      if (isDisabledCalendarDefinition(collection, row)) {
        records[collection].delete(id);
        continue;
      }
      stage('source-schema', () => {
        requireValid(!withAccess && isPublishedPrayerContent(row) && row.enabled !== false,
          'Liturgical record is unpublished or has unexpected access metadata');
        const projected = projectRecord(collection, row, checkProjectedField);
        const deferredProper = collection === 'liturgicalProperTexts' && deferredV1ProperIds.has(id);
        const deferredReading = collection === 'readings' && id === lahishynProperId
          && projected._date === '22.08' && projected._dayId === lahishynProperId
          && projected._dayIds === undefined && projected._feast === undefined && projected._periodType === undefined
          && !records.days.has(lahishynProperId);
        if (deferredProper || deferredReading) {
          records[collection].delete(id);
        } else {
          records[collection].set(id, projected);
        }
      });
    }
  }
  // Keep the existing shared link. Repair only the missing explicit Vitebsk
  // link on the 16 May source that carries both legacy Bobola IDs.
  if (!records.days.has(missingBobolaDay) && !records.liturgicalProperTexts.has(missingBobolaDay)) {
    for (const [id, row] of records.readings) {
      if (row._date === '16.05' && row._dayIds?.includes(missingBobolaDay) && row._dayIds.includes(retainedBobolaDay)) {
        const dayIds = row._dayIds.map((dayId) => dayId === missingBobolaDay ? vitebskBobolaProper : dayId);
        records.readings.set(id, { ...row, _dayIds: [...new Set(dayIds)].sort() });
      }
    }
  }
  stage('calendar-control', () => requireValid(records.liturgicalCalendarMeta.has('current'), 'Missing current calendar metadata'));
  const { alias, prayers, prayerCategories } = stage('prayer-projection', () => projectPrayers(records, guards, release, checkProjectedField));
  records.prayers = prayers;
  records.prayerCategories = prayerCategories;
  stage('source-dependencies', () => validateDependencies(records));
  stage('period-day-identity', () => validatePeriodDayIdentities(records.days));
  if (checkDocument) {
    for (const [collection, rows] of Object.entries(records)) {
      for (const row of rows.values()) {
        spend();
        stage('content-policy', () => checkDocument(collection, row, records));
      }
    }
  }
  return { records, alias };
}
