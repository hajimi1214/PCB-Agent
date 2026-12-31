import assert from 'node:assert/strict';
import test from 'node:test';
import { buildHostPreflight, hostApiHandshakeTransition, resolveHostApiHandshake,
  summarizeChunkedIpcCapability } from './host-preflight.js';

const compatibleInputs = {
  hostTransport: { status: 'connected', chunked_ipc: 'supported' },
  capture: { status: 'observed', project_selected: true, current_document_selected: true, document_type: 'pcb' },
  runMode: { status: 'observed', mode: 'offline' },
  cli: { status: 'observed', connected: true, version_match: true },
  extension: { status: 'observed', complete: true, recognized: true, dashboard_callback_registered: true },
};

test('compatible host API handshake enables capture-backed candidates but never writeback', () => {
  const preflight = buildHostPreflight(compatibleInputs);
  assert.equal(preflight.schema_version, 'pcb-agent-host-preflight/3');
  assert.deepEqual(preflight.host_api, { status: 'compatible', reason: null });
  assert.equal(preflight.read_ready, true);
  assert.equal(preflight.candidate_ready, true);
  assert.equal(preflight.writeback_ready, false);
  assert.equal(preflight.kernel_capabilities.chunked_ipc, 'supported');
});

test('kernel preflight exposes chunked IPC support and exact old-kernel recovery action', () => {
  const unsupported = buildHostPreflight({
    ...compatibleInputs, hostTransport: { status: 'connected', chunked_ipc: 'unsupported' },
  });
  assert.equal(unsupported.kernel_capabilities.chunked_ipc, 'unsupported');
  assert.ok(unsupported.next_steps.includes('restart_local_kernel_for_chunked_ipc'));
  assert.deepEqual(summarizeChunkedIpcCapability(unsupported), {
    status: 'unsupported',
    text: '不支持，大于 1 MiB 的任务将拒绝且不发送分块',
    recovery_step: 'restart_local_kernel_for_chunked_ipc',
  });
  assert.equal(unsupported.candidate_ready, true, 'old kernel still supports small task transport');

  const supported = buildHostPreflight({
    ...compatibleInputs, hostTransport: { status: 'connected', chunked_ipc: 'supported' },
  });
  assert.equal(supported.kernel_capabilities.chunked_ipc, 'supported');
  assert.ok(!supported.next_steps.includes('restart_local_kernel_for_chunked_ipc'));
  assert.deepEqual(summarizeChunkedIpcCapability(supported), {
    status: 'supported', text: '已支持', recovery_step: null,
  });

  const unknown = buildHostPreflight({
    ...compatibleInputs, hostTransport: { status: 'connected', chunked_ipc: 'unknown' },
  });
  assert.deepEqual(summarizeChunkedIpcCapability(unknown), {
    status: 'unknown', text: '未知，能力握手尚未确认',
    recovery_step: 'reconnect_to_refresh_kernel_capabilities',
  });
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
