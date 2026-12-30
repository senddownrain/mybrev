import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { codeFixture } from './fixtures/access-codes-callable.mjs';
import { copyAccessCode, createAccessSetsV2Admin } from '../src/services/accessSetsV2Admin.mjs';
import { accessSetsV2CodeProof, parseAccessSetsV2Code } from '../src/utils/accessSetsV2Code.mjs';

const issue = { profileId: 'parish', prefix: 'TEST' };
const path = id => 'accessCodesV2/' + id;
const original = id => path(id) + '/private/original';

function setup() {
  const docs = new Map([
    ['admins/manager', { role: 'admin' }],
    ['admins/owner', { role: 'superadmin' }],
    ['admins/reader', { role: 'reader', priestAccess: true }],
    ['accessProfilesV2/parish', { status: 'active' }],
  ]);
  const reads = [];
  function collection(name) {
    return { doc(id) {
      const key = name + '/' + id;
      return {
        key, collection: child => collection(key + '/' + child),
        get() {
          reads.push(key);
          return { exists: docs.has(key), data: () => docs.get(key) };
        },
      };
    } };
  }
  const db = {
    collection,
    async runTransaction(work) {
      const next = new Map(docs);
      const result = await work({
        get: ref => ref.get(),
        create({ key }, data) {
          if (next.has(key) || (db.failSeal && key.endsWith('/private/original'))) throw new Error('test-write-failure');
          next.set(key, data);
        },
        update({ key }, data) { next.set(key, { ...next.get(key), ...data }); },
      });
      for (const [key, data] of next) docs.set(key, data);
      return result;
    },
  };
  const call = codeFixture(db);
  const admin = createAccessSetsV2Admin(null, data => call('manager', data));
  return { db, docs, reads, call, admin };
}

test('issue commits only metadata and a sealed original, copy reads one code and sends no-store', async () => {
  const { docs, reads, admin, call } = setup();
  const issued = await admin.issueCode(issue);
  assert.deepEqual(Object.keys(issued), ['codeId']);
  const { codeId } = issued;
  await admin.issueCode(issue);
  reads.length = 0;
  const { code } = await admin.copyCode(codeId);
  const parsed = parseAccessSetsV2Code(code);
  assert.equal(parsed.codeId, codeId);
  assert.equal(docs.get(path(codeId)).codeProof, await accessSetsV2CodeProof(parsed.canonical));
  assert.deepEqual(docs.get(path(codeId) + '/client/profile'), { profileId: 'parish' });
  assert.ok(!JSON.stringify([...docs]).includes(code));
  assert.deepEqual(reads.filter(key => key.startsWith('accessCodesV2/')), [path(codeId), original(codeId)]);
  const headers = {};
  const copy = await call('owner', { action: 'copy', codeId }, {
    rawRequest: { get: () => 'Bearer owner', res: { set: (k, v) => { headers[k] = v; } } },
  });
  assert.equal(headers['Cache-Control'], 'private, no-store');
  assert.ok(copy.code === code);
});

test('clipboard receives only the selected code, never on a stale session or missing original', async () => {
  const { docs, admin } = setup();
  const { codeId } = await admin.issueCode(issue);
  const written = [];
  const clipboard = { writeText: async value => written.push(value) };
  const copy = () => copyAccessCode(admin, codeId, clipboard, () => true);
  assert.equal(await copy(), 'copied');
  assert.equal(await copy(), 'copied');
  assert.ok(written[0] === written[1] && parseAccessSetsV2Code(written[0]).codeId === codeId);
  await copyAccessCode(admin, codeId, clipboard, () => false);
  await assert.rejects(copyAccessCode(admin, codeId, undefined, () => true), { code: 'clipboard-unavailable' });
  docs.delete(original(codeId));
  assert.equal(await copy(), 'missing');
  assert.equal(written.length, 2);
});

test('the delayed clipboard item is written within the click and only with the selected code', async () => {
  const { docs, admin } = setup();
  const { codeId } = await admin.issueCode(issue);
  const written = [];
  class Item { constructor(data) { this.data = data; } }
  let started = 0;
  const clipboard = {
    write: async ([item]) => { started++; written.push(await (await item.data['text/plain']).text()); },
    writeText: async () => { throw new Error('not used'); },
  };
  let calls = 0;
  const copy = current => {
    const result = copyAccessCode(admin, codeId, clipboard, current, Item);
    assert.equal(started, ++calls, 'the write starts before the code arrives');
    return result;
  };
  assert.equal(await copy(() => true), 'copied');
  assert.equal(parseAccessSetsV2Code(written[0]).codeId, codeId);
  assert.equal(await copy(() => false), undefined);
  docs.delete(original(codeId));
  assert.equal(await copy(() => true), 'missing');
  assert.equal(written.length, 1);
});

