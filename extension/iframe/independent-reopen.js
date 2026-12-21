const SCHEMA = 'pcb-agent-independent-reopen/1';
const HASH = /^[a-f0-9]{64}$/;
const PENDING_KEY = ['pcb-agent', 'independent-reopen', 'pending', 'v1'].join('/');

function record(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function validTarget(target) {
  return record(target) && HASH.test(target.target_sha256 || '');
}

function validPendingReceipt(receipt) {
  return record(receipt) && Object.keys(receipt).sort().join(',') ===
    'attempt_id,independent_session,operation_count,plan_sha256,reopened_capture_sha256,schema,status,target_sha256' &&
    receipt.schema === SCHEMA && receipt.status === 'pending' && nonEmpty(receipt.attempt_id) &&
    HASH.test(receipt.plan_sha256 || '') && HASH.test(receipt.target_sha256 || '') &&
    Number.isSafeInteger(receipt.operation_count) && receipt.operation_count >= 0 &&
    receipt.independent_session === 'not_observed' && receipt.reopened_capture_sha256 === null;
}

export function createPendingReopenReceipt({ writebackReceipt, target } = {}) {
  if (!record(writebackReceipt) || writebackReceipt.status !== 'save_requested' ||
    !nonEmpty(writebackReceipt.attempt_id) || !HASH.test(writebackReceipt.plan_sha256 || '') ||
    !validTarget(target)) throw fail('independent_reopen_pending_invalid');
  const createdCount = Array.isArray(writebackReceipt.created)
    ? writebackReceipt.created.length : writebackReceipt.operation_count;
  if (!Number.isSafeInteger(createdCount) || createdCount < 0) {
    throw fail('independent_reopen_pending_invalid');
  }
  return Object.freeze({
    schema: SCHEMA,
    status: 'pending',
    attempt_id: writebackReceipt.attempt_id,
    plan_sha256: writebackReceipt.plan_sha256,
    target_sha256: target.target_sha256,
    operation_count: createdCount,
    independent_session: 'not_observed',
    reopened_capture_sha256: null,
  });
}

export async function persistPendingReopenReceipt(storage, receipt) {
  if (!validPendingReceipt(receipt)) throw fail('independent_reopen_pending_invalid');
  if (typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof storage?.setExtensionUserConfig !== 'function') {
    throw fail('independent_reopen_storage_unavailable');
  }
  if (await storage.setExtensionUserConfig(PENDING_KEY, receipt) !== true) {
    throw fail('independent_reopen_storage_write_failed');
  }
  const readback = await storage.getExtensionUserConfig(PENDING_KEY);
  if (!validPendingReceipt(readback) || JSON.stringify(readback) !== JSON.stringify(receipt)) {
    throw fail('independent_reopen_storage_readback_failed');
  }
  return readback;
}

export async function restorePendingReopenReceipt(storage) {
  if (typeof storage?.getExtensionUserConfig !== 'function') {
    throw fail('independent_reopen_storage_unavailable');
  }
  const receipt = await storage.getExtensionUserConfig(PENDING_KEY);
  if (receipt === undefined || receipt === null) return null;
  if (!validPendingReceipt(receipt)) throw fail('independent_reopen_pending_record_invalid');
  return Object.freeze({ ...receipt });
}

export function verifyIndependentReopenReceipt(pending, observation) {
  if (!record(pending) || pending.schema !== SCHEMA || pending.status !== 'pending' ||
    !nonEmpty(pending.attempt_id) || !HASH.test(pending.plan_sha256 || '') ||
    !HASH.test(pending.target_sha256 || '') || !Number.isSafeInteger(pending.operation_count) ||
    pending.operation_count < 0) return { status: 'not_verified', reason: 'pending_receipt_invalid' };
  if (!record(observation)) return { status: 'unknown', reason: 'reopen_observation_missing' };
  if (observation.trusted_adapter !== true) {
    return { status: 'not_verified', reason: 'trusted_reopen_adapter_required' };
  }
  if (!nonEmpty(observation.new_session_id) || !nonEmpty(observation.write_session_id)) {
    return { status: 'unknown', reason: 'session_identity_missing' };
  }
  if (observation.new_session_id === observation.write_session_id) {
    return { status: 'not_verified', reason: 'independent_session_not_proven' };
  }
  if (observation.target_sha256 !== pending.target_sha256) {
    return { status: 'not_verified', reason: 'reopened_target_mismatch' };
  }
  if (!HASH.test(observation.reopened_capture_sha256 || '')) {
    return { status: 'unknown', reason: 'reopened_capture_digest_missing' };
  }
  return {
    schema: SCHEMA,
    status: 'pass',
    attempt_id: pending.attempt_id,
    plan_sha256: pending.plan_sha256,
    target_sha256: pending.target_sha256,
    operation_count: pending.operation_count,
    independent_session: 'verified_distinct',
    reopened_capture_sha256: observation.reopened_capture_sha256,
  };
}

export function safeReopenSummary(receipt) {
  if (!record(receipt) || receipt.schema !== SCHEMA) return null;
  return {
    schema: SCHEMA,
    status: receipt.status,
    target_sha256: HASH.test(receipt.target_sha256 || '') ? receipt.target_sha256 : null,
    reopened_capture_sha256: HASH.test(receipt.reopened_capture_sha256 || '')
      ? receipt.reopened_capture_sha256 : null,
    operation_count: Number.isSafeInteger(receipt.operation_count) ? receipt.operation_count : null,
    independent_session: typeof receipt.independent_session === 'string'
      ? receipt.independent_session : 'unknown',
    reason: typeof receipt.reason === 'string' ? receipt.reason : null,
  };
}
