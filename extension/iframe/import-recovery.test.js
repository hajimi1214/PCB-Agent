import assert from 'node:assert/strict';
import test from 'node:test';
import { buildImportRecoveryDiagnosticReceipt, IMPORT_RECOVERY_DIAGNOSTIC_SCHEMA, IMPORT_RECOVERY_SCHEMA,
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
    'source_identifiers_included',
  ].sort());
  assert.equal(receipt.status, 'accepted');
  assert.equal(receipt.source_identifiers_included, false);
  assert.equal(receipt.runtime_module_contract, 'resolved');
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
