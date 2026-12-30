import { isFixedSourceFormatError } from './import-source.js';

export const IMPORT_RECOVERY_SCHEMA = 'pcb-agent/isolated-copy/recovery/3';
export const IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA = 'pcb-agent/isolated-copy/diagnostic-receipt/3';
export const IMPORT_RECOVERY_COMPATIBILITY_SCHEMA = 'pcb-agent/isolated-copy/compatibility-audit/1';
export const IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA = 'pcb-agent/isolated-copy/diagnostic-export/1';
const LEGACY_RECOVERY_SCHEMA = 'pcb-agent/isolated-copy/recovery/2';
const LEGACY_DIAGNOSTIC_SCHEMAS = new Set([
  'pcb-agent/isolated-copy/diagnostic-receipt/1', 'pcb-agent/isolated-copy/diagnostic-receipt/2',
]);

const MAX_TRANSITION_AUDIT_ENTRIES = 8;
const RECOVERY_STATUSES = new Set(['checking', 'accepted', 'rejected', 'unverified']);
const AUDIT_FROM_STATUSES = new Set(['not_started', 'unknown', ...RECOVERY_STATUSES]);
const AUDIT_EVENT_CODES = new Set([
  'check_started', 'source_rejected', 'copy_accepted', 'confirmation_unavailable',
  'preflight_unavailable', 'preflight_blocked', 'outcome_unverified', 'invalid_transition',
]);
const SAFE_FAILURE_REASONS = new Set([
  'invalid_state_transition', 'isolated_copy_confirmation_unavailable',
  'isolated_copy_preflight_unavailable', 'isolated_copy_preflight_blocked',
]);
const SAFE_SOURCE_FORMATS = new Set(['epro2', 'eprj2', 'eprj3', 'eagle', 'kicad', 'unknown']);
const SAFE_SOURCE_REASONS_BY_FORMAT = Object.freeze({
  eagle: new Set(['eagle_conversion_required']),
  kicad: new Set(['kicad_conversion_required']),
  eprj2: new Set(['eprj2_requires_project_directory_handling']),
  eprj3: new Set(['eprj3_requires_project_directory_handling']),
  unknown: new Set(['source_extension_unsupported', 'source_path_missing']),
});
const SAFE_REASON_CODES = new Set([
  ...SAFE_FAILURE_REASONS, 'eagle_conversion_required', 'kicad_conversion_required',
  'eprj2_requires_project_directory_handling', 'eprj3_requires_project_directory_handling',
  'source_extension_unsupported', 'source_path_missing', 'import_outcome_unverified',
]);

function auditEntryIsValid(entry) {
  if (!entry || typeof entry !== 'object' || !AUDIT_FROM_STATUSES.has(entry.from_status) ||
      !RECOVERY_STATUSES.has(entry.to_status) || !AUDIT_EVENT_CODES.has(entry.event_code)) return false;
  if (entry.event_code === 'check_started') return entry.to_status === 'checking';
  if (entry.event_code === 'source_rejected') return entry.from_status === 'checking' && entry.to_status === 'rejected';
  if (entry.event_code === 'copy_accepted') return entry.from_status === 'checking' && entry.to_status === 'accepted';
  return entry.to_status === 'unverified';
}

function normalizeTransitionAudit(entries, currentStatus) {
  if (!Array.isArray(entries) || entries.length < 1 || entries.length > MAX_TRANSITION_AUDIT_ENTRIES ||
      !entries.every(auditEntryIsValid)) return null;
  const normalized = entries.map(entry => Object.freeze({
    from_status: entry.from_status,
    to_status: entry.to_status,
    event_code: entry.event_code,
  }));
  if (normalized.some((entry, index) => index > 0 && normalized[index - 1].to_status !== entry.from_status) ||
      normalized.at(-1).to_status !== currentStatus) return null;
  return Object.freeze(normalized);
}

