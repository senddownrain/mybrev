#!/usr/bin/env node
// Offline field-level publication plan. Pass one or more local snapshot directories.
import { openFirestoreSnapshot } from '../lib/firestore-snapshot.mjs';

const feastId = '28-12-holy-innocents';
const intercession = /(?<=Ты паслаў у неба Немаўлят)(?:\u00ad|&shy;|&#173;|&#x0*ad;)?(?=мучанікаў як першы плён свайго валадарства,)/giu;
const oldMagnificat = 'Скінуў магутных з трону';
const prayerIds = [
  '0kLoQXDhOiKWFeCGFx2r',
  '5xWsRuPymtSvnjjFdCVo',
  'mybrev-devotion-blessed-virgin-mary-vesper',
  'mybrev-devotion-office-for-dead-vesper',
];
const targets = [
  ['liturgicalProperTexts', [feastId], 'laudesInter', (text) => text.replace(intercession, '-')],
  ['days', [feastId, 'christmas-28-12'], 'laudesInter', (text) => text.replace(intercession, '-')],
  ['prayers', prayerIds, 'text', (text) => text.replaceAll(oldMagnificat, 'Скінуў магутных з трона')],
];

const directories = process.argv.slice(2);
if (!directories.length || directories.some((directory) => directory.startsWith('--'))) {
  throw new Error('Usage: node scripts/liturgy/plan-christmas-text-corrections.mjs SNAPSHOT [SNAPSHOT ...]');
}
const snapshots = await Promise.all(directories.map(openFirestoreSnapshot));
const changes = [];
const missing = [];
for (const [collection, ids, field, correct] of targets) {
  const snapshot = snapshots.find((item) => item.collectionPaths.includes(collection));
  for (const id of ids) {
    const path = `${collection}/${id}`;
    const document = await snapshot?.document(collection, id);
    const before = document?.[field];
    if (typeof before !== 'string') {
      missing.push({ path, field });
      continue;
    }
    const after = correct(before);
    if (before !== after) changes.push({ path, field, before, after });
  }
}
console.log(JSON.stringify({ changes, missing }, null, 2));
