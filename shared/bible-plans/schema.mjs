import {
  BOOK_IDS_BY_VERSION, canonical, isBook, isId, isObject, issue,
  LIMITS, pathAt, positive, utf8, VERSIONS,
} from './profile.mjs';

const CATALOG = ['schemaVersion', 'locale', 'bookIdScheme', 'bookIdsByVersion', 'plans'];
const PLAN = ['id', 'revision', 'kind', 'title', 'description', 'days'];
const TEXT_LIMITS = { title: 256, description: 4096, before: 8192, after: 8192, question: 2048, prayer: 8192 };
const DAY_TEXT = ['title', 'before', 'after', 'question', 'prayer'];
const ADDRESS = ['book', 'chapter'];
const VERSES = ['firstVerse', 'lastVerse'];
const GROUPS = ['oldTestament', 'wisdom', 'newTestament'];

const size = (value) => utf8(canonical(value)).byteLength;
// LF is checked separately because it is allowed in multiline editorial blocks.
// eslint-disable-next-line no-control-regex
const control = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/u;
const markup = /<\s*(?:\/?[a-z][a-z0-9:-]*(?=[\s/>])|[!?])[^>]*>/iu;

export function isMonthDay(value) {
  if (typeof value !== 'string' || value.length !== 5 || !/^\d\d-\d\d$/u.test(value)) return false;
  const [month, day] = value.split('-').map(Number);
  return day >= 1 && day <= [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
}

/** Return a stable partition, using the caller's civil date as MM-DD. */
export function orderRecommendedPlans(catalog, monthDay) {
  // February 29 is a valid device date but cannot be a recommendation boundary.
  if (!isMonthDay(monthDay) && monthDay !== '02-29') throw new TypeError('Expected civil date as MM-DD');
  const active = new Set((catalog.recommendations ?? []).filter(({ from, through }) => (
    from <= through ? from <= monthDay && monthDay <= through : monthDay >= from || monthDay <= through
  )).map(({ planId }) => planId));
  return [...catalog.plans.filter(({ id }) => active.has(id)), ...catalog.plans.filter(({ id }) => !active.has(id))];
}

export function inspectSchema(catalog, allowEmpty) {
  const issues = [];
  const references = [];
  const add = (code, path, context) => issues.push(issue(code, path, context));

  function fields(value, path, required, optional = [], context) {
    if (!isObject(value)) {
      add('TYPE', path, context);
      return false;
    }
    for (const field of required) {
      if (!Object.hasOwn(value, field)) add('FIELD', pathAt(path, field), context);
    }
    for (const field of Object.keys(value).sort()) {
      if (!required.includes(field) && !optional.includes(field)) add('FIELD', pathAt(path, field), context);
    }
    return true;
  }

  function array(value, path, maximum, code, context, minimum = 1) {
    if (!Array.isArray(value) || value.length < minimum) {
      add(code, path, context);
      return false;
    }
    if (value.length > maximum) {
      add('LIMIT', path, context);
      return false;
    }
    return true;
  }

  function string(value, path, field, context) {
    if (typeof value !== 'string') {
      add('TEXT', path, context);
    } else if (utf8(value).byteLength > TEXT_LIMITS[field]) {
      add('LIMIT', path, context);
    } else if (!value.trim() || control.test(value) || (field === 'title' && value.includes('\n')) || markup.test(value)) {
      add('TEXT', path, context);
    }
  }

  function id(value, path, seen, context) {
    if (!isId(value)) add('ID', path, context);
    else if (seen.has(value)) add('DUPLICATE_ID', path, context);
    else seen.add(value);
  }

  function address(value, path, source, context) {
    if (!fields(value, path, ADDRESS, source ? [...VERSES, 'byVersion'] : VERSES, context)) return;
    if (!isBook(value.book)) add('BOOK', path + '/book', context);
    if (!positive(value.chapter)) add('CHAPTER', path + '/chapter', context);
    const first = Object.hasOwn(value, 'firstVerse');
    const last = Object.hasOwn(value, 'lastVerse');
    if (first !== last) add('VERSE_PAIR', path, context);
    else if (first && (!positive(value.firstVerse) || !positive(value.lastVerse))) add('VERSE_NUMBER', path, context);
    else if (first && value.firstVerse > value.lastVerse) add('VERSE_ORDER', path, context);

    if (source && Object.hasOwn(value, 'byVersion')) {
      const byVersion = value.byVersion;
      if (!isObject(byVersion) || Object.keys(byVersion).length === 0) {
        add('PARTS', path + '/byVersion', context);
        return;
      }
      fields(byVersion, path + '/byVersion', [], VERSIONS, context);
      for (const version of VERSIONS) {
        if (!Object.hasOwn(byVersion, version)) continue;
        const parts = byVersion[version];
        const partRoot = path + '/byVersion/' + version;
        const byEdition = { ...context, version };
        if (array(parts, partRoot, LIMITS.readingParts, 'PARTS', byEdition)) {
          parts.forEach((part, partIndex) => {
            address(part, pathAt(partRoot, partIndex), false, { ...byEdition, partIndex });
          });
        }
      }
    }
  }

  let readings = 0;
  const parts = { bel: 0, ru: 0 };
  function inspectDay(day, path, dayIds, context) {
    if (!fields(day, path, ['id', 'readings'], ['groups', 'rest', ...DAY_TEXT], context)) return;
    id(day.id, path + '/id', dayIds, context);
    if (size(day) > LIMITS.dayBytes) add('LIMIT', path, context);
    for (const field of DAY_TEXT) {
      if (Object.hasOwn(day, field)) string(day[field], pathAt(path, field), field, context);
    }
    if (Object.hasOwn(day, 'groups') && array(day.groups, path + '/groups', LIMITS.groups, 'GROUPS', context)) {
      let count = 0;
      day.groups.forEach((group, index) => {
        const groupPath = pathAt(path + '/groups', index);
        if (!fields(group, groupPath, ['kind', 'count'], [], context)) return;
        if (!GROUPS.includes(group.kind)) add('GROUP_KIND', groupPath + '/kind', context);
        if (!positive(group.count)) add('GROUP_COUNT', groupPath + '/count', context);
        else count += group.count;
      });
      if (Array.isArray(day.readings) && count !== day.readings.length) add('GROUP_COUNT', path + '/groups', context);
    }
    if (Object.hasOwn(day, 'rest')) {
      if (day.rest !== true || day.groups || !Array.isArray(day.readings) || day.readings.length) {
        add('READINGS', path + '/readings', context);
      }
      return;
    }
    if (!array(day.readings, path + '/readings', LIMITS.dayReadings, 'READINGS', context)) return;
    readings += day.readings.length;
    day.readings.forEach((reading, readingIndex) => {
      const location = pathAt(path + '/readings', readingIndex);
      const readingContext = { ...context, readingIndex };
      const before = issues.length;
      address(reading, location, true, readingContext);
      if (issues.length === before) references.push({ reading, location, context: readingContext });
      for (const version of VERSIONS) {
        const override = reading?.byVersion?.[version];
        parts[version] += Array.isArray(override) ? override.length : 1;
      }
    });
  }

  if (!fields(catalog, '', CATALOG, ['recommendations'])) return { issues, references };
  if (catalog.schemaVersion !== 2) add('SCHEMA_VERSION', '/schemaVersion');
  if (catalog.locale !== 'be') add('LOCALE', '/locale');
  if (catalog.bookIdScheme !== 'bel') add('BOOK_ID_SCHEME', '/bookIdScheme');
  if (Object.hasOwn(catalog, 'bookIdsByVersion')
    && canonical(catalog.bookIdsByVersion) !== canonical(BOOK_IDS_BY_VERSION)) add('MAP', '/bookIdsByVersion');

  const planIds = new Set();
  if (array(catalog.plans, '/plans', LIMITS.plans, Array.isArray(catalog.plans) ? 'EMPTY_CATALOG' : 'TYPE',
    {}, allowEmpty ? 0 : 1)) {
    catalog.plans.forEach((plan, index) => {
      const path = pathAt('/plans', index);
      const context = isId(plan?.id) ? { planId: plan.id } : {};
      if (!fields(plan, path, PLAN, [], context)) return;
      id(plan.id, path + '/id', planIds, context);
      if (!positive(plan.revision)) add('REVISION', path + '/revision', context);
      if (plan.kind !== 'thematic' && plan.kind !== 'sequential' && plan.kind !== 'cyclic') add('KIND', path + '/kind', context);
      string(plan.title, path + '/title', 'title', context);
      string(plan.description, path + '/description', 'description', context);
      if (size(plan) > LIMITS.planBytes) add('LIMIT', path, context);
      if (!array(plan.days, path + '/days', LIMITS.days, 'DAYS', context)) return;
      if (plan.days.every(day => day?.rest)) add('READINGS', path + '/days', context);
      if (plan.kind === 'cyclic') {
        const counts = Array(8).fill(0);
        for (const day of plan.days) {
          const match = /^g([1-8])-p([0-9]{4})$/u.exec(day?.id);
          if (!match || ++counts[Number(match[1])-1] !== Number(match[2]) ||
              day.readings?.length !== 1 || day.rest || day.groups) {
            add('READINGS', path + '/days', context);
            break;
          }
        }
        if (counts.includes(0)) add('READINGS', path + '/days', context);
      }
      const dayIds = new Set();
      plan.days.forEach((day, dayIndex) => {
        const dayContext = isId(day?.id) ? { ...context, dayId: day.id } : context;
        inspectDay(day, pathAt(path + '/days', dayIndex), dayIds, dayContext);
      });
    });
  }
  if (readings > LIMITS.readings) add('LIMIT', '/plans', {});
  for (const version of VERSIONS) {
    if (parts[version] > LIMITS.parts) add('LIMIT', '/plans', { version });
  }

  if (Object.hasOwn(catalog, 'recommendations')
    && array(catalog.recommendations, '/recommendations', LIMITS.recommendations, 'RECOMMENDATIONS')) {
    const seen = new Set();
    catalog.recommendations.forEach((recommendation, index) => {
      const path = pathAt('/recommendations', index);
      const planId = recommendation?.planId;
      const context = isId(planId) ? { planId } : {};
      if (!fields(recommendation, path, ['planId', 'from', 'through'], [], context)) return;
      if (!planIds.has(planId)) add('RECOMMENDATION_PLAN', path + '/planId', context);
      else id(planId, path + '/planId', seen, context);
      for (const field of ['from', 'through']) {
        if (!isMonthDay(recommendation[field])) add('DATE', pathAt(path, field), context);
      }
    });
  }
  return { issues, references };
}
