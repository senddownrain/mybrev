import { readFileSync } from 'node:fs';
import { parseCanonical, requireCondition, sha256 } from './canonical.mjs';

const pinned = 'de17a3296baa94235b35a5ee1771c51c6726d87739933a3fa538e23bf9a1c1ff';
const immutable = 'immutable/content-release/v1/';

export async function inspectEmulatorRetention(store, policyFile, { now = new Date(), pins = [] } = {}) {
  const bytes = readFileSync(policyFile);
  requireCondition(sha256(bytes) === pinned, 'Expected the pinned G5 retention implementation');
  // The G5 helper is self-contained except for node:crypto. Import the verified
  // bytes so a filesystem change cannot substitute code after the SHA check.
  const policy = await import('data:text/javascript;base64,' + bytes.toString('base64'));
  return store.read((tx) => {
    const cdn = store.profile.readCdn(tx);
    const tree = { ...cdn.files };
    const releases = tx.keys(immutable + 'releases/', store.profile.limits.releases).map((key) => {
      const text = tx.get(key);
      requireCondition(typeof text === 'string', 'Missing immutable manifest');
      const manifest = parseCanonical(Buffer.from(text));
      const sha = sha256(text);
      requireCondition(key === immutable + 'releases/' + manifest.releaseSeq + '-' + sha + '.json', 'Immutable manifest identity differs');
      tree[key.slice('immutable/'.length)] = text;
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
      tree[path] = tx.get('immutable/' + path);
    }
    requireCondition(policy.verifyDeployPreserves({ previous: cdn.files, candidate: tree, retained, releases }).length === 0,
      'Local archive violates immutable retention');
    return { currentSeq: cdn.release.releaseSeq, retained: retained.seqs, retainedObjects: retained.objects.size,
      gcDryRun: retained.gcDryRun };
  });
}
