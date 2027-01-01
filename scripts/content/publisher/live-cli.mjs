#!/usr/bin/env node
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleAuth } from 'google-auth-library';
import { canonical, digest, isSha, parseCanonical, requireCondition, same } from './canonical.mjs';
import { createCloudState } from './cloud-state.mjs';
import { checkPrivateDirectory, writePrivate, writePrivateJson } from './corpus-private.mjs';
import {
  authorizeFirestore, createLivePublication, devCloudClient, devFirestore, devImpersonation, hostingCdn, liveProfile, LIVE_LIMITS, planLiveRelease,
  productionFirestore, productionRuntime, publisherFirestore, readLiveSource, rebuildLiveRelease, undoLivePublication,
} from './firestore-live.mjs';
import { activateLiveHosting, createHostingTransport, planContentSite, planLiveHosting, prepareLiveHosting, verifyPreparedLiveHosting } from './hosting-live.mjs';
import { checkEdits } from './prayer-batch.mjs';
import { publishProtected } from './protected-prayers.mjs';
import { hostingDescriptors } from './hosting-version.mjs';
import { v1Implementation } from './identity.mjs';
import { openLocalStore, withLocalWriterAsync } from './local-store.mjs';
import { publisherStatus } from './publisher.mjs';

let lastRequest = 'none';
const trace = { request: (operation, status) => { lastRequest = operation + ' ' + (status ?? 'no-answer'); }, stage() {} };
const root = fileURLToPath(new URL('../../../', import.meta.url));
const maxPrivateBytes = 768 * 1024 ** 2;
const namePattern = /^[a-z][a-z0-9-]{0,40}$/u;
const asBuffers = files => Object.fromEntries(Object.entries(files).map(([path, text]) => [path, Buffer.from(text)]));

function readPrivateJson(file, max = maxPrivateBytes) {
  const stat = lstatSync(file);
  requireCondition(stat.isFile() && stat.nlink === 1 && stat.size <= max, 'Invalid private Publisher input');
  return parseCanonical(readFileSync(file));
}

function saveOrMatch(path, body) {
  try { writePrivateJson(path, body); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    requireCondition(same(readPrivateJson(path), body), 'Private Publisher artifact already exists with different bytes');
  }
}

function statePath(directory, name) {
  const path = join(directory, name);
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const stat = lstatSync(path + suffix, { throwIfNoEntry: false });
    requireCondition(!stat || (stat.isFile() && stat.nlink === 1), 'Publisher state cannot use linked files');
  }
  return path;
}

// DEV runs on the operator's short-lived impersonation; other targets keep the
// explicit reviewed key file.
async function liveCredentials(target, principal) {
  if (process.env.PUBLISHER_CLOUD === 'ibreviaryby') {
    return { db: await productionFirestore(target, principal), hosting: () => productionRuntime(target, principal, 'firebase.hosting') };
  }
  if (target?.projectId === 'malitounik-dev') {
    return {
      db: await devFirestore(target, principal),
      hosting: () => devImpersonation(target, principal, 'firebase.hosting'),
    };
  }
  const path = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  requireCondition(typeof path === 'string', 'Explicit reviewed credentials are required');
  const credential = JSON.parse(readFileSync(path, 'utf8'));
  return {
    db: publisherFirestore({ target, principal, credential }),
    hosting: () => new GoogleAuth({ credentials: credential, scopes: ['https://www.googleapis.com/auth/firebase.hosting'] }).getClient(),
  };
}

/** On a runner the disk disappears, so the state is stored in the private bucket before an effect. */
function cloudPersist(target, principal, directory) {
  if (process.env.PUBLISHER_CLOUD === undefined) return async () => {};
  const runtime = process.env.PUBLISHER_CLOUD === 'ibreviaryby' ? productionRuntime : devCloudClient;
  let client;
  const state = createCloudState({ bucket: process.env.PUBLISHER_STATE_BUCKET, directory,
    bearer: async () => (await (client ??= await runtime(target, principal, 'devstorage.read_write')).getAccessToken()).token });
  return () => state.flush();
}

