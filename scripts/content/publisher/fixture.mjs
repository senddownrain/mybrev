import { canonical, digest, exactKeys, requireCondition, sha256 } from './canonical.mjs';

export const ENVIRONMENT = 'local-fixture';
export const POLICY_VERSION = 'c2-test-only-v1';
export const GUARD_VERSION = 'fixture-exclusion-v1';
export const CONTRACT_VERSION = 'c3-fixture-v1';
export const DAY = 'days/fixture-day';
export const CALENDAR = 'liturgicalCalendarMeta/fixture-calendar';
export const FIELDS = Object.freeze({ [DAY]: 'laudesAnt1', [CALENDAR]: 'notesRevision' });

// Decoded synthetic day from A1, with the two exact test values for C2.
const ANT1 = '<p>Сінтэтычны антыфон. Першая версія.</p>';
const ANT2 = '<p>Сінтэтычны антыфон. Другая версія.</p>';
const PS1 = '<p>Сінтэтычны псальм для праверкі дамовы.</p>';
const GUARD_SOURCES = ['priestProtectedCategories', 'priestProtectedPrayers', 'protectedCategories', 'protectedPrayers'];
const positiveInt = (value) => Number.isSafeInteger(value) && value > 0;
const FILE_PATH = 'fixture-content.json';
const MANIFEST_PATH = 'fixture-manifest.json';

// Test-only checker. The publisher selects the profile and never uses transformed bytes.
export function checkContent(input, context) {
  const ok = context.profile === 'liturgical' && context.stage === 'publish' && input.type === 'html'
    && ((input.path === DAY + '/laudesAnt1' && [ANT1, ANT2].includes(input.value))
      || (input.path === DAY + '/laudesPs1' && input.value === PS1));
  return { ok, policyVersion: POLICY_VERSION, diagnostics: ok ? [] : [{ code: 'fixture-content' }] };
}

export function validateValue(path, value) {
  requireCondition(path === DAY ? [ANT1, ANT2].includes(value)
    : path === CALENDAR && Number.isSafeInteger(value) && value >= 0 && value <= 99,
  'Field value is outside the synthetic profile');
}

export function validateProjection(documents, checker) {
  requireCondition(typeof checker === 'function', 'Required content validator is unavailable');
  requireCondition(exactKeys(documents, Object.keys(FIELDS)), 'Fixture document inventory mismatch');
  for (const [path, field] of Object.entries(FIELDS)) {
    const record = documents[path];
    requireCondition(exactKeys(record, ['revision', 'data']) && positiveInt(record.revision),
      'Invalid document revision');
    validateValue(path, record.data?.[field]);
  }
  const day = documents[DAY].data;
  const calendar = documents[CALENDAR].data;
  requireCondition(exactKeys(day, ['id', '_date', 'laudesAnt1', 'laudesPs1'])
    && day.id === 'fixture-day' && day._date === '09.12' && day.laudesPs1 === PS1
    && exactKeys(calendar, ['id', 'notesRevision', 'revision', 'schemaVersion'])
    && calendar.id === 'fixture-calendar' && calendar.revision === 1 && calendar.schemaVersion === 1,
  'Fixture public field allowlist mismatch');
  for (const field of ['laudesAnt1', 'laudesPs1']) {
    const result = checker({ type: 'html', value: day[field], path: DAY + '/' + field },
      { profile: 'liturgical', stage: 'publish' });
    requireCondition(result?.ok === true && result.policyVersion === POLICY_VERSION,
      'Content policy rejected the fixture or returned an unknown version');
  }
}

export function validateGuards(guards) {
  requireCondition(exactKeys(guards, ['complete', 'version', 'accessRevision', 'tagRevision', 'exclusions'])
    && guards.complete === true && guards.version === GUARD_VERSION
    && positiveInt(guards.accessRevision) && positiveInt(guards.tagRevision)
    && exactKeys(guards.exclusions, GUARD_SOURCES)
    && Object.values(guards.exclusions).every((rows) => Array.isArray(rows) && rows.length === 0),
  'Missing or invalid fixture exclusion guards');
}

export function projection(documents) {
  return Object.fromEntries(Object.keys(FIELDS).map((path) => [path, documents[path].data]));
}

// Temporary C3 port. Bytes come from the provider. The publisher hashes them
// and seals the resulting path/bytes/sha256 descriptors and manifest identity.
export function fixtureArtifacts({ documents, release }) {
  const content = canonical(projection(documents));
  const manifest = canonical({ contractVersion: CONTRACT_VERSION, ...release, content: describe(FILE_PATH, content) });
  return { contractVersion: CONTRACT_VERSION, manifest, objects: { [FILE_PATH]: content } };
}

const describe = (path, content) => ({ path, bytes: Buffer.byteLength(content), sha256: sha256(content) });

export function artifactIndex(bundle, documents, release) {
  requireCondition(exactKeys(bundle, ['contractVersion', 'manifest', 'objects'])
    && bundle.contractVersion === CONTRACT_VERSION
    && exactKeys(bundle.objects, [FILE_PATH])
    && typeof bundle.manifest === 'string' && bundle.manifest.isWellFormed()
    && typeof bundle.objects[FILE_PATH] === 'string', 'Fixture artifact contract mismatch');
  const content = bundle.objects[FILE_PATH];
  requireCondition(content === canonical(projection(documents)), 'Artifact does not match public content');
  const objects = [describe(FILE_PATH, content)];
  requireCondition(bundle.manifest === canonical({ contractVersion: CONTRACT_VERSION, ...release, content: objects[0] }),
    'Artifact manifest does not describe the candidate');
  return { contractVersion: bundle.contractVersion, manifest: describe(MANIFEST_PATH, bundle.manifest), objects };
}

export function fixtureSnapshot(stateId) {
  const documents = {
    [DAY]: { revision: 1, data: { id: 'fixture-day', _date: '09.12', laudesAnt1: ANT1, laudesPs1: PS1 } },
    [CALENDAR]: { revision: 1, data: { id: 'fixture-calendar', notesRevision: 0, revision: 1, schemaVersion: 1 } },
  };
  const release = { releaseSeq: 1, parent: null, restoresReleaseSeq: null };
  const bundle = fixtureArtifacts({ documents, release });
  return {
    stateId,
    legacy: {
      revision: 1,
      documents,
      guards: {
        complete: true, version: GUARD_VERSION, accessRevision: 1, tagRevision: 1,
        exclusions: Object.fromEntries(GUARD_SOURCES.map((name) => [name, []])),
      },
      manifest: { revision: 1, sha256: digest(projection(documents)) },
    },
    cdn: { release, bundle },
    lastReservedSeq: release.releaseSeq,
  };
}
