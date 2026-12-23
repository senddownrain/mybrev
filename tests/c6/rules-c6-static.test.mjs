// Offline structural checks for the C6 candidate Rules (no Emulator needed).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { COLLECTIONS } from '../../scripts/content/release-builder/format.mjs';
import { OPEN_COLLECTIONS } from '../../scripts/content/publisher/source-base.mjs';
import { buildCandidate } from '../../scripts/c6/build-candidate-rules.mjs';

const root = new URL('../../', import.meta.url);
const active = await readFile(new URL('firestore.rules', root), 'utf8');
const candidate = await readFile(new URL('rules-candidates/c6/firestore.candidate.rules', root), 'utf8');

const V1 = ['days', 'readings', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums',
  'liturgicalCalendarMeta', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides',
  'liturgicalOrdoNotes', 'prayers', 'prayerCategories'];

function listIn(source, fn) {
  const body = source.slice(source.indexOf(`function ${fn}(`));
  const list = body.slice(body.indexOf('['), body.indexOf(']') + 1);
  return [...list.matchAll(/'([A-Za-z0-9_]+)'/gu)].map((m) => m[1]);
}
function literalTopLevelMatches(source) {
  return [...source.matchAll(/^ {4}match \/([A-Za-z][A-Za-z0-9_]*)\//gmu)].map((m) => m[1]);
}

test('the freeze covers every collection the Publisher projects', () => {
  // After the reservation the Publisher no longer rereads the whole catalog and relies on this list.
  assert.deepEqual([...V1].sort(), [...COLLECTIONS]);
});

test('Rules leave open exactly the collections the Publisher always reads live', () => {
  const exceptions = [...candidate.matchAll(/collection == '(\w+)' \|\| !clientWritesClosed\(\)/gu)].map((m) => m[1]);
  assert.deepEqual(exceptions, [...OPEN_COLLECTIONS]);
});

test('candidate is exactly the generator output of the active rules', () => {
  assert.equal(candidate, buildCandidate(active));
});

test('active firestore.rules is untouched by the candidate work', () => {
  assert.doesNotMatch(active, /C6 CANDIDATE|contentReleaseControl/u);
});

test('every candidate change is marked and nothing else differs', () => {
  const a = new Set(active.split('\n'));
  let inBlock = false;
  for (const line of candidate.split('\n')) {
    if (line.includes('BEGIN C6 CANDIDATE')) inBlock = true;
    const ok = inBlock || a.has(line) || line.includes('C6 CANDIDATE')
      || /^ {4,}(match \/contentReleaseControl\/writers \{|allow get: if isAdmin\(\);|\}|&& \(!publicationFrozenCollection\(collection\) \|\| \(directEditorialWritesOpen\(\)|&& \(collection == 'liturgicalYearOverrides' \|\| !clientWritesClosed\(\)\)\)\);|'novenaDefinitions', 'novenaDrafts',|allow get: if !explicitlyRuled\(collection\) && isAdmin\(\);)$/u.test(line);
    assert.ok(ok, `unmarked candidate line: ${line}`);
    if (line.includes('END C6 CANDIDATE')) inBlock = false;
  }
});

for (const [label, source] of [['active', active], ['candidate', candidate]]) {
  test(`${label}: every literal top-level match is excluded from both catch-alls (no OR widening)`, () => {
    const ruled = new Set(listIn(source, 'explicitlyRuled'));
    for (const name of literalTopLevelMatches(source)) {
      assert.ok(ruled.has(name), `${name} has its own match block but is not in explicitlyRuled()`);
    }
    for (const name of ['protectedPrayers', 'protectedCategories']) assert.ok(ruled.has(name));
  });
  test(`${label}: no protected namespace is a public content collection`, () => {
    const pub = new Set(listIn(source, 'publicContentCollection'));
    for (const name of listIn(source, 'explicitlyRuled')) assert.ok(!pub.has(name), name);
  });
  test(`${label}: both priestProtected* legacy exceptions keep their grant reads (D9 blocked)`, () => {
    for (const name of ['priestProtectedPrayers', 'priestProtectedCategories']) {
      assert.match(source, new RegExp(`match /${name}/\\{id\\} \\{\\n {6}allow read: if isAdmin\\(\\) \\|\\| hasGrant\\(\\);`, 'u'));
    }
  });
}

test('candidate barrier covers all 13 V1 collections and the legacy patch index', () => {
  const frozen = new Set(listIn(candidate, 'publicationFrozenCollection'));
  for (const name of V1.filter((n) => !['prayers', 'prayerCategories'].includes(n))) assert.ok(frozen.has(name), name);
  assert.ok(frozen.has('contentManifest'));
  // prayers/prayerCategories (and the priestProtected* mirrors) are written through contentWrite().
  const contentWrite = candidate.slice(candidate.indexOf('function contentWrite()'), candidate.indexOf('function legacyAccessFields()'));
  assert.match(contentWrite, /directEditorialWritesOpen\(\)/u);
  for (const name of ['prayers', 'prayerCategories', 'priestProtectedPrayers', 'priestProtectedCategories']) {
    const block = candidate.slice(candidate.indexOf(`match /${name}/{id} {`));
    assert.match(block.slice(0, block.indexOf('\n    }')), /contentWrite\(\)/u, name);
  }
});

test('candidate keeps public V1 reads and list policy identical to active (D9 not applied)', () => {
  assert.deepEqual(listIn(candidate, 'publicContentCollection'), listIn(active, 'publicContentCollection'));
  const policy = (s) => s.slice(s.indexOf('function publicListAllowed('), s.indexOf('match /{collection}/{document} {'));
  assert.equal(policy(candidate), policy(active));
  assert.match(candidate, /let restrictPublicLists = false;/u);
});
