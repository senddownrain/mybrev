#!/usr/bin/env node
import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleAuth } from 'google-auth-library';
import { canonical, digest, isSha, parseCanonical, requireCondition, same } from './canonical.mjs';
import { checkPrivateDirectory, writePrivate, writePrivateJson } from './corpus-private.mjs';
import {
  authorizeFirestore, createLivePublication, hostingCdn, liveProfile, LIVE_LIMITS, planLiveRelease,
  publisherFirestore, readLiveSource, rebuildLiveRelease,
} from './firestore-live.mjs';
import { activateLiveHosting, createHostingTransport, planLiveHosting, prepareLiveHosting, verifyPreparedLiveHosting } from './hosting-live.mjs';
import { hostingDescriptors } from './hosting-version.mjs';
import { v1Implementation } from './identity.mjs';
import { openLocalStore, withLocalWriterAsync } from './local-store.mjs';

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

async function main() {
  const [phase, directory, requestName, requestSha, ...extra] = process.argv.slice(2);
  requireCondition(['plan', 'prepare', 'reserve', 'apply', 'resume'].includes(phase) && extra.length === 0
    && namePattern.test(requestName ?? '') && isSha(requestSha), 'Expected a live phase, private directory, request name and exact request SHA');
  const dir = checkPrivateDirectory(directory);
  const request = readPrivateJson(join(dir, requestName + '.request.json'), 4 * 1024 ** 2);
  requireCondition(digest(request) === requestSha && request.phase === phase && namePattern.test(request.stateId)
    && namePattern.test(request.releaseName), 'Wrong private request, phase or state');
  const paths = Object.fromEntries(['site', 'sealed', 'prepared'].map(name =>
    [name, join(dir, request.releaseName + '.' + name + '.json')]));
  const implementation = v1Implementation(root, { emulator: true, discovery: true });
  const { target, principal, hosting } = request;
  requireCondition(hosting?.target?.siteId === target?.projectId, 'The Firestore and Hosting sites must match the reviewed project');
  const authority = { phase: 'plan', target, principal, implementation,
    planSha: digest({ target, principal, hosting, stateId: request.stateId, task: request.task ?? null,
      previousSha: request.previousSha ?? null, fields: request.fields ?? [], expectedContentVersion: request.expectedContentVersion ?? null }) };
  if (phase === 'plan') authorizeFirestore(request.readApproval, request.readSha, authority);
  const credentialPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  requireCondition(typeof credentialPath === 'string', 'Explicit reviewed credentials are required');
  const credential = JSON.parse(readFileSync(credentialPath, 'utf8'));
  const db = publisherFirestore({ target, principal, credential });
  const auth = await new GoogleAuth({ credentials: credential, scopes: ['https://www.googleapis.com/auth/firebase.hosting'] }).getClient();
  const transport = createHostingTransport({ target: hosting.target, bearer: async () => (await auth.getAccessToken()).token });
  try {
    return await withLocalWriterAsync(statePath(dir, request.stateId + '.lock.sqlite'), async () => {
      let site;
      let sealed;
      let firestore;
      if (phase === 'plan') {
        const observed = await transport.observe();
        requireCondition(same(observed.head, hosting.baseline), 'Observed Hosting baseline differs from read approval');
        const files = await transport.readTree(observed);
        firestore = await readLiveSource(db);
        site = { observed, files: Object.fromEntries(Object.entries(files).map(([path, bytes]) => [path, bytes.toString('base64')])) };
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
      const fields = sealed ? sealed.plan.operations.map(({ path, fieldMask }) => ({ path, field: fieldMask[0] }))
        : request.task?.edits ?? request.fields ?? [];
      const profile = liveProfile(firestore, cdn, fields, baseline);
      const store = openLocalStore(statePath(dir, request.stateId + '.sqlite'), request.stateId, { create: true, profile });
      try {
        const build = sealed
          ? rebuildLiveRelease(store, sealed.plan, sealed.approvedSha, implementation)
          : planLiveRelease(store, request.task, implementation, request.previousSha);
        if (build.noChange) return { phase: 'no-change' };
        const release = sealed ?? { plan: build.plan, approvedSha: build.approvedSha };
        const generation = sealed ? build : build.candidate;
        const candidate = planLiveHosting({ observed: site.observed, baselineFiles, candidateFiles: asBuffers(generation.cdn.files),
          mode: release.plan.release.parent ? 'content' : 'bootstrap', publisherPlan: release.plan, publisherSha: release.approvedSha });
        if (phase === 'plan') {
          if (release.plan.release.parent === null) {
            requireCondition(isSha(request.expectedContentVersion)
              && release.plan.artifacts.contentVersion === request.expectedContentVersion, 'Bootstrap projection differs from the verified corpus');
          }
          saveOrMatch(paths.site, site);
          saveOrMatch(paths.sealed, release);
          return { publisherSha: release.approvedSha, hostingSha: candidate.approvedSha, release: release.plan.release,
            legacyDrift: firestore.legacyDrift };
        }
        requireCondition(candidate.approvedSha === request.hostingSha, 'Wrong approved complete site plan');
        if (phase === 'prepare') {
          if (lstatSync(paths.prepared, { throwIfNoEntry: false })) {
            const prepared = readPrivateJson(paths.prepared, 4096);
            await verifyPreparedLiveHosting(transport, candidate, prepared);
            return prepared;
          }
          writePrivate(paths.prepared + '.attempt', Buffer.from(request.hostingSha));
          const prepared = await prepareLiveHosting(transport, candidate, request.hostingSha);
          saveOrMatch(paths.prepared, prepared);
          return prepared;
        }
        const prepared = readPrivateJson(paths.prepared, 4096);
        const verifyHosting = (allowActivation) => activateLiveHosting(transport, candidate, prepared, request.activationApproval,
          request.activationSha, {
            observeOnly: !allowActivation,
            markAttempt: (sha) => {
              try { writePrivate(join(dir, 'hosting-' + sha + '.attempt'), Buffer.from(sha)); return true; }
              catch (error) { if (error.code === 'EEXIST') return false; throw error; }
            },
          });
        const checkPreparedHosting = async () => {
          await verifyPreparedLiveHosting(transport, candidate, prepared);
          await transport.assertHead(candidate.plan.baseline);
        };
        const live = createLivePublication(db, store, release.plan, release.approvedSha,
          { implementation, checkPreparedHosting, verifyHosting });
        if (phase === 'reserve') {
          await live.reserve(request.reserveApproval, request.reserveSha);
          return { status: 'reserved', publisherSha: release.approvedSha };
        }
        return await live.apply({ reserveApproval: request.reserveApproval, reserveSha: request.reserveSha,
          applyApproval: request.applyApproval, applySha: request.applySha, resume: phase === 'resume' });
      } finally {
        store.close();
      }
    });
  } finally {
    await db.terminate();
  }
}

main().then(result => console.log(canonical(result))).catch(error => {
  console.error(error instanceof Error && typeof error.code === 'string' ? error.code : 'Live Publisher phase stopped');
  process.exitCode = 1;
});
