import { OPT_IN_STORAGE_KEY, resolveContentReleaseMode } from './mode.mjs';

/** Resolved once per page load; switching modes is an explicit reload. */
export const contentReleaseMode = resolveContentReleaseMode({
  buildMode: import.meta.env.VITE_CONTENT_RELEASE_MODE,
  allowOptIn: import.meta.env.VITE_CONTENT_RELEASE_OPT_IN === '1',
  readOptIn: () => globalThis.localStorage?.getItem(OPT_IN_STORAGE_KEY),
});
export const isContentReleaseV1 = () => contentReleaseMode === 'v1';
