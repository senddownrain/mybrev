/** A failed access check on «Змены на публікацыю» is not a missing right: the editor can check again. Never contacts Firebase. */
import assert from 'node:assert/strict';
import { openEditorialHarness } from '../tests/helpers/editorial-harness.mjs';

const documents = {
  'admins/editor': { role: 'admin', editorial: { publishContent: true } },
  'readings/synthetic': { title: 'Synthetic' },
  'editorialChanges/readings~synthetic': {
    schemaVersion: 1, type: 'document', collection: 'readings', documentId: 'synthetic', action: 'delete', set: {}, remove: [],
    before: { title: 'Synthetic' }, title: 'Synthetic', author: 'editor', version: 1, releaseId: null,
  },
};
const harness = await openEditorialHarness(documents);
try {
  const page = await harness.page();
  const publish = page.locator('[data-test="publish-content"]');
  const unchecked = page.locator('[data-test="publish-unchecked"]');
  const recheck = page.locator('[data-test="recheck-publish"]');
  const denied = page.getByText('можа рэдактар з правам публікацыі');
  const answer = (value) => page.evaluate((data) => { window.testCall = data && (async () => data); }, value);

  await page.goto(`${harness.base}/admin/changes`);
  await unchecked.waitFor();
  assert.equal(await denied.count(), 0, 'a failed check does not claim that the right is missing');
  assert.equal(await publish.count(), 0);
  await recheck.click();
  await unchecked.waitFor();

  await answer({ ok: true, value: { publishContent: true } });
  await recheck.click();
  await publish.waitFor();
  assert.equal(await unchecked.count(), 0);
  console.log('PASS a failed check offers a repeat, and the repeat brings the button back');

  await page.goto(`${harness.base}/admin/changes`);
  await unchecked.waitFor();
  await answer({ ok: false, error: { code: 'forbidden' } });
  await recheck.click();
  await denied.waitFor();
  assert.equal(await publish.count(), 0);
  console.log('PASS a refusal by the server still hides publication');

  documents['admins/editor'] = { role: 'admin' };
  await page.goto(`${harness.base}/admin/changes`);
  await denied.waitFor();
  assert.equal(await unchecked.count() + await publish.count(), 0);
  console.log('PASS an editor without the right sees the usual note');
  assert.deepEqual(harness.errors, []);
} finally {
  await harness.close();
}
