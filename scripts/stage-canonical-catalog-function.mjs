import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [mode] = process.argv.slice(2);
const directWriter = mode === '--direct-writer';
const dev = mode === '--dev';
const args = process.argv.slice(directWriter || dev ? 3 : 2);
if (args.length && (args.length !== 2 || args[0] !== '--out' || !args[1])) {
  throw new Error('Usage: node scripts/stage-canonical-catalog-function.mjs [--dev | --direct-writer] [--out <directory>]');
}
// Two products with separate outputs: the deployable canonicalCatalog source and
// the emulator-only C2.3 candidate. Neither may be staged over the other.
const deployable = resolve(root, 'reports/access-sets-v2-s4/callable-source');
const candidate = resolve(root, 'reports/direct-writer/callable-source');
const development = resolve(root, 'outputs/dev-catalog');
const target = dev ? development : directWriter ? candidate : deployable;
const output = args.length ? resolve(args[1]) : target;
const inside = (parent, child) => { const path = relative(parent, child); return path === '' || (path !== '..' && !path.startsWith('..' + sep)); };
if ([deployable, candidate, development].some(dir => dir !== target && (inside(dir, output) || inside(output, dir)))) {
  throw new Error('The production, DEV and emulator packages need separate output directories');
}
const entrypoint = dev ? 'functions-catalog/dev-index.mjs'
  : directWriter ? 'functions-catalog/direct-index.mjs' : 'functions-catalog/index.mjs';
const inputs = [
  entrypoint,
  'functions-catalog/authorization.mjs',
  'functions-catalog/bind.mjs',
  'scripts/lib/access-sets-v2-writer.mjs',
  'scripts/lib/release-barrier.mjs',
  'scripts/lib/access-sets-v2-draft-publication.mjs',
  'scripts/lib/access-sets-v2-storage-plan.mjs',
  'scripts/lib/prayer-tags-plan.mjs',
  'src/utils/prayerTags.mjs',
  'scripts/lib/access-sets-v2-content-values.mjs',
  'src/utils/accessSetsV2Code.mjs',
  'src/utils/accessSetsV2Paths.mjs',
  'src/utils/accessSetsV2Policy.mjs',
  'src/utils/prayerCategoryComment.mjs',
  'src/utils/adminAccess.js',
  'src/constants/admin.js',
  'src/constants/days.js',
  'src/utils/contentPolicy/documents.mjs',
  'src/utils/contentPolicy/node.mjs',
  'src/utils/contentPolicy/rules.mjs',
  'src/utils/ordo/fieldRules.js',
  'src/utils/prayerMarkdown.js',
  'src/utils/prayerLegacyFormatting.js',
  'src/utils/prayerCategoryMembership.mjs',
  'src/utils/prayerDraftModel.mjs',
  'src/utils/prayerSource.mjs',
  'src/data/sourceBibliography.json',
  'src/utils/prayerStoragePlan.mjs',
  'src/utils/priestCode.mjs',
  'src/utils/priestPolicy.mjs',
];
if (directWriter) inputs.push(
  'functions-catalog/novena-draft.mjs',
  'functions-catalog/novena-publication.mjs',
  'functions-catalog/office-batch-save.mjs',
  'functions-catalog/office-text-patch.mjs',
  'functions-catalog/parsed-reading-save.mjs',
  'functions-catalog/reading-set-text-patch.mjs',
  'functions-catalog/reading-sets-save.mjs',
  'functions-catalog/year-override-write.mjs',
  'src/constants/officeFields.js',
  'src/constants/liturgicalEditor.js',
  'src/utils/liturgicalEditorSources.js',
  'src/utils/publicPrayerCatalog.mjs',
  'src/utils/massReadingSets.js',
  'src/utils/massReadingSetsEditor.js',
  'src/utils/parsedReadingEditor.js',
  'src/utils/parsedReadingsIdentity.js',
  'src/utils/fixedFeasts.js',
  'src/constants/liturgical.js',
  'src/utils/readingTextNormalization.js',
  'src/utils/novena/core.mjs',
  'src/utils/novena/document.mjs',
  'src/utils/novena/drafts.mjs',
  'src/utils/novena/scheduleFields.mjs',
  'src/utils/novena/schedules.mjs',
  // Year overrides reuse the editor's pure builder; its Ordo imports reach the calendar definitions.
  'src/utils/ordo/yearOverrideDocument.mjs',
  'src/utils/ordo/yearOverrides.js',
  'src/utils/ordo/layers.js',
  'src/utils/ordo/definitions.js',
  'src/data/ordo/calendar-definitions.json',
);
if (dev) inputs.push(
  'functions-catalog/access-codes.mjs',
  'functions-catalog/exclusive-access.mjs',
  'functions-catalog/editorial-content.mjs',
  'scripts/content/publisher/canonical.mjs',
  'scripts/lib/editorial-seal.mjs',
  'src/utils/editorial/changes.mjs',
  'src/utils/biblePlans/changes.mjs',
  'shared/bible-plans/profile.mjs',
  'src/utils/contentRelease/jcs.mjs',
  'src/utils/contentRelease/format.mjs',
);
// The Functions Emulator creates .env.local for parameter defaults. Both
// packaging configurations exclude it from the deploy source.
const allowed = new Set([...inputs, 'package.json', 'package-lock.json', '.gcloudignore', '.env.local']);
await mkdir(output, { recursive: true });
async function checkStaged(directory, prefix = '') {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (!prefix && entry.name === 'node_modules' && entry.isDirectory()) continue;
    const name = prefix + entry.name;
    if (entry.isDirectory() && inputs.some((input) => input.startsWith(name + '/'))) {
      await checkStaged(resolve(directory, entry.name), name + '/');
    } else if (!entry.isFile() || !allowed.has(name)) {
      throw new Error(`Unexpected file in staged Function source: ${name}`);
    }
  }
}
await checkStaged(output);
for (const input of inputs) {
  const target = resolve(output, input);
  await mkdir(dirname(target), { recursive: true });
  await copyFile(resolve(root, input), target);
}
for (const name of ['package.json', 'package-lock.json']) {
  await copyFile(resolve(root, 'functions-catalog', name), resolve(output, name));
}
if (directWriter || dev) {
  const packagePath = resolve(output, 'package.json');
  const metadata = JSON.parse(await readFile(packagePath, 'utf8'));
  if (directWriter) metadata.name += '-emulator-candidate';
  metadata.main = entrypoint;
  await writeFile(packagePath, JSON.stringify(metadata, null, 2) + '\n');
}
await writeFile(resolve(output, '.gcloudignore'), ['.gcloudignore', 'node_modules', '.env.local', 'firebase-debug*', ''].join('\n'));
console.log(directWriter ? 'Staged the emulator-only direct writer candidate at' : 'Staged one catalog Function at', output);