async function main() {
  const [phase, directory, requestName, requestSha, ...extra] = process.argv.slice(2);
  requireCondition(['plan', 'prepare', 'reserve', 'status', 'apply', 'resume', 'cancel', 'undo', 'protected-plan', 'protected-apply', 'protected-resume'].includes(phase) && extra.length === 0
    && namePattern.test(requestName ?? '') && isSha(requestSha), 'Expected a live phase, private directory, request name and exact request SHA');
  const dir = checkPrivateDirectory(directory);
  const request = readPrivateJson(join(dir, requestName + '.request.json'), 4 * 1024 ** 2);
  requireCondition(digest(request) === requestSha && request.phase === phase && namePattern.test(request.stateId)
    && namePattern.test(request.releaseName), 'Wrong private request, phase or state');
  const paths = Object.fromEntries(['site', 'sealed', 'prepared'].map(name =>
    [name, join(dir, request.releaseName + '.' + name + '.json')]));
  const implementation = v1Implementation(root, { emulator: true, discovery: true });
  const { target, principal, hosting } = request;
  if (process.env.PUBLISHER_CLOUD === 'ibreviaryby') {
    requireCondition(/^[A-Za-z0-9_-]{8,64}$/u.test(request.editorialRelease ?? '')
      && hosting?.target?.siteId === 'ibreviaryby' && hosting.target.channel === 'live'
      && !phase.startsWith('protected-') && !request.prayerUid && !request.previousSha && !request.task,
    'Only queued editorial releases are accepted by the production worker');
  }
  if (phase.startsWith('protected-')) {
    const { prayerUid: uid, setId, clientEvidence } = request;
    requireCondition(isSha(clientEvidence?.android) && isSha(clientEvidence?.ios), 'Reviewed signed-client evidence required');
    const binding = { target, principal, implementation, clientEvidence };
    const planFile = join(dir, request.releaseName + '.protected.json');
    const planning = phase === 'protected-plan';
    const approved = planning ? null : readPrivateJson(planFile, LIVE_LIMITS.planBytes);
    if (!planning) requireCondition(isSha(request.publisherSha) && approved?.sha === request.publisherSha
      && approved.body.input.uid === uid && approved.body.input.setId === setId, 'Wrong protected Publisher approval');
    let input = planning ? { uid, setId, edits: request.task?.edits } : approved.body.input;
    if (planning && request.previousSha) {
      requireCondition(namePattern.test(request.previousReleaseName), 'Expected retained protected preimage');
      const previous = readPrivateJson(join(dir, request.previousReleaseName + '.protected.json'), LIVE_LIMITS.planBytes);
      requireCondition(digest(previous.body) === request.previousSha && previous.body.input.setId === setId
        && same(previous.body.binding, binding) && !previous.body.input.prior, 'Protected preimage mismatch');
      input = { uid, setId, edits: previous.body.input.edits, prior: previous.body.catalog, previousSha: request.previousSha };
    }
    if (planning && !input.prior) requireCondition(request.task?.schemaVersion === 1, 'Expected a V1 prayer task');
    checkEdits(input.edits, setId);
    const planSha = planning ? digest({ binding, input }) : approved.sha;
    authorizeFirestore(planning ? request.readApproval : request.applyApproval, planning ? request.readSha : request.applySha,
      { phase, target, principal, planSha, implementation });
    const { db } = await liveCredentials(target, principal);
    try {
      const result = await publishProtected(db, binding, input, approved);
      if (!planning) return result;
      saveOrMatch(planFile, result);
      return { publisherSha: result.sha, writes: result.body.catalog.operations.length + 3 };
    } finally { await db.terminate(); }
  }
  requireCondition(hosting?.target?.siteId === target?.projectId, 'The Firestore and Hosting sites must match the reviewed project');
  const authority = { phase: 'plan', target, principal, implementation,
    planSha: digest({ target, principal, hosting, stateId: request.stateId, task: request.task ?? null,
      ...(request.prayerUid !== undefined && { prayerUid: request.prayerUid }),
      ...(request.editorialRelease !== undefined && { editorialRelease: request.editorialRelease }),
      previousSha: request.previousSha ?? null, fields: request.fields ?? [], expectedContentVersion: request.expectedContentVersion ?? null }) };
  if (phase === 'plan') authorizeFirestore(request.readApproval, request.readSha, authority);
  if (phase === 'plan' && request.prayerUid !== undefined && !request.previousSha) {
    requireCondition(request.task?.schemaVersion === 1 && !request.fields, 'Exclusive V1 prayer task required');
    checkEdits(request.task.edits);
  }
  const { db, hosting: hostingClient } = await liveCredentials(target, principal);
  const auth = await hostingClient();
  const persist = cloudPersist(target, principal, dir);
  const transport = createHostingTransport({ target: hosting.target, bearer: async () => (await auth.getAccessToken()).token, trace });
  try {
    return await withLocalWriterAsync(statePath(dir, request.stateId + '.lock.sqlite'), async () => {
      let site;
      let sealed;
      let firestore;
      if (phase === 'plan') {
        const observed = await transport.observe();
        requireCondition(same(observed.head, hosting.baseline), 'Observed Hosting baseline differs from read approval');
        const files = await transport.readTree(observed);
        let input;
        if (request.prayerUid !== undefined) {
          input = { uid: request.prayerUid, edits: request.task?.edits };
          if (request.previousSha) {
            requireCondition(namePattern.test(request.previousReleaseName), 'Expected prior prayer release');
            const prior = readPrivateJson(join(dir, request.previousReleaseName + '.sealed.json'), LIVE_LIMITS.planBytes);
            requireCondition(digest(prior.plan) === request.previousSha && prior.plan.firestore.batch, 'Incorrect prayer receipt');
            const [{ edits, catalog }] = prior.plan.operations;
            input = { uid: request.prayerUid, edits, prior: catalog, previousSha: request.previousSha };
          }
        }
        if (request.editorialRelease !== undefined) {
          requireCondition(!input && !request.task && !request.fields && !request.previousSha, 'An admin publication is an exclusive scope');
          input = { release: request.editorialRelease };
        }
        firestore = await readLiveSource(db, undefined, undefined, input);
        site = { observed, files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, bytes.toString('base64')])) };
      } else if (phase === 'undo') {
        const release = readPrivateJson(paths.sealed, LIVE_LIMITS.planBytes);
        const prepared = readPrivateJson(paths.prepared, 4096);
        requireCondition(release.approvedSha === request.publisherSha, 'Wrong approved Publisher plan');
        return await undoLivePublication(db, release, { reserveApproval: request.reserveApproval, reserveSha: request.reserveSha,
          undoApproval: request.undoApproval, undoSha: request.undoSha, implementation,
          assertNotActivated: async () => requireCondition((await transport.observe()).head.versionId !== prepared.versionId,
            'The prepared Hosting version is already public', 'conflict') });
      } else {
        sealed = readPrivateJson(paths.sealed, LIVE_LIMITS.planBytes);
        requireCondition(sealed.approvedSha === request.publisherSha && digest(sealed.plan) === sealed.approvedSha
          && sealed.plan.implementation === implementation, 'Wrong approved Publisher plan');
        firestore = sealed.plan.firestore;
        requireCondition(same(firestore.target, target) && firestore.principal === principal, 'Wrong approved Firestore identity');
        site = readPrivateJson(paths.site);
      }
      const baselineFiles = Object.fromEntries(Object.entries(site.files).map(([path, base64]) => [path, Buffer.from(base64, 'base64')]));
      const baseline = { head: site.observed.head, sha: digest({ observed: site.observed, files: hostingDescriptors(baselineFiles) }) };
      requireCondition(same(baseline.head, hosting.baseline), 'Hosting baseline no longer matches request');
      if (sealed) requireCondition(same(sealed.plan.hostingBaseline, baseline), 'Private Hosting baseline changed');
      const cdn = hostingCdn(site.observed, baselineFiles, firestore);
      const fields = firestore.batch ? [] : sealed ? sealed.plan.operations.map(({ path, fieldMask }) => ({ path, field: fieldMask[0] }))
        : request.task?.edits ?? request.fields ?? [];
      const profile = liveProfile(firestore, cdn, fields, baseline);
      const store = openLocalStore(statePath(dir, request.stateId + '.sqlite'), request.stateId, { create: true, profile });
      try {
        let build;
        try {
          build = sealed
            ? rebuildLiveRelease(store, sealed.plan, sealed.approvedSha, implementation)
            : planLiveRelease(store, request.editorialRelease ? { schemaVersion: 1, edits: firestore.batch.changes } : request.task,
              implementation, request.previousSha);
        } catch (error) {
          // Keep the failed plan's inputs in the private journal for offline reconciliation.
          if (phase === 'plan' && process.env.PUBLISHER_CLOUD === 'ibreviaryby' && error.code === 'conflict') {
            saveOrMatch(join(dir, request.releaseName + '.conflict.json'), { firestore, cdn, baseline });
            await persist();
          }
          throw error;
        }
        if (build.noChange) return { phase: 'no-change' };
        const release = sealed ?? { plan: build.plan, approvedSha: build.approvedSha };
        const generation = sealed ? build : build.candidate;
        const editorial = Boolean(firestore.batch?.input.release);
        const candidate = editorial ? planContentSite({ observed: site.observed, baselineFiles, release,
          candidateFiles: asBuffers(generation.cdn.files), legacyAlias: generation.legacyAlias, followCatalog: true }) : planLiveHosting({ observed: site.observed, baselineFiles, candidateFiles: asBuffers(generation.cdn.files),
          mode: release.plan.release.parent ? 'content' : 'bootstrap', publisherPlan: release.plan, publisherSha: release.approvedSha });
        if (phase === 'plan') {
          if (release.plan.release.parent === null) {
            requireCondition(isSha(request.expectedContentVersion)
              && release.plan.artifacts.contentVersion === request.expectedContentVersion, 'Bootstrap projection differs from the verified corpus');
          }
          if (generation.legacyAlias && !editorial) {
            saveOrMatch(join(dir, request.releaseName + '.legacy.json'), generation.legacyAlias.data);
          }
          saveOrMatch(paths.site, site);
          saveOrMatch(paths.sealed, release);
          return { publisherSha: release.approvedSha, hostingSha: candidate.approvedSha, release: release.plan.release,
            legacyDrift: firestore.legacyDrift, ...(generation.legacyAlias && { legacySha: generation.legacyAlias.sha }) };
        }
        requireCondition(candidate.approvedSha === request.hostingSha, 'Wrong approved complete site plan');
        if (phase === 'prepare') {
          if (lstatSync(paths.prepared, { throwIfNoEntry: false })) {
            const prepared = readPrivateJson(paths.prepared, 4096);
            await verifyPreparedLiveHosting(transport, candidate, prepared);
            return prepared;
          }
          // A version left by an interrupted upload was never activated, so the same approved bytes may be uploaded again.
          if (!lstatSync(paths.prepared + '.attempt', { throwIfNoEntry: false })) {
            writePrivate(paths.prepared + '.attempt', Buffer.from(request.hostingSha));
          }
          const prepared = await prepareLiveHosting(transport, candidate, request.hostingSha);
          saveOrMatch(paths.prepared, prepared);
          return prepared;
        }
        if (phase === 'status') return publisherStatus(store, release.approvedSha);
        const prepared = readPrivateJson(paths.prepared, 4096);
        const verifyHosting = (allowActivation) => activateLiveHosting(transport, candidate, prepared, request.activationApproval,
          request.activationSha, {
            observeOnly: !allowActivation,
            wasAttempted: (sha) => Boolean(lstatSync(join(dir, 'hosting-' + sha + '.attempt'), { throwIfNoEntry: false })),
            markAttempt: async (sha) => {
              try { writePrivate(join(dir, 'hosting-' + sha + '.attempt'), Buffer.from(sha)); }
              catch (error) { if (error.code === 'EEXIST') return false; throw error; }
              await persist();
              return true;
            },
          });
        const checkPreparedHosting = async () => {
          await verifyPreparedLiveHosting(transport, candidate, prepared);
          await transport.assertHead(candidate.plan.baseline);
        };
        const live = createLivePublication(db, store, release.plan, release.approvedSha,
          { implementation, checkPreparedHosting, verifyHosting,
            assertNotActivated: async () => requireCondition((await transport.observe()).head.versionId !== prepared.versionId,
              'The prepared Hosting version is already public', 'conflict') });
        if (phase === 'cancel') {
          return await live.cancel({ reserveApproval: request.reserveApproval, reserveSha: request.reserveSha,
            cancelApproval: request.cancelApproval, cancelSha: request.cancelSha });
        }
        if (phase === 'reserve') {
          await live.reserve(request.reserveApproval, request.reserveSha);
          return { status: 'reserved', publisherSha: release.approvedSha };
        }
        return await live.apply({ reserveApproval: request.reserveApproval, reserveSha: request.reserveSha,
          applyApproval: request.applyApproval, applySha: request.applySha, resume: phase === 'resume', persist });
      } finally {
        store.close();
      }
    });
  } finally {
    await db.terminate();
  }
}

main().then(result => console.log(canonical(result))).catch(error => {
  // Names and codes only: a message may quote content.
  const causes = new Map([
    ['Current Firestore projects differently from the published generation', 'projection-drift'],
    ['Hosting and Firestore published heads disagree', 'head-drift'],
    ['A document preimage changed', 'preimage-drift'],
    ['The catalog revision changed', 'catalog-revision'],
    ['The tag revision changed', 'tag-revision'],
    ['The changes differ from the confirmed ones', 'queue-digest'],
    ['A batch requires SAFE CONTENT PATCH', 'manifest-scope'],
    ['Local journal generation differs from the observed Firestore and Hosting baseline', 'journal-drift'],
  ]);
  if (causes.has(error.message)) error.stage = causes.get(error.message);
  console.error('detail ' + [error?.name, error?.code, error?.reason, error?.cause?.code, error?.stage && 'stage ' + error.stage, error?.at && 'at ' + error.at].filter(Boolean).join(' ') + ', last request: ' + lastRequest);
  console.error(error instanceof Error && typeof error.code === 'string' ? error.code : 'Live Publisher phase stopped');
  process.exitCode = 1;
});
