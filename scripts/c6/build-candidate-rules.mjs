// C6 candidate Firestore Rules — derived from the ACTIVE firestore.rules by a
// small set of exact, single-occurrence text patches. Nothing here is deployed
// and the active file is never modified.
//
//   node scripts/c6/build-candidate-rules.mjs          # write candidate
//   node scripts/c6/build-candidate-rules.mjs --check  # fail if stale
//
// The candidate adds one writer barrier for public V1 editorial content:
// `contentReleaseControl/writers`. The trusted Publisher and coordinated
// writers update it through the Admin SDK. A missing document, or a valid open
// barrier, keeps today's editor behaviour, so the candidate is backward
// compatible until the barrier is used. Anything else fails closed. Path and
// schema belong to C1.2b (#370 REVISION_BARRIER.md). The optional marker
// `contentReleaseControl/clients` closes direct client writes for good; without it
// the candidate behaves exactly like the Rules released on 2026-12-23.

import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const activePath = root + 'firestore.rules';
const candidatePath = root + 'rules-candidates/c6/firestore.candidate.rules';

const BARRIER_FUNCTIONS = `    // BEGIN C6 CANDIDATE — not deployed. One barrier for direct writes to public
    // V1 editorial content and legacy patch indexes. The trusted Publisher and
    // coordinated writers update contentReleaseControl/writers via Admin SDK. A missing
    // document or a valid open C1.2b barrier keeps the current editor paths.
    function publicationFrozenCollection(name) {
      return name in [
        'days', 'readings', 'liturgicalTemplates', 'liturgicalProperTexts',
        'invitatoriums', 'completoriums', 'liturgicalCalendarMeta',
        'liturgicalCelebrations', 'liturgicalDioceseOverrides',
        'liturgicalYearOverrides', 'liturgicalOrdoNotes', 'contentManifest'
      ];
    }
    function directEditorialWritesOpen() {
      let barrier = get(/databases/$(database)/documents/contentReleaseControl/writers);
      return barrier == null || (
        barrier.data.keys().hasAll(['schemaVersion', 'revision', 'fence', 'directWritesFrozen', 'owner'])
        && barrier.data.keys().hasOnly(['schemaVersion', 'revision', 'fence', 'directWritesFrozen', 'owner'])
        && barrier.data.schemaVersion == 1
        && barrier.data.revision is int && barrier.data.revision >= 0
        && barrier.data.revision <= 9007199254740991
        && barrier.data.fence is int && barrier.data.fence >= 0
        && barrier.data.fence <= 9007199254740991
        && barrier.data.directWritesFrozen == false && barrier.data.owner == null);
    }
    // While contentReleaseControl/clients exists, published texts change only through the Publisher
    // and trusted writers. That lets the Publisher trust its last verified copy instead of a scan.
    // Year overrides keep their direct editor: the Publisher always reads them live.
    function clientWritesClosed() {
      return exists(/databases/$(database)/documents/contentReleaseControl/clients);
    }
    // END C6 CANDIDATE
`;

const patches = [
  {
    why: 'barrier helpers',
    find: '    match /admins/{uid} { allow read: if own(uid); allow write: if false; }\n',
    replace: (s) => BARRIER_FUNCTIONS + s,
  },
  {
    why: 'prayers/categories/priestProtected* writers honour the barrier',
    find: '      return isAdmin()\n        && legacyCatalogEditing()\n        && !exists(/databases/$(database)/documents/priestContentControl/prayerTags)\n',
    replace: () => '      return isAdmin()\n        && legacyCatalogEditing()\n        && directEditorialWritesOpen() && !clientWritesClosed() // C6 CANDIDATE\n        && !exists(/databases/$(database)/documents/priestContentControl/prayerTags)\n',
  },
  {
    why: 'catalog version bump honours the barrier',
    find: '    match /priestContentControl/state {\n      allow read: if isAdmin();\n      allow create, update: if isAdmin() && legacyCatalogEditing()\n',
    replace: () => '    match /priestContentControl/state {\n      allow read: if isAdmin();\n      allow create, update: if isAdmin() && legacyCatalogEditing() && directEditorialWritesOpen() // C6 CANDIDATE\n',
  },
  {
    why: 'barrier document is explicitly ruled (no catch-all overlap)',
    find: "        'novenaDefinitions', 'novenaDrafts'];\n",
    replace: () => "        'novenaDefinitions', 'novenaDrafts',\n        'contentReleaseControl']; // C6 CANDIDATE\n",
  },
  {
    why: 'barrier document: admin get only, never a client write',
    find: '    match /novenaDefinitions/{id} {\n',
    replace: (s) => '    // C6 CANDIDATE: editors may see that a publication window is open.\n    match /contentReleaseControl/writers {\n      allow get: if isAdmin();\n    }\n' + s,
  },
  {
    why: 'admin catch-all write closes during the publication window',
    find: '      allow get, write: if !explicitlyRuled(collection) && isAdmin();\n',
    replace: () => '      allow get: if !explicitlyRuled(collection) && isAdmin();\n      allow write: if !explicitlyRuled(collection) && isAdmin() // C6 CANDIDATE\n        && (!publicationFrozenCollection(collection) || (directEditorialWritesOpen()\n          && (collection == \'liturgicalYearOverrides\' || !clientWritesClosed())));\n',
  },
];

export function buildCandidate(active) {
  let out = active;
  for (const { why, find, replace } of patches) {
    const count = out.split(find).length - 1;
    if (count !== 1) throw new Error(`C6 patch "${why}" matched ${count} times; active rules changed — review the patch`);
    out = out.replace(find, replace(find));
  }
  return out;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const candidate = buildCandidate(await readFile(activePath, 'utf8'));
  if (process.argv.includes('--check')) {
    const current = await readFile(candidatePath, 'utf8').catch(() => '');
    if (current !== candidate) {
      console.error('rules-candidates/c6/firestore.candidate.rules is stale: run node scripts/c6/build-candidate-rules.mjs');
      process.exit(1);
    }
    console.log('C6 candidate rules are up to date with firestore.rules');
  } else {
    await writeFile(candidatePath, candidate);
    console.log('Wrote', candidatePath);
  }
}
