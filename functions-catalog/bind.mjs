import { randomUUID } from 'node:crypto';
import { CatalogError } from '../src/utils/accessSetsV2Policy.mjs';

const actions = new Set(['preview', 'save', 'verify']);
const grpcCodes = {
  1: 'cancelled', 2: 'unknown', 4: 'deadline-exceeded', 7: 'permission-denied',
  8: 'resource-exhausted', 9: 'failed-precondition', 10: 'aborted', 13: 'internal',
  14: 'unavailable', 16: 'unauthenticated',
};
const backendCodes = new Set(Object.values(grpcCodes).concat('auth/insufficient-permission',
  'auth/internal-error', 'auth/network-request-failed'));
const exceptionTypes = new Set(['TypeError', 'RangeError', 'ReferenceError', 'SyntaxError']);
const retryableCodes = new Set(['cancelled', 'unknown', 'deadline-exceeded', 'internal', 'unavailable']);

function operationFor(data) {
  if (data?.tagChange !== undefined) return 'tag';
  if (data?.draft !== undefined) return 'draft';
  if (data?.action === 'verify') return 'catalog';
  const kind = data?.edits?.[0]?.kind;
  return ['prayers', 'categories'].includes(kind) && Array.isArray(data.edits)
    && data.edits.every((edit) => edit?.kind === kind) ? kind : 'catalog';
}

function classify(error, { stage, step }, HttpsError) {
  const backend = error instanceof HttpsError ? error.cause : error;
  const rawCode = backend?.code;
  const backendCode = Object.hasOwn(grpcCodes, rawCode) ? grpcCodes[rawCode]
    : backendCodes.has(rawCode) ? rawCode : undefined;
  const exception = exceptionTypes.has(backend?.name) ? backend.name : undefined;
  const knownReason = error instanceof CatalogError;
  let code = 'internal';
  let reason = 'catalog-writer-failed';
  if (error instanceof HttpsError) {
    code = error.code;
    reason = error.message;
  } else if (['permission-denied', 'unauthenticated'].includes(error?.code) && knownReason) {
    code = reason = error.code;
  } else if (['content-snapshot-drift', 'draft-conflict', 'content-edit-conflict'].includes(error?.code)) {
    code = 'aborted';
    reason = error.code;
  } else if (backendCode === 'aborted') {
    code = 'aborted';
    reason = 'catalog-transaction-conflict';
  } else if (backendCode === 'resource-exhausted') {
    code = 'resource-exhausted';
    reason = 'quota-exhausted';
  } else if (['deadline-exceeded', 'unavailable', 'cancelled'].includes(backendCode)) {
    code = backendCode;
    reason = 'catalog-backend-unavailable';
  } else if (['permission-denied', 'unauthenticated', 'auth/insufficient-permission'].includes(backendCode)) {
    reason = 'catalog-runtime-access-denied';
  } else if (knownReason || error?.code === 'category-has-children') {
    code = 'failed-precondition';
    reason = error.code;
  }
  const diagnosticReason = /Do not know how to serialize a BigInt/.test(backend?.message ?? '')
    ? 'bigint-json-serialization' : reason;
  return {
    code, reason, diagnosticReason, backendCode, exception,
    commitUncertain: stage === 'save' && step === 'commit' && retryableCodes.has(code),
  };
}

// Keep backend discovery independent of Admin SDK initialization.
export function bindCanonicalCatalogCallable({ onCall, options, loadHandler, HttpsError, reportError }) {
  let handler;
  return onCall({ ...options, enforceAppCheck: true, minInstances: 0, maxInstances: 2, concurrency: 1 }, async (request) => {
    const requestId = randomUUID();
    const started = performance.now();
    const action = actions.has(request.data?.action) ? request.data.action : 'invalid';
    const operation = operationFor(request.data);
    const diagnostic = {
      stage: 'initialization', step: 'load-handler',
      mark(stage, step) { this.stage = stage; this.step = step; },
    };
    try {
      handler ??= loadHandler().catch((cause) => {
        handler = undefined;
        throw Object.assign(new HttpsError('unavailable', 'catalog-writer-unavailable'), { cause });
      });
      return await (await handler)(request, diagnostic);
    } catch (error) {
      const { stage, step } = diagnostic;
      const { code, reason, diagnosticReason, backendCode, exception, commitUncertain } = classify(error, diagnostic, HttpsError);
      reportError({
        severity: code === 'internal' ? 'ERROR' : 'WARNING', message: 'canonicalCatalog request failed',
        requestId, action, operation, stage, step, code, reason: diagnosticReason,
        durationMs: Math.round(performance.now() - started),
        ...(backendCode && { backendCode }), ...(exception && { exception }),
      });
      const diagnostics = error instanceof CatalogError && error.code === 'content-policy-rejected'
        ? error.diagnostics : undefined;
      throw new HttpsError(code, reason, { requestId, stage, step, commitUncertain, ...(diagnostics && { diagnostics }) });
    }
  });
}
