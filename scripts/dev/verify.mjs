// Read-only by default. --access --apply creates temporary DEV identities and removes their own claims.
import assert from 'node:assert/strict';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { readFileSync } from 'node:fs';
import { initializeApp, deleteApp } from 'firebase/app';
import { getAuth, signInAnonymously, deleteUser } from 'firebase/auth';
import { getFirestore, getDoc, doc, setLogLevel } from 'firebase/firestore/lite';
import { applicationDefault, initializeApp as admin, deleteApp as close } from 'firebase-admin/app';
import { initializeFirestore } from 'firebase-admin/firestore';
import { createAccessSetsV2Gateway } from '../../src/services/accessSetsV2Gateway.mjs';
import { permittedCanonicalRow } from '../../src/utils/accessSetsV2Policy.mjs';

const projectId = 'malitounik-dev';
const origin = 'https://malitounik-dev.web.app/';
const json = async path => {
  const r = await fetch(origin + path, { redirect: 'error' });
  assert.equal(r.status, 200);
  return r.json();
};
const config = await json('__/firebase/init.json');
assert(config.projectId === projectId && config.appId === '1:1014733316034:web:0870443100d3cf2b2ec05b');
const pointer = await json('content-release/v1/current.json');
assert(pointer.schemaVersion === 1 && pointer.releaseSeq >= 1);
setLogLevel('silent');
const app = initializeApp(config);
const db = getFirestore(app);
const gate = createAccessSetsV2Gateway(db);
const denied = promise => assert.rejects(promise, { code: 'permission-denied' });
try {
  const current = (await getDoc(doc(db, 'contentManifest/current'))).data();
  assert.equal(Object.keys(current.collections).length, 17);
  await denied(gate.readContent('prayers', 'dev-alpha'));
  console.log('DEV Hosting, public manifest and unauthenticated denial OK');
  if (process.argv.includes('--access')) {
    assert(process.argv.includes('--apply'), 'Temporary DEV identities require --access --apply');
    assert(!process.env.FIRESTORE_EMULATOR_HOST && !process.env.GOOGLE_APPLICATION_CREDENTIALS);
    process.env.GOOGLE_CLOUD_QUOTA_PROJECT = projectId;
    const owner = admin({ projectId, credential: applicationDefault() });
    const cleanup = initializeFirestore(owner, { preferRest: true });
    try {
      const codes = JSON.parse(readFileSync(join(homedir(), '.malitounik-dev', 'codes.json')));
      for (const id of ['dev-alpha', 'dev-beta']) {
        const { user } = await signInAnonymously(getAuth(app));
        const uid = user.uid;
        try {
          assert.equal(await gate.readMode(), 'canonical');
          await denied(gate.readContent('prayers', id));
          await gate.activate(uid, codes[id], { deviceName: 'DEV smoke', client: 'Web', platform: 'Node' });
          assert.deepEqual((await gate.readEntitlements(uid)).allowedSets, [id]);
          for (const kind of ['prayers', 'categories']) {
            assert.deepEqual((await gate.listIds(kind, id)).ids, [id]);
            assert(permittedCanonicalRow(await gate.readContent(kind, id), [id]));
            await denied(gate.readContent(kind, id === 'dev-alpha' ? 'dev-beta' : 'dev-alpha'));
          }
          console.log(id, 'activation, own catalog and cross-profile denial OK');
        } finally {
          try {
            const batch = cleanup.batch();
            for (const collection of ['accessDeviceGrantsV2', 'accessActivationClaimsV2']) batch.delete(cleanup.doc(collection + '/' + uid));
            await batch.commit();
          } finally { await deleteUser(user); }
        }
      }
    } finally { await close(owner); }
  }
} finally { await deleteApp(app); }
