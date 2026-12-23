/** Real Vue, Firebase Auth/Firestore SDKs and local emulators only. */
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';
import vue from '@vitejs/plugin-vue';
import vuetify from 'vite-plugin-vuetify';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { initializeApp,deleteApp } from 'firebase-admin/app';
import { getAuth } from 'firebase-admin/auth';
import { catalogContentHash } from './lib/access-sets-v2-content-values.mjs';
import { CATALOG_PATHS } from './lib/access-sets-v2-storage-plan.mjs';
import { createCanonicalCatalogWriter } from './lib/access-sets-v2-writer.mjs';
import { getFirestore } from 'firebase-admin/firestore';
import { prayerStoragePlan } from '../src/utils/prayerStoragePlan.mjs';

for(const name of ['FIRESTORE_EMULATOR_HOST','FIREBASE_AUTH_EMULATOR_HOST'])assert.match(process.env[name]||'',/^(127\.0\.0\.1|localhost):\d+$/,'Local emulators required; live requests forbidden');
const firestoreHost=process.env.FIRESTORE_EMULATOR_HOST,authHost=process.env.FIREBASE_AUTH_EMULATOR_HOST;
const projectId = process.env.PRAYER_CATEGORY_TEST_PROJECT || 'demo-rules';
assert.match(projectId, /^demo-[a-z0-9-]+$/);
const uiPort=Number(process.env.PRIEST_UI_PORT||5173);
const authRequest = (method) => fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:${method}?key=demo-key`, {
 method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({email:'categories-ui@example.test',password:'Local-test-password-2345',returnSecureToken:true}),
});
let registration = await authRequest('signUp');
let result = await registration.json();
if (result.error?.message === 'EMAIL_EXISTS') {
 registration = await authRequest('signInWithPassword');
 result = await registration.json();
}
if(!registration.ok)throw new Error(`Auth emulator user setup failed: ${result.error?.message}`);
const primaryUid=result.localId;
const owner=initializeApp({projectId},'categories-ui-seed'),db=getFirestore(owner);
const catalogWriter = createCanonicalCatalogWriter(db);
const visibilityOnly = process.env.PRAYER_TAG_VISIBILITY_SMOKE === '1';
const mergeOnly = process.env.PRAYER_TAG_MERGE_SMOKE === '1';
const baselineRoot = process.env.PRAYER_TAG_VISIBILITY_BASELINE;
const stages = [];
let scenario = {};
await db.doc(`admins/${primaryUid}`).set({priestAccess:true});
for(const name of ['prayers','prayerCategories','priestProtectedPrayers','priestProtectedCategories','priestDeviceGrants','priestActivationClaims'])await db.recursiveDelete(db.collection(name));
const fixture=JSON.parse(await readFile(new URL('../shared/prayer-categories/fixture.json',import.meta.url)));
const content=new Map([['prayers',[...fixture.prayers.map(p=>({...p,text:'Synthetic local fixture text, not production content.'})),...Array.from({length:75},(_,i)=>({id:`catalog-${i}`,title:`Каталог ${String(i).padStart(2,'0')}`,tags:[],text:'Synthetic local catalog fixture.'}))]],['prayerCategories',fixture.categories]]);
content.get('prayerCategories').push({id:'nav-folder',name:'Fixture grouping folder',parentId:'root',order:30,tags:[],prayerIds:[],iconKey:'church'},{id:'nav-folder-child',name:'Fixture grouping child',parentId:'nav-folder',order:0,tags:[],prayerIds:['catalog-74'],iconKey:'candle'});
// A tag of closed texts only is saved at once; a tag of a public text waits for the publication.
const closedTags = visibilityOnly ? { 'catalog-0': ['Благаслаўленне', ...Array.from({ length: 19 }, (_, i) => 'Благаслаўленне · ' + (i + 2))] }
 : mergeOnly ? { 'catalog-0': ['Ранішні тэг', 'Мэтавы тэг', 'Небяспечны тэг', 'пакліканні'], 'catalog-1': ['Мэтавы тэг', 'Пакліканні'] } : {};
for (const row of content.get('prayers')) if (closedTags[row.id]) Object.assign(row, { priestOnly: true, tags: closedTags[row.id] });
const desired = prayerStoragePlan(content).desired;
for(const [name,rows] of desired)for(const {id,...data} of rows)await db.doc(`${name}/${id}`).set(data);
await db.doc('priestContentControl/prayerTags').delete();
await db.doc('priestContentControl/publicPrayerTags').delete();
await db.recursiveDelete(db.collection('priestContentControl/accessSetsV2/catalogAudit'));
await db.recursiveDelete(db.collection('editorialChanges'));
await db.doc('priestContentControl/state').set({version:0,lockUid:'',updatedAt:new Date()});
await db.doc('priestAccess/settings').set({activeCodeProof:'',changedAt:null,helpText:''});
if (visibilityOnly || mergeOnly) {
 await db.doc('prayers/tagged').update({ tags: ['root-tag', 'Публічны тэг'] });
 const seed = db.batch();
 const protectedIds = new Set(desired.get(CATALOG_PATHS.prayers[1]).map(row => row.id));
 for (const { id, prayerIds } of desired.get('prayerCategories')) {
  if (prayerIds?.some(prayerId => protectedIds.has(prayerId))) {
   seed.update(db.doc('prayerCategories/' + id), { prayerIds: prayerIds.filter(prayerId => !protectedIds.has(prayerId)) });
  }
 }
 seed.set(db.doc('accessSetsV2/priest'), { status: 'active', name: 'Святары' });
 seed.set(db.doc('priestContentControl/accessSetsV2'), { mode: 'canonical' });
 for (const [kind, [, legacy, canonical]] of Object.entries(CATALOG_PATHS)) {
  for (const { id, ...row } of desired.get(legacy)) {
   seed.set(db.doc(`${canonical}/${id}`), {
    ...row, accessSchemaVersion: 2, accessSets: row.priestOnly ? ['priest'] : [],
    effectiveAccessSets: ['priest'], contentHash: catalogContentHash(row),
   });
   seed.set(db.doc(`accessSetsV2/priest/${kind}/${id}`), {});
  }
 }
 if (mergeOnly) {
  seed.set(db.doc('prayerCategories/merge-fixture'), { name: 'Прыклад катэгорыі', tags: ['Небяспечны тэг'], prayerIds: [] });
 }
 await seed.commit();
}
const firebaseModule=`import {initializeApp} from 'firebase/app';import {initializeFirestore,memoryLocalCache,connectFirestoreEmulator} from 'firebase/firestore';import {getAuth,connectAuthEmulator,signInWithEmailAndPassword} from 'firebase/auth';
export const firebaseApp=initializeApp({projectId:'${projectId}',apiKey:'demo-key',authDomain:'${projectId}.firebaseapp.com'});export const db=initializeFirestore(firebaseApp,{localCache:memoryLocalCache()});connectFirestoreEmulator(db,'${firestoreHost.split(':')[0]}',${firestoreHost.split(':')[1]});export const firestoreCacheRecovery={usesMemoryCache:()=>true};
const auth=getAuth(firebaseApp);connectAuthEmulator(auth,'http://${authHost}',{disableWarnings:true});await auth.authStateReady();if(!auth.currentUser)await signInWithEmailAndPassword(auth,'categories-ui@example.test','Local-test-password-2345');`;
const server=await createServer({configFile:false,cacheDir:'node_modules/.vite-categories-ui',resolve:{alias:{'@':fileURLToPath(new URL('../src',import.meta.url))}},optimizeDeps:{noDiscovery:true,entries:[],include:['vue','pinia','vue-router','vuetify','vuetify/components','markdown-it','node-html-parser','turndown','firebase/app','firebase/auth','firebase/firestore','firebase/firestore/lite']},server:{host:'127.0.0.1',port:uiPort,strictPort:true,warmup:{clientFiles:['tests/ui/prayer-categories-harness.mjs','src/views/admin/PrayerCategories.vue','src/components/prayers/PrayersList.vue','src/components/prayers/PrayerView.vue']}},plugins:[vue(),vuetify({styles:false}),{
 name:'category-local-emulator-only',enforce:'pre',configureServer(server){
 server.middlewares.use('/__prayer_tags_callable', async (req, res) => {
  res.setHeader('Content-Type', 'application/json');
  try {
   const { uid } = await getAuth(owner).verifyIdToken(req.headers.authorization?.slice(7) || '');
   assert.equal(uid, primaryUid);
   const chunks = [];
   for await (const chunk of req) chunks.push(chunk);
   const request = JSON.parse(Buffer.concat(chunks).toString());
   const { action } = request;
   const start = performance.now();
   const step = scenario[action];
   if (step?.delay) await delay(step.delay);
   if (step?.conflict) await db.doc('priestContentControl/state').update({ version: request.expectedVersion + 1 });
   if (step?.before) throw Object.assign(new Error(step.before), { code: step.before });
   const data = await catalogWriter.call({ auth: { uid }, data: request });
   stages.push({ action, ms: Math.round(performance.now() - start), version: data.committedVersion ?? data.version });
   if (step?.after) throw Object.assign(new Error(step.after), { code: step.after });
   res.end(JSON.stringify(data));
  } catch (error) {
   res.statusCode = 400;
   res.end(JSON.stringify({ code: error.code, message: error.message }));
  }
 });
server.middlewares.use('/__admin_catalog_refresh', async (_req, res) => {
 const step = scenario.reload;
 if (step?.delay) await delay(step.delay);
 res.setHeader('Content-Type', 'application/json');
 res.end(JSON.stringify({ error: step?.before }));
});
server.middlewares.use((req,res,next)=>{if(!req.url.startsWith('/__category_ui'))return next();res.setHeader('Content-Type','text/html');res.end('<!doctype html><html><head><meta name="viewport" content="width=device-width, initial-scale=1"></head><body><div id="app"></div><script type="module" src="/tests/ui/prayer-categories-harness.mjs"></script></body></html>');});},
 async load(id) {
  const relative = id.slice(id.lastIndexOf('/src/') + 1);
  if (baselineRoot && [
    'src/views/admin/PrayerCategories.vue', 'src/composables/useAdminPrayerCatalog.js', 'src/services/prayerStorageService.js',
  ].includes(relative)) return readFile(join(baselineRoot, relative), 'utf8');
 },
 transform(source,id){const file=id.replaceAll('\\','/').split('?')[0];
  if(file.endsWith('/src/plugins/firebase.js'))return firebaseModule;
  if (visibilityOnly && file.endsWith('/src/services/prayerStorageService.js')) {
    return source.replace('export async function readAdminPrayerContent(', 'async function readAdminContentFixture(') + `
      export async function readAdminPrayerContent(options) {
        const { error } = await fetch('/__admin_catalog_refresh').then((response) => response.json());
        if (error) throw Object.assign(new Error(error), { code: error });
        return readAdminContentFixture(options);
      }`;
  }
  if(file.endsWith('/src/services/canonicalPrayerCallable.js'))return `
    import {getAuth} from 'firebase/auth';
    import {firebaseApp} from '@/plugins/firebase';
    import {createCanonicalPrayerSaveApi} from './prayerStorageService';
    export function connectCanonicalPrayerSaveApi() {
      return createCanonicalPrayerSaveApi(async (body) => {
        const token = await getAuth(firebaseApp).currentUser.getIdToken();
        const response = await fetch('/__prayer_tags_callable', {
          method: 'POST', headers: {authorization: 'Bearer ' + token}, body: JSON.stringify(body),
        });
        const result = await response.json();
        if (!response.ok) throw Object.assign(new Error(result.message), {code: result.code});
        return result;
      });
    }`;
  if(file.endsWith('/src/stores/auth.js'))return `import {defineStore} from 'pinia';import {ref} from 'vue';export const useAuthStore=defineStore('auth',()=>({isAdmin:ref(sessionStorage.getItem('categoryPublic')!=='true'),canManagePriestAccess:true,loading:false,user:ref({uid:'${primaryUid}'}),init:async()=>{}}));`;
  if(file.endsWith('/src/plugins/priestFirebase.js'))return `import {connectFirestoreEmulator} from 'firebase/firestore';import {connectFirestoreEmulator as connectActivationEmulator} from 'firebase/firestore/lite';import {connectAuthEmulator} from 'firebase/auth';let activationEmulatorConnected=false,editorWriteEmulatorConnected=false;const testAuth=auth=>{connectAuthEmulator(auth,'http://${authHost}',{disableWarnings:true});return auth;};\n`+source
   .replace('return getActivationFirestore(priestFirebase.app);',`const db=getActivationFirestore(priestFirebase.app);if(!activationEmulatorConnected){connectActivationEmulator(db,'${firestoreHost.split(':')[0]}',${firestoreHost.split(':')[1]});activationEmulatorConnected=true;}return db;`)
   .replace('return getActivationFirestore(priestEditorFirebase.app);',`const db=getActivationFirestore(priestEditorFirebase.app);if(!editorWriteEmulatorConnected){connectActivationEmulator(db,'${firestoreHost.split(':')[0]}',${firestoreHost.split(':')[1]});editorWriteEmulatorConnected=true;}return db;`)
   .replace("return { app, db: initializeFirestore(app, { localCache: memoryLocalCache() }) };",`const db=initializeFirestore(app,{localCache:memoryLocalCache()});connectFirestoreEmulator(db,'${firestoreHost.split(':')[0]}',${firestoreHost.split(':')[1]});return {app,db};`)
   .replace('initializeAuth(priestFirebase.app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] })','testAuth(initializeAuth(priestFirebase.app, { persistence: [indexedDBLocalPersistence, browserLocalPersistence] }))')
   .replace('initializeAuth(priestEditorFirebase.app, { persistence: inMemoryPersistence })','testAuth(initializeAuth(priestEditorFirebase.app, { persistence: inMemoryPersistence }))');
 }}]});
await server.listen();
await server.waitForRequestsIdle();
const browser=await chromium.launch({executablePath:process.env.BENCHMARK_BROWSER_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
const context=await browser.newContext({viewport:{width:1280,height:900}});
await context.route(/https?:\/\//,route=>{const url=new URL(route.request().url());return ['127.0.0.1','localhost'].includes(url.hostname)?route.continue():route.abort();});
const page=await context.newPage();page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(120000);const failures=[];
page.on('pageerror',error=>{failures.push(error.message);console.error(error.stack);});
page.on('console',msg=>{if(msg.type()==='error')console.error('Browser:',msg.text());});
await mkdir('reports/prayer-categories',{recursive:true});
const evidence=process.env.CATEGORY_UI_EVIDENCE || 'docs/prayer-category-evidence';await mkdir(evidence,{recursive:true});
const overflow=async()=>assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),'No document overflow');
async function checkVisibility() {
 const tag = 'Благаслаўленне';
 const search = page.getByLabel('Знайсці тэг', { exact: true });
 const toggle = name => page.getByLabel('Паказваць у фільтрах: ' + name, { exact: true });
 const target = toggle(tag);
 const other = toggle(tag + ' · 2');
 const row = page.locator('.tag-item').filter({ has: target });
 const edit = page.getByRole('button', { name: 'Рэдагаваць тэг ' + tag + ' · 2', exact: true });
 const saving = page.getByText('Захаванне зменаў…', { exact: true });
 const recovery = page.getByRole('button', { name: 'Праверыць на серверы', exact: true });
 const selectedTab = page.getByRole('tab', { name: 'Тэгі', exact: true });
 await selectedTab.click();
 await search.fill(tag);

 const open = async () => {
  await page.waitForFunction(() => {
   const el = document.querySelector('.tag-item input');
   return el && el.getAttribute('aria-disabled') !== 'true' && !el.disabled;
  });
 };
 const geometry = () => other.evaluate(el => ({
  top: el.getBoundingClientRect().top + window.scrollY,
  opacity: getComputedStyle(el.closest('.v-selection-control')).opacity,
 }));
 const otherValues = () => page.locator('.tag-item input').evaluateAll((inputs, label) =>
  inputs.filter(input => input.getAttribute('aria-label') !== label)
   .map(input => [input.getAttribute('aria-label'), input.checked]), 'Паказваць у фільтрах: ' + tag);
 const readMembers = async () => {
  const snapshot = await Promise.all(['prayers','prayerCategories','protectedPrayers','protectedCategories','priestProtectedPrayers','priestProtectedCategories'].map(path => db.collection(path).get()));
  return snapshot.map(collection => collection.docs.map(entry => {
   const fields = entry.data();
   return [entry.id, fields.tags, fields.prayerIds, fields.categoryId, fields.accessSets, fields.effectiveAccessSets, fields.priestOnly, fields.effectivePriestOnly];
  }));
 };
 if (baselineRoot) {
  scenario = { preview: { delay: 1500 }, save: { delay: 1000 }, verify: { delay: 1200 }, reload: { delay: 1500 } };
  const reload = page.waitForRequest(request => new URL(request.url()).pathname === '/__admin_catalog_refresh');
  reload.catch(() => {});
  const before = await geometry();
  await target.click();
  await page.waitForFunction(() => document.querySelectorAll('.tag-item input:disabled').length === 20);
  const disabled = await geometry();
  assert.ok(+disabled.opacity < +before.opacity);
  await page.screenshot({ path: `${evidence}/baseline-disabled.png` });
  const request = await reload;
  assert.equal(await page.locator('.tag-item').count(), 0, 'old reload removes all rows');
  await page.screenshot({ path: `${evidence}/baseline-reload.png` });
  await request.response();
  await target.waitFor();
  console.log('BASELINE', JSON.stringify({ enabledOpacity: before.opacity, disabledOpacity: disabled.opacity, stages }));
  return;
 }

 const members = await readMembers();
 await search.fill('Публічны тэг');
 await toggle('Публічны тэг').click();
 let queued = [];
 for (let attempt = 0; attempt < 60 && !queued.length; attempt += 1) {
  await delay(150);
  queued = (await db.collection('editorialChanges').get()).docs.map(entry => entry.data());
 }
 assert.deepEqual(queued.map(({ type, action, tagChange }) => [type, tagChange?.type ?? action]), [['tag', 'visibility']]);
 assert.deepEqual(stages.map(step => step.action), ['preview'], 'a tag of a public text is never saved past the publication');
 assert.deepEqual(await readMembers(), members);
 await search.fill(tag);
 await open();
 for (const [width, height] of [[1280, 900], [390, 844]]) {
  for (const theme of ['light', 'dark']) {
   await page.setViewportSize({ width, height });
   await page.evaluate(value => { window.__categoryUi.settings.themePreference = value; }, theme);
   await page.locator('.v-theme--' + theme).first().waitFor();
   await page.evaluate(top => window.scrollTo(0, top), width === 390 ? 310 : 0);
   await target.scrollIntoViewIfNeeded();
   const before = await target.isChecked();
   const otherBefore = await otherValues();
   const position = await geometry();
   const scroll = await page.evaluate(() => window.scrollY);
   const name = `${width}-${theme}`;
   await page.screenshot({ path: `${evidence}/${name}-before.png` });
   stages.length = 0;
   scenario = { preview: { delay: 1200 }, save: { delay: 850 }, verify: { delay: 950 }, reload: { delay: 1100 } };
   const reloadStarted = page.waitForRequest(request => new URL(request.url()).pathname === '/__admin_catalog_refresh');
   reloadStarted.catch(() => {});
   await target.click();
   await saving.waitFor();
   assert.equal(await saving.count(), 1);
   assert.equal(await target.isChecked(), before, 'optimistic state is never presented as confirmed');
   assert.equal(await other.getAttribute('aria-disabled'), 'true');
   assert.deepEqual(await geometry(), position);
   assert.equal(await edit.getAttribute('aria-disabled'), 'true');
   await other.evaluate(el => el.focus({ preventScroll: true }));
   await page.keyboard.press('Space'); // keyboard must respect the same serialization guard
   await edit.dispatchEvent('click');
   assert.equal(await page.getByRole('dialog').count(), 0);
   await page.screenshot({ path: `${evidence}/${name}-during.png` });
   const reloadRequest = await reloadStarted;
   const reloadStart = performance.now();
   assert.equal(await row.count(), 1, 'reload keeps the existing tag DOM');
   assert.deepEqual(await otherValues(), otherBefore);
   await reloadRequest.response();
   await open();
   assert.equal(await target.isChecked(), !before);
   assert.deepEqual(await otherValues(), otherBefore);
   assert.equal(await selectedTab.getAttribute('aria-selected'), 'true');
   assert.equal(await search.inputValue(), tag);
   assert.ok(Math.abs((await page.evaluate(() => window.scrollY)) - scroll) <= 2);
   assert.deepEqual(await geometry(), position);
   assert.deepEqual(stages.map(step => step.action), ['preview','save'], 'successful receipt skips full verify scan');
   assert.deepEqual(await readMembers(), members);
   await overflow();
   await page.screenshot({ path: `${evidence}/${name}-after.png` });
   console.log(name, JSON.stringify({ stages, reloadMs: Math.round(performance.now() - reloadStart) }));
  }
 }

 const unchanged = await target.isChecked();
 for (const failure of [{ preview: { before: 'unavailable' } }, { save: { before: 'invalid-argument' } }, { save: { conflict: true } }]) {
  scenario = failure;
  await target.click();
  await open();
  assert.equal(await target.isChecked(), unchanged);
  assert.equal(await recovery.count(), 0);
 }

 scenario = { save: { after: 'deadline-exceeded' }, verify: { delay: 300 } };
 stages.length = 0;
 await target.click();
 await open();
 assert.equal(await target.isChecked(), !unchanged);
 assert.deepEqual(stages.map(step => step.action), ['preview','save','verify']);

 scenario = { save: { after: 'unavailable' }, verify: { before: 'unavailable' } };
 await target.click();
 await recovery.waitFor();
 assert.equal(await target.isChecked(), !unchanged, 'keeps last confirmed value while result is unknown');
 assert.equal(await other.getAttribute('aria-disabled'), 'true');
 scenario = {};
 stages.length = 0;
 await recovery.click();
 await open();
 assert.equal(await target.isChecked(), unchanged);
 assert.deepEqual(stages.map(step => step.action), ['verify'], 'no replay of a possibly committed save');

 scenario = { reload: { before: 'unavailable' } };
 await target.click();
 await recovery.waitFor();
 assert.equal(await target.isChecked(), !unchanged, 'failed reload still shows a valid receipt');
 assert.equal(await other.isChecked(), true);
 scenario = {};
 await recovery.click();
 await open();
 assert.equal(await target.isChecked(), !unchanged);

 scenario = { reload: { delay: 26_000 } };
 await target.click();
 await recovery.waitFor({ timeout: 32_000 });
 assert.equal(await target.isChecked(), unchanged, 'successful receipt survives a reload deadline');
 scenario = {};
 await recovery.click();
 await open();
 assert.equal(await target.isChecked(), unchanged);

 const admin = db.doc('admins/' + primaryUid);
 await admin.delete();
 await target.click();
 await page.locator('.tag-list').waitFor({ state: 'hidden' });
 assert.equal(await page.locator('.tag-item').count(), 0);
 await page.evaluate(() => { window.__categoryUi.auth.isAdmin = false; });
 await admin.set({ priestAccess: true });
 scenario = {};
 await page.evaluate(() => { window.__categoryUi.auth.isAdmin = true; });
 await target.waitFor();
 scenario = { preview: { delay: 500 } };
 await target.click();
 await saving.waitFor();
 await page.evaluate(() => { window.__categoryUi.auth.user = null; });
 assert.equal(await page.locator('.tag-item').count(), 0, 'logout clears protected rows synchronously');
 await delay(700);
 assert.equal(await page.locator('.tag-item').count(), 0, 'late calls cannot restore protected rows');
 assert.deepEqual(await readMembers(), members);
 assert.deepEqual(failures, []);
 await writeFile(`${evidence}/results.json`, JSON.stringify({ viewports: [1280, 390], themes: ['light','dark'], regressions: ['slow preview/save/reload', 'preview failure', 'save failure', 'version conflict', 'uncertain save verification', 'verify failure and recovery', 'reload failure and recovery', 'reload deadline', 'access denied', 'logout during preview', 'preserved category membership and access'] }, null, 2));
 console.log('PASS: visibility recovery, session isolation, snapshots, layout, membership and access.');
}
async function checkMerge() {
 await page.getByRole('tab', { name: 'Тэгі', exact: true }).click();
 const dialog = page.getByRole('dialog');
 const open = () => page.getByRole('button', { name: 'Аб’яднаць тэгі', exact: true }).click();
 const select = async (label, value) => {
  await dialog.getByLabel(label, { exact: true }).fill(value);
  await page.getByRole('option', { name: value, exact: true }).click();
 };
 const preview = () => dialog.getByRole('button', { name: 'Праверыць', exact: true }).click();
 const confirm = () => dialog.getByRole('button', { name: 'Пацвердзіць', exact: true });
 await open();
 await select('Зыходны тэг', 'Ранішні тэг');
 await select('Мэтавы тэг', 'Мэтавы тэг');
 await preview();
 await dialog.getByText('Вынік · «Мэтавы тэг» · бачны ў фільтрах', { exact: true }).waitFor();
 await dialog.screenshot({path: `${evidence}/merge-preview.png`, animations:'disabled'});
 await confirm().click();
 await dialog.waitFor({state:'hidden'});
 assert.deepEqual((await db.doc('protectedPrayers/catalog-0').get()).data().tags, ['Мэтавы тэг', 'Небяспечны тэг', 'пакліканні']);
 await open();
 await select('Зыходны тэг', 'Небяспечны тэг');
 await select('Мэтавы тэг', 'Мэтавы тэг');
 await preview();
 await dialog.getByText('Змены ў складзе катэгорый', { exact: true }).waitFor();
 assert.equal(await confirm().isEnabled(), true);
 await dialog.screenshot({path: `${evidence}/merge-membership.png`, animations:'disabled'});
 await dialog.getByRole('button', { name: 'Скасаваць', exact: true }).click();

 await page.getByLabel('Выдаліць тэг Пакліканні з усіх малітваў', { exact: true }).click();
 await confirm().click();
 await dialog.waitFor({state:'hidden'});
 await page.getByLabel('Рэдагаваць тэг пакліканні', { exact: true }).click();
 await dialog.getByLabel('Назва тэга', { exact: true }).fill('Пакліканні');
 await preview();
 await confirm().waitFor();
 await dialog.screenshot({path: `${evidence}/rename-historical.png`, animations:'disabled'});
 await confirm().click();
 await dialog.waitFor({state:'hidden'});
 await page.getByLabel('Рэдагаваць тэг Пакліканні', { exact: true }).waitFor();
 const row = (await db.doc('protectedPrayers/catalog-0').get()).data();
 assert.ok(row.tags.includes('Пакліканні'));
 assert.ok(!row.tags.includes('пакліканні'));
 assert.deepEqual(failures, []);
 console.log('PASS: merge preview, atomic submit, membership preview and historical spelling correction.');
}
const adminDialog=()=>page.getByRole('dialog').filter({has:page.getByText('Рэдагаванне катэгорыі',{exact:true})});
categorySmoke: try {
 await page.goto(`http://127.0.0.1:${uiPort}/__category_ui`,{waitUntil:'domcontentloaded'});
 await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).waitFor({timeout:120000});
 if (mergeOnly) { await checkMerge(); break categorySmoke; }
 if (visibilityOnly) { await checkVisibility(); break categorySmoke; }
 await page.getByLabel('Рэдагаваць катэгорыю Таямніцы ружанца',{exact:true}).waitFor();
 assert.equal(await page.locator('.category-list [aria-expanded]').count(),0,'admin hierarchy has no disclosure controls');
 await page.getByLabel('Пошук па назве або тэгу',{exact:true}).fill('Таямніцы ружанца');
 await page.getByLabel('Рэдагаваць катэгорыю Таямніцы ружанца',{exact:true}).waitFor();
 assert.equal(await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).count(),1,'search preserves context');
 await page.getByLabel('Пошук па назве або тэгу',{exact:true}).fill('');
 await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).click();
 await adminDialog().locator('.icon-picker__trigger').click();
 assert.equal(await adminDialog().getByRole('radio').count(),48);
 await adminDialog().locator('[data-icon-key=immaculate-heart]').click();
 await adminDialog().getByText('Выніковы склад · 4',{exact:true}).waitFor();
 await adminDialog().getByRole('button',{name:'Выбраць малітвы',exact:true}).click();
 const picker=page.getByRole('dialog').filter({has:page.getByLabel('Пошук малітваў па назве',{exact:true})});
 assert.ok(await picker.locator('.picker-list input[type=checkbox]').count() <= 30,'picker DOM is paginated');
 await picker.getByLabel('Пошук малітваў па назве',{exact:true}).fill('Каталог 01');
 await picker.getByLabel('Каталог 01',{exact:true}).check();
 await picker.getByRole('button',{name:'Скасаваць',exact:true}).click();
 await adminDialog().getByRole('button',{name:'Выбраць малітвы',exact:true}).click();
 await picker.getByLabel('Пошук малітваў па назве',{exact:true}).fill('Каталог 01');
 assert.equal(await picker.getByLabel('Каталог 01',{exact:true}).isChecked(),false,'cancel discards selection');
 await picker.getByLabel('Каталог 01',{exact:true}).check();
 await picker.getByLabel('Пошук малітваў па назве',{exact:true}).fill('Fixture both');
 await picker.getByLabel('Fixture both',{exact:true}).uncheck();
 await picker.getByLabel('Толькі выбраныя',{exact:true}).check();
 assert.equal(await picker.locator('.picker-list input[type=checkbox]').count(),0,'removed tag member is absent from selected-only');
 await picker.getByLabel('Пошук малітваў па назве',{exact:true}).fill('');
 await picker.getByLabel('Fixture manual',{exact:true}).waitFor();
 assert.equal(await picker.getByLabel('Fixture manual',{exact:true}).isChecked(),true);
 await picker.getByRole('button',{name:'Гатова',exact:true}).click();
 await adminDialog().getByText('Выніковы склад · 5',{exact:true}).waitFor();
 assert.ok((await adminDialog().locator('.membership-list').innerText()).includes('Fixture both'),'tag member remains');
 await adminDialog().getByLabel('Парадак',{exact:true}).fill('12');
 await adminDialog().getByRole('button',{name:'Захаваць',exact:true}).click();
 await page.getByRole('dialog').waitFor({state:'hidden'});
 let root=(await db.doc('prayerCategories/root').get()).data();
 assert.deepEqual(root.prayerIds,['manual','shared-private','catalog-1']);assert.equal(root.order,12);assert.equal(root.iconId,'folder');assert.equal(root.iconKey,'immaculate-heart');
 assert.deepEqual((await db.doc('prayers/both').get()).data().tags,['root-tag']);
 await page.reload();await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).click();
 await adminDialog().getByText('Асобныя малітвы · 3',{exact:true}).waitFor();
 await adminDialog().getByRole('button',{name:'Скасаваць',exact:true}).click();
 await page.getByLabel('Выдаліць катэгорыю Марыйныя малітвы',{exact:true}).click();
 assert.equal(await page.getByRole('dialog').getByRole('button',{name:'Выдаліць',exact:true}).isDisabled(),true);
 await page.getByRole('dialog').getByRole('button',{name:'Скасаваць',exact:true}).click();
 // Real atomic manual membership transfer via the admin editor.
 await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).click();
 await adminDialog().getByLabel('Святары',{exact:true}).check();
 await adminDialog().getByRole('button',{name:'Захаваць',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
 assert.equal((await db.doc('prayers/manual').get()).exists,false);assert.equal((await db.doc('priestProtectedPrayers/manual').get()).exists,true);
 assert.equal((await db.doc('priestProtectedCategories/leaf').get()).data().priestOnly,false);
 await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).click();
 await adminDialog().getByLabel('Святары',{exact:true}).uncheck();
 await adminDialog().getByRole('button',{name:'Захаваць',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
 assert.equal((await db.doc('prayers/manual').get()).exists,true);
 // Empty folder validation and metadata persistence.
 await page.getByRole('button',{name:'Новая катэгорыя',exact:true}).click();
 await page.getByRole('dialog').getByLabel('Назва катэгорыі',{exact:true}).fill('Fixture new folder');
 const legacyComment = { content: '**Сінтэтычны каментарый**' };
 await page.getByRole('dialog').getByRole('button', { name: 'Markdown', exact: true }).click();
 await page.getByRole('dialog').getByRole('textbox', { name: 'Каментарый', exact: true }).fill(legacyComment.content);
 await page.getByRole('dialog').getByRole('button',{name:'Захаваць',exact:true}).click();await page.getByRole('dialog').waitFor({state:'hidden'});
 const folder=(await db.collection('prayerCategories').where('name','==','Fixture new folder').get()).docs[0];assert.deepEqual(folder.data().tags,[]);assert.deepEqual(folder.data().prayerIds,[]);
 assert.deepEqual(folder.data().comment, legacyComment);
 await page.getByLabel('Рэдагаваць катэгорыю Fixture new folder', { exact: true }).click();
 await adminDialog().getByRole('button', { name: 'Ачысціць каментарый', exact: true }).click();
 await adminDialog().getByRole('button', { name: 'Захаваць', exact: true }).click();
 await adminDialog().waitFor({ state: 'hidden' });
 const cleared = await folder.ref.get();
 assert.equal(cleared.exists, true);
 assert.equal(Object.hasOwn(cleared.data(), 'comment'), false);
 // A mandatory selector is previewed with its dependency and cannot be deleted.
 await page.getByRole('tab',{name:'Тэгі',exact:true}).click();
 await page.getByLabel('Выдаліць тэг root-tag з усіх малітваў',{exact:true}).click();
 const tagDialog = page.getByRole('dialog');
 await tagDialog.getByText(/Марыйныя малітвы · (адзіны тэг катэгорыі|дадасца)/).waitFor();
 assert.equal(await tagDialog.getByRole('button',{name:'Пацвердзіць',exact:true}).isEnabled(),true);
 await tagDialog.getByRole('button',{name:'Скасаваць',exact:true}).click();

 const toggle = (name) => page.getByLabel('Паказваць у фільтрах: ' + name,{exact:true});
 await page.screenshot({path:`${evidence}/tags-visible-1280.png`,fullPage:true});
 async function captureReaderFilter(file, visibleName) {
  const reader = await context.newPage({ viewport: { width: 1280, height: 900 } });
  try {
   await reader.goto(`http://127.0.0.1:${uiPort}/__category_ui?readerLayout=1#/prayers/list`);
   await reader.waitForFunction(() => window.__categoryUi?.prayers.filterTags.some((tag) => tag.name === 'legacy-tag'));
   await reader.evaluate(() => { window.__categoryUi.filters.isFilterExpanded = true; });
   const chips = reader.locator('.filter-chip-group');
   await chips.getByText('legacy-tag', { exact: true }).waitFor();
   if (visibleName) await chips.getByText(visibleName, { exact: true }).waitFor();
   else assert.equal(await chips.getByText(/root-tag|Новы тэг/).count(), 0);
   await reader.screenshot({ path: `${evidence}/${file}.png` });
  } finally {
   await reader.close();
  }
 }
 await captureReaderFilter('filters-visible-1280', 'root-tag');
 await toggle('root-tag').click();
 await page.getByText('Схаваны ў фільтрах',{exact:true}).waitFor();
 assert.equal((await db.doc('prayers/tagged').get()).data().prayerTagRefs[0].visibleInFilters,false);

 async function renameTag(from, to) {
  await page.getByLabel('Рэдагаваць тэг ' + from,{exact:true}).click();
  await tagDialog.getByLabel('Назва тэга',{exact:true}).fill(to);
  await tagDialog.getByRole('button',{name:'Праверыць',exact:true}).click();
  await tagDialog.getByRole('button',{name:'Пацвердзіць',exact:true}).click();
  await tagDialog.waitFor({state:'hidden'});
 }
 await renameTag('root-tag', 'Новы тэг');
 assert.deepEqual((await db.doc('prayerCategories/root').get()).data().tags,['Новы тэг']);
 assert.equal((await db.doc('prayers/tagged').get()).data().prayerTagRefs[0].visibleInFilters,false);
 await page.setViewportSize({width:375,height:850});await overflow();
 await page.screenshot({path:`${evidence}/tags-renamed-hidden-375.png`,fullPage:true});
 await captureReaderFilter('filters-hidden-1280');
 await renameTag('Новы тэг', 'root-tag');
 await toggle('root-tag').click();
 await page.getByText('Схаваны ў фільтрах',{exact:true}).waitFor({state:'hidden'});
 // Remove an unused tag without affecting any prayer or category.
 await page.getByRole('button',{name:'Дадаць тэг',exact:true}).click();
 await tagDialog.getByLabel('Назва тэга',{exact:true}).fill('Часовы тэг');
 await tagDialog.getByRole('button',{name:'Праверыць',exact:true}).click();
 await tagDialog.getByRole('button',{name:'Пацвердзіць',exact:true}).click();
 await tagDialog.waitFor({state:'hidden'});
 await page.getByLabel('Выдаліць тэг Часовы тэг з усіх малітваў',{exact:true}).click();
 await tagDialog.getByRole('button',{name:'Пацвердзіць',exact:true}).click();
 await tagDialog.waitFor({state:'hidden'});
 assert.equal((await db.doc('prayerCategories/root').get()).exists,true);
 assert.equal((await db.doc('prayerCategories/middle').get()).exists,true);
 await page.getByRole('tab',{name:'Катэгорыі',exact:true}).click();
 for(const theme of ['light','dark','marian'])for(const width of [320,375,768,1280]){
  await page.setViewportSize({width,height:900});await page.evaluate(theme=>{window.__categoryUi.settings.themePreference=theme;},theme);
  await page.locator(`.v-theme--${theme}`).first().waitFor();await overflow();
  await page.screenshot({path:`reports/prayer-categories/admin-${theme}-${width}.png`,fullPage:true});
  if(theme==='light'&&width===1280)await page.screenshot({path:`${evidence}/admin-light-1280.png`,fullPage:true});
 }
 await page.setViewportSize({width:375,height:850});await page.evaluate(()=>{window.__categoryUi.settings.themePreference='dark';});
 await page.getByLabel('Рэдагаваць катэгорыю Марыйныя малітвы',{exact:true}).click();await overflow();
 await adminDialog().locator('.dialog-fields').evaluate(el=>{el.scrollTop=el.scrollHeight;});
 await page.screenshot({path:`${evidence}/editor-dark-375.png`,fullPage:true});
 for(const theme of ['light','dark','marian'])for(const width of [320,375,768,1280]){
  await page.setViewportSize({width,height:900});await page.evaluate(theme=>{window.__categoryUi.settings.themePreference=theme;},theme);await overflow();
  assert.ok(await adminDialog().getByRole('button',{name:'Захаваць',exact:true}).isVisible());
 }
 await adminDialog().getByRole('button',{name:'Скасаваць',exact:true}).click();
 // The public path uses actual stores, public SDK reads, drawer and reader.
 await page.evaluate(async()=>{sessionStorage.setItem('categoryPublic','true');window.__categoryUi.auth.isAdmin=false;await window.__categoryUi.router.push('/prayers');});
 await page.waitForFunction(()=>!window.__categoryUi.prayers.isLoading&&!window.__categoryUi.categories.isLoading);
 assert.ok(!JSON.stringify(await page.evaluate(()=>window.__categoryUi.prayers.prayers)).includes('PRIVATE'));
 await page.getByRole('button',{name:'Меню катэгорый',exact:true}).click();
 const drawer=page.locator('.app-drawer');
 await drawer.getByRole('button',{name:'Малітоўныя зборнікі',exact:true}).click();
 const rootLink=drawer.getByRole('link',{name:'Марыйныя малітвы',exact:true});
 assert.equal(await drawer.getByRole('link',{name:'Ружанец',exact:true}).count(),0,'sidebar only contains roots');
 assert.equal(await drawer.locator('#drawer-collections [aria-expanded]').count(),0);
 assert.equal(await rootLink.locator('.category-icon-svg svg').count(),1,'stored SVG icon is rendered');
 await rootLink.focus();await page.keyboard.press('Enter');await page.waitForURL(/category=root/);
 await page.getByRole('heading',{name:'Марыйныя малітвы',exact:true}).waitFor();
 await page.getByText('Fixture manual',{exact:true}).waitFor();
 assert.equal(await page.getByText('Fixture leaf prayer',{exact:true}).count(),0,'parent direct list excludes descendants');
 assert.equal(await page.getByText('Малітвы гэтай катэгорыі',{exact:true}).count(),0);
 assert.equal(await page.locator('#category-row-middle .category-icon-svg svg').count(),1,'rosary has its own icon');
 const childBeforePrayer=await page.evaluate(()=>Boolean(document.querySelector('.subcategory-list').compareDocumentPosition(document.querySelector('.prayer-options-list'))&window.Node.DOCUMENT_POSITION_FOLLOWING));
 assert.equal(childBeforePrayer,true);
 for(const theme of ['light','dark','marian'])for(const width of [320,375,768,1280]){
  await page.setViewportSize({width,height:900});await page.evaluate(theme=>{window.__categoryUi.settings.themePreference=theme;},theme);await overflow();
  await page.screenshot({path:`reports/prayer-categories/category-page-${theme}-${width}.png`,fullPage:true});
  if(theme==='marian'&&width===320)await page.screenshot({path:`${evidence}/category-page-marian-320.png`,fullPage:true});
 }
 // Required route: Mary -> Rosary -> prayer; both levels retain their own direct content.
 await page.setViewportSize({width:375,height:450});
 await page.evaluate(()=>{window.scrollTo(0,160);document.querySelector('#category-row-middle').addEventListener('click',()=>{window.__categoryReturnScroll=window.scrollY;},{once:true,capture:true});});
 await page.locator('#category-row-middle').click();await page.waitForURL(/category=middle/);
 await page.getByText('Тэставая малітва ружанца',{exact:true}).click();await page.locator('.prayer-title').filter({hasText:'Тэставая малітва ружанца'}).waitFor();
 await page.goBack();await page.waitForURL(/category=middle/);await page.waitForFunction(()=>document.activeElement?.id==='prayer-row-rosary-prayer');
 await page.goForward();await page.locator('.prayer-title').filter({hasText:'Тэставая малітва ружанца'}).waitFor();
 await page.goBack();await page.waitForURL(/category=middle/);await page.waitForFunction(()=>document.activeElement?.id==='prayer-row-rosary-prayer');
 await page.goBack();await page.waitForURL(/category=root/);await page.waitForFunction(()=>document.activeElement?.id==='category-row-middle');
 await page.waitForFunction(()=>Math.abs(window.scrollY-window.__categoryReturnScroll)<5);
 assert.ok(await page.evaluate(()=>window.__categoryReturnScroll>0),'parent history test exercises a nonzero scroll');
 await page.goForward();await page.waitForURL(/category=middle/);
 // A further level works identically, and history restores the clicked category row.
 await page.locator('#category-row-leaf').click();await page.waitForURL(/category=leaf/);await page.getByText('Fixture leaf prayer',{exact:true}).waitFor();
 await page.goBack();await page.waitForURL(/category=middle/);await page.waitForFunction(()=>document.activeElement?.id==='category-row-leaf');
 await page.goForward();await page.waitForURL(/category=leaf/);await page.getByText('Fixture leaf prayer',{exact:true}).waitFor();
 await page.goBack();await page.waitForURL(/category=middle/);await page.waitForFunction(()=>document.activeElement?.id==='category-row-leaf');
 await page.goForward();await page.waitForURL(/category=leaf/);
 await page.locator('.category-parent-link').click();await page.waitForURL(/category=middle/);
 await page.locator('.category-parent-link').click();await page.waitForURL(/category=root/);
 await page.locator('#category-row-nav-folder').click();await page.waitForURL(/category=nav-folder/);
 await page.getByRole('link',{name:'Fixture grouping child',exact:true}).waitFor();
 assert.equal(await page.locator('.prayer-list-item').count(),0);
 assert.equal(await page.getByText('Малітвы не знойдзены',{exact:true}).count(),0,'folder with children is not falsely empty');
 await page.locator('.category-parent-link').click();await page.waitForURL(/category=root/);
 await page.reload();await page.getByText('Fixture manual',{exact:true}).waitFor();
 assert.equal(await page.getByText('PRIVATE SHARED FIXTURE',{exact:true}).count(),0);
 await page.evaluate(async()=>{await window.__categoryUi.router.push('/prayers?category=leaf');});
 await page.reload();await page.getByRole('heading',{name:'Таямніцы ружанца',exact:true}).waitFor();
 await page.getByText('Fixture leaf prayer',{exact:true}).waitFor();
 await page.evaluate(async()=>{await window.__categoryUi.router.push('/prayers?category=root');});await page.getByText('Fixture manual',{exact:true}).waitFor();
 // Extra tag filters survive reader/back without changing manual membership.
 await page.evaluate(()=>window.__categoryUi.filters.setSelectedTags([window.__categoryUi.prayers.filterTags.find(({name})=>name==='root-tag').id]));
 assert.equal(await page.getByText('Fixture manual',{exact:true}).count(),0);
 await page.getByText('Fixture tagged',{exact:true}).click();await page.locator('.prayer-title').filter({hasText:'Fixture tagged'}).waitFor();await page.goBack();
 await page.getByText('Fixture tagged',{exact:true}).waitFor();
 assert.deepEqual(await page.evaluate(()=>window.__categoryUi.filters.selectedTags),
  [await page.evaluate(()=>window.__categoryUi.prayers.filterTags.find(({name})=>name==='root-tag').id)]);
 assert.equal(await page.getByText('Fixture manual',{exact:true}).count(),0);
 await page.evaluate(()=>{window.__categoryUi.filters.setSelectedTags([]);window.__categoryUi.settings.addCategory({name:'Fixture personal',tags:['root-tag']});});
 await page.getByRole('button',{name:'Меню катэгорый',exact:true}).click();
 await drawer.getByRole('link',{name:'Fixture personal',exact:true}).click();
 await page.waitForURL(url=>url.hash==='#/prayers');
 await page.getByText('Fixture both',{exact:true}).waitFor();assert.equal(await page.getByText('Fixture manual',{exact:true}).count(),0);
 const bothRow=page.locator('#prayer-row-both');await bothRow.getByLabel('Дадаць у абраныя',{exact:true}).click();
 assert.ok(await page.evaluate(()=>window.__categoryUi.settings.favoritePrayers.includes('both')));
 await page.getByLabel('Пошук малітваў',{exact:true}).fill('Fixture tagged');
 await page.waitForFunction(()=>document.querySelectorAll('.prayer-list-item').length===1);
 await page.getByLabel('Пошук малітваў',{exact:true}).fill('');
 await page.getByRole('button',{name:'Меню катэгорый',exact:true}).click();
 await page.evaluate(()=>window.__categoryUi.settings.hideGlobalPrayerCategory('root'));
 assert.equal(await drawer.getByRole('link',{name:'Марыйныя малітвы',exact:true}).count(),0);
 await drawer.getByRole('link',{name:'Ружанец',exact:true}).waitFor();
 await drawer.getByLabel('Закрыць меню',{exact:true}).click();
 await page.evaluate(async()=>{await window.__categoryUi.router.push('/prayers?category=closed');});
 await page.getByRole('heading',{name:'Катэгорыя недаступная',exact:true}).waitFor();
 assert.equal(await page.locator('.prayer-list-item').count(),0);
 assert.equal(await page.getByText('Fixture protected',{exact:true}).count(),0);
 // Legacy codes no longer activate: seed the grant such a device already holds.
 const legacyUid=await page.evaluate(async()=>{const auth=await (await import('/src/plugins/priestFirebase.js')).getPriestAuth();await auth.authStateReady();return (auth.currentUser||(await (await import('/@id/firebase/auth')).signInAnonymously(auth)).user).uid;});
 await db.doc(`priestDeviceGrants/${legacyUid}`).set({uid:legacyUid,status:'active',deviceName:'Local category fixture',client:'Web',platform:'Test',label:'',activatedAt:new Date(),lastActiveAt:new Date(),revokedAt:null});
 await page.evaluate(async()=>{await (await import('/src/services/priestAccessService.js')).startPriestAccess();});
 await page.waitForFunction(()=>!window.__categoryUi.prayers.isLoading&&window.__categoryUi.prayers.prayers.some(p=>p.id==='inherited-private'));
 await page.getByRole('heading',{name:'Fixture protected',exact:true}).waitFor();
 await page.getByText('PRIVATE SHARED FIXTURE',{exact:true}).waitFor();
 await page.locator('#category-row-closed-child').click();await page.waitForURL(/category=closed-child/);
 await page.getByText('PRIVATE INHERITED FIXTURE',{exact:true}).waitFor();
 await page.evaluate(async()=>{await (await import('/src/services/priestAccessService.js')).disablePriestAccess();});
 await page.waitForFunction(()=>!window.__categoryUi.prayers.isLoading&&!window.__categoryUi.prayers.prayers.some(p=>p.id==='inherited-private'));
 assert.equal(await page.getByText('PRIVATE INHERITED FIXTURE',{exact:true}).count(),0);
 assert.deepEqual(failures,[]);
 console.log('PASS: admin persistence, manual/tag union, atomic access, empty folder, tag removal, hierarchical pages, root-only sidebar, 48 icons, priest grant/revoke, keyboard, reader/back/forward, reload, 36 viewport/theme checks.');
}catch(error){await page.screenshot({path:'reports/prayer-categories/failure.png',fullPage:true});console.error((await page.locator('body').innerText()).slice(-10000));throw error;}finally{await browser.close();await server.close();await deleteApp(owner);}
