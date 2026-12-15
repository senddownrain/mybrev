import { canonical, utf8 } from './jcs.mjs';
import { partitionOf, sha256Hex } from './hash.mjs';
import {
  check, ContentReleaseError, ERR, LIMITS, LOOKUP_COLLECTIONS, manifestPath, objectPath, PROFILE_A,
} from './format.mjs';
import {
  collectionDigest, readPointer, verifyCollectionObject, verifyLookup, verifyManifest,
} from './verify.mjs';
import { getPeriodDayDocumentId } from '../ordo/periods.js';
import {
  daysByPeriod, isRetired, periodDaySlot, recordSelectors, SELECTORLESS_IDS, validPeriodSelector, windowDates, windowDateSelectors,
} from './selectors.mjs';

export const ACTIVE_KEY = 'active';
export const objectKey = (sha) => `object:${sha}`;
export const manifestKey = (sha) => `manifest:${sha}`;
export const LOCK_NAME = 'mybrev-content-release-v1';
export const CHANNEL_NAME = 'mybrev-content-release-v1';
const SEQ_HISTORY = 32;
// This store is the only offline copy, not an optional cache: a slow first
// IndexedDB open after a cold start must not look like an empty device.
const OPEN_TIMEOUT_MS = 4_000;
const READ_OPTIONS = { openTimeoutMs: OPEN_TIMEOUT_MS, timeoutMs: 4_000 };
const WRITE_OPTIONS = { openTimeoutMs: OPEN_TIMEOUT_MS, timeoutMs: 10_000 };

/**
 * Immutable file → verified value. Hosting sends `immutable` on a 404 as well, so
 * a missing, HTML or damaged answer may come from the HTTP cache: ask the network
 * once, then fail. A network error is not repeated here.
 */
async function fetchImmutable(transport, path, maxBytes, verify) {
  const attempt = async (reload) => {
    const bytes = await transport.fetchBytes(path, { maxBytes, reload });
    return { bytes, value: await verify(bytes) };
  };
  try {
    return await attempt(false);
  } catch (error) {
    if (error.code === ERR.transport || error.code === ERR.unsupported) throw error;
    return attempt(true);
  }
}

// Collections installed completely in every generation: the Ordo engine,
// templates/Commons, invitatorium, Compline and the whole public prayer catalogue.
// days / readings / liturgicalProperTexts are installed for the offline window.
const fullCollections = (profile) => Object.keys(profile).filter((name) => !LOOKUP_COLLECTIONS.includes(name));

/**
 * A pinned, read-only view of exactly one verified manifest. Every read in one
 * operation uses the same generation; records from different releases are never mixed.
 */
class Generation {
  constructor({ manifest, manifestSha, storage, transport, profile, allowNetwork, record, onEvent }) {
    this.manifest = manifest;
    this.manifestSha = manifestSha;
    this.releaseSeq = manifest.releaseSeq;
    this.contentVersion = manifest.contentVersion;
    this.storage = storage;
    this.transport = transport;
    this.profile = profile;
    this.allowNetwork = allowNetwork;
    this.record = record;
    this.onEvent = onEvent;
    this.objects = new Map();
    this.lookupPromise = null;
    this.inventoryPromise = null;
    this.checkedShards = new Map();
  }

