import { readFileSync } from 'node:fs';
import { parseCanonical, requireCondition, sha256 } from './canonical.mjs';

const pinned = '57c055452b99339b05d5d39f1e41a088f119fd717ea8936542ed3a683c49161b';
const legacyAliasFile = new URL('../../../outputs/c12b/legacy-hosting-alias.json', import.meta.url);
const legacyAliasSha = '8eb3c389240fd3643373a7ad3b4dfc135e3b07c2d69ebe9b983947eb1bf69e7f';
const immutable = 'immutable/content-release/v1/';

export async function inspectEmulatorRetention(store, policyFile, { now = new Date(), pins = [] } = {}) {
  const bytes = readFileSync(policyFile);
  requireCondition(sha256(bytes) === pinned, 'Expected the pinned G5 retention implementation');
  const legacyAlias = readFileSync(legacyAliasFile);
  requireCondition(sha256(legacyAlias) === legacyAliasSha, 'Expected the pinned synthetic legacy alias');
  // The G5 helper is self-contained except for node:crypto. Import the verified
  // bytes so a filesystem change cannot substitute code after the SHA check.
  const policy = await import('data:text/javascript;base64,' + bytes.toString('base64'));
  return store.read((tx) => {
    const cdn = store.profile.readCdn(tx);
    const previous = Object.fromEntries(Object.entries(cdn.files).map(([path, text]) => [path, Buffer.from(text)]));
    previous[policy.ALIAS_PATH] = legacyAlias;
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
    const retained = policy.retainedSet({ releases, pins, currentSeq: cdn.release.releaseSeq, now });
    for (const sha of retained.objects) {
      const path = 'content-release/v1/objects/' + sha + '.json';
      const text = tx.get('immutable/' + path);
      requireCondition(typeof text === 'string', 'Missing immutable object');
      tree[path] = Buffer.from(text);
    }
    const violations = policy.verifyDeployPreserves({ previous, candidate: tree, retained, releases, codeOnly: true });
    requireCondition(violations.length === 0, 'Local archive violates immutable retention: ' + violations.join('; '));
    return { currentSeq: cdn.release.releaseSeq, retained: retained.seqs, retainedObjects: retained.objects.size,
      gcDryRun: retained.gcDryRun };
  });
}