test('a refused delayed item falls back once to plain text, a failed request is not a clipboard error', async () => {
  const { admin } = setup();
  const { codeId } = await admin.issueCode(issue);
  class Item { constructor(data) { this.data = data; } }
  const plain = [];
  const refusing = { write: async () => { throw new Error('NotAllowedError'); }, writeText: async value => plain.push(value) };
  assert.equal(await copyAccessCode(admin, codeId, refusing, () => true, Item), 'copied');
  assert.equal(parseAccessSetsV2Code(plain[0]).codeId, codeId);
  const failing = { copyCode: async () => { throw Object.assign(new Error('permission-denied'), { code: 'permission-denied' }); } };
  await assert.rejects(copyAccessCode(failing, codeId, refusing, () => true, Item), { code: 'permission-denied' });
  const nothing = { write: async () => { throw new Error('NotAllowedError'); } };
  await assert.rejects(copyAccessCode(admin, codeId, nothing, () => true, Item), { code: 'clipboard-unavailable' });
});

test('an old active code remains usable without the original, attach checks ID and proof and changes only the private document', async () => {
  const { docs, admin } = setup();
  const { codeId } = await admin.issueCode(issue);
  const { code } = await admin.copyCode(codeId);
  const other = await admin.issueCode(issue);
  docs.delete(original(codeId));
  docs.set('accessDeviceGrantsV2/existing', { codeId, status: 'active' });
  docs.set('accessActivationClaimsV2/existing', { codeId, activationProof: docs.get(path(codeId)).codeProof });
  const before = structuredClone(docs);
  assert.deepEqual(await admin.copyCode(codeId), { missing: true });
  for (const wrong of [code.replace(/^TEST/, 'FAKE'), (await admin.copyCode(other.codeId)).code]) {
    await assert.rejects(admin.attachCode(codeId, wrong), { message: 'code-mismatch' });
  }
  assert.deepEqual(docs, before);
  await admin.attachCode(codeId, code);
  const sealed = docs.get(original(codeId));
  assert.ok((await admin.copyCode(codeId)).code === code);
  await admin.attachCode(codeId, code);
  assert.deepEqual(docs.get(original(codeId)), sealed);
  docs.delete(original(codeId));
  assert.deepEqual(docs, before);
});

test('no original for missing or revoked sessions, wrong App Check, unprivileged user, disabled code or profile', async () => {
  const { docs, admin, call } = setup();
  const { codeId } = await admin.issueCode(issue);
  const { code } = await admin.copyCode(codeId);
  for (const action of ['copy', 'attach']) {
    const data = { action, codeId, ...(action === 'attach' && { code }) };
    for (const uid of ['reader', 'unknown']) await assert.rejects(call(uid, data), { code: 'permission-denied' });
    for (const overrides of [{ auth: null }, { app: null }, { app: { appId: 'wrong' } },
      { rawRequest: { get: () => 'Bearer different' } }]) {
      await assert.rejects(call('manager', data, overrides), { code: 'unauthenticated' });
    }
    for (const key of [path(codeId), 'accessProfilesV2/parish']) {
      docs.get(key).status = 'disabled';
      await assert.rejects(call('manager', data), { code: 'failed-precondition' });
      docs.get(key).status = 'active';
    }
  }
});

test('original is bound to the code, missing key or failed storage cannot partially issue or rotate', async () => {
  const { docs, db, admin } = setup();
  const { codeId } = await admin.issueCode(issue);
  const other = await admin.issueCode(issue);
  docs.set(original(other.codeId), docs.get(original(codeId)));
  await assert.rejects(admin.copyCode(other.codeId), { message: 'access-code-failed' });
  const before = structuredClone(docs);
  await assert.rejects(codeFixture(db, { key: '' })('manager', { action: 'issue', ...issue, label: '' }), { code: 'unavailable' });
  db.failSeal = true;
  await assert.rejects(admin.issueCode({ ...issue, replacesCodeId: codeId }), { message: 'access-code-failed' });
  assert.deepEqual(docs, before);
  db.failSeal = false;
  const replacement = await admin.issueCode({ ...issue, replacesCodeId: codeId });
  assert.ok((await admin.copyCode(replacement.codeId)).code);
  await assert.rejects(admin.copyCode(codeId), { code: 'failed-precondition' });
});

test('active and DEV rules reserve registration, projection and original for the server', () => {
  for (const file of ['firestore.rules', 'rules-candidates/c6/firestore.candidate.rules']) {
    const rules = readFileSync(file, 'utf8');
    const block = rules.slice(rules.indexOf('match /accessCodesV2/'), rules.indexOf('match /accessDeviceGrantsV2/'));
    assert.match(block, /allow create: if false/);
    assert.match(block, /match \/private\/original \{\s+allow read, write: if false;/);
    assert.doesNotMatch(block, /allow create: if isAdmin/);
    assert.match(rules, /function explicitlyRuled\(collection\)[^}]*'accessCodesV2'/);
  }
});
