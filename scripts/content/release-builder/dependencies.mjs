import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const repo = fileURLToPath(new URL('../../../', import.meta.url));
export function dependencyRoot() {
  const fallback = existsSync(path.join(repo, 'scripts/content/publisher/canonical.mjs'))
    ? repo : 'outputs/content-release/dependencies';
  return path.resolve(repo, process.env.C3_DEPENDENCY_ROOT ?? fallback);
}

export async function loadDependencies(root = dependencyRoot()) {
  try {
    const [canonicalApi, policy] = await Promise.all([
      import(pathToFileURL(path.join(root, 'scripts/content/publisher/canonical.mjs')).href),
      import(pathToFileURL(path.join(root, 'src/utils/contentPolicy/node.mjs')).href),
    ]);
    return { canonicalApi, policy };
  } catch (cause) {
    throw new Error('Required C1/C2 dependencies are unavailable. See docs/content-release-builder/HANDOFF.md', { cause });
  }
}
