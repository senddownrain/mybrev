import assert from 'node:assert/strict';
import { applicationDefault, deleteApp, initializeApp } from 'firebase-admin/app';
import { initializeFirestore } from 'firebase-admin/firestore';
import { CONTENT_CONTROL } from '../../src/utils/prayerStoragePlan.mjs';
import { CATALOG_ROLLOUT } from '../lib/access-sets-v2-storage-plan.mjs';
import { devProject } from './web-config.mjs';

if (process.argv.slice(2).join(' ') !== '--apply') {
  console.log(`DEV plan: create ${CONTENT_CONTROL} at version 0 if absent and ${CATALOG_ROLLOUT} is canonical.`);
} else {
  assert(!process.env.FIRESTORE_EMULATOR_HOST, 'Use DEV Firestore');
  process.env.GOOGLE_CLOUD_QUOTA_PROJECT = devProject;
  const app = initializeApp({ projectId: devProject, credential: applicationDefault() });
  try {
    const db = initializeFirestore(app, { preferRest: true });
    const status = await db.runTransaction(async tx => {
      const state = db.doc(CONTENT_CONTROL);
      const [rollout, current] = await tx.getAll(db.doc(CATALOG_ROLLOUT), state);
      assert.equal(rollout.data()?.mode, 'canonical', 'Expected the seeded DEV canonical catalog');
      if (current.exists) {
        assert(Number.isSafeInteger(current.data()?.version) && current.data().version >= 0, 'Invalid catalog version');
        return 'already initialized';
      }
      tx.create(state, { version: 0, lockUid: '' });
      return 'initialized at version 0';
    });
    console.log(`DEV catalog state ${status}`);
  } finally {
    await deleteApp(app);
  }
}
