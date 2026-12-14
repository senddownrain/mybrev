#!/usr/bin/env node
// Keep the Firestore SDK and all live-cli approvals intact. Prefer HTTP/1.1
// for large reads on operator networks where gRPC streams time out.
// Usage: node scripts/content/live-publisher-rest.mjs PHASE DIRECTORY NAME SHA
process.env.FIRESTORE_PREFER_REST = 'true';
await import('./publisher/live-cli.mjs');