function stateFactsMatch(state) {
  if (state.status === 'checking') return state.source_format === 'unknown' && state.reason === null &&
    state.read_performed === false && state.upload_performed === false && state.source_modified === false;
  if (state.status === 'accepted') return state.source_format === 'epro2' && state.reason === null &&
    state.read_performed === true && state.upload_performed === false && state.source_modified === false;
  if (state.status === 'rejected') return SAFE_SOURCE_REASONS_BY_FORMAT[state.source_format]?.has(state.reason) === true &&
    state.read_performed === false && state.upload_performed === false && state.source_modified === false;
  return state.status === 'unverified' && state.source_format === 'unknown' && state.reason !== null &&
    state.read_performed === null && state.upload_performed === null && state.source_modified === null;
}

function stateTransitionMatches(state, audit) {
  const latest = audit.at(-1);
  if (state.status === 'checking') return latest.event_code === 'check_started';
  if (state.status === 'accepted') return latest.event_code === 'copy_accepted';
  if (state.status === 'rejected') return latest.event_code === 'source_rejected';
  const expectedEventCode = state.reason === 'isolated_copy_confirmation_unavailable' ? 'confirmation_unavailable'
    : state.reason === 'isolated_copy_preflight_unavailable' ? 'preflight_unavailable'
      : state.reason === 'isolated_copy_preflight_blocked' ? 'preflight_blocked'
        : state.reason === 'invalid_state_transition' ? 'invalid_transition' : 'outcome_unverified';
  return latest.event_code === expectedEventCode;
}

function isValidState(state) {
  if (!(state?.schema === IMPORT_RECOVERY_SCHEMA && RECOVERY_STATUSES.has(state.status) &&
    SAFE_SOURCE_FORMATS.has(state.source_format) && (state.reason === null || SAFE_REASON_CODES.has(state.reason)) &&
    (state.read_performed === true || state.read_performed === false || state.read_performed === null) &&
    (state.upload_performed === true || state.upload_performed === false || state.upload_performed === null) &&
    (state.source_modified === true || state.source_modified === false || state.source_modified === null) &&
    stateFactsMatch(state))) return false;
  const audit = normalizeTransitionAudit(state.transition_audit, state.status);
  return audit !== null && stateTransitionMatches(state, audit);
}

function freezeState(value) {
  const transitionAudit = Object.freeze(value.transition_audit.map(entry => Object.freeze({ ...entry })));
  return Object.freeze({
    schema: IMPORT_RECOVERY_SCHEMA,
    status: value.status,
    source_format: value.source_format,
    reason: value.reason,
    read_performed: value.read_performed,
    upload_performed: value.upload_performed,
    source_modified: value.source_modified,
    transition_audit: transitionAudit,
  });
}

function transitionState(previous, value, eventCode) {
  const previousValid = isValidState(previous);
  const fromStatus = previousValid ? previous.status : previous === null || previous === undefined ? 'not_started' : 'unknown';
  const priorAudit = previousValid ? normalizeTransitionAudit(previous.transition_audit, previous.status) : [];
  const transitionAudit = [...priorAudit, {
    from_status: fromStatus,
    to_status: value.status,
    event_code: eventCode,
  }].slice(-MAX_TRANSITION_AUDIT_ENTRIES);
  return freezeState({ ...value, transition_audit: transitionAudit });
}

function unverifiedState(previous, reason, eventCode) {
  return transitionState(previous, { status: 'unverified', source_format: 'unknown', reason,
    read_performed: null, upload_performed: null, source_modified: null }, eventCode);
}

