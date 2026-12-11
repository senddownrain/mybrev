import { buildPublicPrayerCatalog } from '../publicPrayerCatalog.mjs';

/**
 * Legacy-shaped public prayer catalogue from ONE verified generation: prayers,
 * categories, category comments and public tag assignments share the manifest.
 * Equals the `/public-prayers-v1.json` alias of the same release (C3 rule).
 */
export async function prayerCatalogFromGeneration(generation) {
  const [prayers, categories] = await Promise.all([generation.all('prayers'), generation.all('prayerCategories')]);
  const catalog = buildPublicPrayerCatalog({
    prayers, categories, tagRevision: generation.manifest.catalogTagRevision,
  }, generation.manifest.publishedAt);
  return { ...catalog, releaseSeq: generation.releaseSeq, contentVersion: generation.contentVersion };
}
