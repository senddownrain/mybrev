import { canonical, digest, isId, isSha, LIMITS, positive } from '../../../shared/bible-plans/profile.mjs';
import { CORPUS_SHA256, loadCorpus } from '../../../shared/bible-plans/edition.mjs';
import { buildPlanPackages } from '../../../shared/bible-plans/packages.mjs';
import { emptyCatalog } from './changes.mjs';

const check = ok => { if (!ok) throw new Error('Invalid DEV package'); };
const origin = 'https://malitounik-dev.web.app/bible-plans/v2/';
const fields = ['title', 'before', 'after', 'question', 'prayer'];

// Read-only inspector. Never feed an assembled v2 plan to the v1 publication queue.
export async function inspectDevChannel(request = fetch) {
  async function read(hash, max) {
    check(hash === null || isSha(hash));
    const path = hash === null ? 'current.json' : 'objects/' + hash + '.json';
    const response = await request(origin + path, {
      redirect: 'error', credentials: 'omit', cache: hash ? 'default' : 'no-store',
      signal: AbortSignal.timeout(20000),
    });
    check(response.status === 200 && !response.redirected && response.body);
    const reader = response.body.getReader();
    const buffer = new Uint8Array(max);
    let offset = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        check(offset + value.length <= max);
        buffer.set(value, offset);
        offset += value.length;
      }
    } finally { await reader.cancel(); }
    const bytes = buffer.subarray(0, offset);
    if (hash) check(await digest(bytes) === hash);
    const text = new globalThis.TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const parsed = JSON.parse(text);
    check(canonical(parsed) === text);
    return parsed;
  }

  const pointer = await read(null, 4096);
  check(pointer.format === 2 && pointer.corpus === CORPUS_SHA256 && positive(pointer.seq) && isSha(pointer.root));
  const index = await read(pointer.root, 65536);
  check(index.format === 2 && index.corpus === pointer.corpus &&
    Array.isArray(index.plans) && index.plans.length <= LIMITS.plans);
  const items = new Map();
  for (const item of index.plans) {
    check(isId(item.id) && !items.has(item.id) && positive(item.revision) &&
      typeof item.title === 'string' && isSha(item.manifest));
    items.set(item.id, Object.freeze(item));
  }
  async function open(id) {
    const item = items.get(id);
    check(item);
    const manifest = await read(item.manifest, 8192);
    check(manifest.format === 2 && manifest.id === id && manifest.revision === item.revision &&
      manifest.corpus === index.corpus && isSha(manifest.schedule) && Array.isArray(manifest.parts) &&
      manifest.parts.length > 0 && manifest.parts.length <= 32 && manifest.parts.every(isSha));
    const plan = await read(manifest.schedule, LIMITS.planBytes);
    check(plan.id === id && plan.title === item.title && plan.revision === item.revision &&
      Array.isArray(plan.days) && plan.days.length > 0 && plan.days.length <= LIMITS.days);
    let offset = 0;
    for (const hash of manifest.parts) {
      const rows = await read(hash, 65536);
      check(Array.isArray(rows) && rows.length > 0 && rows.length + offset <= plan.days.length);
      for (const row of rows) {
        const day = plan.days[offset++];
        check(row.id === day.id && Object.keys(row).length === 6);
        for (const field of fields) {
          check(!Object.hasOwn(day, field) && typeof row[field] === 'string' && row[field].trim());
          day[field] = row[field];
        }
      }
    }
    check(offset === plan.days.length);
    const rebuilt = await buildPlanPackages({ ...emptyCatalog(), plans: [plan] }, await loadCorpus());
    check(rebuilt.index.plans[0].manifest === item.manifest);
    return plan;
  }
  return { seq: pointer.seq, entries: [...items.values()], open };
}
