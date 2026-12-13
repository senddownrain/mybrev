import { readFileSync } from 'node:fs';
import { retainedSet, verifyDeployPreserves } from '../../backup-recovery/hosting-retention.mjs';
import { LEGACY_HOSTING_ALIAS } from '../release-builder/format.mjs';
import { parseCanonical, requireCondition, sha256 } from './canonical.mjs';

const immutable = 'immutable/content-release/v1/';
const legacyAliasFile = new URL('../../../outputs/c12b/legacy-hosting-alias.json', import.meta.url);
const legacyAliasSha = '8eb3c389240fd3643373a7ad3b4dfc135e3b07c2d69ebe9b983947eb1bf69e7f';

export function inspectEmulatorRetention(store, { now = new Date(), pins = [] } = {}) {
  const legacyAlias = readFileSync(legacyAliasFile);
  requireCondition(sha256(legacyAlias) === legacyAliasSha, 'Expected the pinned synthetic legacy alias');
  return store.read((tx) => {
    const cdn = store.profile.readCdn(tx);
    const previous = Object.fromEntries(Object.entries(cdn.files).map(([path, text]) => [path, Buffer.from(text)]));
    previous[LEGACY_HOSTING_ALIAS] = legacyAlias;
    const tree = { ...previous };
    const releases = tx.keys(immutable + 'releases/', store.profile.limits.releases).map((key) => {
      const text = tx.get(key);
      requireCondition(typeof text === 'string', 'Missing immutable manifest');
      const manifest = parseCanonical(Buffer.from(text));
      const sha = sha256(text);
      requireCondition(key === immutable + 'releases/' + manifest.releaseSeq + '-' + sha + '.json', 'Immutable manifest identity differs');
      tree[key.slice('immutable/'.length)] = Buffer.from(text);
      const objects = [...Object.values(manifest.collections).flatMap(({ objects: refs }) => refs.map((ref) => ref.sha256)),
        manifest.lookup.sha256];
      return { seq: manifest.releaseSeq, sha256: sha, publishedAt: manifest.publishedAt, objects };
    });
    const seqs = new Set(releases.map(({ seq }) => seq));
    requireCondition(seqs.size === releases.length && seqs.has(cdn.release.releaseSeq)
      && pins.every((seq) => seqs.has(seq)), 'Duplicated release or missing retention pin');
    const retained = retainedSet({ releases, pins, currentSeq: cdn.release.releaseSeq, now });
    for (const sha of retained.objects) {
      const path = 'content-release/v1/objects/' + sha + '.json';
      tree[path] = Buffer.from(tx.get('immutable/' + path));
    }
    requireCondition(verifyDeployPreserves({ previous, candidate: tree, retained, releases }).length === 0,
      'Local archive violates immutable retention');
    requireCondition(verifyDeployPreserves({ previous: tree, candidate: { ...tree, 'index.html': Buffer.from('new app') },
      retained, releases, codeOnly: true }).length === 0, 'Code-only Hosting release lost retained content');
    return { currentSeq: cdn.release.releaseSeq, retained: retained.seqs, retainedObjects: retained.objects.size,
      gcDryRun: retained.gcDryRun };
  });
}
