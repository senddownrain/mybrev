#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { canonical, digest, isSha, parseCanonical, PublisherError, requireCondition } from './canonical.mjs';
import { v1Implementation } from './identity.mjs';
import { openLocalStore, readSnapshot, withLocalWriter, withLocalWriterAsync } from './local-store.mjs';
import { buildPlan, validateApproval } from './plan.mjs';
import { FIXTURE } from './profile.mjs';
import { buildRollback, publish, publisherStatus, verifyAgainstSnapshot } from './publisher.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const IMPLEMENTATION_FILES = [
  'canonical.mjs', 'fixture.mjs', 'plan.mjs', 'local-store.mjs', 'publisher.mjs', 'cli.mjs', 'profile.mjs',
  '../../liturgy/lib/field-patch.mjs',
];
const COMMANDS = {
  plan: ['state', 'task', 'plan'],
  apply: ['state', 'plan', 'approved-sha', 'apply'],
  status: ['state', 'approved-sha'],
  resume: ['state', 'plan', 'approved-sha', 'apply'],
  'rollback-plan': ['state', 'receipt-sha', 'plan'],
  retention: ['state'],
};

function implementationIdentity() {
  return digest(IMPLEMENTATION_FILES.map((name) => [name,
    readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')]));
}

function options(args) {
  const [command, ...argv] = args;
  requireCondition(Object.hasOwn(COMMANDS, command), 'Expected plan, apply, status, resume, rollback-plan or retention');
  const definitions = Object.fromEntries([...COMMANDS[command], 'profile', 'project', ...(command === 'retention' ? ['pins'] : [])].map((name) =>
    [name, { type: name === 'apply' ? 'boolean' : 'string', multiple: true }]));
  const { values } = parseArgs({ args: argv, options: definitions });
  requireCondition(COMMANDS[command].every((name) => values[name]?.length === 1), 'Missing or repeated CLI option');
  const input = Object.fromEntries(Object.entries(values).map(([name, [value]]) => [name, value]));
  requireCondition(!values.profile || values.profile.length === 1, 'Repeated profile option');
  requireCondition(!values.project || values.project.length === 1, 'Repeated project option');
  requireCondition(!values.pins || (values.pins.length === 1 && /^(?:[1-9]\d?)(?:,[1-9]\d?){0,31}$/u.test(input.pins)),
    'Invalid retention pins');
  for (const field of ['task', 'plan']) {
    const name = input[field];
    requireCondition(name === undefined || (/^[a-z][a-z0-9-]{0,40}$/u.test(name)
      && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])$/u.test(name)), 'Invalid fixture file name');
  }
  for (const field of ['approved-sha', 'receipt-sha']) {
    requireCondition(input[field] === undefined || isSha(input[field]), 'A separate SHA-256 argument is required');
  }
  return { command, input };
}

function safeStat(path, type) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return null;
  requireCondition(type === 'dir' ? stat.isDirectory() : stat.isFile() && stat.nlink === 1,
    'Fixture files and directories must be local and cannot be links');
  return stat;
}

function fixturePaths(profile, stateId, create = false) {
  const segments = ['outputs', 'content-publisher', ...(profile === FIXTURE ? [] : [profile.name]), stateId];
  let directory = ROOT;
  for (const segment of segments) {
    directory = join(directory, segment);
    if (!safeStat(directory, 'dir')) {
      if (!create) break;
      try {
        mkdirSync(directory, { mode: 0o700 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
      }
      safeStat(directory, 'dir');
    }
  }
  const stateDir = join(ROOT, ...segments);
  const db = join(stateDir, 'state.sqlite');
  const lock = join(stateDir, 'writer.sqlite');
  for (const path of [db, lock]) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) safeStat(path + suffix, 'file');
  }
  return { stateDir, db, lock, openable: Boolean(safeStat(db, 'file')?.size) };
}

function readInput(path, profile) {
  const stat = safeStat(path, 'file');
  requireCondition(stat && stat.size <= profile.limits.planBytes, 'Missing fixture JSON or input byte budget exceeded');
  return parseCanonical(readFileSync(path));
}

function loadTask(stateDir, name, profile) {
  const custom = join(stateDir, name + '.task.json');
  const file = safeStat(custom, 'file') ? custom : fileURLToPath(new URL('fixtures/' + name + '.json', import.meta.url));
  return readInput(file, profile);
}

function withStore(db, stateId, profile, create, run) {
  const store = openLocalStore(db, stateId, { create, profile });
  try {
    return run(store);
  } finally {
    store.close();
  }
}

function savePlan(profile, stateId, name, { plan, approvedSha, noChange }) {
  if (noChange) return { phase: 'no-change' };
  const { stateDir } = fixturePaths(profile, stateId, true);
  const filename = join(stateDir, name + '.plan.json');
  const bytes = canonical(plan);
  if (safeStat(filename, 'file')) {
    requireCondition(canonical(readInput(filename, profile)) === bytes, 'Plan name is already in use for different bytes');
  } else {
    writeFileSync(filename, bytes, { flag: 'wx', mode: 0o600 });
  }
  return { plan: filename, planSha256: approvedSha, budget: plan.budget, ...(plan.diff && { diff: plan.diff }) };
}