export function transitionImportRecovery(previous, event) {
  if (event?.type === 'begin') {
    return transitionState(previous, { status: 'checking', source_format: 'unknown', reason: null,
      read_performed: false, upload_performed: false, source_modified: false }, 'check_started');
  }
  if (!isValidState(previous) || previous.status !== 'checking') {
    return unverifiedState(previous, 'invalid_state_transition', 'invalid_transition');
  }
  if (event?.type === 'source_rejected' && isFixedSourceFormatError(event.error)) {
    return transitionState(previous, { status: 'rejected', source_format: event.error.source_format,
      reason: event.error.source_reason, read_performed: false, upload_performed: false,
      source_modified: false }, 'source_rejected');
  }
  if (event?.type === 'accepted' && event.copy?.status === 'local_copy_ready' &&
      typeof event.copy.project_uuid === 'string' && event.copy.project_uuid &&
      Number.isSafeInteger(event.copy.board_count) && event.copy.board_count > 0 &&
      /^[a-f0-9]{64}$/.test(event.copy.source_archive_sha256 || '')) {
    return transitionState(previous, { status: 'accepted', source_format: 'epro2', reason: null,
      read_performed: true, upload_performed: false, source_modified: false }, 'copy_accepted');
  }
  const reason = event?.type === 'failed' && SAFE_FAILURE_REASONS.has(event.code)
    ? event.code : 'import_outcome_unverified';
  const eventCode = reason === 'isolated_copy_confirmation_unavailable' ? 'confirmation_unavailable'
    : reason === 'isolated_copy_preflight_unavailable' ? 'preflight_unavailable'
      : reason === 'isolated_copy_preflight_blocked' ? 'preflight_blocked'
        : reason === 'invalid_state_transition' ? 'invalid_transition' : 'outcome_unverified';
  return unverifiedState(previous, reason, eventCode);
}

export function normalizeImportRecoveryState(state) {
  if (isValidState(state)) {
    return freezeState({
      status: state.status,
      source_format: state.source_format,
      reason: state.reason,
      read_performed: state.read_performed,
      upload_performed: state.upload_performed,
      source_modified: state.source_modified,
      transition_audit: normalizeTransitionAudit(state.transition_audit, state.status),
    });
  }
  return unverifiedState(state ?? { schema: 'invalid' }, 'invalid_state_transition', 'invalid_transition');
}

export function buildImportRecoveryDiagnosticReceipt(state) {
  const normalized = state === null || state === undefined ? null : normalizeImportRecoveryState(state);
  const transitionAudit = normalized?.transition_audit || [];
  return Object.freeze({
    schema: IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA,
    recovery_schema: IMPORT_RECOVERY_SCHEMA,
    status: normalized?.status || 'not_started',
    source_format: normalized?.source_format || 'unknown',
    reason: normalized?.reason ?? null,
    read_performed: normalized?.read_performed ?? null,
    upload_performed: normalized?.upload_performed ?? null,
    source_modified: normalized?.source_modified ?? null,
    transition_audit: Object.freeze(transitionAudit.map(entry => Object.freeze({
      from_status: entry.from_status,
      to_status: entry.to_status,
      event_code: entry.event_code,
    }))),
    runtime_module_contract: 'resolved',
    source_identifiers_included: false,
    compatibility_contract: Object.freeze({
      prior_receipts: 'read_only_no_state_restore',
      unknown_transition_event: 'degrade_to_unverified',
    }),
  });
}

function isLegacyReceiptStateValid(receipt) {
  if (!['not_started', 'checking', 'accepted', 'rejected', 'unverified'].includes(receipt.status) ||
      !SAFE_SOURCE_FORMATS.has(receipt.source_format) ||
      !(receipt.reason === null || SAFE_REASON_CODES.has(receipt.reason))) return false;
  if (receipt.status === 'not_started') return receipt.source_format === 'unknown' && receipt.reason === null &&
    receipt.read_performed === null && receipt.upload_performed === null && receipt.source_modified === null;
  return stateFactsMatch(receipt);
}

function compatibilityAuditResult({ compatibility_status, source_schema, receipt_status, source_format,
  reason_code, transition_history_status, transition_audit, currentReceipt }) {
  return Object.freeze({
    schema: IMPORT_RECOVERY_COMPATIBILITY_SCHEMA,
    compatibility_status,
    source_schema,
    receipt_status,
    source_format,
    reason_code,
    transition_history_status,
    transition_audit: Object.freeze((transition_audit || []).map(entry => Object.freeze({
      from_status: entry.from_status,
      to_status: entry.to_status,
      event_code: entry.event_code,
    }))),
    current_state_status: currentReceipt.status,
    current_state_preserved: true,
    state_update_applied: false,
    source_identifiers_included: false,
  });
}

