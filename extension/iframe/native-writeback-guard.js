import { canonicalJson, createTaskId, sha256Hex } from './ipc.js';

const GUARD_SCHEMA = 'pcb-agent-native-writeback-guard/1';
const GUARD_KEY_PREFIX = 'pcb-agent-native-writeback-guard/1/';
const MAX_ATTEMPTS = 256;
const ATTEMPT_STATUSES = new Set(['pending', 'not_started', 'rolled_back', 'save_requested', 'outcome_unknown']);
const STORAGE_QUEUES = new WeakMap();

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function nonEmpty(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 256;
}

function validateAttempt(attempt) {
  const expected = ['attempt_id', 'error_code', 'native_attempt_id', 'plan_sha256', 'started_at',
    'status', 'target_sha256'];
  if (!isRecord(attempt) || Object.keys(attempt).sort().join(',') !== expected.join(',') ||
    !nonEmpty(attempt.attempt_id) || !/^[a-f0-9]{64}$/.test(attempt.plan_sha256 || '') ||
    !/^[a-f0-9]{64}$/.test(attempt.target_sha256 || '') || !ATTEMPT_STATUSES.has(attempt.status) ||
    !Number.isSafeInteger(attempt.started_at) || attempt.started_at < 0 ||
    !(attempt.native_attempt_id === null || nonEmpty(attempt.native_attempt_id)) ||
    !(attempt.error_code === null || nonEmpty(attempt.error_code))) throw fail('design_apply_guard_record_invalid');
  return { ...attempt };
}

function validateJournal(value, identitySha256) {
  if (value === undefined || value === null) {
    return { schema: GUARD_SCHEMA, target_identity_sha256: identitySha256, attempts: [] };
  }
  if (!isRecord(value) || Object.keys(value).sort().join(',') !== 'attempts,schema,target_identity_sha256' ||
    value.schema !== GUARD_SCHEMA || value.target_identity_sha256 !== identitySha256 ||
    !Array.isArray(value.attempts) || value.attempts.length > MAX_ATTEMPTS) {
    throw fail('design_apply_guard_record_invalid');
  }
  const attempts = value.attempts.map(validateAttempt);
  if (new Set(attempts.map(attempt => attempt.attempt_id)).size !== attempts.length) {
    throw fail('design_apply_guard_record_invalid');
  }
  return { schema: GUARD_SCHEMA, target_identity_sha256: identitySha256, attempts };
}

async function targetIdentity(target) {
  const pcbDocuments = Array.isArray(target?.documents)
    ? target.documents.filter(document => document?.kind === 'pcb') : [];
  if (!nonEmpty(target?.project?.native_id) || !nonEmpty(target?.board?.native_id) ||
    pcbDocuments.length !== 1 || !nonEmpty(pcbDocuments[0]?.native_id)) {
    throw fail('design_apply_guard_target_invalid');
  }
  return sha256Hex(canonicalJson({
    project_native_id: target.project.native_id,
    board_native_id: target.board.native_id,
    pcb_native_id: pcbDocuments[0].native_id,
  }));
}

function serializeStorage(storage, key, action) {
  let queues = STORAGE_QUEUES.get(storage);
  if (!queues) {
    queues = new Map();
    STORAGE_QUEUES.set(storage, queues);
  }
  const previous = queues.get(key) || Promise.resolve();
  const current = previous.then(action, action);
  queues.set(key, current.then(() => undefined, () => undefined));
  return current;
}

