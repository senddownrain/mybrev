/**
 * Local Content Release V1 fixture server (LOCAL ONLY, never a deploy target).
 * Serves the pinned fixture bytes under /content-release/v1/ with the A1
 * headers, a switchable current.json (N, N+1, N+2) and fault injection.
 * Optionally serves a built Web app (dist/) from the same origin for Chrome runs.
 */
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

// G1 final fixture (synthetic, profile A).
export const DEFAULT_FIXTURE = fileURLToPath(new URL('../../tests/fixtures/content-release-v1/synthetic-c12a/', import.meta.url));
const immutablePath = (fixture, relative) => path.join(fixture, 'hosting', 'content-release', 'v1', relative);
const statePath = (fixture, seq, relative) => path.join(fixture, 'states', String(seq), relative);
const ROOT = '/content-release/v1/';
const SAFE = /^(?:releases\/[1-9]\d*-[a-f0-9]{64}\.json|objects\/[a-f0-9]{64}\.json)$/u;

export async function startFixtureServer({ fixture = DEFAULT_FIXTURE, seq = 1, port = 0, app, log = [] } = {}) {
  const state = { seq, faults: new Map(), gzip: false, pointerOverride: null, overlay: null };
  const requests = log;
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://fixture');
    requests.push({ method: request.method, path: url.pathname, at: Date.now() });
    const send = (status, body, headers = {}) => {
      let payload = typeof body === 'string' ? Buffer.from(body) : body;
      const out = { ...headers };
      if (state.gzip && status === 200 && /json/u.test(out['Content-Type'] || '')
        && /gzip/u.test(request.headers['accept-encoding'] || '')) {
        payload = gzipSync(payload);
        out['Content-Encoding'] = 'gzip';
      }
      response.writeHead(status, { ...out, 'Content-Length': payload.length });
      response.end(request.method === 'HEAD' ? undefined : payload);
    };
    if (url.pathname === '/public-prayers-v1.json') {
      try {
        return send(200, await readFile(statePath(fixture, state.seq, 'public-prayers-v1.json')), {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache, max-age=0, must-revalidate',
        });
      } catch {
        return send(404, 'Not found');
      }
    }
    if (!url.pathname.startsWith(ROOT)) {
      if (!app) return send(404, 'Not found', { 'Content-Type': 'text/plain' });
      return serveApp(app, url.pathname, send);
    }
    const relative = url.pathname.slice(ROOT.length);
    const fault = state.faults.get(relative) ?? state.faults.get('*');
    if (fault) {
      if (fault.type === 'html') return send(200, '<!doctype html><title>SPA</title>', { 'Content-Type': 'text/html; charset=utf-8' });
      if (fault.type === 'status') return send(fault.status, '{}', { 'Content-Type': 'application/json; charset=utf-8', ...fault.headers });
      if (fault.type === 'redirect') return send(302, '', { Location: fault.location });
      if (fault.type === 'reset') { request.socket.destroy(); return undefined; }
      if (fault.type === 'bytes') return send(200, fault.bytes, { 'Content-Type': 'application/json; charset=utf-8' });
    }
    try {
      if (relative === 'current.json') {
        const bytes = state.pointerOverride ?? await readFile(state.overlay?.pointerOverride
          ? path.join(state.overlay.dir, 'content-release/v1/current.json')
          : statePath(fixture, state.seq, 'content-release/v1/current.json'));
        return send(200, bytes, {
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-cache, max-age=0, must-revalidate',
          ETag: `"seq-${state.seq}"`,
        });
      }
      if (relative === 'public-prayers-v1.json') {
        const aliasFile = state.overlay?.aliasOverride
          ? path.join(state.overlay.dir, 'content-release/v1/public-prayers-v1.json')
          : statePath(fixture, state.seq, 'content-release/v1/public-prayers-v1.json');
        return send(200, await readFile(aliasFile), {
          'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-cache, max-age=0, must-revalidate',
        });
      }
      if (!SAFE.test(relative)) return send(404, 'Not found', { 'Content-Type': 'text/plain' });
      if (state.overlay?.removed.has(`content-release/v1/${relative}`)) throw new Error('removed by overlay');
      const overlayFile = state.overlay && path.join(state.overlay.dir, 'hosting/content-release/v1', relative);
      const bytes = await readFile(overlayFile).catch(() => readFile(immutablePath(fixture, relative)));
      return send(200, bytes, {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
    } catch {
      // Firebase Hosting applies the header rules of the path to its 404 too (G7 probe).
      return send(404, 'Not found', { 'Content-Type': 'text/html', 'Cache-Control': 'public, max-age=31536000, immutable' });
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;
  return {
    origin,
    requests,
    setSeq(value) { state.seq = value; state.pointerOverride = null; state.overlay = null; },
    setPointerBytes(bytes) { state.pointerOverride = Buffer.from(bytes); },
    fault(relative, spec) { if (spec) state.faults.set(relative, spec); else state.faults.delete(relative); },
    clearFaults() { state.faults.clear(); },
    /** Apply a G1 negative overlay directory (negative/<id>) on top of its base state; null clears it. */
    async setOverlay(dir) {
      if (!dir) { state.overlay = null; return null; }
      const spec = JSON.parse(await readFile(path.join(dir, 'case.json'), 'utf8'));
      state.seq = Number(spec.base.split('/').at(-1));
      state.pointerOverride = null;
      state.overlay = { dir, removed: new Set(spec.removed), pointerOverride: spec.pointerOverride, aliasOverride: spec.aliasOverride };
      return spec;
    },
    setGzip(value) { state.gzip = value; },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.json': 'application/json',
  '.webmanifest': 'application/manifest+json', '.woff2': 'font/woff2', '.png': 'image/png', '.svg': 'image/svg+xml', '.ico': 'image/x-icon' };

async function serveApp(root, pathname, send) {
  const file = path.join(root, path.normalize(decodeURIComponent(pathname)).replace(/^(\.\.[/\\])+/u, ''));
  try {
    if ((await stat(file)).isFile()) return send(200, await readFile(file), { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  } catch { /* SPA fallback below. */ }
  return send(200, await readFile(path.join(root, 'index.html')), { 'Content-Type': TYPES['.html'] });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const seq = Number(process.argv[2] || 1);
  const server = await startFixtureServer({ seq, port: Number(process.env.PORT || 0), app: process.env.APP_DIST });
  console.log(JSON.stringify({ scope: 'LOCAL ONLY', origin: server.origin, root: ROOT, seq }));
}
