import {
  assembleCanonicalCatalog, catalogError, noCategory, permittedCanonicalRow, validAccessSetList, validCatalogId,
} from '../utils/accessSetsV2Policy.mjs';
import { MAX_CATEGORY_DEPTH } from '../utils/prayerCategoryMembership.mjs';
import { firestoreErrorCode, isConnectionError, isFirestoreQuotaError } from '../utils/firestoreErrors.mjs';

export const ACCESS_CATALOG_PAGE_SIZE = 25;
export const ACCESS_CATALOG_CONCURRENCY = 4;
const kinds = ['categories', 'prayers'];
const empty = () => ({ prayers: [], categories: [] });
const expectedDenial = (error) => ['permission-denied', 'not-found'].includes(firestoreErrorCode(error));
const expired = () => catalogError('catalog-session-expired');

export function createAccessSetsCatalogSession({
  confirm, canRead = () => true, perform = (read) => read(), onInvalidated = () => {},
  pageSize = ACCESS_CATALOG_PAGE_SIZE,
}) {
  let current;
  let active = 0;
  let deferred = false;
  const queued = [];
  let generation = 0;

  function createSession() {
    return { generation, rows: new Map(), pending: new Map() };
  }

  function replace(next) {
    generation++;
    deferred = false;
    current = next;
    if (next) next.generation = generation;
    for (const job of queued.splice(0)) job.reject(expired());
    onInvalidated();
  }

  function invalidate() { replace(); }

  function permits(session, row) {
    return session.source.mode === 'legacy' || permittedCanonicalRow(row, session.source.allowedSets);
  }

  function retains(kind, id) {
    return !!current?.rows.get(kind + '/' + id);
  }

  function reconcile(rights) {
    const source = current?.source;
    if (source?.mode === 'legacy' && rights?.mode === 'legacy' && rights.uid === source.uid
      && rights.legacyActive === true) return;
    if (!source || source.mode !== 'canonical' || rights?.mode !== source.mode
      || rights.uid !== source.uid || !validAccessSetList(rights.allowedSets) || !rights.allowedSets.length) {
      invalidate();
      return;
    }
    const next = createSession();
    next.source = { ...source, allowedSets: [...rights.allowedSets].sort() };
    const expanded = rights.allowedSets.some(id => !source.allowedSets.includes(id));
    for (const [key, row] of current.rows) {
      if (row && permits(next, row)) next.rows.set(key, row);
      // A known denial is not an offline miss. A later expansion may allow it.
      else if (!expanded) next.rows.set(key, null);
    }
    if (current.content) {
      next.content = Object.fromEntries(kinds.map(kind =>
        [kind, current.content[kind].filter(row => permits(next, row))]));
      next.incomplete = current.incomplete || expanded;
    }
    replace(next);
  }

  function assertCurrent(session) {
    if (session.generation !== generation) throw expired();
  }

  function assertNetwork(session) {
    assertCurrent(session);
    if (!canRead() || session.blocked) throw catalogError('catalog-paused');
  }

  function runNext() {
    while (active < ACCESS_CATALOG_CONCURRENCY && queued.length) {
      const { session, read, resolve, reject } = queued.shift();
      active++;
      Promise.resolve().then(() => {
        assertNetwork(session);
        return perform(read);
      }).then((value) => {
        assertCurrent(session);
        resolve(value);
      }).catch((error) => {
        if (isFirestoreQuotaError(error) || isConnectionError(error)) session.blocked = true;
        reject(error);
      }).finally(() => { active--; runNext(); });
    }
  }

  function request(session, read) {
    assertNetwork(session);
    return new Promise((resolve, reject) => {
      queued.push({ session, read, resolve, reject });
      runNext();
    });
  }

  function handleFailure(session, error) {
    if (session.generation !== generation) return;
    if (isConnectionError(error) || isFirestoreQuotaError(error) || error?.code === 'catalog-paused') {
      session.blocked = true;
      return;
    }
    const closed = createSession();
    closed.blocked = true;
    replace(closed);
  }

  function retryClosed() {
    if ((!deferred && !current?.blocked) || !canRead()) return;
    deferred = false;
    if (current?.blocked && !current.source) current = undefined;
    else if (current) current.blocked = false;
    onInvalidated();
  }

  async function sessionForRead(retryConfirmation = true) {
    if (current?.source) return current;
    if (!canRead()) deferred = true;
    if (!canRead() || current?.blocked) return null;
    const requestedGeneration = generation;
    if (!current) {
      const session = createSession();
      current = session;
      session.confirmation = Promise.resolve().then(() => {
        assertNetwork(session);
        return perform(confirm);
      }).then((source) => {
        assertCurrent(session);
        if (source?.mode === 'legacy' && source.legacyActive === true
          && (typeof source.readLegacy === 'function' || typeof source.readLegacyPrayer === 'function')) {
          session.source = source;
          return session;
        }
        if (source?.mode !== 'canonical' || !source.uid || !source.gateway
          || !validAccessSetList(source.allowedSets) || !source.allowedSets.length) return null;
        session.source = { ...source, allowedSets: [...source.allowedSets].sort() };
        return session;
      }).catch((error) => {
        handleFailure(session, error);
        return null;
      });
    }
    const session = await current.confirmation;
    // Initial Auth restoration can synchronously publish a new generation.
    if (!session && retryConfirmation && requestedGeneration !== generation) return sessionForRead(false);
    return session?.generation === generation ? session : null;
  }

  function fetchRow(session, kind, id) {
    if (!validCatalogId(id)) return null;
    const key = kind + '/' + id;
    if (session.rows.has(key)) return session.rows.get(key);
    if (session.pending.has(key)) return session.pending.get(key);
    const { source } = session;
    const legacy = source.mode === 'legacy';
    const pending = request(session, () => legacy
      ? source.readLegacyPrayer(id) : source.gateway.readContent(kind, id))
      .catch(error => {
        if (expectedDenial(error)) return null;
        throw error;
      }).then(row => {
        assertCurrent(session);
        const accepted = row?.id === id && permits(session, row)
          ? (legacy ? { ...row, priestOnly: true, effectivePriestOnly: true } : row) : null;
        // A refresh may later fail on an unrelated page. Never retain a
        // previously displayed row after an explicit denial for that row.
        if (!accepted && current !== session && current?.rows.get(key)) {
          current.rows.set(key, null);
          if (current.content) current.content[kind] = current.content[kind].filter(item => item.id !== id);
          onInvalidated();
        }
        session.rows.set(key, accepted);
        return accepted;
      }).finally(() => session.pending.delete(key));
    session.pending.set(key, pending);
    return pending;
  }

  async function collect(session) {
    if (session.source.mode === 'legacy') {
      if (typeof session.source.readLegacy !== 'function') return empty();
      const result = await request(session, () => session.source.readLegacy(() => assertNetwork(session)));
      assertCurrent(session);
      for (const prayer of result.prayers) {
        const key = `prayers/${prayer.id}`;
        session.rows.set(key, { ...prayer, priestOnly: true, effectivePriestOnly: true });
      }
      for (const category of result.categories) session.rows.set('categories/' + category.id, category);
      return result;
    }
    const result = empty();
    for (const kind of kinds) {
      const accepted = new Map();
      const pages = session.source.allowedSets.map((setId) => ({ setId, after: undefined }));
      while (pages.length) {
        const { setId, after } = pages.shift();
        const page = await request(session, () => session.source.gateway.listIds(kind, setId, { pageSize, after }));
        if (!Array.isArray(page?.ids) || page.ids.length > pageSize || !page.ids.every(validCatalogId)
          || (page.cursor !== null && (page.cursor !== page.ids.at(-1) || page.cursor === after))) {
          throw catalogError('invalid-catalog-page');
        }
        const rows = await Promise.all(page.ids.filter((id) => !accepted.has(id)).map((id) => fetchRow(session, kind, id)));
        for (const row of rows) if (row?.effectiveAccessSets.includes(setId)) accepted.set(row.id, row);
        if (page.cursor !== null) pages.push({ setId, after: page.cursor });
      }
      result[kind] = [...accepted.values()];
    }
    return result;
  }

  async function catalog() {
    const session = await sessionForRead();
    if (!session) return null;
    if ((!session.content || session.incomplete) && !canRead()) deferred = true;
    if ((!session.content || session.incomplete) && canRead() && !session.blocked) {
      session.list ??= collect(session).then(content => {
        assertCurrent(session);
        session.content = content;
        session.incomplete = false;
      }).catch(error => handleFailure(session, error)).finally(() => { session.list = null; });
      await session.list;
    }
    if (session.generation !== generation) return null;
    let content = session.content;
    if (!content && session.rows.size) {
      // A deep link may be the only successful load before going offline.
      // Keep origin and ancestor validation in the usual assembly path.
      content = empty();
      for (const [key, row] of session.rows) {
        if (row) content[key.split('/')[0]].push(row);
      }
    }
    return content ? { mode: session.source.mode, content, generation } : null;
  }

  // Build a replacement independently. Partial pages never replace a good
  // listing and a late response cannot commit across a rights transition.
  async function refreshContent() {
    const session = current;
    if (!session?.source || session.list || session.refreshing || !canRead()) return;
    const next = createSession();
    next.source = session.source;
    session.refreshing = true;
    try {
      if (session.content) next.content = await collect(next);
      else {
        for (const [key, row] of session.rows) {
          if (row) await fetchRow(next, ...key.split('/'));
        }
      }
      assertCurrent(next);
      replace(next);
    } catch (error) {
      handleFailure(session, error);
    } finally { session.refreshing = false; }
  }

  async function readPrayer(id, publicData) {
    if (!validCatalogId(id)) return null;
    const session = await sessionForRead();
    if (!session) return null;
    try {
      if (session.source.mode === 'legacy') {
        if (!retains('prayers', id) && typeof session.source.readLegacyPrayer !== 'function') return null;
        const result = await fetchRow(session, 'prayers', id);
        assertCurrent(session);
        return result;
      }
      const row = await fetchRow(session, 'prayers', id);
      if (!row || (row.categoryIds !== undefined && !Array.isArray(row.categoryIds))) return null;
      const categories = new Map(publicData.categories.map((category) => [category.id, category]));
      const missing = new Map();
      async function loadAncestors(categoryId) {
        let count = 0;
        while (!noCategory(categoryId) && !categories.has(categoryId) && !missing.has(categoryId)) {
          if (++count > MAX_CATEGORY_DEPTH) return;
          const category = await fetchRow(session, 'categories', categoryId);
          if (!category) return;
          missing.set(categoryId, category);
          categoryId = category.parentId;
        }
      }
      for (const categoryId of new Set([row.categoryId, ...(row.categoryIds || [])])) await loadAncestors(categoryId);
      assertCurrent(session);
      return assembleCanonicalCatalog(publicData, { prayers: [row], categories: [...missing.values()] })
        .prayers.find((prayer) => prayer === row) ?? null;
    } catch (error) {
      handleFailure(session, error);
      return null;
    }
  }

  return { catalog, readPrayer, invalidate, retryClosed, reconcile, retains, refreshContent,
    unread: id => !!current?.source && validCatalogId(id) && !current.rows.has('prayers/' + id),
    get hasListing() { return !!current?.content; },
    get generation() { return generation; } };
}
