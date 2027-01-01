import { digest, requireCondition } from './canonical.mjs';

// The first production V1 release predates the 16 December edit to this reading.
// The five prayers already in V1 also predate synchronization of the legacy indexes.
// Bind both preimages to this single reviewed queue item and its original V1 parent.
const reading = 'readings/advent-w3-d4';
export function reconciliation510(source) {
  const { target, batch, baseline } = source;
  if (target?.projectId !== 'ibreviaryby' || target.databaseId !== '(default)'
    || batch?.input?.release !== 'prod510-content-v3'
    || batch.input.job !== '3fb0804032d4e401102025bc0401d73f1c821ca5498a175b8acde3efd02e1c2f') return null;
  const head = baseline.controls['contentReleaseControl/head']?.data;
  requireCondition(head?.releaseSeq === 1 && head.sha256 === '8476925833a818021dad7cd634689bc6eadd4b9b5a66af0690e293fe980a2c21',
    'Unexpected reconciliation parent', 'conflict');
  const paths = batch.changes.filter(c => c.action === 'update' && c.collection === 'prayers')
    .map(c => 'prayers/' + c.documentId).concat(reading);
  const records = paths.map(path => {
    const [collection, id] = path.split('/');
    return [path, baseline.controls['contentManifest/' + collection].data.hashes[id] ?? null, digest(baseline.documents[path].data)];
  });
  requireCondition(digest(records) === 'a0053bb6d0c0a32a886efc766561b5e39e7c5d6a110d28601f17e50d1896e326',
    'Unexpected source or legacy preimage', 'conflict');
  return {
    reading, records,
    published: '6136ede8200d22af246802df0fdf8d2511d898f453754419eb53d803aa40c254',
    current: '2405b6d0870c74239c9a91e90b0b675a80b1fecfbf140bb4cf924564588d6bcc',
  };
}
