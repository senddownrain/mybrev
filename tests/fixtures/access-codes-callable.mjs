import { randomBytes } from 'node:crypto';
import { createAccessCodes } from '../../functions-catalog/access-codes.mjs';

class FixtureError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// In-process handler with synthetic attestation and session readback.
export function codeFixture(db, { key = randomBytes(32).toString('hex'), timestamp = () => new Date() } = {}) {
  const handler = createAccessCodes({
    db, timestamp, HttpsError: FixtureError, appId: 'test-web', secret: () => key,
    auth: { verifyIdToken: async token => ({ uid: token }) },
  });
  return (uid, data, overrides) => handler({
    data, auth: { uid }, app: { appId: 'test-web' }, rawRequest: { get: () => 'Bearer ' + uid }, ...overrides,
  });
}
