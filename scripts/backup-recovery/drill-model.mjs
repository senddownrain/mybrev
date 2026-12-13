// B6 backup/recovery drill — synthetic corpus, public projection and
// compensation (rollback = NEW releaseSeq, never a rewind of the counter).
// Every value here is synthetic; no real or closed text is used.

import { canonicalJson, digestDocuments, docDigest, fromFields, sha256, toFields } from './snapshot.mjs';

export const V1_COLLECTIONS = Object.freeze([
  'days', 'readings', 'liturgicalTemplates', 'liturgicalProperTexts', 'invitatoriums', 'completoriums',
  'liturgicalCalendarMeta', 'liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides',
  'liturgicalOrdoNotes', 'prayers', 'prayerCategories',
]);
export const CANARY_MARK = 'G5-SYNTHETIC-PROTECTED-CANARY';
export const CONTROL_PATH = 'contentReleaseControl/current';
export const PUBLIC_TAGS_PATH = 'priestContentControl/publicPrayerTags';

const p = (path, data) => ({ path, fields: toFields(data) });

/** Deterministic synthetic corpus: 13 V1 collections, legacy manifests, controls, canaries. */
export function syntheticCorpus() {
  const docs = [
    p('days/2026-12-21', { dayId: '2026-12-21', season: 'advent', week: 4, weekday: 1, hours: { lauds: 'tpl-lauds', vespers: 'tpl-vespers' }, title: 'Панядзелак IV тыдня Адвэнту' }),
    p('days/2026-12-25', { dayId: '2026-12-25', season: 'christmas', _feast: 'nativity', _dayIds: ['2026-12-25'], rank: 'solemnity', vespers: { first: 'I', second: 'II' } }),
    p('days/2026-03-29', { dayId: '2026-03-29', season: 'lent', holyweek: true, period: { week: '6', day: 0 } }),
    p('readings/advent-4-mon', { setId: 'advent-4-mon', cycle: 'C', alternatives: [{ id: 'a', ref: 'Lk 1,5-25' }, { id: 'b', ref: 'Lk 1,26-38' }], flatSet: false, _massReadingsRef: { doc: 'advent-4-mon' } }),
    p('readings/nativity-night', { setId: 'nativity-night', cycle: 'ABC', items: ['Is 9,1-6', 'Tt 2,11-14', 'Lk 2,1-14'], weight: 1.5 }),
    p('liturgicalTemplates/tpl-lauds', { kind: 'lauds', blocks: ['hymn', 'psalmody', 'reading', 'benedictus'] }),
    p('liturgicalTemplates/tpl-vespers', { kind: 'vespers', blocks: ['hymn', 'psalmody', 'reading', 'magnificat'] }),
    p('liturgicalProperTexts/nativity', { celebrationId: 'nativity', sparse: true, parts: { antiphon: 'Сінтэтычная антыфона' } }),
    p('liturgicalProperTexts/common-bvm', { celebrationId: 'common-bvm', common: true }),
    p('invitatoriums/advent', { season: 'advent', antiphon: 'Сінтэтычны заклік' }),
    p('completoriums/sunday', { weekday: 0, psalms: ['Ps 91'] }),
    p('completoriums/monday', { weekday: 1, psalms: ['Ps 86'] }),
    p('liturgicalCalendarMeta/current', { calendarVersion: 7, liturgyDataVersion: 3, years: [2026, 2027] }),
    p('liturgicalCelebrations/nativity', { celebrationId: 'nativity', rank: 1, date: '12-25' }),
    p('liturgicalCelebrations/st-stephen', { celebrationId: 'st-stephen', rank: 7, date: '12-26' }),
    p('liturgicalDioceseOverrides/minsk-mahilyou', { diocese: 'minsk-mahilyou', moves: [{ from: 'x', to: 'y' }] }),
    p('liturgicalDioceseOverrides/hrodna', { diocese: 'hrodna', moves: [] }),
    p('liturgicalDioceseOverrides/pinsk', { diocese: 'pinsk', moves: [] }),
    p('liturgicalDioceseOverrides/viciebsk', { diocese: 'viciebsk', moves: [] }),
    p('liturgicalYearOverrides/2026', { year: 2026, transfers: [{ celebrationId: 'st-joseph', to: '2026-03-20' }] }),
    p('liturgicalOrdoNotes/2026-12-25', { note: 'Сінтэтычная нататка Ordo', diocese: null }),
    p('prayers/pater', { prayerId: 'pater', title: 'Ойча наш', categoryId: 'basic', visibility: 'public', tags: ['daily'] }),
    p('prayers/ave', { prayerId: 'ave', title: 'Вітай, Марыя', categoryId: 'basic', visibility: 'public', comments: [{ text: 'Сінтэтычны каментар' }] }),
    p('prayers/canary-closed', { prayerId: 'canary-closed', title: CANARY_MARK, categoryId: 'priest', visibility: 'protected', access: { accessSets: ['priest'] } }),
    p('prayers/canary-collision', { prayerId: 'canary-collision', title: CANARY_MARK, categoryId: 'basic', visibility: 'public', access: { accessSets: ['priest'] } }),
    p('prayerCategories/basic', { categoryId: 'basic', title: 'Асноўныя', parent: null, visibility: 'public' }),
    p('prayerCategories/priest', { categoryId: 'priest', title: CANARY_MARK, parent: null, visibility: 'protected' }),
    // Legacy delivery: manifests/indexes kept for old clients.
    p('contentManifest/current', { revision: 41, collections: ['days', 'readings', 'prayers'], updatedAt: new Date('2026-12-05T11:00:00Z') }),
    p('contentManifest/days', { revision: 41, hashes: { '2026-12-21': 'h1', '2026-12-25': 'h2', '2026-03-29': 'h3' } }),
    p('contentManifest/readings', { revision: 40, hashes: { 'advent-4-mon': 'h4', 'nativity-night': 'h5' } }),
    p(PUBLIC_TAGS_PATH, { revision: 12, assignments: { pater: ['daily'], ave: [] } }),
    // Control revision (release sequence) and protected stores.
    p(CONTROL_PATH, { releaseSeq: 1, contentVersion: 'cv-1', digest: 'set-after-seed', revoked: [] }),
    p('canonicalCatalog/priest-book', { title: CANARY_MARK, protected: true }),
    p('canonicalCatalog/priest-book/items/i1', { text: CANARY_MARK, order: 1 }),
  ];
  return docs;
}

