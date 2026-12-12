import { randomUUID } from 'node:crypto';
import { lstat, mkdir, open, rename, rmdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { LIMITS, positive, releasePath, requireValid } from './format.mjs';
import { readPointer, verifyCandidate, verifyProjection } from './verify.mjs';

const safePath = /^(?:current\.json|objects\/[a-f0-9]{64}\.json|releases\/[1-9]\d*-[a-f0-9]{64}\.json|candidates\/[1-9]\d*\/(?:current\.json|public-prayers-v1\.json))$/u;
const candidatePath = (seq, name = 'current.json') => {
  requireValid(positive(seq), 'Invalid fixture sequence');
  return `candidates/${seq}/${name}`;
};

async function boundedRead(file, max) {
  const info = await lstat(file);
  requireValid(info.isFile() && info.size <= max, 'Invalid or oversized local artifact');
  const handle = await open(file, 'r');
  try {
    const data = Buffer.alloc(info.size + 1);
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await handle.read(data, offset, data.length - offset, offset);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    requireValid(offset === info.size, 'Local artifact changed while reading');
    return data.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

export function fixtureStore(root, { canonicalApi, partitionProfile }) {
  const toPath = async (relative, writing = false) => {
    requireValid(safePath.test(relative), 'Unsafe artifact path');
    if (writing) await mkdir(root, { recursive: true });
    let dir = root;
    for (const component of ['', ...relative.split('/').slice(0, -1)]) {
      dir = path.join(dir, component);
      if (writing) await mkdir(dir, { recursive: true });
      requireValid((await lstat(dir)).isDirectory(), 'Invalid artifact directory');
    }
    return path.join(root, relative);
  };
  const read = async (relative, max) => boundedRead(await toPath(relative), max);
  const immutable = async (relative, content) => {
    const bytes = Buffer.from(content);
    const file = await toPath(relative, true);
    const lock = `${file}.lock`;
    await mkdir(lock);
    try {
      const existing = await boundedRead(file, bytes.length).catch((error) => {
        if (error.code !== 'ENOENT') throw error;
        return null;
      });
      if (existing) {
        requireValid(existing.equals(bytes), 'Immutable path already has different bytes');
        return;
      }
      const temp = path.join(lock, 'bytes');
      await writeFile(temp, bytes, { flag: 'wx' });
      try {
        await rename(temp, file);
      } catch (error) {
        await unlink(temp);
        throw error;
      }
    } finally {
      await rmdir(lock);
    }
  };
  const verify = async (seq, expected, head) => {
    const verified = await verifyCandidate({
      pointerBytes: await read(candidatePath(seq), LIMITS.pointer),
      aliasBytes: await read(candidatePath(seq, 'public-prayers-v1.json'), LIMITS.alias),
      canonicalApi, partitionProfile, read, head,
    });
    requireValid(verified.pointer.releaseSeq === seq, 'Candidate pointer sequence differs from its path');
    verifyProjection(verified, expected);
    return verified;
  };
  const stage = async (bundle) => {
    const pointer = readPointer(Buffer.from(bundle.pointer), canonicalApi.parseCanonical);
    const seq = pointer.releaseSeq;
    const manifest = releasePath(seq, pointer.manifest.sha256);
    const verified = await verifyCandidate({
      pointerBytes: Buffer.from(bundle.pointer), aliasBytes: Buffer.from(bundle.alias), canonicalApi, partitionProfile,
      read: (path) => Buffer.from(path === manifest ? bundle.manifest : bundle.objects[path] ?? ''),
    });
    requireValid(verified.objects.size === Object.keys(bundle.objects).length, 'Unreferenced artifacts in candidate');
    // Reserve the fixture sequence against a different SHA, including across
    // interrupted staging. The reservation is a candidate, not an active head.
    await immutable(candidatePath(seq), bundle.pointer);
    for (const [relative, content] of Object.entries(bundle.objects)) await immutable(relative, content);
    await immutable(manifest, bundle.manifest);
    await immutable(candidatePath(seq, 'public-prayers-v1.json'), bundle.alias);
    return verify(seq, bundle);
  };
  // Used by a single-writer fixture test only. The CLI stages candidates.
  const activateFixture = async (seq, expected, beforeCommit = () => {}) => {
    const baseline = await read('current.json', LIMITS.pointer).catch((error) => {
      if (error.code === 'ENOENT') return null;
      throw error;
    });
    const pointer = baseline && readPointer(baseline, canonicalApi.parseCanonical);
    const head = pointer && { releaseSeq: pointer.releaseSeq, sha256: pointer.manifest.sha256 };
    const verified = await verify(seq, expected, head);
    await beforeCommit();
    const file = await toPath('current.json', true);
    const temp = `${file}.${randomUUID()}.tmp`;
    await writeFile(temp, verified.pointerBytes, { flag: 'wx' });
    try {
      await rename(temp, file);
    } catch (error) {
      await unlink(temp);
      throw error;
    }
    return verified;
  };
  return { stage, verify, activateFixture };
}
