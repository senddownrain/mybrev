import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import test from 'node:test';

const packaged = process.env.MYBREV_TEST_FUNCTION_PACKAGE;
const root = packaged ? pathToFileURL(resolve(packaged) + sep) : new URL('../', import.meta.url);
const entry = new URL('functions-catalog/index.mjs', root);
const { bindCanonicalCatalogCallable } = await import(new URL('functions-catalog/bind.mjs', root));
const { createCanonicalCatalogHandler } = await import(new URL('scripts/lib/access-sets-v2-writer.mjs', root));
const { planCanonicalCatalog } = await import(new URL('scripts/lib/access-sets-v2-storage-plan.mjs', root));

if (packaged) test('isolated package resolves its runtime closure and imports the actual Function entrypoint', async () => {
  const require = createRequire(entry);
  for (const dependency of ['firebase-admin/app', 'firebase-functions/v2/https', 'markdown-it', 'parse5', 'turndown']) {
    assert.ok(require.resolve(dependency).startsWith(resolve(packaged, 'node_modules') + sep), dependency);
  }
  const { canonicalCatalog } = await import(entry);
  assert.equal(typeof canonicalCatalog, 'function');
});

function fixture(initial = {}) {
  const state = new Map(Object.entries({
    'admins/editor': { role: 'admin' },
    'priestContentControl/accessSetsV2': { mode: 'canonical' },
    'priestContentControl/state': { version: 0, lockUid: '' },
    'accessSetsV2/marian': { status: 'active' },
    ...initial,
  }));
  const staged = [];
  const logs = [];
  const doc = path => ({ path, id: path.split('/').at(-1) });
  const snap = ref => ({ ref, id: ref.id, exists: state.has(ref.path), data: () => state.get(ref.path) });
  const db = {
    doc,
    collection: path => ({ doc: id => doc(`${path}/${id}`), limit: size => ({ directory: path, size }) }),
    async runTransaction(work) {
      const operations = [];
      const write = (type, ref, value, options) => {
        operations.push({ type, ref, value, options });
        staged.push(ref.path);
      };
      const result = await work({
        getAll: async (...refs) => refs.map(snap),
        async get(ref) {
          if (!ref.directory) return snap(ref);
          const prefix = ref.directory + '/';
          const docs = [...state.keys()].filter(path => path.startsWith(prefix) && !path.slice(prefix.length).includes('/'))
            .slice(0, ref.size).map(path => snap(doc(path)));
          return { size: docs.length, docs };
        },
        delete: ref => write('delete', ref),
        set: (ref, value, options) => write('set', ref, value, options),
        update: (ref, value) => write('set', ref, value, { merge: true }),
        create: (ref, value) => write('set', ref, value),
      });
      for (const { type, ref, value, options } of operations) {
        if (type === 'delete') state.delete(ref.path);
        else state.set(ref.path, options?.merge ? { ...state.get(ref.path), ...value } : value);
      }
      return result;
    },
  };
  class HttpsError extends Error {
    constructor(code, message, details) {
      super(message);
      Object.assign(this, { code, details });
    }
  }
  const callable = bindCanonicalCatalogCallable({
    onCall: (_, handler) => handler, HttpsError, reportError: record => logs.push(record),
    loadHandler: async () => createCanonicalCatalogHandler({
      db, authorize: request => assert.equal(request.auth.uid, 'editor'),
    }),
  });
  return { state, staged, logs, invoke: data => callable({ auth: { uid: 'editor' }, data }) };
}

const valid = '# Малітва\n\n:::rubric\nУсе ўстаюць.\n:::\n\nН. Пане, благаславі ✠ нас.';
const invalid = 'Прыватная тэставая пазнака [Месца](#missing)';
const rejection = path => error => {
  assert.equal(error.code, 'failed-precondition');
  assert.equal(error.message, 'content-policy-rejected');
  assert.ok(error.details.diagnostics.some(item => item.path === path));
  assert.doesNotMatch(JSON.stringify(error.details), /Прыватная тэставая пазнака/);
  return true;
};

test('canonical handler applies policy to complete final payload and preserves source bytes and access', async () => {
  const { state, staged, logs, invoke } = fixture();
  const patch = { title: 'Сінтэтычная малітва', textFormat: 'mybrev-markdown', textFormatVersion: 1n, text: valid, accessSets: ['marian'] };
  const edits = [{ id: 'fixture', kind: 'prayers', action: 'create', patch }];
  const preview = await invoke({ action: 'preview', edits });
  assert.equal(preview.policyVersion, 'c2.1-4');
  const sets = new Map([['marian', { status: 'active' }]]);
  assert.equal(preview.planDigest, planCanonicalCatalog({ sets, documents: new Map(), version: 0 }, edits).planDigest);
  assert.equal(staged.length, 0);
  await invoke({ action: 'save', edits, expectedVersion: preview.version, planDigest: preview.planDigest });
  assert.equal(state.get('protectedPrayers/fixture').text, valid);
  assert.equal(state.has('prayers/fixture'), false);
  const before = staged.length;
  for (const [otherPatch, field] of [
    [{ textVersions: { be: valid, ru: invalid }, accessSets: [] }, 'textVersions.ru'],
    [{ textFormat: 'plain' }, 'textFormat'],
    [{ source: invalid }, 'source'],
  ]) {
    await assert.rejects(invoke({ action: 'save', expectedVersion: 1, planDigest: 'a'.repeat(64),
      edits: [{ ...edits[0], action: 'update', patch: otherPatch }] }), rejection(field));
  }
  await assert.rejects(invoke({ action: 'preview', edits: [{
    id: 'category', kind: 'categories', action: 'create', patch: { name: 'Катэгорыя', comment: { content: invalid } },
  }] }), rejection('comment.content'));
  await assert.rejects(invoke({ action: 'preview', edits: [{
    ...edits[0], id: 'unsafe-create', patch: { ...patch, text: invalid },
  }] }), rejection('text'));
  assert.equal(staged.length, before);
  assert.equal(state.has('prayers/fixture'), false);
  assert.doesNotMatch(JSON.stringify(logs), /Прыватная тэставая пазнака|textVersions\.ru/);
});

test('draft publication validates before target, status, audit, revision or index writes', async () => {
  const path = 'prayerDrafts/example';
  const original = {
    draftId: 'example', title: 'Сінтэтычны чарнавік', text: invalid,
    source: 'Тэставая крыніца', tags: ['Тэст'], status: 'draft', version: 1, textFormat: 'mybrev-markdown',
  };
  const { state, staged, invoke } = fixture({ [path]: original });
  const draft = { id: 'example', expectedVersion: 1, accessSets: ['marian'] };
  await assert.rejects(invoke({ action: 'save', draft, expectedVersion: 0, planDigest: 'a'.repeat(64) }), rejection('text'));
  assert.equal(staged.length, 0);
  assert.equal(state.get(path), original);
  const corrected = { ...draft, patch: { text: valid } };
  const preview = await invoke({ action: 'preview', draft: corrected });
  await invoke({ action: 'save', draft: corrected, expectedVersion: preview.version, planDigest: preview.planDigest });
  assert.equal(state.get(path).status, 'published');
  assert.equal(state.get(path).text, valid);
  assert.equal(state.get('protectedPrayers/d_example').text, valid);
  assert.equal(state.get(`${path}/audit/publish-v2-2`).targetPrayerId, 'd_example');
  assert.equal(state.has('prayers/d_example'), false);
});
