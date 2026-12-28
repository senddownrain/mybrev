import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { digest, requireCondition, sha256 } from './canonical.mjs';

const isSource = (file) => /\.(?:[cm]?js|json)$/u.test(file);
const lockPath = 'package-lock.json';

export function v1Implementation(root, { emulator = false, discovery = false } = {}) {
  const hashes = {};
  const nameOf = (file) => relative(root, file).split(sep).join('/');
  const record = (file) => {
    const bytes = readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
    hashes[nameOf(file)] = sha256(bytes);
    return bytes;
  };
  const directories = [
    'scripts/content/publisher', 'scripts/content/release-builder', 'scripts/content/lib', 'src/utils', 'src/constants',
    'shared/bible-plans',
  ];
  for (const dir of directories) {
    const path = join(root, dir);
    for (const file of readdirSync(path, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && isSource(file.name)) record(join(file.parentPath, file.name));
    }
  }
  for (const name of readdirSync(join(root, 'scripts/lib'))) {
    if (/^(access-sets-v2-.*|prayer-tags-plan|release-barrier)\.mjs$/u.test(name)) record(join(root, 'scripts/lib', name));
  }
  record(join(root, 'src/data/sourceBibliography.json'));
  record(join(root, 'scripts/content/publish-patch-manifest.mjs'));
  record(join(root, 'scripts/liturgy/lib/field-patch.mjs'));
  record(join(root, 'scripts/backup-recovery/hosting-retention.mjs'));
  const lock = JSON.parse(record(join(root, lockPath)));
  const installed = new Set();
  function recordPackage(name, from) {
    let path;
    for (let dir = from; !path; dir = dirname(dir)) {
      const candidate = join(dir, 'node_modules', name);
      if (existsSync(join(candidate, 'package.json'))) path = candidate;
      else requireCondition(dir !== root, 'An installed V1 renderer dependency is missing');
    }
    if (installed.has(path)) return;
    installed.add(path);
    const info = JSON.parse(record(join(path, 'package.json')));
    const pinned = lock.packages[nameOf(path)];
    requireCondition(info.name === name && pinned?.version === info.version, 'Installed V1 dependency differs from the lockfile');
    for (const file of readdirSync(path, { recursive: true, withFileTypes: true })) {
      if (file.isFile() && isSource(file.name) && !relative(path, file.parentPath).split(sep).includes('node_modules')) {
        record(join(file.parentPath, file.name));
      }
    }
    for (const dependency of Object.keys(pinned.dependencies ?? {})) recordPackage(dependency, path);
  }
  for (const name of ['parse5', 'markdown-it', 'turndown', 'moment']) recordPackage(name, root);
  if (discovery) recordPackage('google-auth-library', root);
  if (emulator) {
    const pinnedPath = 'node_modules/@google-cloud/firestore';
    const pkg = JSON.parse(record(join(root, pinnedPath, 'package.json')));
    requireCondition(pkg.version === lock.packages[pinnedPath]?.version, 'Firestore SDK differs from the lockfile');
    for (const file of ['index.js', 'transaction.js', 'document-reader.js', 'write-batch.js', 'serializer.js']) {
      record(join(root, pinnedPath, 'build/src', file));
    }
  }
  return digest({ node: process.version, hashes });
}
