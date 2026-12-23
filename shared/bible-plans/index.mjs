import { isAttestedCorpus } from './corpus.mjs';
import { inspectEditorial } from './editorial.mjs';
import { canonical, digest, FormatError, isObject, issue, LIMITS, utf8 } from './profile.mjs';
import { resolvePlan, resolveReading } from './references.mjs';
import { checkRevisions, diffCatalogs } from './revisions.mjs';
import { inspectSchema } from './schema.mjs';
import { parseJson } from './strict-json.mjs';

export { attestCorpusIndex, BASELINE_CORPUS, BOOK_IDS_BY_VERSION, MAP_SHA256 } from './corpus.mjs';
export { diffCatalogs } from './revisions.mjs';
export { orderRecommendedPlans } from './schema.mjs';

const rejected = (issues) => ({ ok: false, issues });
const hasBlockers = (issues) => issues.some(({ severity }) => severity === 'blocker');

/** Validate a UTF-8 draft and return a private report. No files or state are written. */
export async function inspectCatalog(input, options = {}) {
  const { bytes: _bytes, ...report } = await inspect(input, options, false);
  return report;
}

/** Revalidate raw bytes using trusted review and revision history before producing public JCS. */
export async function prepareCatalogExport(input, options = {}) {
  const { bytes, ...report } = await inspect(input, options, true);
  return report.ok ? { ...report, bytes } : report;
}

async function inspect(input, options, forExport) {
  const { corpus, reviews = {}, previousCatalog, history, mode = 'normal', archiveApproval, historicalCatalogSha256 } = options;
  if (!isAttestedCorpus(corpus)) return rejected([issue('CORPUS_MISMATCH', '')]);

  let parsed;
  try {
    parsed = parseJson(input);
  } catch (error) {
    if (error instanceof FormatError) return rejected([error.issue]);
    throw error;
  }
  const catalog = parsed.value;
  const jcs = canonical(catalog);
  const bytes = utf8(jcs);
  if (bytes.byteLength > LIMITS.catalogBytes) return rejected([issue('LIMIT', '')]);
  if (options.requireCanonical && parsed.text !== jcs) return rejected([issue('JCS', '')]);
  const allowEmpty = forExport ? isObject(archiveApproval) : options.allowEmpty === true;
  const { issues, references } = inspectSchema(catalog, allowEmpty);
  if (issues.length) {
    if (issues.every(({ code }) => !['LIMIT', 'SCHEMA_VERSION', 'LOCALE', 'BOOK_ID_SCHEME', 'MAP'].includes(code))) {
      for (const { reading, location, context } of references) resolveReading(reading, corpus, location, context, issues);
      issues.sort(compareLocations);
    }
    return rejected(issues);
  }

  const sha256 = await digest(bytes);
  const corpusSha256 = corpus.corpusSha256;
  if (forExport && catalog.plans.length === 0
    && (archiveApproval.sha256 !== sha256 || archiveApproval.corpusSha256 !== corpusSha256)) {
    return rejected([issue('EMPTY_CATALOG', '/plans')]);
  }

  const plans = await Promise.all(catalog.plans.map(async (plan, index) => {
    const path = '/plans/' + index;
    const planSha256 = await digest(utf8(canonical(plan)));
    const resolved = resolvePlan(plan, corpus, path);
    const editorial = inspectEditorial({
      plan, path, planSha256, resolved, corpus, requireReview: forExport,
      review: isObject(reviews) && Object.hasOwn(reviews, plan.id) ? reviews[plan.id] : undefined,
    });
    return { planId: plan.id, revision: plan.revision, planSha256, days: resolved.days, ...editorial };
  }));

  for (const plan of plans) issues.push(...plan.issues);
  if (forExport || history !== undefined) issues.push(...checkRevisions(plans, history, mode));
  if (forExport && mode === 'rollback' && historicalCatalogSha256 !== sha256) {
    issues.push(issue('ROLLBACK_CATALOG', ''));
  }

  const ok = !hasBlockers(issues);
  return {
    ok, issues, corpusSha256, sha256, byteLength: bytes.byteLength, plans,
    diff: previousCatalog === undefined ? undefined : diffCatalogs(previousCatalog, catalog),
    ...(ok ? { catalog, bytes } : {}),
  };
}

function compareLocations(left, right) {
  const location = /^\/plans\/(\d+)(?:\/days\/(\d+)(?:\/readings\/(\d+))?)?/u;
  const leftIndices = location.exec(left.path);
  const rightIndices = location.exec(right.path);
  for (let position = 1; position <= 3; position += 1) {
    const difference = Number(leftIndices?.[position] ?? -1) - Number(rightIndices?.[position] ?? -1);
    if (difference !== 0) return difference;
  }
  return 0;
}