async function run(args) {
  const { command, input } = options(args);
  const stateId = input.state;
  const approvedSha = input['approved-sha'];
  const name = input.profile ?? FIXTURE.name;
  if (name === 'v1-isolated-firestore-emulator') return runEmulator(command, input);
  requireCondition(command !== 'retention', 'Retention requires the isolated Emulator profile');
  requireCondition(input.project === undefined, 'Local SQLite profiles do not accept project IDs');
  requireCondition([FIXTURE.name, 'v1-local-synthetic'].includes(name), 'Unknown local publisher profile');
  const profile = name === FIXTURE.name ? FIXTURE : (await import('./v1-profile.mjs')).V1;
  requireCondition(profile.isStateId(stateId), 'State identifier does not match the selected profile');
  const files = fixturePaths(profile, stateId);
  if (command === 'status') {
    return files.openable ? withStore(files.db, stateId, profile, false, (store) =>
      publisherStatus(store, approvedSha)) : { phase: 'planned' };
  }
  const implementation = profile === FIXTURE ? implementationIdentity() : v1Implementation(ROOT);
  if (command === 'plan') {
    const snapshot = files.openable ? withStore(files.db, stateId, profile, false, (store) =>
      store.read((tx) => readSnapshot(tx, stateId, profile))) : profile.bootstrap(stateId);
    return savePlan(profile, stateId, input.plan,
      buildPlan(snapshot, loadTask(files.stateDir, input.task, profile), implementation, undefined, null, profile));
  }
  if (command === 'rollback-plan') {
    requireCondition(files.openable, 'No local fixture receipt exists');
    return savePlan(profile, stateId, input.plan, withStore(files.db, stateId, profile, false, (store) =>
      buildRollback(store, input['receipt-sha'], implementation)));
  }

  const plan = readInput(join(files.stateDir, input.plan + '.plan.json'), profile);
  validateApproval(plan, approvedSha, stateId, implementation, profile);
  const resume = command === 'resume';
  if (!files.openable) {
    requireCondition(!resume, 'No local fixture journal exists');
    verifyAgainstSnapshot(profile.bootstrap(stateId), plan, approvedSha, implementation, undefined, undefined, null, profile);
  }
  return withLocalWriter(files.lock, () => {
    const current = fixturePaths(profile, stateId);
    requireCondition(current.openable || !resume, 'No local fixture journal exists');
    return withStore(files.db, stateId, profile, true, (store) =>
      publish(store, plan, approvedSha, { apply: input.apply, resume, implementation }));
  });
}

async function runEmulator(command, input) {
  const { emulatorProfile, readEmulatorFixture } = await import('./emulator-profile.mjs');
  const { openPublisherEmulator } = await import('./emulator-snapshot.mjs');
  const { applyEmulatorRelease, planEmulatorRelease } = await import('./emulator-publication.mjs');
  const fixture = readEmulatorFixture(readFileSync(join(ROOT, 'outputs', 'c12b', 'source-synthetic-input-1.json')));
  const profile = emulatorProfile(fixture);
  const stateId = input.state;
  requireCondition(profile.isStateId(stateId), 'An emu-* state identifier is required');
  const files = fixturePaths(profile, stateId);
  const sha = input['approved-sha'];
  if (command === 'status') {
    return files.openable ? withStore(files.db, stateId, profile, false, (store) =>
      publisherStatus(store, sha)) : { phase: 'planned' };
  }
  if (command === 'retention') {
    requireCondition(files.openable, 'No isolated release archive exists');
    const { inspectEmulatorRetention } = await import('./emulator-retention.mjs');
    const store = openLocalStore(files.db, stateId, { profile });
    try {
      return await inspectEmulatorRetention(store, join(ROOT, 'outputs', 'c12b', 'hosting-retention.mjs'),
        { pins: input.pins?.split(',').map(Number) ?? [] });
    } finally {
      store.close();
    }
  }
  const implementation = v1Implementation(ROOT, { emulator: true });
  const db = openPublisherEmulator(input.project);
  try {
    if (command === 'plan' || command === 'rollback-plan') {
      requireCondition(command !== 'rollback-plan' || files.openable, 'No isolated release receipt exists');
      const store = openLocalStore(files.openable ? files.db : ':memory:', stateId, { profile, create: !files.openable });
      try {
        const request = command === 'plan' ? { task: loadTask(files.stateDir, input.task, profile) }
          : { receiptSha: input['receipt-sha'] };
        return savePlan(profile, stateId, input.plan, await planEmulatorRelease(db, store, fixture, implementation, request));
      } finally {
        store.close();
      }
    }
    const plan = readInput(join(files.stateDir, input.plan + '.plan.json'), profile);
    validateApproval(plan, sha, stateId, implementation, profile);
    const resume = command === 'resume';
    return await withLocalWriterAsync(files.lock, async () => {
      const current = fixturePaths(profile, stateId);
      requireCondition(current.openable || !resume, 'No isolated release journal exists');
      const store = openLocalStore(files.db, stateId, { create: true, profile });
      try {
        return await applyEmulatorRelease(db, store, fixture, plan, sha, { implementation, apply: input.apply, resume });
      } finally {
        store.close();
      }
    });
  } finally {
    await db.terminate();
  }
}

try {
  console.log(JSON.stringify(await run(process.argv.slice(2)), null, 2));
} catch (error) {
  // Avoid printing task bytes, filesystem exceptions or SQLite payloads.
  const diagnostic = error instanceof PublisherError ? error
    : new PublisherError('local-error', 'Invalid CLI arguments or local fixture I/O failure');
  console.error(JSON.stringify({ error: diagnostic.code, message: diagnostic.message }));
  process.exitCode = 1;
}
