import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { parseArgs } from 'node:util';
import { createCanonicalCatalogWriter } from './lib/access-sets-v2-writer.mjs';

const { values } = parseArgs({
  options: {
    project: { type: 'string' }, actor: { type: 'string' }, version: { type: 'string' },
    apply: { type: 'boolean', default: false }, 'approve-digest': { type: 'string' },
  },
});
const { project, actor, apply } = values;
const digest = values['approve-digest'];
const version = Number(values.version);
const emulator = process.env.FIRESTORE_EMULATOR_HOST;
if (!actor || !Number.isSafeInteger(version) || version < 1
  || (emulator ? !/^(?:localhost|127\.0\.0\.1):\d+$/.test(emulator) || !/^demo-[a-z0-9-]+$/.test(project)
    : project !== 'ibreviaryby')
  || apply !== /^[a-f0-9]{64}$/.test(digest ?? '')) {
  throw new Error('Specify --project, --actor and --version. Applying requires --apply --approve-digest SHA256.');
}
const app = initializeApp({ projectId: project }, 'restore-prayer-tag-change');
try {
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const result = await createCanonicalCatalogWriter(db).restoreTag(actor, version, { apply, planDigest: digest });
  console.log(JSON.stringify({ ...result, applied: apply }));
} finally {
  await deleteApp(app);
}