export function inspectImportRecoveryDiagnosticReceipt(receipt, currentState) {
  const currentReceipt = buildImportRecoveryDiagnosticReceipt(currentState);
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt)) {
    return compatibilityAuditResult({ compatibility_status: 'unsupported', source_schema: 'unknown',
      receipt_status: 'unverified', source_format: 'unknown', reason_code: 'receipt_schema_unsupported',
      transition_history_status: 'invalid', currentReceipt });
  }
  if (receipt.schema === 'pcb-agent/isolated-copy/diagnostic-receipt/1') {
    const legacyValid = receipt.recovery_schema === LEGACY_RECOVERY_SCHEMA &&
      receipt.runtime_module_contract === 'resolved' && receipt.source_identifiers_included === false &&
      isLegacyReceiptStateValid(receipt);
    return compatibilityAuditResult({
      compatibility_status: legacyValid ? 'legacy_read_only' : 'degraded_unverified',
      source_schema: 'pcb-agent/isolated-copy/diagnostic-receipt/1',
      receipt_status: legacyValid ? receipt.status : 'unverified',
      source_format: legacyValid ? receipt.source_format : 'unknown',
      reason_code: legacyValid ? 'legacy_history_unavailable' : 'legacy_receipt_invalid',
      transition_history_status: 'unavailable_legacy',
      currentReceipt,
    });
  }
  if (!LEGACY_DIAGNOSTIC_SCHEMAS.has(receipt.schema) && receipt.schema !== IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA) {
    return compatibilityAuditResult({ compatibility_status: 'unsupported', source_schema: 'unknown',
      receipt_status: 'unverified', source_format: 'unknown', reason_code: 'receipt_schema_unsupported',
      transition_history_status: 'invalid', currentReceipt });
  }
  const currentSchema = receipt.schema === IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA;
  const versionContractValid = !currentSchema ||
    (receipt.compatibility_contract?.prior_receipts === 'read_only_no_state_restore' &&
      receipt.compatibility_contract?.unknown_transition_event === 'degrade_to_unverified');
  if (currentSchema && receipt.status === 'not_started') {
    const notStartedValid = versionContractValid && receipt.recovery_schema === IMPORT_RECOVERY_SCHEMA &&
      receipt.source_format === 'unknown' && receipt.reason === null && receipt.read_performed === null &&
      receipt.upload_performed === null && receipt.source_modified === null &&
      Array.isArray(receipt.transition_audit) && receipt.transition_audit.length === 0 &&
      receipt.runtime_module_contract === 'resolved' && receipt.source_identifiers_included === false;
    return compatibilityAuditResult({ compatibility_status: notStartedValid ? 'current' : 'degraded_unverified',
      source_schema: IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA,
      receipt_status: notStartedValid ? 'not_started' : 'unverified', source_format: 'unknown',
      reason_code: notStartedValid ? null : 'receipt_state_invalid',
      transition_history_status: notStartedValid ? 'not_started' : 'invalid', transition_audit: [], currentReceipt });
  }
  const candidate = {
    schema: receipt.recovery_schema,
    status: receipt.status,
    source_format: receipt.source_format,
    reason: receipt.reason,
    read_performed: receipt.read_performed,
    upload_performed: receipt.upload_performed,
    source_modified: receipt.source_modified,
    transition_audit: receipt.transition_audit,
  };
  const unknownEventCode = Array.isArray(receipt.transition_audit) && receipt.transition_audit.some(entry =>
    !entry || !AUDIT_EVENT_CODES.has(entry.event_code));
  const normalized = normalizeImportRecoveryState(candidate);
  const receiptValid = versionContractValid && receipt.runtime_module_contract === 'resolved' &&
    receipt.source_identifiers_included === false && isValidState(candidate);
  const degraded = !receiptValid || unknownEventCode;
  const safeState = degraded
    ? normalizeImportRecoveryState({ schema: 'invalid', status: 'unverified', source_format: 'unknown',
      reason: 'invalid_state_transition', read_performed: null, upload_performed: null,
      source_modified: null, transition_audit: [] })
    : normalized;
  const reasonCode = unknownEventCode ? 'unknown_transition_event'
    : !receiptValid ? 'receipt_state_invalid'
      : currentSchema ? null : 'legacy_version_read_only';
  return compatibilityAuditResult({
    compatibility_status: degraded ? 'degraded_unverified' : currentSchema ? 'current' : 'legacy_read_only',
    source_schema: receipt.schema,
    receipt_status: safeState.status,
    source_format: safeState.source_format,
    reason_code: reasonCode,
    transition_history_status: degraded ? 'invalid' : safeState.transition_audit.length ? 'available' : 'not_started',
    transition_audit: safeState.transition_audit,
    currentReceipt,
  });
}

