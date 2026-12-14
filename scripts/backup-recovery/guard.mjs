// B6 backup/recovery drill — isolation guard.
//
// Every drill entry point calls assertIsolatedTarget() before it builds a URL.
// The drill only ever talks to a local Firestore Emulator, only to Firebase
// "demo-*" projects (which the Emulator Suite never connects to production),
// and never restores on top of its own source or a non-empty database.

export const LIVE_PROJECT_IDS = Object.freeze(['ibreviaryby']);
const LOCAL_HOSTS = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const PROJECT_ID_RE = /^demo-[a-z0-9-]{1,40}$/;
const DATABASE_ID_RE = /^(\(default\)|[a-z][a-z0-9-]{2,62})$/;

export class GuardError extends Error {
  constructor(message) {
    super(`G5 guard refused: ${message}`);
    this.name = 'GuardError';
  }
}

export function parseEmulatorHost(value) {
  if (!value || typeof value !== 'string') throw new GuardError('FIRESTORE_EMULATOR_HOST is not set; live Firestore is never a drill target');
  const match = /^(\[[^\]]+\]|[^:]+):(\d{2,5})$/.exec(value.trim());
  if (!match) throw new GuardError(`FIRESTORE_EMULATOR_HOST must be host:port, got ${JSON.stringify(value)}`);
  const [, host, port] = match;
  if (!LOCAL_HOSTS.has(host)) throw new GuardError(`emulator host ${host} is not loopback`);
  return { host, port: Number(port) };
}

export function assertDatabaseRef(ref, label) {
  if (!ref || typeof ref !== 'object') throw new GuardError(`${label} database reference is missing`);
  const { projectId, databaseId = '(default)' } = ref;
  if (typeof projectId !== 'string') throw new GuardError(`${label} projectId is missing`);
  const lowered = projectId.toLowerCase();
  if (LIVE_PROJECT_IDS.some((id) => lowered === id || lowered.includes(id))) {
    throw new GuardError(`${label} projectId ${projectId} names the live project`);
  }
  if (!PROJECT_ID_RE.test(projectId)) throw new GuardError(`${label} projectId ${projectId} is not a demo-* emulator project`);
  if (!DATABASE_ID_RE.test(databaseId)) throw new GuardError(`${label} databaseId ${databaseId} is invalid`);
  return { projectId, databaseId };
}

export function sameDatabase(a, b) {
  return a.projectId === b.projectId && (a.databaseId || '(default)') === (b.databaseId || '(default)');
}

/**
 * @param {{ env?: NodeJS.ProcessEnv, source?: {projectId:string,databaseId?:string}, target?: {projectId:string,databaseId?:string} }} options
 */
export function assertIsolatedTarget({ env = process.env, source, target } = {}) {
  const emulator = parseEmulatorHost(env.FIRESTORE_EMULATOR_HOST);
  if (env.GOOGLE_APPLICATION_CREDENTIALS) {
    throw new GuardError('GOOGLE_APPLICATION_CREDENTIALS is set; the drill must run without any cloud credential');
  }
  if (env.GCLOUD_PROJECT && LIVE_PROJECT_IDS.includes(env.GCLOUD_PROJECT)) {
    throw new GuardError('GCLOUD_PROJECT points at the live project');
  }
  const checked = {};
  if (source) checked.source = assertDatabaseRef(source, 'source');
  if (target) checked.target = assertDatabaseRef(target, 'target');
  if (checked.source && checked.target && sameDatabase(checked.source, checked.target)) {
    throw new GuardError('restore target equals the source database; restores only go to a new isolated database');
  }
  return { emulator, ...checked };
}

export function emulatorDocumentsBase(emulator, ref) {
  const host = emulator.host.includes(':') && !emulator.host.startsWith('[') ? `[${emulator.host}]` : emulator.host;
  const { projectId, databaseId } = assertDatabaseRef(ref, 'url');
  return `http://${host}:${emulator.port}/v1/projects/${projectId}/databases/${encodeURIComponent(databaseId)}/documents`;
}
