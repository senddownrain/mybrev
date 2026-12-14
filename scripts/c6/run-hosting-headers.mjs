// Serves the synthetic chain from the local Hosting Emulator with the active
// firebase.json and with the C6 candidate, and prints what a reader receives.
// Exits 1 if the candidate breaks the A1 contract. No deploy, demo- project.
//   node scripts/c6/run-hosting-headers.mjs      (needs firebase-tools)

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ALIAS, LEGACY_ALIAS, ROOT, deployTree, runSyntheticChain } from './e2e/chain.mjs';
import { HEADERS } from './e2e/hosting-port.mjs';

const self = fileURLToPath(import.meta.url);
const repo = new URL('../../', import.meta.url);
const tree = () => deployTree(runSyntheticChain().releases);

if (process.env.C6_HOSTING_PROBE) {
  const files = tree();
  const object = Object.keys(files).find((path) => path.startsWith(ROOT + 'objects/'));
  const rows = {};
  for (const [name, path] of Object.entries({
    pointer: ROOT + 'current.json', release: Object.keys(files).find((p) => p.startsWith(ROOT + 'releases/')),
    object, missingObject: `${ROOT}objects/${'0'.repeat(64)}.json`,
    missingManifest: `${ROOT}releases/9-${'0'.repeat(64)}.json`,
    legacyAlias: LEGACY_ALIAS, v1Alias: ALIAS,
  })) {
    const response = await fetch(`http://127.0.0.1:15390/${path}`, { redirect: 'manual' });
    const bytes = Buffer.from(await response.arrayBuffer());
    rows[name] = { status: response.status, type: response.headers.get('content-type'),
      cache: response.headers.get('cache-control'), nosniff: response.headers.get('x-content-type-options'),
      shell: bytes.includes('<title>shell</title>'), exact: files[path] ? bytes.equals(files[path]) : null };
  }
  console.table(rows);
  if (process.env.C6_HOSTING_PROBE === 'candidate') {
    const v1Files = ['pointer', 'release', 'object', 'v1Alias'];
    const ok = ['pointer', 'v1Alias'].every((name) => rows[name].cache === HEADERS.pointer)
      && ['missingObject', 'missingManifest'].every((name) => rows[name].status === 404 && !rows[name].shell)
      && ['release', 'object'].every((name) => rows[name].cache === HEADERS.immutable)
      && v1Files.every((name) => rows[name].type === HEADERS.json && rows[name].nosniff === 'nosniff')
      && rows.legacyAlias.cache === 'public, max-age=300, s-maxage=1800'
      && rows.legacyAlias.type === HEADERS.json
      && [...v1Files, 'legacyAlias'].every((name) => rows[name].status === 200 && rows[name].exact);
    if (!ok) process.exit(1);
  }
} else {
  const files = tree();
  for (const [variant, config] of [['active', 'firebase.json'], ['candidate', 'firebase.c6-hosting.json']]) {
    const dir = mkdtempSync(join(tmpdir(), 'c6-hosting-'));
    try {
      const { hosting } = JSON.parse(readFileSync(new URL(config, repo), 'utf8'));
      delete hosting.predeploy;
      writeFileSync(join(dir, 'firebase.json'), JSON.stringify({ hosting, emulators: {
        hosting: { port: 15390, host: '127.0.0.1' }, hub: { port: 15391 }, logging: { port: 15392 }, ui: { enabled: false } } }));
      for (const [path, bytes] of Object.entries({ ...files, 'index.html': '<!doctype html><title>shell</title>' })) {
        mkdirSync(dirname(join(dir, 'dist', path)), { recursive: true });
        writeFileSync(join(dir, 'dist', path), bytes);
      }
      console.log(`== ${variant} (${config})`);
      const run = spawnSync('npx', ['--yes', 'firebase-tools@15.28.1', 'emulators:exec', '--only', 'hosting',
        '--project', 'demo-c6-hosting', `"${process.execPath}" "${self}"`],
      { cwd: dir, stdio: 'inherit', timeout: 120_000, env: { ...process.env, C6_HOSTING_PROBE: variant } });
      if (run.status !== 0) process.exit(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
}