/** Exactly what may leave Firestore for the public CDN: V1 collections, public visibility, no access sets. */
export function publicProjection(docs) {
  const out = [];
  for (const doc of docs) {
    const [collection, , sub] = doc.path.split('/');
    if (sub || !V1_COLLECTIONS.includes(collection)) continue;
    const data = fromFields(doc.fields);
    if ((collection === 'prayers' || collection === 'prayerCategories') && (data.visibility !== 'public' || data.access)) continue;
    out.push(doc);
  }
  const text = canonicalJson(out.map(({ path, fields }) => ({ path, fields })));
  if (text.includes(CANARY_MARK)) throw new Error('protected canary leaked into the public projection');
  return { docs: out, ...digestDocuments(out) };
}

/** V1 content digest (what the release control records). */
export function contentDigest(docs) {
  return digestDocuments(docs.filter((d) => V1_COLLECTIONS.includes(d.path.split('/')[0]) && d.path.split('/').length === 2)).digest;
}

/**
 * Build a compensation plan that restores the content of `baseline` while the
 * live control is at `current`. Rules: new seq = current.releaseSeq + 1;
 * revoked documents stay revoked (never resurrected); every write is CAS on the
 * observed updateTime; the control doc itself is CAS so a concurrent writer
 * makes the whole plan fail closed.
 */
export function planCompensation({ baselineDocs, currentDocs, control, reason }) {
  const ctl = fromFields(control.fields);
  const revoked = new Set(ctl.revoked || []);
  const base = new Map(baselineDocs.filter((d) => isV1Doc(d)).map((d) => [d.path, d]));
  const cur = new Map(currentDocs.filter((d) => isV1Doc(d)).map((d) => [d.path, d]));
  const writes = [];
  const skippedRevoked = [];
  for (const [path, doc] of base) {
    if (revoked.has(path)) { skippedRevoked.push(path); continue; }
    const now = cur.get(path);
    if (now && docDigest(now) === docDigest(doc)) continue;
    writes.push({ path, fields: doc.fields, precondition: now ? { updateTime: now.updateTime } : { exists: false } });
  }
  for (const [path, now] of cur) {
    if (!base.has(path) && !revoked.has(path)) writes.push({ path, delete: true, precondition: { updateTime: now.updateTime } });
  }
  const expectedDocs = new Map(cur);
  for (const w of writes) {
    if (w.delete) expectedDocs.delete(w.path); else expectedDocs.set(w.path, { path: w.path, fields: w.fields });
  }
  const expectedDigest = contentDigest([...expectedDocs.values()]);
  const nextSeq = Number(ctl.releaseSeq) + 1;
  const controlWrite = {
    path: CONTROL_PATH,
    precondition: { updateTime: control.updateTime },
    fields: toFields({ ...ctl, releaseSeq: nextSeq, contentVersion: `cv-${nextSeq}`, digest: expectedDigest, compensationOf: ctl.releaseSeq, reason }),
  };
  const plan = { fromSeq: Number(ctl.releaseSeq), nextSeq, writes: [...writes, controlWrite], skippedRevoked, expectedDigest };
  plan.planSha256 = sha256(canonicalJson(plan.writes.map((w) => ({ path: w.path, delete: Boolean(w.delete), fields: w.fields || null, precondition: w.precondition }))));
  return plan;
}

function isV1Doc(doc) {
  const parts = doc.path.split('/');
  return parts.length === 2 && V1_COLLECTIONS.includes(parts[0]);
}
