export const ATTESTATION_TIMEOUT_MS = 4000;

/**
 * One time limit for one attestation attempt, however many callers ask.
 *
 * The App Check SDK calls the provider again as soon as a call fails, and
 * Firestore holds its first request until that second call settles too. A
 * limit per call therefore made a slow or blocked reCAPTCHA cost two limits
 * in a row, longer than the reader waits for its text.
 *
 * While a timed-out attempt is still running, later calls fail at once and do
 * not start another reCAPTCHA execution. If it then succeeds, its token is
 * kept for the next call and `onLateToken` asks for that call.
 */
export function boundedAttestation(attest, { timeoutMs = ATTESTATION_TIMEOUT_MS, onLateToken = () => {} } = {}) {
  let attempt;

  const timeoutError = () => new Error('App Check attestation timed out');

  function start() {
    const current = { expired: false };
    current.result = Promise.resolve().then(attest);
    current.result.then((token) => {
      if (!current.expired) { if (attempt === current) attempt = undefined; return; }
      current.token = token;
      // Outside this promise chain: the SDK call must not feed back into it.
      setTimeout(onLateToken, 0);
    }, () => { if (attempt === current) attempt = undefined; });

    let timer;
    current.bounded = Promise.race([
      current.result,
      new Promise((_, reject) => {
        timer = setTimeout(() => {
          current.expired = true;
          reject(timeoutError());
        }, timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    attempt = current;
    return current;
  }

  return function getToken() {
    if (attempt?.token) {
      const { token } = attempt;
      attempt = undefined;
      if (!(token.expireTimeMillis <= Date.now())) return Promise.resolve(token);
    }
    if (attempt?.expired) return Promise.reject(timeoutError());
    return (attempt || start()).bounded;
  };
}
