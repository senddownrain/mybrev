// Build local acceptance files from the app's public bundled calendar.
// The snapshot-shaped files contain only public calendar/readings documents.
import fs from 'node:fs';
import path from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { decodeCollection, describeDocuments, encodeCollection } from '../content/lib/app-content.mjs';
import { projectRecord } from '../content/release-builder/schema.mjs';
import { PUBLIC_FIELDS } from '../../src/utils/contentRelease/publicFields.mjs';

const [assets, output] = process.argv.slice(2);
if (!assets || !output) throw new Error('Usage: node scripts/ordo/pack-ordo-03-local.mjs <Flutter assets/content> <local output>');
const decode = (name) => {
  const file = path.join(assets, `${name}.json.gz`);
  const raw = JSON.parse(gunzipSync(fs.readFileSync(file)));
  return { raw, docs: decodeCollection(raw) };
};
const candidate = JSON.parse(fs.readFileSync(new URL('../../src/data/ordo/notes.json', import.meta.url), 'utf8'));
const projected = candidate.notes.map((note) => projectRecord('liturgicalOrdoNotes',
  Object.fromEntries(Object.entries(note).filter(([field]) => PUBLIC_FIELDS.liturgicalOrdoNotes.has(field))), () => {}));
const meta = decode('liturgicalCalendarMeta').docs.current;
if (candidate.revision <= meta.notesRevision) throw new Error('The review revision must be newer than the app bundle.');
const local = {
  liturgicalCalendarMeta: [{ ...meta, notesRevision: candidate.revision }],
  liturgicalOrdoNotes: projected,
};
const collectionDir = path.join(output, 'collections');
const snapshotDir = path.join(output, 'snapshot');
fs.mkdirSync(collectionDir, { recursive: true });
fs.mkdirSync(snapshotDir, { recursive: true });
for (const [collection, rows] of Object.entries(local)) {
  const { raw } = decode(collection);
  const { hashes } = describeDocuments(rows);
  const file = { schemaVersion: raw.schemaVersion, collection, contentVersion: raw.contentVersion + 1,
    ...encodeCollection(rows), hashes };
  fs.writeFileSync(path.join(collectionDir, `${collection}.json.gz`), gzipSync(Buffer.from(JSON.stringify(file))));
}

const collections = {};
for (const collection of ['liturgicalCelebrations', 'liturgicalDioceseOverrides', 'liturgicalYearOverrides', 'liturgicalOrdoNotes', 'readings']) {
  const values = local[collection] || Object.values(decode(collection).docs);
  const documents = values.map(({ id, ...data }) => ({ id, data }));
  const file = `${collection}.json`;
  collections[collection] = { file, documentCount: documents.length };
  fs.writeFileSync(path.join(snapshotDir, file), JSON.stringify({ schemaVersion: 1, collectionPath: collection, documents }));
}
fs.writeFileSync(path.join(snapshotDir, 'manifest.json'), JSON.stringify({
  schemaVersion: 1, exportedAt: `Flutter bundled calendar revision ${meta.revision}, ORDO-03 notes revision ${candidate.revision}`, collections,
}));
console.log(JSON.stringify({ calendarRevision: meta.revision, baseNotesRevision: meta.notesRevision,
  notesRevision: candidate.revision, documents: projected.length }));
