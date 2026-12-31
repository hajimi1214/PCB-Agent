import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHostPreflight, hostApiHandshakeTransition, resolveHostApiHandshake } from './host-preflight.js';

const compatibleInputs = {
  hostTransport: { status: 'connected' },
  capture: { status: 'observed', project_selected: true, current_document_selected: true, document_type: 'pcb' },
  runMode: { status: 'observed', mode: 'offline' },
  cli: { status: 'observed', connected: true, version_match: true },
  extension: { status: 'observed', complete: true, recognized: true, dashboard_callback_registered: true },
};

test('compatible host API handshake enables capture-backed candidates but never writeback', () => {
  const preflight = buildHostPreflight(compatibleInputs);
  assert.equal(preflight.schema_version, 'pcb-agent-host-preflight/2');
  assert.deepEqual(preflight.host_api, { status: 'compatible', reason: null });
  assert.equal(preflight.read_ready, true);
  assert.equal(preflight.candidate_ready, true);
  assert.equal(preflight.writeback_ready, false);
});

test('missing, disconnected, and mismatched host API handshakes fail closed with recovery steps', () => {
  const missing = buildHostPreflight({ ...compatibleInputs, cli: { status: 'unknown' } });
  assert.equal(missing.host_api.status, 'unknown');
  assert.equal(missing.read_ready, false);
  assert.equal(missing.candidate_ready, false);
  assert.ok(missing.next_steps.includes('authenticate_kernel_then_check_host_api'));

  const disconnected = buildHostPreflight({ ...compatibleInputs, cli: { ...compatibleInputs.cli, connected: false } });
  assert.equal(disconnected.host_api.reason, 'eda_cli_disconnected');
  assert.equal(disconnected.candidate_ready, false);
  assert.ok(disconnected.next_steps.includes('restore_eda_cli_connection_then_check_host_api'));

  const mismatched = buildHostPreflight({ ...compatibleInputs, cli: { ...compatibleInputs.cli, version_match: false } });
  assert.equal(mismatched.host_api.reason, 'eda_api_version_mismatch');
  assert.equal(mismatched.read_ready, false);
  assert.equal(mismatched.candidate_ready, false);
  assert.ok(mismatched.next_steps.includes('align_extension_and_eda_api_versions_then_reread'));
});

test('host API recovery invalidates stale state and requests a full recapture', () => {
  const unavailable = resolveHostApiHandshake({ status: 'observed', connected: true, version_match: false });
  const compatible = resolveHostApiHandshake(compatibleInputs.cli);
  assert.deepEqual(hostApiHandshakeTransition(compatible, unavailable), { invalidate: true, recapture: false });
  assert.deepEqual(hostApiHandshakeTransition(unavailable, compatible), { invalidate: true, recapture: true });
  assert.deepEqual(hostApiHandshakeTransition(compatible, compatible), { invalidate: false, recapture: false });
});
