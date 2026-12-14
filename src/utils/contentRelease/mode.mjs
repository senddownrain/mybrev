/**
 * Explicit Content Release migration mode. Default is `legacy`: the V1 client
 * is not loaded and makes no requests. `v1` switches ONLY the migrated public
 * surfaces to the verified CDN generation, with no hidden Firestore fallback.
 * Rollback is the same explicit switch back to `legacy` (build env or, where a
 * build allows it, the tester opt-in key). Both paths never deliver the same
 * surface at once.
 */
export const CONTENT_RELEASE_MODES = Object.freeze(['legacy', 'v1']);
export const OPT_IN_STORAGE_KEY = 'mybrev.contentRelease.mode';

export function resolveContentReleaseMode({ buildMode, allowOptIn = false, readOptIn = () => null } = {}) {
  const base = CONTENT_RELEASE_MODES.includes(buildMode) ? buildMode : 'legacy';
  if (!allowOptIn) return base;
  let requested = null;
  try { requested = readOptIn(); } catch { /* Storage unavailable: keep the build mode. */ }
  return CONTENT_RELEASE_MODES.includes(requested) ? requested : base;
}
