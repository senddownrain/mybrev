// Builds the app in V1 mode with a demo Firebase config, adds G1 coverage
// release 1 and serves both from the Hosting Emulator with the C6 header
// candidate. G2's browser script (#368) then checks headers, 404, redirects,
// the service worker and offline navigation. Needs an RC checkout with #367 and
// #368, Chrome and firebase-tools. LOCAL ONLY: demo- project, no deploy.
//   node scripts/c6/run-hosting-app.mjs

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { coverageTree } from './e2e/chain.mjs';

// The compile-only values of ci.yml: no real project is reachable with them.
const CI_FIREBASE = {
  VITE_FIREBASE_API_KEY: 'ci-build-only-not-a-real-api-key', VITE_FIREBASE_AUTH_DOMAIN: 'demo-mybrev-ci.invalid',
  VITE_FIREBASE_PROJECT_ID: 'demo-mybrev-ci', VITE_FIREBASE_STORAGE_BUCKET: 'demo-mybrev-ci.invalid',
  VITE_FIREBASE_MESSAGING_SENDER_ID: '123456789012', VITE_FIREBASE_APP_ID: '1:123456789012:web:0000000000000000000000',
};
const repo = fileURLToPath(new URL('../../', import.meta.url));
const dir = mkdtempSync(join(tmpdir(), 'c6-hosting-app-'));
const run = (command, args, options) => {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command} exited with ${result.status ?? result.signal}`);
};
try {
  const dist = join(dir, 'dist');
  run(process.execPath, ['--no-deprecation', 'node_modules/vite/bin/vite.js', 'build', '--outDir', dist, '--logLevel', 'warn'], {
    cwd: repo,
    env: { ...process.env, VITE_CONTENT_RELEASE_MODE: 'v1', ...CI_FIREBASE },
  });
  for (const [path, bytes] of Object.entries(coverageTree(1))) {
    mkdirSync(dirname(join(dist, path)), { recursive: true });
    writeFileSync(join(dist, path), bytes);
  }
  const { hosting } = JSON.parse(readFileSync(join(repo, 'firebase.c6-hosting.json'), 'utf8'));
  delete hosting.predeploy;
  writeFileSync(join(dir, 'firebase.json'), JSON.stringify({ hosting, emulators: {
    hosting: { port: 15490, host: '127.0.0.1' }, hub: { port: 15491 }, logging: { port: 15492 }, ui: { enabled: false } } }));
  run('npx', ['--yes', 'firebase-tools@15.28.1', 'emulators:exec', '--only', 'hosting', '--project', 'demo-c6-hosting',
    `"${process.execPath}" "${join(repo, 'scripts/content-release/hosting-acceptance.mjs')}"`], {
    cwd: dir, timeout: 300_000, env: { ...process.env, HOSTING_ORIGIN: 'http://127.0.0.1:15490' },
  });
} finally {
  rmSync(dir, { recursive: true, force: true });
}
