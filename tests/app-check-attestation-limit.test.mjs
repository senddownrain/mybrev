import assert from 'node:assert/strict';
import test from 'node:test';
import { setTimeout as sleep } from 'node:timers/promises';
import { ATTESTATION_TIMEOUT_MS, boundedAttestation } from '../src/plugins/boundedAttestation.js';

const timedOut = /App Check attestation timed out/;
const fresh = () => ({ token: 'attested', expireTimeMillis: Date.now() + 60_000 });

function controlled() {
  const calls = [];
  const attest = () => new Promise((resolve, reject) => calls.push({ resolve, reject }));
  return { attest, calls };
}

test('one attestation may delay the first request by at most four seconds', () => {
  assert.equal(ATTESTATION_TIMEOUT_MS, 4000);
});

test('callers during one attempt share its limit and later callers do not wait again', async () => {
  const { attest, calls } = controlled();
  const getToken = boundedAttestation(attest, { timeoutMs: 20 });
  const first = getToken();
  const second = getToken();
  await assert.rejects(first, timedOut);
  await assert.rejects(second, timedOut);

  const started = performance.now();
  await assert.rejects(getToken(), timedOut);
  assert.ok(performance.now() - started < 15, 'a later call waited for a second limit');
  assert.equal(calls.length, 1, 'no second reCAPTCHA execution while the first is pending');
});

test('a token in time is returned and the next call attests again', async () => {
  let calls = 0;
  let late = 0;
  const getToken = boundedAttestation(async () => { calls += 1; return fresh(); }, {
    timeoutMs: 20, onLateToken: () => { late += 1; },
  });
  assert.equal((await getToken()).token, 'attested');
  assert.equal((await getToken()).token, 'attested');
  await sleep(30);
  assert.equal(calls, 2);
  assert.equal(late, 0);
});

test('a late token is announced once and handed to the next call without a new attempt', async () => {
  const { attest, calls } = controlled();
  let late = 0;
  const getToken = boundedAttestation(attest, { timeoutMs: 10, onLateToken: () => { late += 1; } });
  await assert.rejects(getToken(), timedOut);
  const token = fresh();
  calls[0].resolve(token);
  await sleep(5);
  assert.equal(late, 1);
  assert.equal(await getToken(), token);
  assert.equal(calls.length, 1);

  getToken().catch(() => {});
  await sleep(0);
  assert.equal(calls.length, 2, 'a handed-over token is not reused');
});

test('an expired late token is replaced by a new attempt', async () => {
  const { attest, calls } = controlled();
  const getToken = boundedAttestation(attest, { timeoutMs: 10 });
  await assert.rejects(getToken(), timedOut);
  calls[0].resolve({ token: 'old', expireTimeMillis: Date.now() - 1 });
  await sleep(0);
  const next = getToken();
  await sleep(0);
  calls[1].resolve(fresh());
  assert.equal((await next).token, 'attested');
});

test('a failure, in time or late, leaves the next call free to attest again', async () => {
  const { attest, calls } = controlled();
  let late = 0;
  const getToken = boundedAttestation(attest, { timeoutMs: 10, onLateToken: () => { late += 1; } });

  const rejected = getToken();
  await sleep(0);
  calls[0].reject(new Error('attestation failed'));
  await assert.rejects(rejected, /attestation failed/);

  await assert.rejects(getToken(), timedOut);
  calls[1].reject(new Error('attestation failed late'));
  await sleep(0);

  const retried = getToken();
  await sleep(0);
  calls[2].resolve(fresh());
  assert.equal((await retried).token, 'attested');
  assert.equal(late, 0);
});
