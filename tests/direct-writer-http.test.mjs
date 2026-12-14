// Candidate routes over real HTTP: Functions + Auth + Firestore emulators.
//   node scripts/stage-canonical-catalog-function.mjs --direct-writer
//   npm ci --ignore-scripts --prefix reports/direct-writer/callable-source
//   DIRECT_WRITER_HTTP=1 firebase emulators:exec --config firebase.direct-writer.json \
//     --only auth,firestore,functions --project demo-direct-writer "node --test tests/direct-writer-http.test.mjs"
// The Functions Emulator decodes App Check tokens without verifying them, so a
// synthetic token proves only that the gate is wired. Real attestation is not tested.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { getFirestore } from 'firebase-admin/firestore';
import { POLICY_VERSION } from '../src/utils/contentPolicy/documents.mjs';
import { buildSetsPayload } from '../src/utils/massReadingSetsEditor.js';
import { createParsedReadingDraft } from '../src/utils/parsedReadingEditor.js';
import { seedReleaseBarrier } from './helpers/release-barrier-seed.mjs';

const projectId = 'demo-direct-writer';
const local = /^(127\.0\.0\.1|localhost):[1-9][0-9]{0,4}$/u;
const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const enabled = process.env.DIRECT_WRITER_HTTP === '1';
const { port } = JSON.parse(readFileSync(new URL('../firebase.direct-writer.json', import.meta.url), 'utf8')).emulators.functions;
const part = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
const appCheck = `${part({ alg: 'none', typ: 'JWT' })}.${part({ sub: '1:1:web:synthetic', exp: 4102444800 })}.synthetic`;
const revision = (snapshot) => ({ seconds: snapshot.updateTime.seconds, nanoseconds: snapshot.updateTime.nanoseconds });

