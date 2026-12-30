const SCHEMA = 'pcb-agent-independent-reopen/1';
const HASH = /^[a-f0-9]{64}$/;
const PENDING_KEY = ['pcb-agent', 'independent-reopen', 'pending', 'v1'].join('/');
const WRITEBACK_KEY = ['pcb-agent', 'native-writeback', 'summary', 'v1'].join('/');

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

function validWritebackSummary(receipt) {
  const keys = record(receipt) ? Object.keys(receipt).sort().join(',') : '';
  const legacyKeys = 'attempt_id,independent_reopen,native_drc,native_ratlines,operation_count,persistence,plan_sha256,readback_status,replay_guard_status,schema,status,target_sha256';
  const currentKeys = 'attempt_id,independent_reopen,native_drc,native_ratlines,netlist_gate,operation_count,persistence,plan_sha256,readback_status,replay_guard_status,schema,status,target_sha256';
  return record(receipt) && (keys === legacyKeys || keys === currentKeys) &&
    receipt.schema === 'pcb-agent-native-writeback-receipt/1' && nonEmpty(receipt.attempt_id) &&
    HASH.test(receipt.plan_sha256 || '') && HASH.test(receipt.target_sha256 || '') &&
    typeof receipt.status === 'string' && receipt.status.length > 0 &&
    Number.isSafeInteger(receipt.operation_count) && receipt.operation_count >= 0 &&
    typeof receipt.readback_status === 'string' && typeof receipt.persistence === 'string' &&
    typeof receipt.replay_guard_status === 'string' &&
    (receipt.independent_reopen === null || record(receipt.independent_reopen)) &&
    record(receipt.native_ratlines) && record(receipt.native_drc) &&
    (receipt.netlist_gate === undefined || (record(receipt.netlist_gate) &&
      typeof receipt.netlist_gate.status === 'string' && receipt.netlist_gate.status.length > 0 &&
      (typeof receipt.netlist_gate.can_write === 'boolean' || receipt.netlist_gate.can_write === null)));
}

export function safeWritebackSummary(receipt) {
  if (!record(receipt) || receipt.schema !== 'pcb-agent-native-writeback-receipt/1' ||
    !nonEmpty(receipt.attempt_id) || !HASH.test(receipt.plan_sha256 || '') ||
    !HASH.test(receipt.target_sha256 || '') || !Number.isSafeInteger(receipt.operation_count) ||
    receipt.operation_count < 0) return null;
  return {
    schema: 'pcb-agent-native-writeback-receipt/1',
    attempt_id: receipt.attempt_id,
    plan_sha256: receipt.plan_sha256,
    target_sha256: receipt.target_sha256,
    status: typeof receipt.status === 'string' ? receipt.status : 'unknown',
    operation_count: receipt.operation_count,
    readback_status: typeof receipt.readback_status === 'string' ? receipt.readback_status : 'unknown',
    persistence: typeof receipt.persistence === 'string' ? receipt.persistence : 'unknown',
    replay_guard_status: typeof receipt.replay_guard_status === 'string' ? receipt.replay_guard_status : 'unknown',
    independent_reopen: receipt.independent_reopen && safeReopenSummary(receipt.independent_reopen),
    native_ratlines: record(receipt.native_ratlines) ? {
      status: typeof receipt.native_ratlines.status === 'string' ? receipt.native_ratlines.status : 'unknown',
      complete: receipt.native_ratlines.complete === true,
      total: Number.isSafeInteger(receipt.native_ratlines.total) ? receipt.native_ratlines.total : null,
    } : { status: 'unknown', complete: false, total: null },
    native_drc: record(receipt.native_drc) ? {
      status: typeof receipt.native_drc.status === 'string' ? receipt.native_drc.status : 'unknown',
      state: typeof receipt.native_drc.state === 'string' ? receipt.native_drc.state : 'unknown',
    } : { status: 'unknown', state: 'unknown' },
    netlist_gate: record(receipt.netlist_gate) ? {
      status: typeof receipt.netlist_gate.status === 'string' ? receipt.netlist_gate.status : 'unknown',
      can_write: typeof receipt.netlist_gate.can_write === 'boolean' ? receipt.netlist_gate.can_write : null,
    } : { status: 'unknown', can_write: null },
  };
}

export async function persistWritebackSummary(storage, receipt) {
  const summary = safeWritebackSummary(receipt);
  if (!summary || !validWritebackSummary(summary)) throw fail('native_writeback_summary_invalid');
  if (typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof storage?.setExtensionUserConfig !== 'function') {
    throw fail('native_writeback_summary_storage_unavailable');
  }
  if (await storage.setExtensionUserConfig(WRITEBACK_KEY, summary) !== true) {
    throw fail('native_writeback_summary_storage_write_failed');
  }
  const readback = await storage.getExtensionUserConfig(WRITEBACK_KEY);
  if (!validWritebackSummary(readback) || JSON.stringify(readback) !== JSON.stringify(summary)) {
    throw fail('native_writeback_summary_storage_readback_failed');
  }
  return readback;
}

export async function restoreWritebackSummary(storage) {
  if (typeof storage?.getExtensionUserConfig !== 'function') {
    throw fail('native_writeback_summary_storage_unavailable');
  }
  const receipt = await storage.getExtensionUserConfig(WRITEBACK_KEY);
  if (receipt === undefined || receipt === null) return null;
  if (!validWritebackSummary(receipt)) throw fail('native_writeback_summary_record_invalid');
  return Object.freeze({ ...receipt });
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
