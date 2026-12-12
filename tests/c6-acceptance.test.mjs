// Entry point so the offline C6 acceptance checks run in the standard
// `npm test` glob (tests/*.test.mjs) without editing CI workflows owned by B4.
// The Emulator Rules matrix runs separately: node scripts/c6/run-rules-matrix.mjs
import './c6/rules-c6-static.test.mjs';
import './c6/e2e-harness.test.mjs';
import './c6/adapters.test.mjs';
import './c6/packager-entrypoints.test.mjs';
