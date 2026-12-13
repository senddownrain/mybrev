// C6 candidate Hosting headers for the mutable V1 files and immutable assets.
// Used only by the local Hosting Emulator; firebase.json itself is unchanged.
//   node scripts/c6/build-hosting-candidate.mjs [--check]
import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { HEADERS } from './e2e/hosting-port.mjs';

const root = new URL('../../', import.meta.url);
const target = new URL('firebase.c6-hosting.json', root);
const rule = (source, cache) => ({ source, headers: [
  { key: 'Content-Type', value: HEADERS.json },
  { key: 'Cache-Control', value: cache },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
] });

export function buildHosting(active) {
  const { hosting } = JSON.parse(active);
  return JSON.stringify({ hosting: { ...hosting, headers: [...hosting.headers,
    rule('/content-release/v1/current.json', HEADERS.pointer),
    rule('/content-release/v1/public-prayers-v1.json', HEADERS.pointer),
    rule('/content-release/v1/@(releases|objects)/*.json', HEADERS.immutable),
  ] } }, null, 2) + '\n';
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const built = buildHosting(await readFile(new URL('firebase.json', root), 'utf8'));
  if (!process.argv.includes('--check')) await writeFile(target, built);
  else if (await readFile(target, 'utf8') !== built) throw new Error('firebase.c6-hosting.json is stale');
}