  async #stored(ref) {
    let text;
    try {
      text = (await this.storage.getMany([objectKey(ref.sha256)], READ_OPTIONS))[objectKey(ref.sha256)];
    } catch (error) {
      this.onEvent({ type: 'storage-error', message: error.message });
    }
    return typeof text === 'string' ? utf8(text) : null;
  }

  async #load(ref, verify) {
    if (!this.objects.has(ref.sha256)) {
      const promise = (async () => {
        const stored = await this.#stored(ref);
        if (stored) {
          try {
            const value = await verify(stored);
            this.onEvent({ type: 'object-hit', sha256: ref.sha256 });
            this.record?.add(ref.sha256);
            return value;
          } catch (error) {
            // A candidate can reject intact bytes shared with the active generation.
            if (stored.byteLength === ref.bytes && await sha256Hex(stored) === ref.sha256) throw error;
            // Corrupt local bytes can be recovered from the immutable URL.
            this.onEvent({ type: 'local-corruption', sha256: ref.sha256, code: error.code });
            await this.storage.deleteMany([objectKey(ref.sha256)], WRITE_OPTIONS).catch(() => {});
          }
        }
        check(this.allowNetwork(), ERR.missing, 'Object not installed and network unavailable', { sha256: ref.sha256 });
        const { bytes, value } = await fetchImmutable(this.transport, objectPath(ref.sha256), ref.bytes, verify);
        this.onEvent({ type: 'object-fetch', sha256: ref.sha256, bytes: bytes.byteLength });
        const save = this.storage.setMany([[objectKey(ref.sha256), new globalThis.TextDecoder().decode(bytes)]],
          WRITE_OPTIONS);
        // Staging needs the stored copy; a single verified read does not.
        await (this.record ? save : save.catch((error) => this.onEvent({ type: 'storage-error', message: error.message })));
        this.record?.add(ref.sha256);
        return value;
      })();
      this.objects.set(ref.sha256, promise);
      promise.catch(() => this.objects.delete(ref.sha256));
    }
    return this.objects.get(ref.sha256);
  }

  #lookupState() {
    if (!this.lookupPromise) {
      this.lookupPromise = this.#load(this.manifest.lookup,
        (bytes) => verifyLookup(bytes, this.manifest.lookup, this.manifest, { profile: this.profile }));
      this.lookupPromise.catch(() => { this.lookupPromise = null; });
    }
    return this.lookupPromise;
  }

  async lookup() {
    return (await this.#lookupState()).index;
  }

  #lookupInventory() {
    if (!this.inventoryPromise) {
      this.inventoryPromise = (async () => {
        const byCollection = new Map(LOOKUP_COLLECTIONS.map((name) => [name, new Map()]));
        for (const [key, ids] of await this.lookup()) {
          const collection = JSON.parse(key)[0];
          const byId = byCollection.get(collection);
          for (const id of ids) {
            if (!byId.has(id)) byId.set(id, new Set());
            byId.get(id).add(key);
          }
        }
        const partitions = new Map();
        for (const [collection, rows] of byCollection) {
          for (const [id, selectors] of rows) {
            const partition = await partitionOf(id, this.profile[collection]);
            const key = collection + '/' + partition;
            if (!partitions.has(key)) partitions.set(key, new Map());
            partitions.get(key).set(id, selectors);
          }
        }
        return partitions;
      })();
      this.inventoryPromise.catch(() => { this.inventoryPromise = null; });
    }
    return this.inventoryPromise;
  }

  async shard(collection, ref) {
    const rows = await this.#load(ref,
      (bytes) => verifyCollectionObject(bytes, ref, collection, { profile: this.profile }));
    if (LOOKUP_COLLECTIONS.includes(collection)) {
      if (!this.checkedShards.has(ref.sha256)) {
        const checked = this.#checkLookupCoverage(collection, ref.partition, rows);
        this.checkedShards.set(ref.sha256, checked);
        checked.catch(() => this.checkedShards.delete(ref.sha256));
      }
      await this.checkedShards.get(ref.sha256);
    }
    return rows;
  }

  async #checkLookupCoverage(collection, partition, rows) {
    const { periodDays } = await this.#lookupState();
    const listed = (await this.#lookupInventory()).get(collection + '/' + partition) ?? new Map();
    for (const [id, row] of Object.entries(rows)) {
      const slot = collection === 'days' ? periodDaySlot(row) : '';
      const claimant = periodDays.get(slot);
      check(!claimant || claimant === id, ERR.periodConflict, 'Canonical day conflicts with a period lookup', { id, slot });
      const selectors = new Set(recordSelectors(collection, row).map(canonical));
      check(selectors.size || slot || isRetired(collection, row) || SELECTORLESS_IDS[collection]?.includes(id), ERR.lookup,
        'Record has no lookup selector', { collection, id });
      if (collection === 'readings' && row._periodType != null && Object.hasOwn(row, '_periodWeekNumber')) {
        check(validPeriodSelector('readings', [row._periodType, row._periodWeekNumber, row._dayOfWeek]),
          ERR.lookup, 'Invalid reading period selector', { id });
      }
      const actual = listed.get(id) ?? new Set();
      check(actual.size === selectors.size && [...selectors].every((key) => actual.has(key)), ERR.lookup,
        'Lookup differs from the record selectors', { collection, id });
    }
    for (const id of listed.keys()) {
      check(Object.hasOwn(rows, id), ERR.dangling, 'Lookup references a missing record', { collection, id });
    }
  }

  async refFor(collection, id) {
    check(Object.hasOwn(this.manifest.collections, collection), ERR.schema, `Unknown collection ${collection}`);
    const partition = await partitionOf(id, this.profile[collection]);
    return this.manifest.collections[collection].objects.find((ref) => ref.partition === partition) ?? null;
  }

  /** Point read by ID: null if the verified release has no such record. */
  async get(collection, id) {
    const ref = await this.refFor(collection, id);
    if (!ref) return null;
    const rows = await this.shard(collection, ref);
    const row = Object.hasOwn(rows, id) ? rows[id] : null;
    // A noncanonical record can be returned through a fixed-date query or an ID.
    // Verify its canonical partition before returning it through either route.
    const slot = row && collection === 'days' ? periodDaySlot(row) : '';
    if (slot && slot !== id) await this.get(collection, slot);
    return row;
  }

  async periodDay(type, week, day) {
    const id = getPeriodDayDocumentId(type, week, day);
    if (!id) return null;
    const direct = await this.get('days', id);
    const variants = await this.query(daysByPeriod(type, Number(week), Number(day)));
    return direct ?? variants[0] ?? null;
  }

  /** IDs of one or more selectors (union, sorted). A missing selector is an empty result. */
  async ids(selectors) {
    const index = await this.lookup();
    const ids = new Set();
    for (const selector of selectors) for (const id of index.get(canonical(selector)) ?? []) ids.add(id);
    return [...ids].sort();
  }

  /** Rows for selectors of one collection, ID order. A lookup ID that is absent is a dangling reference. */
  async query(selectors) {
    if (!selectors.length) return [];
    const collection = selectors[0][0];
    check(selectors.every((selector) => selector[0] === collection), ERR.lookup, 'Mixed-collection query');
    const rows = [];
    for (const id of await this.ids(selectors)) {
      const row = await this.get(collection, id);
      check(row !== null, ERR.dangling, 'Lookup references a missing record', { collection, id });
      rows.push(row);
    }
    return rows;
  }

  /**
   * Global check without downloading every shard. A partition whose distinct
   * lookup IDs equal its record count is complete. Any other partition is loaded:
   * the shard check then accepts unlisted records only if they are retired (or
   * `office-for-dead`) and rejects duplicate, misplaced, missing or unlisted ones.
   */
  async checkLookupInventory() {
    const inventory = await this.#lookupInventory();
    for (const collection of LOOKUP_COLLECTIONS) {
      for (const ref of this.manifest.collections[collection].objects) {
        if (inventory.get(collection + '/' + ref.partition)?.size !== ref.count) await this.shard(collection, ref);
      }
    }
  }

  /** Complete collection with full count and logical digest verification. */
  async all(collection) {
    const spec = this.manifest.collections[collection];
    check(spec, ERR.schema, `Unknown collection ${collection}`);
    const rows = {};
    // Bound concurrent reads of the 16 public prayer partitions. Keep staging
    // sequential and merge in manifest order before checking the full digest.
    const batchSize = collection === 'prayers' && !this.record ? 4 : 1;
    for (let i = 0; i < spec.objects.length; i += batchSize) {
      const batch = spec.objects.slice(i, i + batchSize);
      Object.assign(rows, ...await Promise.all(batch.map((ref) => this.shard(collection, ref))));
    }
    check(Object.keys(rows).length === spec.count, ERR.count, `${collection} count mismatch`);
    check(await collectionDigest(rows) === spec.digest, ERR.digest, `${collection} digest mismatch`);
    return Object.keys(rows).sort().map((id) => rows[id]);
  }


}

function defaultIsOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

async function withExclusiveLock(locks, run) {
  if (!locks?.request) return run();
  return locks.request(LOCK_NAME, { ifAvailable: true }, (lock) => (lock ? run() : { status: 'busy' }));
}

/**
 * Web Content Release V1 client: update (stage → atomic activation) and pinned reads.
 * `storage` is a contentCacheStorage (IndexedDB) instance or a compatible test double.
 */
export function createContentReleaseClient({
  transport,
  storage,
  profile = PROFILE_A,
  enabled = () => true,
  locks = globalThis.navigator?.locks,
  channel = typeof globalThis.BroadcastChannel === 'function' ? new globalThis.BroadcastChannel(CHANNEL_NAME) : null,
  isOnline = defaultIsOnline,
  now = () => new Date(),
  warmWindow,
  onEvent = () => {},
} = {}) {
  check(transport && storage, ERR.schema, 'Content release client needs transport and storage');
  const listeners = new Set();
  if (channel) {
    channel.onmessage = (event) => {
      if (event.data?.type === 'activated') for (const listener of listeners) listener(event.data);
    };
  }

  const readActive = async () => (await storage.getMany([ACTIVE_KEY], READ_OPTIONS))[ACTIVE_KEY] ?? null;

  async function openManifest(active) {
    const text = (await storage.getMany([manifestKey(active.manifestSha)], READ_OPTIONS))[manifestKey(active.manifestSha)];
    check(typeof text === 'string', ERR.noGeneration, 'Active manifest is missing locally');
    const pointer = { releaseSeq: active.releaseSeq, manifest: { sha256: active.manifestSha, bytes: active.manifestBytes } };
    return (await verifyManifest(utf8(text), pointer, { profile })).manifest;
  }

  const generationFor = (manifest, manifestSha, options = {}) => new Generation({
    manifest, manifestSha, storage, transport, profile, onEvent,
    allowNetwork: options.allowNetwork ?? isOnline, record: options.record,
  });

  /** Required object set: full collections + lookup + window shards (+ engine replay). */
  async function stage(generation, dates) {
    await generation.lookup();
    await generation.checkLookupInventory();
    for (const collection of fullCollections(profile)) await generation.all(collection);
    for (const selector of windowDateSelectors(dates)) await generation.query([selector]);
    if (warmWindow) await warmWindow(generation, dates);
  }

  const windowOf = (dates) => ({ from: dates[0].toISOString(), to: dates.at(-1).toISOString() });

  async function topUp(active, dates) {
    const record = new Set(active.objects);
    const manifest = await openManifest(active);
    const generation = generationFor(manifest, active.manifestSha, { record });
    await stage(generation, dates);
    if (record.size === active.objects.length) return { status: 'current', releaseSeq: active.releaseSeq };
    const next = { ...active, objects: [...record].sort(), window: windowOf(dates) };
    const ok = await storage.commitIf(ACTIVE_KEY,
      (current) => current?.manifestSha === active.manifestSha && current.releaseSeq === active.releaseSeq,
      [[ACTIVE_KEY, next]], WRITE_OPTIONS);
    return { status: ok ? 'window-extended' : 'superseded', releaseSeq: active.releaseSeq };
  }

  async function collectGarbage(active) {
    const keep = new Set([ACTIVE_KEY, manifestKey(active.manifestSha)]);
    const referenced = async (manifestSha, releaseSeq, manifestBytes) => {
      keep.add(manifestKey(manifestSha));
      const manifest = await openManifest({ manifestSha, releaseSeq, manifestBytes });
      keep.add(objectKey(manifest.lookup.sha256));
      for (const spec of Object.values(manifest.collections)) for (const ref of spec.objects) keep.add(objectKey(ref.sha256));
    };
    await referenced(active.manifestSha, active.releaseSeq, active.manifestBytes);
    if (active.previous) {
      await referenced(active.previous.manifestSha, active.previous.releaseSeq, active.previous.manifestBytes)
        .catch(() => {});
    }
    const stale = (await storage.keys()).filter((key) => typeof key === 'string' && !keep.has(key)
      && (key.startsWith('object:') || key.startsWith('manifest:')));
    if (stale.length) await storage.deleteMany(stale, WRITE_OPTIONS);
    return stale.length;
  }

  async function updateLocked() {
    const active = await readActive();
    const dates = windowDates(now());
    const pointer = readPointer(await transport.fetchBytes('current.json', { maxBytes: LIMITS.pointer, revalidate: true }));
    const seq = pointer.releaseSeq;
    const sha = pointer.manifest.sha256;
    if (active) {
      const known = active.seqs?.[seq];
      if ((known && known !== sha) || (seq === active.releaseSeq && sha !== active.manifestSha)) {
        throw new ContentReleaseError(ERR.conflict, 'Same releaseSeq with a different manifest SHA', { releaseSeq: seq });
      }
      // An older pointer (CDN lag, rollback attempt without a new seq) is ignored.
      if (seq < active.releaseSeq) return { status: 'stale-ignored', releaseSeq: active.releaseSeq, pointerSeq: seq };
      if (seq === active.releaseSeq) return topUp(active, dates);
    }
    const { value: { manifest, text } } = await fetchImmutable(transport, manifestPath(seq, sha), pointer.manifest.bytes,
      (received) => verifyManifest(received, pointer, { profile }));
    const record = new Set();
    const generation = generationFor(manifest, sha, { record, allowNetwork: () => true });
    await stage(generation, dates);
    const seqs = Object.fromEntries(Object.entries({ ...(active?.seqs ?? {}), [seq]: sha })
      .sort(([a], [b]) => Number(b) - Number(a)).slice(0, SEQ_HISTORY));
    const next = {
      releaseSeq: seq,
      manifestSha: sha,
      manifestBytes: pointer.manifest.bytes,
      contentVersion: manifest.contentVersion,
      restoresReleaseSeq: manifest.restoresReleaseSeq ?? null,
      objects: [...record].sort(),
      window: windowOf(dates),
      activatedAt: new Date().toISOString(),
      previous: active
        ? { releaseSeq: active.releaseSeq, manifestSha: active.manifestSha, manifestBytes: active.manifestBytes }
        : null,
      seqs,
    };
    // Atomic activation: the manifest and the active pointer are written in ONE
    // transaction, and only if no other tab activated an equal or newer seq.
    const ok = await storage.commitIf(ACTIVE_KEY, (current) => !current || current.releaseSeq < seq,
      [[manifestKey(sha), text], [ACTIVE_KEY, next]], WRITE_OPTIONS);
    if (!ok) return { status: 'superseded', releaseSeq: seq };
    onEvent({ type: 'activated', releaseSeq: seq, manifestSha: sha });
    channel?.postMessage({ type: 'activated', releaseSeq: seq, manifestSha: sha });
    let removed = 0;
    try { removed = await collectGarbage(next); } catch (error) { onEvent({ type: 'gc-error', message: error.message }); }
    return {
      status: 'activated', releaseSeq: seq, manifestSha: sha, contentVersion: manifest.contentVersion,
      previousSeq: active?.releaseSeq ?? null, objects: next.objects.length, removed,
    };
  }

  return {
    /** Check the pointer and install a newer verified generation. Failures keep the previous one. */
    async update() {
      if (!enabled()) return { status: 'disabled' };
      return withExclusiveLock(locks, updateLocked);
    },
    /** Pin the active generation for one read operation. */
    async open() {
      check(enabled(), ERR.disabled, 'Content release V1 is disabled');
      const active = await readActive();
      check(active, ERR.noGeneration, 'No verified content release is installed yet');
      return generationFor(await openManifest(active), active.manifestSha);
    },
    /**
     * First visit, nothing installed: pin the published manifest after the same
     * verification and read only the objects this operation needs. It is not
     * activated; `update()` later reuses the stored content-addressed objects.
     */
    async openPublished() {
      check(enabled(), ERR.disabled, 'Content release V1 is disabled');
      const pointer = readPointer(await transport.fetchBytes('current.json', { maxBytes: LIMITS.pointer, revalidate: true }));
      const { releaseSeq, manifest: { sha256, bytes } } = pointer;
      const { value } = await fetchImmutable(transport, manifestPath(releaseSeq, sha256), bytes,
        (received) => verifyManifest(received, pointer, { profile }));
      return generationFor(value.manifest, sha256);
    },
    async active() {
      return readActive();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
