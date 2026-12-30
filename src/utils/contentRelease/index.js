/**
 * Browser entry for Content Release V1 (C4). Loaded only in `v1` mode.
 * Public CDN reads carry no App Check/Auth and never touch Firestore.
 */
import { publicPrayersActivated } from '../../services/prayerCatalogRevision.js';
import { createContentCacheStorage } from '../contentCacheStorage.js';
import { createContentReleaseClient } from './client.mjs';
import { isContentReleaseV1 } from './activeMode.js';
import { prayerCatalogFromGeneration } from './prayerCatalog.mjs';
import { createTransport } from './transport.mjs';

export { contentReleaseMode, isContentReleaseV1 } from './activeMode.js';

let client;
export function getContentReleaseClient() {
  if (!isContentReleaseV1()) return null;
  if (client) return client;
  client = createContentReleaseClient({
    transport: createTransport({ origin: globalThis.location.origin }),
    storage: createContentCacheStorage(`mybrev-content-release-v1-${import.meta.env.VITE_FIREBASE_PROJECT_ID || 'unconfigured'}`),
    enabled: isContentReleaseV1,
    warmWindow: async (generation, dates) => (await import('./warmWindow.js')).warmLiturgicalWindow(generation, dates),
    onEvent: (event) => {
      if (event.type === 'activated') publicPrayersActivated();
      if (event.type === 'activated' || event.type === 'local-corruption') console.info('[ContentRelease]', event);
    },
  });
  client.subscribe(publicPrayersActivated);
  return client;
}

let updating = null;
const RETRY_MS = [30_000, 120_000, 600_000];
/** One update at a time per tab; failures keep the previous verified generation. */
export function updateContentRelease({ attempt = 0 } = {}) {
  const current = getContentReleaseClient();
  if (!current) return Promise.resolve({ status: 'disabled' });
  updating ??= current.update().catch((error) => {
    if (error.code === 'unsupported-version') {
      // Not damage: the release needs a newer app. Retrying cannot help.
      console.warn('[ContentRelease] release needs a newer reader; previous generation kept');
      return { status: 'reader-update-required', code: error.code };
    }
    console.warn('[ContentRelease] update failed; previous generation kept:', error.code || error.message);
    if (attempt < RETRY_MS.length && globalThis.navigator?.onLine !== false) {
      globalThis.setTimeout(() => updateContentRelease({ attempt: attempt + 1 }), RETRY_MS[attempt]);
    }
    return { status: 'failed', code: error.code };
  }).finally(() => { updating = null; });
  return updating;
}

let pinned = null;
/**
 * Pin the active generation (decoded shards are shared while it stays active).
 * A first visit reads the published, equally verified manifest directly and does
 * not wait for the offline window; `updateContentRelease` installs that later.
 * There is no Firestore fallback in either case.
 */
export async function openContentRelease() {
  const current = getContentReleaseClient();
  if (!current) throw Object.assign(new Error('Content release V1 is disabled'), { code: 'disabled' });
  let active;
  try {
    active = await current.active();
  } catch (error) {
    // Unreadable storage is not an empty device: keep what this page pinned;
    // otherwise the published release can still be read while online.
    if (pinned) return pinned.promise;
    if (globalThis.navigator?.onLine === false) throw error;
  }
  const key = active?.manifestSha ?? 'published';
  if (pinned?.key !== key) {
    const entry = { key, promise: active ? current.open() : current.openPublished() };
    entry.promise.catch(() => { if (pinned === entry) pinned = null; });
    pinned = entry;
  }
  return pinned.promise;
}

let catalogMemo = null;
/** Public prayer catalogue of the active generation (memoised per manifest). */
export async function readContentReleasePrayerCatalog() {
  const generation = await openContentRelease();
  if (catalogMemo?.manifestSha !== generation.manifestSha) {
    catalogMemo = { manifestSha: generation.manifestSha, promise: prayerCatalogFromGeneration(generation) };
    catalogMemo.promise.catch(() => { catalogMemo = null; });
  }
  return catalogMemo.promise;
}
