import { check, ContentReleaseError, ERR, TRUST_ROOT } from './format.mjs';

const SAFE_PATH = /^(?:current\.json|releases\/[1-9]\d*-[a-f0-9]{64}\.json|objects\/[a-f0-9]{64}\.json)$/u;

/**
 * HTTPS transport bound to one trusted origin under /content-release/v1/.
 * Bytes are read from the stream with a hard cap before any parse. Redirects,
 * HTML (SPA rewrite), non-200 and foreign response URLs are rejected.
 * Identical in-flight GETs are shared.
 */
export function createTransport({ origin, fetchImpl = globalThis.fetch?.bind(globalThis), onRequest = () => {} } = {}) {
  const base = new URL(TRUST_ROOT, origin);
  check(base.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(base.hostname), ERR.transport,
    'Content release origin must be HTTPS');
  const inflight = new Map();

  async function read(path, { maxBytes, revalidate = false, reload = false, signal } = {}) {
    check(SAFE_PATH.test(path), ERR.transport, 'Unsafe content release path');
    const url = new URL(path, base);
    let response;
    try {
      onRequest({ path, revalidate });
      response = await fetchImpl(url.href, {
        method: 'GET',
        redirect: 'error',
        credentials: 'omit',
        // The pointer is revalidated (ETag/304 by the HTTP cache); immutable
        // objects use the normal HTTP cache and then IndexedDB.
        cache: revalidate ? 'no-cache' : reload ? 'reload' : 'default',
        headers: { Accept: 'application/json' },
        signal,
      });
    } catch (cause) {
      throw new ContentReleaseError(ERR.transport, `Network error for ${path}`, { cause: String(cause?.message || cause) });
    }
    check(!response.redirected && response.type !== 'opaqueredirect', ERR.redirect, 'Redirected content release response');
    if (response.url) check(response.url === url.href, ERR.redirect, 'Foreign response URL');
    if (response.status === 404) throw new ContentReleaseError(ERR.missing, `Missing ${path}`);
    check(response.status === 200, ERR.http, `HTTP ${response.status} for ${path}`);
    const type = response.headers.get('content-type') || '';
    check(/^application\/json(?:\s*;|$)/iu.test(type), ERR.contentType, `Unexpected content type for ${path}`);
    const declared = Number(response.headers.get('content-length'));
    // Content-Length describes encoded bytes; it only bounds identity responses.
    if (!response.headers.get('content-encoding') && Number.isFinite(declared) && declared > maxBytes) {
      throw new ContentReleaseError(ERR.oversize, `Oversized ${path}`);
    }
    return readCapped(response, maxBytes, path);
  }

  return {
    base: base.href,
    fetchBytes(path, options) {
      const key = `${path}\u0000${options?.revalidate ? 1 : options?.reload ? 2 : 0}`;
      if (!inflight.has(key)) inflight.set(key, read(path, options).finally(() => inflight.delete(key)));
      return inflight.get(key);
    },
  };
}

async function readCapped(response, maxBytes, path) {
  if (!response.body?.getReader) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    check(bytes.byteLength <= maxBytes, ERR.oversize, `Oversized ${path}`);
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      reader.cancel().catch(() => {});
      throw new ContentReleaseError(ERR.oversize, `Oversized ${path}`);
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
