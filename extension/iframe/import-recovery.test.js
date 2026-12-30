import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImportRecoveryDiagnosticReceipt, IMPORT_RECOVERY_COMPATIBILITY_SCHEMA,
  IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA, IMPORT_RECOVERY_SCHEMA, inspectImportRecoveryDiagnosticReceipt,
  transitionImportRecovery } from './import-recovery.js';

const refusal = Object.freeze({
  schema: 'pcb-agent/isolated-copy/error/1', code: 'isolated_copy_source_type_invalid',
  source_format: 'eagle', source_reason: 'eagle_conversion_required',
  read_performed: false, upload_performed: false, source_modified: false, retry_allowed: true,
});

test('recovery is explicitly checking then rejected for a validated unsupported source', () => {
  const checking = transitionImportRecovery(null, { type: 'begin' });
  const rejected = transitionImportRecovery(checking, { type: 'source_rejected', error: refusal });
  assert.equal(checking.status, 'checking');
  assert.equal(checking.schema, IMPORT_RECOVERY_SCHEMA);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.source_format, 'eagle');
  assert.equal(rejected.read_performed, false);
  assert.equal(rejected.upload_performed, false);
  assert.equal(rejected.source_modified, false);
  assert.deepEqual(rejected.transition_audit.at(-1), {
    from_status: 'checking', to_status: 'rejected', event_code: 'source_rejected',
  });
});

test('recovery accepts only a complete local EPRO2 copy receipt', () => {
  const checking = transitionImportRecovery(null, { type: 'begin' });
  const accepted = transitionImportRecovery(checking, { type: 'accepted', copy: {
    status: 'local_copy_ready', project_uuid: 'local-project', board_count: 1,
    source_archive_sha256: 'a'.repeat(64),
  } });
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.source_format, 'epro2');
  assert.equal(accepted.read_performed, true);
  assert.equal(accepted.upload_performed, false);
  assert.equal(accepted.source_modified, false);
  assert.equal(transitionImportRecovery(checking, { type: 'accepted', copy: { status: 'local_copy_ready' } }).status,
    'unverified');
});

test('unrecognized, tampered, or stale events become unverified', () => {
  const checking = transitionImportRecovery(null, { type: 'begin' });
  const failed = transitionImportRecovery(checking, { type: 'failed', code: 'isolated_copy_import_outcome_unknown' });
  assert.equal(failed.status, 'unverified');
  assert.equal(failed.read_performed, null);
  assert.equal(failed.upload_performed, null);
  assert.equal(failed.source_modified, null);
  assert.equal(transitionImportRecovery(failed, { type: 'accepted', copy: {} }).status, 'unverified');
  assert.equal(transitionImportRecovery(null, { type: 'source_rejected', error: refusal }).status, 'unverified');
  assert.equal(transitionImportRecovery(checking, { type: 'source_rejected', error: { ...refusal, read_performed: true } })
    .status, 'unverified');
  const pathBearingRefusal = transitionImportRecovery(checking, { type: 'source_rejected', error: {
    ...refusal, source_format: 'C:/private_board.kicad_pcb', source_reason: 'source_extension_unsupported',
  } });
  assert.equal(pathBearingRefusal.status, 'unverified');
  assert.equal(pathBearingRefusal.source_format, 'unknown');
  assert.equal(pathBearingRefusal.reason, 'import_outcome_unverified');
  for (const [reason, eventCode] of [
    ['isolated_copy_confirmation_unavailable', 'confirmation_unavailable'],
    ['isolated_copy_preflight_unavailable', 'preflight_unavailable'],
    ['isolated_copy_preflight_blocked', 'preflight_blocked'],
  ]) {
    const fixedFailure = transitionImportRecovery(checking, { type: 'failed', code: reason });
    assert.equal(fixedFailure.reason, reason);
    assert.equal(fixedFailure.transition_audit.at(-1).event_code, eventCode);
  }
});

