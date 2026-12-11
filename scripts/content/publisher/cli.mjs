#!/usr/bin/env node
import { lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { canonical, digest, isSha, parseCanonical, PublisherError, requireCondition } from './canonical.mjs';
import { fixtureSnapshot } from './fixture.mjs';
import { openLocalStore, readSnapshot, withLocalWriter } from './local-store.mjs';
import { buildPlan, fixtureId, LIMITS, validateApproval } from './plan.mjs';
import { buildRollback, publish, publisherStatus, verifyAgainstSnapshot } from './publisher.mjs';

const ROOT = fileURLToPath(new URL('../../../', import.meta.url));
const IMPLEMENTATION_FILES = [
  'canonical.mjs', 'fixture.mjs', 'plan.mjs', 'local-store.mjs', 'publisher.mjs', 'cli.mjs',
  '../../liturgy/lib/field-patch.mjs',
];
const COMMANDS = {
  plan: ['state', 'task', 'plan'],
  apply: ['state', 'plan', 'approved-sha', 'apply'],
  status: ['state', 'approved-sha'],
  resume: ['state', 'plan', 'approved-sha', 'apply'],
  'rollback-plan': ['state', 'receipt-sha', 'plan'],
};

function implementationIdentity() {
  return digest(IMPLEMENTATION_FILES.map((name) => [name,
    readFileSync(new URL(name, import.meta.url), 'utf8').replaceAll('\r\n', '\n')]));
}

function options(args) {
  const [command, ...argv] = args;
  requireCondition(Object.hasOwn(COMMANDS, command), 'Expected plan, apply, status, resume or rollback-plan');
  const definitions = Object.fromEntries(COMMANDS[command].map((name) =>
    [name, { type: name === 'apply' ? 'boolean' : 'string', multiple: true }]));
  const { values } = parseArgs({ args: argv, options: definitions });
  requireCondition(COMMANDS[command].every((name) => values[name]?.length === 1), 'Missing or repeated CLI option');
  const input = Object.fromEntries(Object.entries(values).map(([name, [value]]) => [name, value]));
  requireCondition(fixtureId(input.state), 'State must be a fixture-* identifier');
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

function fixturePaths(stateId, create = false) {
  let directory = ROOT;
  for (const segment of ['outputs', 'content-publisher', stateId]) {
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
  const stateDir = join(ROOT, 'outputs', 'content-publisher', stateId);
  const db = join(stateDir, 'state.sqlite');
  const lock = join(stateDir, 'writer.sqlite');
  for (const path of [db, lock]) {
    for (const suffix of ['', '-journal', '-wal', '-shm']) safeStat(path + suffix, 'file');
  }
  return { stateDir, db, lock, openable: Boolean(safeStat(db, 'file')?.size) };
}

function readInput(path) {
  const stat = safeStat(path, 'file');
  requireCondition(stat && stat.size <= LIMITS.planBytes, 'Missing fixture JSON or input byte budget exceeded');
  return parseCanonical(readFileSync(path));
}

function loadTask(stateDir, name) {
  const custom = join(stateDir, name + '.task.json');
  return readInput(safeStat(custom, 'file') ? custom : fileURLToPath(new URL('fixtures/' + name + '.json', import.meta.url)));
}

function withStore(db, stateId, create, run) {
  const store = openLocalStore(db, stateId, { create });
  try {
    return run(store);
  } finally {
    store.close();
  }
}

function savePlan(stateId, name, { plan, approvedSha }) {
  const { stateDir } = fixturePaths(stateId, true);
  const filename = join(stateDir, name + '.plan.json');
  const bytes = canonical(plan);
  if (safeStat(filename, 'file')) {
    requireCondition(canonical(readInput(filename)) === bytes, 'Plan name is already in use for different bytes');
  } else {
    writeFileSync(filename, bytes, { flag: 'wx', mode: 0o600 });
  }
  return { plan: filename, planSha256: approvedSha, budget: plan.budget };
}

function run(args) {
  const { command, input } = options(args);
  const stateId = input.state;
  const approvedSha = input['approved-sha'];
  const files = fixturePaths(stateId);
  const implementation = implementationIdentity();
  if (command === 'plan') {
    const snapshot = files.openable ? withStore(files.db, stateId, false, (store) =>
      store.read((tx) => readSnapshot(tx, stateId))) : fixtureSnapshot(stateId);
    return savePlan(stateId, input.plan, buildPlan(snapshot, loadTask(files.stateDir, input.task), implementation));
  }
  if (command === 'status') {
    return files.openable ? withStore(files.db, stateId, false, (store) =>
      publisherStatus(store, approvedSha)) : { phase: 'planned' };
  }
  if (command === 'rollback-plan') {
    requireCondition(files.openable, 'No local fixture receipt exists');
    return savePlan(stateId, input.plan, withStore(files.db, stateId, false, (store) =>
      buildRollback(store, input['receipt-sha'], implementation)));
  }

  const plan = readInput(join(files.stateDir, input.plan + '.plan.json'));
  validateApproval(plan, approvedSha, stateId, implementation);
  const resume = command === 'resume';
  if (!files.openable) {
    requireCondition(!resume, 'No local fixture journal exists');
    verifyAgainstSnapshot(fixtureSnapshot(stateId), plan, approvedSha, implementation);
  }
  return withLocalWriter(files.lock, () => {
    const current = fixturePaths(stateId);
    requireCondition(current.openable || !resume, 'No local fixture journal exists');
    return withStore(files.db, stateId, true, (store) =>
      publish(store, plan, approvedSha, { apply: input.apply, resume, implementation }));
  });
}

try {
  console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
} catch (error) {
  // Avoid printing task bytes, filesystem exceptions or SQLite payloads.
  const diagnostic = error instanceof PublisherError ? error
    : new PublisherError('local-error', 'Invalid CLI arguments or local fixture I/O failure');
  console.error(JSON.stringify({ error: diagnostic.code, message: diagnostic.message }));
  process.exitCode = 1;
}
