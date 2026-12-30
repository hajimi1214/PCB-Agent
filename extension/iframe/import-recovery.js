import { isFixedSourceFormatError } from './import-source.js';

export const IMPORT_RECOVERY_SCHEMA = 'pcb-agent/isolated-copy/recovery/2';
export const IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA = 'pcb-agent/isolated-copy/diagnostic-receipt/1';

const SAFE_FAILURE_REASONS = new Set([
  'invalid_state_transition', 'isolated_copy_confirmation_unavailable',
  'isolated_copy_preflight_unavailable', 'isolated_copy_preflight_blocked',
]);
const SAFE_SOURCE_FORMATS = new Set(['epro2', 'eprj2', 'eprj3', 'eagle', 'kicad', 'unknown']);
const SAFE_REASON_CODES = new Set([
  ...SAFE_FAILURE_REASONS, 'eagle_conversion_required', 'kicad_conversion_required',
  'eprj2_requires_project_directory_handling', 'eprj3_requires_project_directory_handling',
  'source_extension_unsupported', 'source_path_missing', 'import_outcome_unverified',
]);

function frozenState(value) {
  return Object.freeze({ ...value, schema: IMPORT_RECOVERY_SCHEMA });
}

export function transitionImportRecovery(previous, event) {
  if (event?.type === 'begin') {
    return frozenState({ status: 'checking', source_format: 'unknown', reason: null,
      read_performed: false, upload_performed: false, source_modified: false,
      title: '正在检查导入输入', next_step: '尚未选择或读取源文件。' });
  }
  if (!previous || previous.schema !== IMPORT_RECOVERY_SCHEMA || previous.status !== 'checking') {
    return frozenState({ status: 'unverified', source_format: 'unknown', reason: 'invalid_state_transition',
      read_performed: null, upload_performed: null, source_modified: null,
      title: '导入状态无法验证', next_step: '不要重试或继续写回；先检查当前 EDA 工程。' });
  }
  if (event?.type === 'source_rejected' && isFixedSourceFormatError(event.error)) {
    return frozenState({ status: 'rejected', source_format: event.error.source_format,
      reason: event.error.source_reason, read_performed: false, upload_performed: false,
      source_modified: false, title: '源格式不受支持',
      next_step: '请先转换为受支持的 .epro2 本地归档，再重新选择输入。' });
  }
  if (event?.type === 'accepted' && event.copy?.status === 'local_copy_ready' &&
      typeof event.copy.project_uuid === 'string' && event.copy.project_uuid &&
      Number.isSafeInteger(event.copy.board_count) && event.copy.board_count > 0 &&
      /^[a-f0-9]{64}$/.test(event.copy.source_archive_sha256 || '')) {
    return frozenState({ status: 'accepted', source_format: 'epro2', reason: null,
      read_performed: true, upload_performed: false, source_modified: false,
      title: '本地隔离归档已接受', next_step: '候选只能在刚导入的本地副本中重新生成。' });
  }
  const reason = event?.type === 'failed' && SAFE_FAILURE_REASONS.has(event.code)
    ? event.code : 'import_outcome_unverified';
  return frozenState({ status: 'unverified', source_format: 'unknown', reason,
    read_performed: null, upload_performed: null, source_modified: null,
    title: '导入结果无法验证', next_step: '不要重复导入或写回；先检查当前工程和目标目录。' });
}

export function normalizeImportRecoveryState(state) {
  const validBase = state?.schema === IMPORT_RECOVERY_SCHEMA &&
    ['checking', 'accepted', 'rejected', 'unverified'].includes(state.status) &&
    SAFE_SOURCE_FORMATS.has(state.source_format) &&
    (state.reason === null || SAFE_REASON_CODES.has(state.reason));
  const fact = value => value === true || value === false || value === null;
  const validFacts = validBase && fact(state.read_performed) && fact(state.upload_performed) &&
    fact(state.source_modified);
  if (validFacts && state.status === 'checking' && state.source_format === 'unknown' && state.reason === null &&
      state.read_performed === false && state.upload_performed === false && state.source_modified === false) {
    return frozenState({ status: state.status, source_format: state.source_format, reason: state.reason,
      read_performed: state.read_performed, upload_performed: state.upload_performed,
      source_modified: state.source_modified });
  }
  if (validFacts && state.status === 'accepted' && state.source_format === 'epro2' && state.reason === null &&
      state.read_performed === true && state.upload_performed === false && state.source_modified === false) {
    return frozenState({ status: state.status, source_format: state.source_format, reason: state.reason,
      read_performed: state.read_performed, upload_performed: state.upload_performed,
      source_modified: state.source_modified });
  }
  if (validFacts && state.status === 'rejected' && state.reason !== null && state.read_performed === false &&
      state.upload_performed === false && state.source_modified === false) {
    return frozenState({ status: state.status, source_format: state.source_format, reason: state.reason,
      read_performed: state.read_performed, upload_performed: state.upload_performed,
      source_modified: state.source_modified });
  }
  if (validFacts && state.status === 'unverified' && state.source_format === 'unknown' && state.reason !== null &&
      state.read_performed === null && state.upload_performed === null && state.source_modified === null) {
    return frozenState({ status: state.status, source_format: state.source_format, reason: state.reason,
      read_performed: state.read_performed, upload_performed: state.upload_performed,
      source_modified: state.source_modified });
  }
  return transitionImportRecovery(null, { type: 'failed', code: 'invalid_state_transition' });
}

export function buildImportRecoveryDiagnosticReceipt(state) {
  const normalized = state === null || state === undefined ? null : normalizeImportRecoveryState(state);
  return Object.freeze({
    schema: IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA,
    recovery_schema: IMPORT_RECOVERY_SCHEMA,
    status: normalized?.status || 'not_started',
    source_format: normalized?.source_format || 'unknown',
    reason: normalized?.reason ?? null,
    read_performed: normalized?.read_performed ?? null,
    upload_performed: normalized?.upload_performed ?? null,
    source_modified: normalized?.source_modified ?? null,
    runtime_module_contract: 'resolved',
    source_identifiers_included: false,
  });
}
