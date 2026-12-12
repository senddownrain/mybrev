import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

/**
 * One-time migrations kept for their dry run and as a record. Their old apply has
 * neither the release barrier nor the content policy, so it is refused for every
 * target before credentials are read. There is no override flag: a new need gets a
 * reviewed plan through trusted-admin-write.mjs.
 */
export function refuseClosedApply(moduleUrl, argv = process.argv) {
  if (!argv[1] || realpathSync(argv[1]) !== realpathSync(fileURLToPath(moduleUrl))) return;
  if (!argv.slice(2).some((value) => /^--apply(?:=|$)/u.test(value))) return;
  console.error('closed-migration-apply: this one-time migration no longer writes Firestore. No data was read or written.');
  process.exit(1);
}
