// Release-window scenario on the Firestore Emulator with the candidate Rules.
// Needs #363, #368 and #370 on the branch, Java 21 and the pinned git objects
// (full clone).
//   node scripts/c6/run-release-window.mjs

import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { prepareFixtureFiles } from '../content/publisher/emulator-fixture.mjs';

prepareFixtureFiles();
const run = spawnSync('npx', ['--yes', 'firebase-tools@15.28.1', 'emulators:exec', '--config', 'firebase.c6-candidate.json',
  '--only', 'firestore', '--project', 'demo-c12b-window', 'node --test --test-reporter=tap tests/c6/release-window.emulator.test.mjs'],
{ cwd: fileURLToPath(new URL('../../', import.meta.url)), stdio: 'inherit' });
process.exit(run.status ?? 1);
