import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createReleaseBuilder } from './builder.mjs';
import { loadDependencies } from './dependencies.mjs';
import { fixtureInput } from './fixture.mjs';
import { requireValid } from './format.mjs';
import { fixtureStore } from './local.mjs';
import { compareReleases, parentOf, rollbackCandidate } from './verify.mjs';

const output = fileURLToPath(new URL('../../../outputs/content-release/fixtures/', import.meta.url));
const usage = 'Usage: node scripts/content/release-builder/cli.mjs <build A|B 1|2 | verify A|B 1|2|3 | delta A|B FROM TO | rollback A|B | demo A|B>';

async function main([command, partitionProfile, first, second, ...extra]) {
  const args = { build: 1, verify: 1, delta: 2, rollback: 0, demo: 0 };
  requireValid(Object.hasOwn(args, command) && ['A', 'B'].includes(partitionProfile) && !extra.length
    && [first, second].filter((arg) => arg !== undefined).length === args[command]
    && [first, second].filter(Boolean).every((arg) => /^[123]$/u.test(arg)), usage);
  const dependencies = { ...await loadDependencies(), partitionProfile };
  const builder = createReleaseBuilder(dependencies);
  const store = fixtureStore(path.join(output, partitionProfile), dependencies);

  const from = (seq, parent, restores) => fixtureInput(seq, parent ? parentOf(parent) : null, restores);
  const verifyInitial = () => store.verify(1, builder.buildArtifacts(from(1)), null);
  const verifyUpdated = (initial) => store.verify(2, builder.buildArtifacts(from(2, initial)), parentOf(initial));
  const restore = (initial, updated) => rollbackCandidate({
    builder, historical: initial, head: updated, input: from(3, updated, 1),
  });
  const verify = async (seq) => {
    const initial = await verifyInitial();
    if (seq === 1) return initial;
    const updated = await verifyUpdated(initial);
    return seq === 2 ? updated : store.verify(3, restore(initial, updated), parentOf(updated));
  };
  const summary = (verified) => ({
    releaseSeq: verified.pointer.releaseSeq, manifest: verified.pointer.manifest, contentVersion: verified.manifest.contentVersion,
    objects: verified.objects.size, restoresReleaseSeq: verified.manifest.restoresReleaseSeq,
  });
  let result;
  if (command === 'verify') result = summary(await verify(Number(first)));
  if (command === 'delta') result = compareReleases(await verify(Number(first)), await verify(Number(second)));
  if (command === 'build') {
    requireValid(first === '1' || first === '2', usage);
    const input = first === '1' ? from(1) : from(2, await verifyInitial());
    result = summary(await store.stage(builder.buildArtifacts(input)));
  }
  if (command === 'rollback' || command === 'demo') {
    const initial = command === 'demo' ? await store.stage(builder.buildArtifacts(from(1))) : await verifyInitial();
    const updated = command === 'demo' ? await store.stage(builder.buildArtifacts(from(2, initial))) : await verifyUpdated(initial);
    const historicalCache = new Map([...initial.objects, ...updated.objects]);
    const restored = await store.stage(restore(initial, updated));
    result = {
      releases: [initial, updated, restored].map(summary), update: compareReleases(initial, updated),
      rollback: compareReleases(updated, restored, historicalCache),
    };
  }
  console.log(JSON.stringify({ scope: 'LOCAL ONLY', partitionProfile, ...result }, null, 2));
}

main(process.argv.slice(2)).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