function transitionAuditMatches(left, right) {
  return Array.isArray(left) && Array.isArray(right) && left.length === right.length &&
    left.every((entry, index) => entry?.from_status === right[index]?.from_status &&
      entry?.to_status === right[index]?.to_status && entry?.event_code === right[index]?.event_code);
}

function embeddedCompatibilityMatchesReceipt(audit, receipt) {
  const expectedHistoryStatus = receipt.transition_audit.length ? 'available' : 'not_started';
  return audit?.schema === IMPORT_RECOVERY_COMPATIBILITY_SCHEMA && audit.compatibility_status === 'current' &&
    audit.source_schema === receipt.schema && audit.receipt_status === receipt.status &&
    audit.source_format === receipt.source_format && audit.reason_code === null &&
    audit.transition_history_status === expectedHistoryStatus &&
    audit.current_state_status === receipt.status && audit.current_state_preserved === true &&
    audit.state_update_applied === false && audit.source_identifiers_included === false &&
    transitionAuditMatches(audit.transition_audit, receipt.transition_audit);
}

export function inspectImportRecoveryDiagnosticExport(exported, currentState) {
  const currentReceipt = buildImportRecoveryDiagnosticReceipt(currentState);
  if (!exported || typeof exported !== 'object' || Array.isArray(exported) ||
      exported.schema !== IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA) {
    if (LEGACY_DIAGNOSTIC_SCHEMAS.has(exported?.schema) || exported?.schema === IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA) {
      return inspectImportRecoveryDiagnosticReceipt(exported, currentState);
    }
    return compatibilityAuditResult({ compatibility_status: 'unsupported', source_schema: 'unknown',
      receipt_status: 'unverified', source_format: 'unknown', reason_code: 'export_schema_unsupported',
      transition_history_status: 'invalid', currentReceipt });
  }
  const receiptAudit = inspectImportRecoveryDiagnosticReceipt(exported.receipt, currentState);
  if (receiptAudit.compatibility_status !== 'current') {
    return compatibilityAuditResult({ compatibility_status: 'degraded_unverified',
      source_schema: IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA, receipt_status: 'unverified',
      source_format: 'unknown', reason_code: receiptAudit.reason_code || 'export_receipt_invalid',
      transition_history_status: 'invalid', transition_audit: receiptAudit.transition_audit, currentReceipt });
  }
  if (!embeddedCompatibilityMatchesReceipt(exported.compatibility_audit, exported.receipt)) {
    const containsUnknownTransition = Array.isArray(exported.compatibility_audit?.transition_audit) &&
      exported.compatibility_audit.transition_audit.some(entry => !entry || !AUDIT_EVENT_CODES.has(entry.event_code));
    return compatibilityAuditResult({ compatibility_status: 'degraded_unverified',
      source_schema: IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA, receipt_status: 'unverified',
      source_format: 'unknown', reason_code: containsUnknownTransition
        ? 'unknown_transition_event' : 'export_compatibility_audit_invalid',
      transition_history_status: 'invalid', transition_audit: receiptAudit.transition_audit, currentReceipt });
  }
  const isStale = exported.receipt.status !== currentReceipt.status;
  return compatibilityAuditResult({
    compatibility_status: isStale ? 'stale_read_only' : 'current',
    source_schema: IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA,
    receipt_status: receiptAudit.receipt_status,
    source_format: receiptAudit.source_format,
    reason_code: isStale ? 'exported_state_snapshot_stale' : null,
    transition_history_status: receiptAudit.transition_history_status,
    transition_audit: receiptAudit.transition_audit,
    currentReceipt,
  });
}