test('diagnostic receipt is fixed-schema, redacted, and follows status resets', () => {
  const checking = transitionImportRecovery(null, { type: 'begin' });
  const accepted = transitionImportRecovery(checking, { type: 'accepted', copy: {
    status: 'local_copy_ready', project_uuid: 'private-project', board_count: 1,
    source_archive_sha256: 'c'.repeat(64), source_path: 'C:/private/project.epro2',
  } });
  const receipt = buildImportRecoveryDiagnosticReceipt({ ...accepted,
    file_name: 'private-project.epro2', local_path: 'C:/private-project', unexpected: 'private',
  });
  assert.equal(receipt.schema, IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA);
  assert.deepEqual(Object.keys(receipt).sort(), [
    'schema', 'recovery_schema', 'status', 'source_format', 'reason', 'read_performed',
    'upload_performed', 'source_modified', 'transition_audit', 'runtime_module_contract',
    'source_identifiers_included', 'compatibility_contract',
  ].sort());
  assert.equal(receipt.status, 'accepted');
  assert.equal(receipt.source_identifiers_included, false);
  assert.equal(receipt.runtime_module_contract, 'resolved');
  assert.deepEqual(receipt.compatibility_contract, {
    prior_receipts: 'read_only_no_state_restore',
    unknown_transition_event: 'degrade_to_unverified',
  });
  assert.equal(JSON.stringify(receipt).includes('private'), false);
  assert.deepEqual(receipt.transition_audit, [{
    from_status: 'not_started', to_status: 'checking', event_code: 'check_started',
  }, { from_status: 'checking', to_status: 'accepted', event_code: 'copy_accepted' }]);
  const reset = transitionImportRecovery(accepted, { type: 'begin' });
  const resetReceipt = buildImportRecoveryDiagnosticReceipt(reset);
  assert.equal(resetReceipt.status, 'checking');
  assert.equal(resetReceipt.read_performed, false);
  assert.equal(resetReceipt.upload_performed, false);
  assert.equal(resetReceipt.source_modified, false);
  assert.deepEqual(resetReceipt.transition_audit.at(-1), {
    from_status: 'accepted', to_status: 'checking', event_code: 'check_started',
  });
  assert.equal(buildImportRecoveryDiagnosticReceipt(null).status, 'not_started');
  const rejected = transitionImportRecovery(checking, { type: 'source_rejected', error: refusal });
  const rejectedReceipt = buildImportRecoveryDiagnosticReceipt(rejected);
  assert.equal(rejectedReceipt.status, 'rejected');
  assert.equal(rejectedReceipt.read_performed, false);
  assert.deepEqual(rejectedReceipt.transition_audit.at(-1), {
    from_status: 'checking', to_status: 'rejected', event_code: 'source_rejected',
  });
  const unverified = transitionImportRecovery(checking, { type: 'failed', code: 'unknown' });
  const unverifiedReceipt = buildImportRecoveryDiagnosticReceipt(unverified);
  assert.equal(unverifiedReceipt.status, 'unverified');
  assert.equal(unverifiedReceipt.read_performed, null);
  assert.deepEqual(unverifiedReceipt.transition_audit.at(-1), {
    from_status: 'checking', to_status: 'unverified', event_code: 'outcome_unverified',
  });
  let bounded = transitionImportRecovery(null, { type: 'begin' });
  for (let index = 0; index < 6; index += 1) {
    bounded = transitionImportRecovery(bounded, { type: 'failed', code: 'unknown' });
    bounded = transitionImportRecovery(bounded, { type: 'begin' });
  }
  assert.equal(bounded.transition_audit.length, 8);
  assert.equal(bounded.transition_audit.every(entry =>
    ['check_started', 'outcome_unverified'].includes(entry.event_code)), true);
  const tamperedAudit = buildImportRecoveryDiagnosticReceipt({ ...accepted,
    transition_audit: [...accepted.transition_audit,
      { from_status: 'accepted', to_status: 'unverified', event_code: 'C:/private/board.kicad_pcb' }],
  });
  assert.equal(tamperedAudit.status, 'unverified');
  assert.equal(JSON.stringify(tamperedAudit).includes('private'), false);
  const mismatchedState = buildImportRecoveryDiagnosticReceipt({ ...accepted, status: 'rejected',
    source_format: 'eagle', reason: 'eagle_conversion_required', read_performed: false,
    upload_performed: false, source_modified: false,
  });
  assert.equal(mismatchedState.status, 'unverified');
  assert.deepEqual(mismatchedState.transition_audit.at(-1), {
    from_status: 'unknown', to_status: 'unverified', event_code: 'invalid_transition',
  });
});

