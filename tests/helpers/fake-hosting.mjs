/** In-memory Firebase Hosting behind the real transport: versions, uploads, one live channel and its CDN. */
import { gunzipSync, gzipSync } from 'node:zlib';
import { sha256 } from '../../scripts/content/publisher/canonical.mjs';
import { createHostingTransport } from '../../scripts/content/publisher/hosting-live.mjs';

const hashed = (bytes) => sha256(gzipSync(bytes, { level: 9 }));

export function openFakeHosting(site, { siteId = 'demo-hosting', config = { cleanUrls: true } } = {}) {
  const root = `sites/${siteId}`;
  const blob = new Map(Object.values(site).map((bytes) => [hashed(bytes), bytes]));
  const versions = new Map([['base', { name: `${root}/versions/base`, status: 'FINALIZED', config,
    files: Object.fromEntries(Object.entries(site).map(([path, bytes]) => ['/' + path, hashed(bytes)])) }]]);
  let release = { name: `${root}/channels/live/releases/base`, version: { name: `${root}/versions/base` } };
  /** `onActivate(count)` may throw: the release is live, but its answer is lost. */
  const behavior = { activations: 0, onActivate: () => {} };
  const reply = (data, status = 200) => new globalThis.Response(data === undefined ? null : Buffer.isBuffer(data) ? data : JSON.stringify(data), { status });
  const live = () => versions.get(release.version.name.split('/').at(-1));

  async function request(url, options) {
    const { pathname, searchParams, hostname } = new URL(url);
    if (hostname === `${siteId}.web.app`) { const hash = live().files[pathname]; return hash ? reply(blob.get(hash)) : reply(undefined, 404); }
    if (hostname.startsWith('upload-')) { blob.set(pathname.split('/').at(-1), gunzipSync(options.body)); return reply({}); }
    const path = pathname.replace(/^\/v1beta1\//u, '');
    if (path === `${root}/channels/live`) return reply({ name: path, url: `https://${siteId}.web.app`, release });
    if (path.endsWith('/releases')) {
      behavior.activations += 1;
      release = { name: `${path}/r${behavior.activations}`, version: { name: searchParams.get('versionName') }, message: JSON.parse(options.body).message };
      behavior.onActivate(behavior.activations);
      return reply(release);
    }
    if (path === `${root}/versions`) {
      const version = { name: `${path}/v${versions.size}`, status: 'CREATED', config: JSON.parse(options.body).config, files: {} };
      versions.set(`v${versions.size}`, version);
      return reply(version);
    }
    const [, id, suffix] = /\/versions\/([^/:]+)(.*)$/u.exec(path);
    const version = versions.get(id);
    if (suffix === ':populateFiles') {
      const { files } = JSON.parse(options.body);
      Object.assign(version.files, files);
      return reply({ uploadUrl: `https://upload-firebasehosting.googleapis.com/upload/${version.name}/files`,
        uploadRequiredHashes: [...new Set(Object.values(files))].filter((hash) => !blob.has(hash)) });
    }
    if (suffix === '/files') return reply({ files: Object.keys(version.files).sort().map((file) => ({ path: file, hash: version.files[file], status: 'ACTIVE' })) });
    if (options.method === 'PATCH') version.status = 'FINALIZED';
    return reply({ ...version, fileCount: String(Object.keys(version.files).length) });
  }
  return {
    behavior,
    open: async () => createHostingTransport({ target: { siteId, channel: 'live' }, bearer: async () => 'token', request }),
    files: () => Object.fromEntries(Object.entries(live().files).map(([path, hash]) => [path.slice(1), blob.get(hash)])),
    config: () => live().config,
  };
}
