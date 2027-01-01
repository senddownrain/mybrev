/** What an editor previews: the published corpus plus prepared and unsaved edits. */
import { collection, doc, getDoc, getDocs, query, where } from 'firebase/firestore';
import { db } from '@/plugins/firebase';
import { isContentReleaseV1 } from '@/utils/contentRelease/activeMode.js';
import { isRetired } from '@/utils/contentRelease/selectors.mjs';
import { getPeriodDayDocumentId } from '@/utils/ordo/periods.js';
import { overlayReader, pendingRows } from '@/utils/editorial/overlayReader.mjs';
import { readPendingChanges } from './editorialService';

const rowOf = (snapshot) => ({ ...snapshot.data(), id: snapshot.id });
const FIELD = { date: '_date', feast: '_feast' };

/** The same interface over Firestore, for a build without Content Release V1. Reads are kept for the page. */
function firestoreReader() {
  const memo = new Map();
  const once = (key, read) => {
    if (!memo.has(key)) memo.set(key, read().catch((error) => { memo.delete(key); throw error; }));
    return memo.get(key).then((value) => (value ? JSON.parse(JSON.stringify(value)) : value));
  };
  const find = (name, ...filters) => getDocs(query(collection(db, name), ...filters)).then(({ docs }) => docs.map(rowOf));
  const select = ([name, kind, ...values]) => once(JSON.stringify([name, kind, values]), async () => {
    let rows;
    if (kind === 'dayId') {
      rows = [...await find(name, where('_dayId', '==', values[0])), ...await find(name, where('_dayIds', 'array-contains', values[0]))];
    } else if (kind === 'period') {
      rows = await find(name, where('_periodType', '==', values[0]), where('_periodWeekNumber', '==', values[1]), where('_dayOfWeek', '==', values[2]));
    } else rows = await find(name, where(FIELD[kind], '==', values[0]));
    return rows.filter((row) => !isRetired(name, row));
  });
  const reader = {
    get: (name, id) => once(`${name}/${id}`, async () => {
      const snapshot = await getDoc(doc(db, name, id));
      return snapshot.exists() ? rowOf(snapshot) : null;
    }),
    async periodDay(type, week, day) {
      const id = getPeriodDayDocumentId(type, week, day);
      return (id && await reader.get('days', id)) || (await reader.query([
        ['days', 'period', type, `${week}`, `${day}`], ['days', 'period', type, Number(week), Number(day)],
      ]))[0] || null;
    },
    query: async (selectors) => [...new Map((await Promise.all(selectors.map(select))).flat().map((row) => [row.id, row])).values()],
    all: (name) => once(name, () => find(name)),
  };
  return reader;
}

/** The admin tab may be older than the last publication, so it looks for a newer release first. */
async function releaseCorpus() {
  const [{ updateContentRelease }, { openLiturgicalRelease }] = await Promise.all([
    import('@/utils/contentRelease/index.js'), import('@/utils/contentRelease/liturgical.js')]);
  await updateContentRelease();
  return openLiturgicalRelease();
}

/** The published corpus without any prepared edit. */
export const openPublishedReader = async () => (isContentReleaseV1() ? releaseCorpus() : firestoreReader());

export async function openEditorialReader() {
  const base = await openPublishedReader();
  const changes = await readPendingChanges();
  const rows = await pendingRows(base, changes);
  return { base, changes, rows, reader: overlayReader(base, rows) };
}

/** Whole collections for a dependency check. Free on Content Release V1; otherwise one read per document. */
export async function readCorpus(reader, collections) {
  return Object.fromEntries(await Promise.all(collections.map(async (name) => [name, await reader.all(name)])));
}