test('receipt compatibility audit is read-only and degrades unknown migration events safely', () => {
  const currentState = transitionImportRecovery(null, { type: 'begin' });
  const legacyReceipt = {
    schema: 'pcb-agent/isolated-copy/diagnostic-receipt/1',
    recovery_schema: 'pcb-agent/isolated-copy/recovery/2',
    status: 'rejected', source_format: 'eagle', reason: 'eagle_conversion_required',
    read_performed: false, upload_performed: false, source_modified: false,
    runtime_module_contract: 'resolved', source_identifiers_included: false,
    source_path: 'C:/private/old-design.epro2', file_name: 'old-design.epro2',
  };
  const currentBefore = buildImportRecoveryDiagnosticReceipt(currentState);
  const currentAudit = inspectImportRecoveryDiagnosticReceipt(currentBefore, currentState);
  assert.equal(currentAudit.compatibility_status, 'current');
  assert.equal(currentAudit.current_state_status, 'checking');
  assert.equal(currentAudit.state_update_applied, false);
  assert.deepEqual(Object.keys(currentAudit).sort(), [
    'schema', 'compatibility_status', 'source_schema', 'receipt_status', 'source_format', 'reason_code',
    'transition_history_status', 'transition_audit', 'current_state_status', 'current_state_preserved',
    'state_update_applied', 'source_identifiers_included',
  ].sort());
  const legacyAudit = inspectImportRecoveryDiagnosticReceipt(legacyReceipt, currentState);
  assert.equal(legacyAudit.schema, IMPORT_RECOVERY_COMPATIBILITY_SCHEMA);
  assert.equal(legacyAudit.compatibility_status, 'legacy_read_only');
  assert.equal(legacyAudit.receipt_status, 'rejected');
  assert.equal(legacyAudit.current_state_status, 'checking');
  assert.equal(legacyAudit.state_update_applied, false);
  assert.equal(legacyAudit.transition_history_status, 'unavailable_legacy');
  assert.equal(JSON.stringify(legacyAudit).includes('old-design'), false);
  assert.deepEqual(buildImportRecoveryDiagnosticReceipt(currentState), currentBefore);

  const previousReceipt = { ...currentBefore, schema: 'pcb-agent/isolated-copy/diagnostic-receipt/2' };
  delete previousReceipt.compatibility_contract;
  const previousAudit = inspectImportRecoveryDiagnosticReceipt(previousReceipt, currentState);
  assert.equal(previousAudit.compatibility_status, 'legacy_read_only');
  assert.equal(previousAudit.receipt_status, 'checking');
  assert.equal(previousAudit.transition_history_status, 'available');

  const unknownEventReceipt = { ...previousReceipt,
    transition_audit: [...previousReceipt.transition_audit,
      { from_status: 'checking', to_status: 'unverified', event_code: 'C:/private/old-design.kicad_pcb',
        file_path: 'C:/private/old-design.kicad_pcb' }],
    private_file_name: 'old-design.kicad_pcb',
  };
  const unknownAudit = inspectImportRecoveryDiagnosticReceipt(unknownEventReceipt, currentState);
  assert.equal(unknownAudit.compatibility_status, 'degraded_unverified');
  assert.equal(unknownAudit.receipt_status, 'unverified');
  assert.equal(unknownAudit.reason_code, 'unknown_transition_event');
  assert.equal(unknownAudit.current_state_status, 'checking');
  assert.equal(unknownAudit.current_state_preserved, true);
  assert.equal(unknownAudit.state_update_applied, false);
  assert.equal(JSON.stringify(unknownAudit).includes('old-design'), false);
  assert.equal(JSON.stringify(unknownAudit).includes('C:/'), false);
  assert.deepEqual(buildImportRecoveryDiagnosticReceipt(currentState), currentBefore);

  const rejectedState = transitionImportRecovery(currentState, { type: 'source_rejected', error: refusal });
  const newerUnverifiedState = transitionImportRecovery(
    transitionImportRecovery(rejectedState, { type: 'begin' }), { type: 'failed', code: 'unknown' });
  const newerBefore = buildImportRecoveryDiagnosticReceipt(newerUnverifiedState);
  const staleRejectedAudit = inspectImportRecoveryDiagnosticReceipt(legacyReceipt, newerUnverifiedState);
  assert.equal(staleRejectedAudit.receipt_status, 'rejected');
  assert.equal(staleRejectedAudit.current_state_status, 'unverified');
  assert.equal(staleRejectedAudit.current_state_preserved, true);
  assert.equal(staleRejectedAudit.state_update_applied, false);
  assert.deepEqual(buildImportRecoveryDiagnosticReceipt(newerUnverifiedState), newerBefore);

  const unknownStatusReceipt = { ...currentBefore, status: 'C:/private/old-design.kicad_pcb',
    private_file_name: 'old-design.kicad_pcb' };
  const unknownStatusAudit = inspectImportRecoveryDiagnosticReceipt(unknownStatusReceipt, newerUnverifiedState);
  assert.equal(unknownStatusAudit.compatibility_status, 'degraded_unverified');
  assert.equal(unknownStatusAudit.receipt_status, 'unverified');
  assert.equal(unknownStatusAudit.reason_code, 'receipt_state_invalid');
  assert.equal(unknownStatusAudit.current_state_status, 'unverified');
  assert.equal(JSON.stringify(unknownStatusAudit).includes('old-design'), false);
});
