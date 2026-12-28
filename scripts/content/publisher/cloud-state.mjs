// Private Publisher state for a runner whose disk disappears. Every file is stored in the bucket before the
// external step that relies on it, so another run continues exactly where a stopped one was.
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PublisherError, requireCondition } from './canonical.mjs';

const INDEX = '.cloud-state.json';
const FILE = /^(?:[a-zA-Z0-9][a-zA-Z0-9.-]{0,120})\.(?:json|sqlite|attempt)$/u;
const LOCAL = /\.lock\.sqlite$/u;
const MAX_BYTES = 768 * 1024 ** 2;
const conflict = (ok, message) => requireCondition(ok, message, 'conflict');

/** @param {{bucket: string, directory: string, bearer: () => Promise<string>, request?: typeof fetch}} io */
export function createCloudState({ bucket, directory, bearer, request = fetch }) {
  requireCondition(/^[a-z0-9][a-z0-9-]{2,62}$/u.test(bucket ?? ''), 'Invalid private state bucket');
  const api = 'https://storage.googleapis.com/';
  const objects = `storage/v1/b/${bucket}/o`;

  async function call(path, options = {}) {
    let response;
    try {
      response = await request(api + path, { ...options, redirect: 'error', signal: globalThis.AbortSignal.timeout(300_000),
        headers: { Authorization: 'Bearer ' + await bearer(), 'Content-Type': 'application/octet-stream' } });
    } catch { throw new PublisherError('unconfirmed', 'The private state storage did not answer'); }
    // 412: another runner has written this file since it was read here.
    conflict(response.status !== 412, 'Another Publisher run changed the private state');
    if (!response.ok) throw new PublisherError('unconfirmed', 'The private state storage refused the request');
    return response;
  }

  // Generations are shared with the phase processes of the same run.
  const readIndex = () => {
    try { return JSON.parse(readFileSync(join(directory, INDEX), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT') return {}; throw error; }
  };
  const stamp = (name) => {
    const { size, mtimeNs } = lstatSync(join(directory, name), { bigint: true });
    return `${size}:${mtimeNs}`;
  };
  const writeIndex = (index) => writeFileSync(join(directory, INDEX), JSON.stringify(index), { mode: 0o600 });

  return Object.freeze({
    /** Files of the given release only: other releases are finished. */
    async restore(prefix) {
      requireCondition(/^[a-z0-9-]{4,60}$/u.test(prefix), 'Invalid state prefix');
      const index = readIndex();
      let pageToken = '';
      do {
        const page = await (await call(`${objects}?fields=items(name,generation,size),nextPageToken&maxResults=500${pageToken}`)).json();
        for (const { name, generation, size } of page.items ?? []) {
          if (!(name.startsWith(prefix) || name.startsWith('live-' + prefix) || name.startsWith('hosting-')) || index[name]) continue;
          requireCondition(FILE.test(name) && !LOCAL.test(name) && Number(size) <= MAX_BYTES, 'Unexpected private state object');
          const bytes = Buffer.from(await (await call(`${objects}/${encodeURIComponent(name)}?alt=media&ifGenerationMatch=${generation}`)).arrayBuffer());
          requireCondition(bytes.length === Number(size), 'Incomplete private state object');
          writeFileSync(join(directory, name), bytes, { mode: 0o600, flag: 'wx' });
          index[name] = { generation, stamp: stamp(name) };
          writeIndex(index);
        }
        pageToken = page.nextPageToken ? '&pageToken=' + encodeURIComponent(page.nextPageToken) : '';
      } while (pageToken);
    },
    /** Returns only when every changed file is stored. */
    async flush() {
      const index = readIndex();
      const names = readdirSync(directory);
      requireCondition(!names.some((name) => /\.sqlite-(?:journal|wal)$/u.test(name) && !name.includes('.lock.')),
        'The private journal has an open transaction');
      const changed = names.filter((name) => FILE.test(name) && !LOCAL.test(name) && index[name]?.stamp !== stamp(name));
      // The job file refers to the others, so it goes last.
      changed.sort((a, b) => a.endsWith('.job.json') - b.endsWith('.job.json') || (a < b ? -1 : 1));
      for (const name of changed) {
        const seen = stamp(name);
        const bytes = readFileSync(join(directory, name));
        requireCondition(bytes.length <= MAX_BYTES, 'The private state exceeds its limit', 'budget');
        const saved = await (await call(`upload/${objects}?uploadType=media&name=${encodeURIComponent(name)}`
          + `&ifGenerationMatch=${index[name]?.generation ?? 0}`, { method: 'POST', body: bytes })).json();
        requireCondition(/^\d+$/u.test(saved.generation ?? ''), 'The private state was not confirmed', 'unconfirmed');
        index[name] = { generation: saved.generation, stamp: seen };
        writeIndex(index);
      }
      return changed.length;
    },
  });
}
