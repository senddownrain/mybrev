#!/usr/bin/env node
/**
 * Writes the three completed chapters to Firestore: bible_bel Ps 119 and Dn 3, bible_ru Ps 114.
 * Nothing else is touched, and a chapter that is neither the known old text nor the new one stops the run.
 * Deploy the web build that understands verse `id` first: an older one would move saved highlights.
 *
 *   node scripts/bible/upload-completed-chapters.mjs --project <id> [--service-account key.json]            # dry run
 *   node scripts/bible/upload-completed-chapters.mjs --project <id> [--service-account key.json] --apply
 *   … --project malitounik-dev --fill-empty --apply   # DEV only: create the absent books of both Bibles
 *
 * DEV uses the operator's impersonation of dev-publisher; any other project needs an explicit key.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';
import zlib from 'node:zlib';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const DEV = 'malitounik-dev';
const SEEDS = { bible_bel: 'bible_seed_bel_mixed.json.gz', bible_ru: 'bible_seed_ru.json.gz' };
const readBooks = (collection) => JSON.parse(zlib.gunzipSync(
  fs.readFileSync(path.join(ROOT, 'scripts/bible', SEEDS[collection]))).toString('utf8')).books;
const plain = (value) => JSON.parse(JSON.stringify(value ?? null, (_, item) => (typeof item === 'bigint' ? Number(item) : item)));

/** The chapter as the first import stored it, derived from the completed one. */
function firstImport(collection, verses) {
  if (collection === 'bible_ru') return [...verses.slice(0, 7), `${verses[7]} ${verses[8]}`, ''];
  return verses.filter((verse) => (verse.id ?? verse.num) < 1000)
    .map((verse) => (verse.num > 90 && verses.length === 100 ? `(${verse.num}) ${verse.text}` : verse.text));
}

export function completedChapters() {
  return [['bible_bel', 'ps', 119], ['bible_bel', 'dn', 3], ['bible_ru', 'ps', 114]].map(([collection, book, chapter]) => {
    const expected = readBooks(collection).find((item) => item.id === book).chapters[chapter - 1];
    return { collection, book, chapter, expected, before: firstImport(collection, expected) };
  });
}

export function planChapter(current, expected, before) {
  if (isDeepStrictEqual(plain(current), expected)) return 'same';
  if (isDeepStrictEqual(plain(current), before)) return 'update';
  throw new Error('The stored chapter differs from both known texts');
}

async function openFirestore(projectId, keyFile) {
  if (projectId === DEV) {
    const { devFirestore } = await import('../content/publisher/firestore-live.mjs');
    return devFirestore({ projectId, databaseId: '(default)' }, `dev-publisher@${DEV}.iam.gserviceaccount.com`);
  }
  if (!keyFile) throw new Error('--service-account is required');
  const credentials = JSON.parse(fs.readFileSync(keyFile, 'utf8'));
  if (credentials.project_id !== projectId) throw new Error('The key belongs to another project');
  const { Firestore } = await import('@google-cloud/firestore');
  return new Firestore({ projectId, credentials, preferRest: true });
}

async function fillEmpty(db, apply) {
  for (const collection of Object.keys(SEEDS)) {
    if (!(await db.collection(collection).limit(1).get()).empty) { console.log(`${collection}: not empty, left as is`); continue; }
    const books = readBooks(collection);
    console.log(`${collection}: ${books.length} books to create`);
    if (!apply) continue;
    for (let i = 0; i < books.length; i += 8) {
      await Promise.all(books.slice(i, i + 8).map(({ id, name, order, chapters }) => db.doc(`${collection}/${id}`).create({
        id, name, order, chapterCount: chapters.length,
        chapters: Object.fromEntries(chapters.map((verses, index) => [String(index + 1), verses])),
      })));
    }
  }
}

async function main() {
  const { values } = parseArgs({ options: { project: { type: 'string' }, 'service-account': { type: 'string' },
    apply: { type: 'boolean', default: false }, 'fill-empty': { type: 'boolean', default: false } } });
  if (!values.project) throw new Error('--project is required');
  if (values['fill-empty'] && values.project !== DEV) throw new Error('--fill-empty is for DEV only');
  const db = await openFirestore(values.project, values['service-account']);
  try {
    if (values['fill-empty']) return await fillEmpty(db, values.apply);
    // All three are checked before the first write.
    const plans = await Promise.all(completedChapters().map(async (item) => {
      const ref = db.doc(`${item.collection}/${item.book}`);
      const snapshot = await ref.get();
      const label = `${item.collection}/${item.book} ${item.chapter}`;
      try {
        return { ...item, ref, label, snapshot, action: planChapter(snapshot.get(`chapters.${item.chapter}`), item.expected, item.before) };
      } catch (error) { throw new Error(`${label}: ${error.message}`, { cause: error }); }
    }));
    for (const { label, action, before, expected } of plans) console.log(`${label}: ${action} (${before.length} → ${expected.length} rows)`);
    if (!values.apply) { console.log('Dry run. Add --apply to write.'); return; }
    const batch = db.batch();
    const changes = plans.filter((item) => item.action === 'update');
    for (const { ref, chapter, expected, snapshot } of changes) {
      batch.update(ref, { [`chapters.${chapter}`]: expected }, { lastUpdateTime: snapshot.updateTime });
    }
    if (changes.length) await batch.commit();
    for (const { ref, chapter, expected, before, label } of plans) {
      if (planChapter((await ref.get()).get(`chapters.${chapter}`), expected, before) !== 'same') throw new Error(`${label}: not verified`);
    }
    console.log(`Written ${changes.length}, verified ${plans.length}`);
  } finally { await db.terminate(); }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exit(1); });
}
