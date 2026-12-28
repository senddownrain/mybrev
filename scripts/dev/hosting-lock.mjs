// A DEV site deploy takes the same lock as a content release: node scripts/dev/hosting-lock.mjs acquire|release
import { createHostingLease } from '../content/publisher/hosting-lease.mjs';

const { HOSTING_ACCESS_TOKEN: token, PUBLISHER_STATE_BUCKET: bucket, GITHUB_RUN_ID: run, GITHUB_RUN_ATTEMPT: attempt } = process.env;
if (!token || !run) throw new Error('Expected a DEV deploy run');
const lease = createHostingLease({ bucket, owner: `deploy-${run}-${attempt}`, bearer: async () => token, ttl: 25 * 60_000 });
// Every process starts without a memory of the lock; asking for an own lock returns it.
await lease.acquire({ wait: process.argv[2] === 'acquire' ? 30 * 60_000 : 0 });
if (process.argv[2] === 'release') await lease.release();
else if (process.argv[2] !== 'acquire') throw new Error('Expected acquire or release');
