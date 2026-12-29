/**
 * Bible plans in the admin. Published plans are read from the public catalog, exactly as an app gets them;
 * drafts and prepared changes live in the shared private queue, see editorialService.
 */
import { collection, doc, getDocFromServer, getDocsFromServer, limit, query, runTransaction, serverTimestamp, where } from 'firebase/firestore';
import { getAuth } from 'firebase/auth';
import { BUNDLED_HISTORY, loadCorpus } from '../../shared/bible-plans/edition.mjs';
import { digest, isSha } from '../../shared/bible-plans/profile.mjs';
import { firebaseApp } from '@/plugins/firebase';
import { getPriestEditorDb } from '@/plugins/priestFirebase';
import { fetchBibleBook } from '@/services/bibleService';
import { orderChange, PLAN_COLLECTION, PLAN_ORDER, planChange, planSha } from '@/utils/biblePlans/changes.mjs';
import { reviewFor } from '@/utils/biblePlans/editor.mjs';
import { assertChange, changeKey, EDITORIAL_CHANGES, EDITORIAL_RELEASES, EditorialError } from '@/utils/editorial/changes.mjs';

const ROOT = '/bible-plans/v1';
const LOCKED = 'Гэты план ужо перададзены на публікацыю. Дачакайцеся выніку або адклічыце публікацыю.';
const MOVED = 'Гэты план паспелі змяніць у іншым акне. Абнавіце старонку і паўтарыце праўку.';
const DAMAGED = 'Не атрымалася прачытаць апублікаваныя планы. Паўтарыце пазней.';

export { loadCorpus };

/** A catalog that was public once. Its address is its hash, so a wrong answer is always noticed. */
export async function readCatalog(sha) {
  const response = isSha(sha) && await fetch(`${ROOT}/objects/${sha}.json`);
  if (!response?.ok) throw new EditorialError('unavailable', DAMAGED);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (await digest(bytes) !== sha) throw new EditorialError('unavailable', DAMAGED);
  return JSON.parse(new globalThis.TextDecoder().decode(bytes));
}

/** `null` before the first publication. A failed request is never taken for an empty catalog. */
export async function readPublishedCatalog() {
  const response = await fetch(`${ROOT}/current.json`, { cache: 'no-store' });
  if (response.status === 404) return null;
  if (!response.ok) throw new EditorialError('unavailable', DAMAGED);
  // The local development server answers with the page of the app.
  if (response.headers.get('content-type')?.includes('text/html')) return null;
  return readCatalog((await response.json()).sha256);
}

const byDate = (a, b) => b.releaseSeq - a.releaseSeq;
/** Everything the plan pages show. */
export async function readPlans() {
  const db = await getPriestEditorDb();
  const [catalog, pending, releases] = await Promise.all([
    readPublishedCatalog(),
    getDocsFromServer(query(collection(db, EDITORIAL_CHANGES), where('collection', '==', PLAN_COLLECTION), limit(100))),
    getDocsFromServer(query(collection(db, EDITORIAL_RELEASES), where('kind', '==', 'bible-plans'), limit(200))),
  ]);
  const published = releases.docs.map((row) => ({ ...row.data(), id: row.id })).filter(({ status }) => status === 'published').sort(byDate);
  const live = await Promise.all((catalog?.plans ?? []).map(async (plan) => ({ planId: plan.id, revision: plan.revision, planSha256: await planSha(plan) })));
  return { catalog, releases: published, history: [...BUNDLED_HISTORY, ...live, ...published.flatMap(({ plans }) => plans ?? [])],
    changes: new Map(pending.docs.map((row) => [row.data().documentId, { ...row.data(), id: row.id }])) };
}

/**
 * Save prepared plan changes together. A `ready` plan carries the report that an editor has read exactly this text;
 * without it the change is a draft and cannot be published. `version` is the prepared change the editor opened.
 * @param {{current: object|null, next: object|null, ready?: boolean, version?: number}[]} items
 */
export async function stagePlans(items) {
  const corpus = items.some(({ ready }) => ready) ? await loadCorpus() : null;
  const rows = await Promise.all(items.map(async ({ current, next, ready, version }) => ({
    id: (next ?? current).id, version, title: (next ?? current).title || (next ?? current).id,
    change: await planChange(current, next, ready ? await reviewFor(next, corpus) : null),
  })));
  await store(rows);
}

/** The order of the plans and the dates on which the app offers them first. */
export async function stageOrder(catalog, order, recommendations, version) {
  await store([{ id: PLAN_ORDER, version, title: 'Парадак і час планаў', change: await orderChange(catalog, order, recommendations) }]);
}

async function store(rows) {
  const db = await getPriestEditorDb();
  const author = getAuth(firebaseApp).currentUser?.uid || '';
  await runTransaction(db, async (tx) => {
    const refs = rows.map(({ id }) => doc(db, EDITORIAL_CHANGES, changeKey(PLAN_COLLECTION, id)));
    const pending = [];
    for (const ref of refs) pending.push((await tx.get(ref)).data());
    if (pending.some((row) => row?.releaseId)) throw new EditorialError('locked', LOCKED);
    if (pending.some((row, index) => (row?.version || 0) !== (rows[index].version || 0))) throw new EditorialError('moved', MOVED);
    rows.forEach(({ change, title }, index) => {
      if (!change) { if (pending[index]) tx.delete(refs[index]); return; }
      tx.set(refs[index], { ...assertChange(change), title, author, version: (pending[index]?.version || 0) + 1, updatedAt: serverTimestamp(), releaseId: null });
    });
  });
}

export async function readPlanChange(id) {
  const db = await getPriestEditorDb();
  return (await getDocFromServer(doc(db, EDITORIAL_CHANGES, changeKey(PLAN_COLLECTION, id)))).data() ?? null;
}

const books = new Map();
/** Verses of one passage from the same text the Bible section shows. */
export async function readPassage(language, { book, chapter, firstVerse = 1, lastVerse = Infinity }) {
  const key = `${language}/${book}`;
  if (!books.has(key)) {
    const loading = fetchBibleBook(language, book);
    books.set(key, loading);
    loading.catch(() => books.delete(key));
  }
  const rows = (await books.get(key))?.chapters?.[chapter] ?? [];
  return rows.map((verse, index) => ({ num: Number(verse?.num ?? verse?.verse ?? index + 1), text: String(verse?.text ?? verse) }))
    .filter(({ num }) => num >= firstVerse && num <= lastVerse);
}
