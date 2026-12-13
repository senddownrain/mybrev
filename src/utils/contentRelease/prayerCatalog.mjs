import { buildPublicPrayerCatalog } from '../publicPrayerCatalog.mjs';
import { check, ERR, LIMITS } from './format.mjs';
import { sha256Hex } from './hash.mjs';
import { canonical, parseCanonicalBytes } from './jcs.mjs';

/**
 * Legacy-shaped public prayer catalogue from ONE verified generation: prayers,
 * categories, category comments and public tag assignments share the manifest.
 * Equals the `/content-release/v1/public-prayers-v1.json` alias of the same release (C3 rule).
 */
export async function prayerCatalogFromGeneration(generation) {
  const [prayers, categories] = await Promise.all([generation.all('prayers'), generation.all('prayerCategories')]);
  const catalog = buildPublicPrayerCatalog({
    prayers, categories, tagRevision: generation.manifest.catalogTagRevision,
  }, generation.manifest.publishedAt);
  return { ...catalog, releaseSeq: generation.releaseSeq, contentVersion: generation.contentVersion };
}

/**
 * Verify `/content-release/v1/public-prayers-v1.json` bytes against a verified generation: JCS +
 * exactly one LF, no CR, within 12 MiB, equal to the generation's projection.
 * The V1 Web reader itself never reads the alias; this check serves the
 * shared G1 negative vectors and release acceptance.
 */
export async function verifyAliasBytes(bytes, generation, descriptor) {
  check(bytes.byteLength <= LIMITS.alias, ERR.oversize, 'Alias exceeds 12 MiB');
  if (descriptor) {
    check(bytes.byteLength === descriptor.bytes, ERR.length, 'V1 alias byte length mismatch');
    check(await sha256Hex(bytes) === descriptor.sha256, ERR.hash, 'V1 alias SHA-256 mismatch');
  }
  check(bytes.byteLength > 1 && bytes[bytes.byteLength - 1] === 10 && bytes[bytes.byteLength - 2] !== 13, ERR.alias,
    'Alias must end with exactly one LF');
  const { value } = parseCanonicalBytes(bytes.subarray(0, -1));
  const { releaseSeq, contentVersion, ...expected } = await prayerCatalogFromGeneration(generation);
  check(canonical(value) === canonical(expected), ERR.alias, 'Alias diverges from the release projection',
    { releaseSeq, contentVersion });
  return value;
}