test('candidate routes over the Functions HTTP emulator', { skip: !enabled }, async (t) => {
  assert.match(process.env.FIRESTORE_EMULATOR_HOST, local);
  assert.match(authHost, local);
  const app = initializeApp({ projectId }, 'direct-writer-http');
  const db = getFirestore(app);
  const auth = getAuth(app);
  await seedReleaseBarrier(db);
  t.after(() => deleteApp(app));

  async function signIn(uid, role) {
    await auth.createUser({ uid, email: `${uid}@example.test` });
    if (role) await db.doc(`admins/${uid}`).set({ role });
    const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signInWithCustomToken?key=demo-key`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: await auth.createCustomToken(uid), returnSecureToken: true }) });
    return (await response.json()).idToken;
  }
  const editor = await signIn('http-editor', 'admin');
  const reader = await signIn('http-reader');
  async function call(name, data, { token = editor, attested = true } = {}) {
    const response = await fetch(`http://127.0.0.1:${port}/${projectId}/europe-west1/${name}`, {
      method: 'POST', body: JSON.stringify({ data: { action: 'save', policyVersion: POLICY_VERSION, ...data } }),
      headers: { 'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }),
        ...(attested && { 'x-firebase-appcheck': appCheck }) } });
    const body = await response.json();
    return { status: response.status, result: body.result, error: body.error };
  }
  const ok = async (...args) => {
    const answer = await call(...args);
    assert.equal(answer.status, 200, `${args[0]}: ${JSON.stringify(answer.error)}`);
    return answer.result;
  };

  const routes = { patchOfficeText: 'office-patch-invalid', patchReadingSetText: 'reading-set-request-invalid',
    publishNovena: null, saveNovenaDraft: 'novena-draft-invalid', unpublishNovena: 'novena-unpublish-invalid',
    saveOfficeBatch: 'office-batch-invalid', saveParsedReading: 'reading-save-invalid',
    saveReadingSets: 'reading-sets-invalid', writeYearOverride: 'year-override-invalid' };
  for (const [name, invalid] of Object.entries(routes)) {
    await t.test(`${name}: token, attestation, role and request gates`, async () => {
      assert.equal((await call(name, {}, { token: null })).status, 401);
      assert.equal((await call(name, {}, { attested: false })).status, 401);
      const denied = await call(name, {}, { token: reader });
      assert.deepEqual([denied.status, denied.error.message], [403, 'permission-denied']);
      const rejected = await call(name, {});
      assert.equal(rejected.status, 400, JSON.stringify(rejected));
      if (invalid) assert.equal(rejected.error.message, invalid);
    });
  }

  await t.test('a revoked session is refused', async () => {
    const token = await signIn('http-revoked', 'admin');
    // Revocation has one-second resolution.
    await new Promise((done) => setTimeout(done, 1100));
    await auth.revokeRefreshTokens('http-revoked');
    const answer = await call('writeYearOverride', {}, { token });
    assert.deepEqual([answer.status, answer.error.message], [401, 'editor-session-invalid']);
  });

  await t.test('year override create, toggle, stale conflict and delete', async () => {
    const override = { year: 2026, scope: 'belarus', action: 'move', targetCelebrationId: 'synthetic',
      originalDate: '2026-03-19', effectiveDate: '2026-03-20', reason: 'Сінтэтычная прычына.' };
    const created = await ok('writeYearOverride', { operation: 'save', id: null, expectedUpdateTime: null, override });
    const ref = db.doc(`liturgicalYearOverrides/${created.id}`);
    assert.equal((await ref.get()).get('reason'), override.reason);
    const toggled = await ok('writeYearOverride', { operation: 'setEnabled', id: created.id, expectedUpdateTime: created.updateTime, enabled: false });
    const stale = await call('writeYearOverride', { operation: 'delete', id: created.id, expectedUpdateTime: created.updateTime });
    assert.deepEqual([stale.status, stale.error.message], [409, 'content-edit-conflict']);
    await ok('writeYearOverride', { operation: 'delete', id: created.id, expectedUpdateTime: toggled.updateTime });
    assert.equal((await ref.get()).exists, false);
  });

  await t.test('structured sets and one set text', async () => {
    const set = { id: 'mass', label: 'Св. Імша', sections: [{ kind: 'reading', role: 'reading1', bible: 'Іс 1, 1', text: '<p>Тэкст.</p>' }] };
    const massReadings = { schema: 1, flatSet: 'mass', sets: [set] };
    const source = db.doc('readings/http-source');
    const linked = db.doc('readings/http-linked');
    const flat = buildSetsPayload({}, massReadings).reading1;
    await source.set(buildSetsPayload({ _date: '2026-12-24' }, massReadings));
    await linked.set({ reading1: flat, _massReadingsRef: { doc: source.id, set: 'mass', projected: true } });
    const edited = { ...massReadings, sets: [{ ...set, sections: [{ ...set.sections[0], text: '<p>Зменены тэкст.</p>' }] }] };
    const saved = await ok('saveReadingSets', { id: source.id, expectedUpdateTime: revision(await source.get()), massReadings: edited });
    assert.equal(saved.projectedDocuments, 1);
    assert.equal((await linked.get()).get('reading1.text'), (await source.get()).get('reading1.text'));
    await ok('patchReadingSetText', { id: source.id, expectedUpdateTime: saved.updateTime, setId: 'mass', sectionIndex: 0, text: '<p>Яшчэ раз.</p>' });
    assert.equal((await source.get()).get('massReadings').sets[0].sections[0].text, '<p>Яшчэ раз.</p>');
  });

  await t.test('flat reading, Office batch and Office text', async () => {
    const reading = db.doc('readings/http-flat');
    await reading.set({ title: 'Сінтэтычныя', _dayId: 'synthetic',
      reading1: { bible: 'Іс 1', comment: 'Каментар', title: 'Чытанне', text: '<p>Першае.</p>' },
      psalm: { bible: 'Пс 1', chorus: 'Рэфрэн.', verses: ['Страфа.'] }, alleluia: { bible: null, verse: 'Алілуя.' },
      gospel: { bible: 'Мц 1', comment: 'Каментар', title: 'Евангелле', text: '<p>Евангелле.</p>' } });
    const form = createParsedReadingDraft((await reading.get()).data());
    form.gospel.text = '<p>Новае Евангелле.</p>';
    await ok('saveParsedReading', { id: reading.id, expectedUpdateTime: revision(await reading.get()), form });
    assert.equal((await reading.get()).get('gospel.text'), '<p>Новае Евангелле.</p>');

    const day = db.doc('days/http-day');
    await day.set({ laudesHymn: '<p>Гімн.</p>', vesperPr: '<p>Малітва.</p>', allowedAlleluia: true, checked: false });
    await ok('saveOfficeBatch', { day: { mode: 'merge', id: day.id, expectedUpdateTime: revision(await day.get()), fields: { laudesHymn: '<p>Новы гімн.</p>' } } });
    await ok('patchOfficeText', { collection: 'days', id: day.id, fields: [{ field: 'vesperPr', before: '<p>Малітва.</p>', after: '<p>Новая малітва.</p>' }] });
    assert.deepEqual([(await day.get()).get('laudesHymn'), (await day.get()).get('vesperPr')], ['<p>Новы гімн.</p>', '<p>Новая малітва.</p>']);
  });

  await t.test('novena draft, publish and unpublish', async () => {
    const id = 'http-novena';
    await db.doc(`prayers/${id}`).set({ text: 'Малітва.' });
    const definition = { schemaVersion: 1, novenaId: id, sourcePrayerId: id, title: 'Сінтэтычная навэнна', durationDays: 1,
      status: 'draft', trackerEnabled: true, template: [{ type: 'daySection' }],
      days: [{ number: 1, blocks: [{ type: 'inline', kind: 'text', text: 'Сінтэтычны тэкст.' }] }],
      schedule: { type: 'manual', enabled: false, extraDates: [] } };
    await ok('saveNovenaDraft', { draft: { ...definition, blockers: [] }, expectedDraftDigest: null });
    // The client reads its digest from the stored draft; the server module owns the formula.
    const { novenaDraftDigest } = await import('../functions-catalog/novena-publication.mjs');
    const digest = async () => novenaDraftDigest((await db.doc(`novenaDrafts/${id}`).get()).data());
    await ok('publishNovena', { definition: { ...definition, contentVersion: 1 }, expectedDraftDigest: await digest() });
    const published = await db.doc(`novenaDefinitions/${id}`).get();
    assert.ok(published.exists);
    await ok('unpublishNovena', { novenaId: id, expectedContentVersion: published.get('contentVersion'),
      expectedUpdateTime: revision(published), expectedDraftDigest: await digest() });
    assert.equal((await published.ref.get()).exists, false);
  });

  await t.test('a conflicting stored document is not changed by a rejected request', async () => {
    const day = db.doc('days/http-unsafe');
    await day.set({ laudesHymn: '<p>Гімн.</p>' });
    const before = await day.get();
    const answer = await call('patchOfficeText', { collection: 'days', id: day.id,
      fields: [{ field: 'laudesHymn', before: '<p>Гімн.</p>', after: '<p onclick="x()">Небяспечна.</p>' }] });
    assert.deepEqual([answer.status, answer.error.message], [400, 'content-policy-rejected']);
    assert.ok((await day.get()).updateTime.isEqual(before.updateTime));
  });
});