export function createNativeWritebackGuard(storage) {
  if (typeof storage?.getExtensionUserConfig !== 'function' ||
    typeof storage?.setExtensionUserConfig !== 'function') throw fail('design_apply_guard_storage_unavailable');

  const read = async (key, identitySha256) => validateJournal(await storage.getExtensionUserConfig(key), identitySha256);
  const write = async (key, value) => {
    if (await storage.setExtensionUserConfig(key, value) !== true) {
      throw fail('design_apply_guard_storage_write_failed');
    }
    const saved = await storage.getExtensionUserConfig(key);
    if (canonicalJson(saved) !== canonicalJson(value)) throw fail('design_apply_guard_storage_readback_failed');
  };

  async function inspect(target, plan) {
    if (!isRecord(plan) || !/^[a-f0-9]{64}$/.test(plan.plan_sha256 || '') ||
      !/^[a-f0-9]{64}$/.test(plan.target?.target_sha256 || '') ||
      plan.target.target_sha256 !== target?.target_sha256) throw fail('design_apply_guard_plan_invalid');
    const identitySha256 = await targetIdentity(target);
    const key = GUARD_KEY_PREFIX + identitySha256;
    return serializeStorage(storage, key, async () => {
      const journal = await read(key, identitySha256);
      if (journal.attempts.some(attempt => ['pending', 'outcome_unknown'].includes(attempt.status))) {
        throw fail('design_apply_recovery_required');
      }
      if (journal.attempts.some(attempt => attempt.status === 'save_requested' &&
        attempt.plan_sha256 === plan.plan_sha256)) throw fail('design_apply_duplicate_attempt');
      if (journal.attempts.length >= MAX_ATTEMPTS) throw fail('design_apply_guard_history_full');
      return { identity_sha256: identitySha256, key, journal };
    });
  }

  async function begin(target, plan) {
    if (!isRecord(plan) || !/^[a-f0-9]{64}$/.test(plan.plan_sha256 || '') ||
      !/^[a-f0-9]{64}$/.test(plan.target?.target_sha256 || '') ||
      plan.target.target_sha256 !== target?.target_sha256) throw fail('design_apply_guard_plan_invalid');
    const identitySha256 = await targetIdentity(target);
    const key = GUARD_KEY_PREFIX + identitySha256;
    return serializeStorage(storage, key, async () => {
      const journal = await read(key, identitySha256);
      if (journal.attempts.some(attempt => ['pending', 'outcome_unknown'].includes(attempt.status))) {
        throw fail('design_apply_recovery_required');
      }
      if (journal.attempts.some(attempt => attempt.status === 'save_requested' &&
        attempt.plan_sha256 === plan.plan_sha256)) throw fail('design_apply_duplicate_attempt');
      if (journal.attempts.length >= MAX_ATTEMPTS) throw fail('design_apply_guard_history_full');
      const attempt = {
        attempt_id: createTaskId(), error_code: null, native_attempt_id: null,
        plan_sha256: plan.plan_sha256, started_at: Date.now(), status: 'pending',
        target_sha256: plan.target.target_sha256,
      };
      await write(key, { ...journal, attempts: [...journal.attempts, attempt] });
      return { identity_sha256: identitySha256, key, attempt_id: attempt.attempt_id,
        plan_sha256: plan.plan_sha256 };
    });
  }

  async function settle(handle, { status, nativeAttemptId = null, errorCode = null } = {}) {
    if (!isRecord(handle) || !nonEmpty(handle.key) || !nonEmpty(handle.attempt_id) ||
      !/^[a-f0-9]{64}$/.test(handle.identity_sha256 || '') || !ATTEMPT_STATUSES.has(status) || status === 'pending' ||
      !(nativeAttemptId === null || nonEmpty(nativeAttemptId)) || !(errorCode === null || nonEmpty(errorCode))) {
      throw fail('design_apply_guard_settlement_invalid');
    }
    return serializeStorage(storage, handle.key, async () => {
      const journal = await read(handle.key, handle.identity_sha256);
      const index = journal.attempts.findIndex(attempt => attempt.attempt_id === handle.attempt_id);
      if (index < 0 || journal.attempts[index].status !== 'pending') throw fail('design_apply_guard_attempt_missing');
      const attempts = [...journal.attempts];
      attempts[index] = { ...attempts[index], status, native_attempt_id: nativeAttemptId, error_code: errorCode };
      await write(handle.key, { ...journal, attempts });
    });
  }

  return Object.freeze({ inspect, begin, settle });
}
