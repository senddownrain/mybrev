// Local Hosting port: serves an exact-byte tree on 127.0.0.1 with the A1
// contract headers. Faults are injected per path for negative scenarios.
// This models Firebase Hosting behaviour that matters to readers; it is NOT a
// proof of the real Hosting configuration (firebase.json headers stay with
// G2/G5 and must be checked on the actual preview/live channel).

import { createServer } from 'node:http';
import { createHash } from 'node:crypto';

export const HEADERS = {
  pointer: 'no-cache, max-age=0, must-revalidate',
  immutable: 'public, max-age=31536000, immutable',
  json: 'application/json; charset=utf-8',
};

export async function startHostingPort(initialTree, { spaFallback = false } = {}) {
  let tree = initialTree;
  const faults = new Map();
  const log = [];
  const server = createServer((req, res) => {
    const path = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\//u, '');
    log.push(path);
    const fault = faults.get(path);
    let bytes = tree[path];
    if (fault === 'missing') bytes = undefined;
    if (bytes && fault === 'corrupt') {
      bytes = Buffer.from(bytes);
      bytes[Math.floor(bytes.length / 2)] ^= 0x01;
    }
    if (!bytes) {
      if (spaFallback) {
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end('<!doctype html><html><body>app shell</body></html>');
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' });
        res.end('not found');
      }
      return;
    }
    const etag = '"' + createHash('sha256').update(bytes).digest('hex').slice(0, 32) + '"';
    const pointerLike = path.endsWith('current.json') || !path.startsWith('content-release/');
    if (req.headers['if-none-match'] === etag) {
      res.writeHead(304, { ETag: etag });
      res.end();
      return;
    }
    res.writeHead(200, {
      'Content-Type': HEADERS.json,
      'Cache-Control': pointerLike ? HEADERS.pointer : HEADERS.immutable,
      ETag: etag,
      'Content-Length': bytes.length,
    });
    res.end(bytes);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    base: `http://127.0.0.1:${port}/`,
    log,
    deploy(next) { tree = next; faults.clear(); },
    fault(path, kind) { if (kind) faults.set(path, kind); else faults.delete(path); },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
