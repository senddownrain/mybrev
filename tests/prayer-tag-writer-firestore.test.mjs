import assert from 'node:assert/strict';
import test from 'node:test';
import { deleteApp, initializeApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createCanonicalCatalogWriter } from '../scripts/lib/access-sets-v2-writer.mjs';

const host = process.env.FIRESTORE_EMULATOR_HOST;
test('legacy tag transaction serializes concurrent writers, verifies and restores by receipt', { skip: !host }, async (t) => {
  assert.match(host, /^(localhost|127\.0\.0\.1):\d+$/);
  const app = initializeApp({ projectId: 'demo-prayer-tag-writer-' + process.pid }, 'tag-writer');
  t.after(() => deleteApp(app));
  const db = getFirestore(app);
  db.settings({ useBigInt: true });
  const actor = 'synthetic-tag-editor';
  const base = { tags: ['Ружанец'], title: 'Малітва', text: 'Тэкст.' };
  const writes = db.batch();
  writes.set(db.doc('admins/' + actor), { role: 'admin' });
  writes.set(db.doc('priestContentControl/state'), { version: 1, lockUid: '' });
  writes.set(db.doc('priestContentControl/accessSetsV2'), { mode: 'legacy' });
  writes.set(db.doc('prayers/a'), base);
  writes.set(db.doc('priestProtectedPrayers/b'), { ...base, priestOnly: true });
  await writes.commit();
  const writer = createCanonicalCatalogWriter(db);
  const call = (data) => writer.call({ auth: { uid: actor }, data });
  const preview = (tagChange) => call({ action: 'preview', tagChange });
  const save = (tagChange, plan) => call({ action: 'save', tagChange, expectedVersion: plan.version, planDigest: plan.planDigest });

  const remove = { type: 'delete', legacyName: 'Ружанец' };
  const rename = { type: 'rename', legacyName: 'Ружанец', name: 'Святы Ружанец' };
  const plans = await Promise.all([preview(remove), preview(rename)]);
  const results = await Promise.allSettled([save(remove, plans[0]), save(rename, plans[1])]);
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1);
  assert.equal(results.find((result) => result.status === 'rejected').reason.code, 'content-snapshot-drift');
  const settled = results.find((result) => result.status === 'fulfilled').value;
  const receipt = await call({ action: 'verify', expectedVersion: 2, afterDigest: settled.afterDigest });
  assert.equal(receipt.parity, 'verified');
  assert.equal((await db.doc('prayers/b').get()).exists, false);
  assert.deepEqual((await db.doc('prayers/a').get()).data().tags, (await db.doc('priestProtectedPrayers/b').get()).data().tags);

  const registry = db.doc('priestContentControl/prayerTags');
  assert.equal((await registry.get()).data().schemaVersion, 1n);
  assert.equal((await preview({ type: 'create', name: 'Часовы тэг' })).version, 2);

  const rollback = await writer.restoreTag(actor, 2);
  await writer.restoreTag(actor, 2, { apply: true, planDigest: rollback.planDigest });
  assert.deepEqual((await db.doc('prayers/a').get()).data(), base);
  assert.equal((await db.doc('priestContentControl/state').get()).data().version, 3n);
  await assert.rejects(writer.restoreTag(actor, 2), { code: 'content-snapshot-drift' });

  const target = await preview({ type: 'create', name: 'Часовы тэг' });
  await save({ type: 'create', name: 'Часовы тэг' }, target);
  const merge = { type: 'merge', legacyName: 'Ружанец', targetId: target.impact.id };
  const reviewedMerge = await preview(merge);
  const merged = await save(merge, reviewedMerge);
  const audit = db.doc('priestContentControl/accessSetsV2/catalogAudit/' + merged.committedVersion);
  const [publicRow, priestRow, receiptRow, control] = await db.getAll(
    db.doc('prayers/a'), db.doc('priestProtectedPrayers/b'), audit, db.doc('priestContentControl/state'));
  assert.ok(priestRow.updateTime.isEqual(publicRow.updateTime));
  assert.ok(receiptRow.updateTime.isEqual(publicRow.updateTime));
  assert.ok(control.updateTime.isEqual(publicRow.updateTime));
  assert.equal(receiptRow.data().tag.type, 'merge');
  assert.equal(receiptRow.data().afterDigest, reviewedMerge.afterDigest);
  assert.deepEqual(publicRow.data().tags, ['Часовы тэг']);
  assert.deepEqual(priestRow.data().prayerTagRefs[0].personalAliases, ['Ружанец']);
  const mergeRollback = await writer.restoreTag(actor, merged.committedVersion);
  await writer.restoreTag(actor, merged.committedVersion, { apply: true, planDigest: mergeRollback.planDigest });
  assert.deepEqual((await db.doc('prayers/a').get()).data(), base);
  assert.deepEqual((await db.doc('priestProtectedPrayers/b').get()).data(), { ...base, priestOnly: true });
});
