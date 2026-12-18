// Public, immutable exports only. No Firebase credentials or Firestore client.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { gunzipSync } from 'node:zlib';
import { parseArgs } from 'node:util';
import * as canonicalApi from '../content/publisher/canonical.mjs';
import { verifyCandidateSync } from '../content/release-builder/verify.mjs';
import { APP_CONTENT_COLLECTIONS, decodeCollection, validateCollection } from '../content/lib/app-content.mjs';
import { buildPublicPrayerCatalog } from '../../src/utils/publicPrayerCatalog.mjs';

export const pin = { releaseSeq: 1, schemaVersion: 1, manifest: {
  bytes: 20072, sha256: '8476925833a818021dad7cd634689bc6eadd4b9b5a66af0690e293fe980a2c21',
} };
// ibreviarybyapp 78600554, assets/content, only collections outside V1.
const extras = {
  songs: 'AE6DE0A3E1D331D98E4C672973DA9A7316EBF12A94CDF4D12F43F1FCE7D8510D',
  compendium: '2634BDA61B5FC3790DEEA052C46266957CC7664D700CA9F974DF785BA67E44C4',
  compendiumMeta: '28F0080300B6C2C6234FA45E7CC236AEA272B62CADB0B8CA4481286BB079D176',
  novenaDefinitions: '741E41D2D9078B425F3349F9B6FAAEA619FAB7F7D90444EADA7F842E23F40C71',
};
export const hash = bytes => createHash('sha256').update(bytes).digest('hex');
export const cdn = 'content-release/v1/';

export async function download(root, origin) {
  async function get(path, ref) {
    const file = join(root, path);
    if (existsSync(file) && hash(readFileSync(file)) === ref.sha256) return;
    const r = await fetch(origin + cdn + path, { redirect: 'error', signal: AbortSignal.timeout(60000) });
    assert.equal(r.status, 200, path);
    const bytes = Buffer.from(await r.arrayBuffer());
    assert.equal(hash(bytes), ref.sha256);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, bytes);
  }
  const path = 'releases/' + pin.releaseSeq + '-' + pin.manifest.sha256 + '.json';
  await get(path, pin.manifest);
  const m = JSON.parse(readFileSync(join(root, path)));
  const queue = [...Object.values(m.collections).flatMap(c => c.objects), m.lookup];
  await Promise.all(Array.from({ length: 5 }, async () => {
    while (queue.length) {
      const o = queue.pop();
      await get('objects/' + o.sha256 + '.json', o);
    }
  }));
}

export function snapshot(root, bundle) {
  const pointerBytes = Buffer.from(canonicalApi.canonical(pin));
  const files = new Map([[cdn + 'current.json', pointerBytes]]);
  const read = path => {
    const data = readFileSync(join(root, path));
    files.set(cdn + path, data);
    return data;
  };
  const { records, manifest } = verifyCandidateSync({ read, pointerBytes, canonicalApi, partitionProfile: 'A' });
  const rows = name => [...records[name].keys()].sort().map(id => records[name].get(id));
  const alias = buildPublicPrayerCatalog({ prayers: rows('prayers'), categories: rows('prayerCategories'),
    tagRevision: manifest.catalogTagRevision }, manifest.publishedAt);
  files.set('public-prayers-v1.json', Buffer.from(canonicalApi.canonical(alias) + '\n'));
  for (const [name, digest] of Object.entries(extras)) {
    const raw = readFileSync(join(bundle, name + '.json.gz'));
    assert.equal(hash(raw), digest.toLowerCase(), name);
    const data = JSON.parse(gunzipSync(raw));
    assert.equal(data.collection, name);
    records[name] = new Map(Object.entries(decodeCollection(data)));
    assert.equal(validateCollection(name, [...records[name].values()]).length, 0, name);
  }
  assert.deepEqual(Object.keys(records).sort(), [...APP_CONTENT_COLLECTIONS].sort());
  return { records, files, manifest };
}

export const { values: options } = parseArgs({ options: {
  snapshot: { type: 'string', default: 'outputs/dev-snapshot' },
  bundle: { type: 'string', default: '../ibreviarybyapp/assets/content' },
  fetch: { type: 'boolean' }, apply: { type: 'boolean' }, site: { type: 'boolean' },
} });
