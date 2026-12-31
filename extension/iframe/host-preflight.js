const VALID_MODES = new Set(['offline', 'half_offline', 'online']);

function hasObservedCapture(capture) {
  return capture?.status === 'observed' && capture.project_selected === true &&
    capture.current_document_selected === true;
}

function pushUnique(list, value) {
  if (!list.includes(value)) list.push(value);
}

export function resolveHostApiHandshake(cli) {
  if (cli?.status !== 'observed') return { status: 'unknown', reason: 'host_api_handshake_unavailable' };
  if (cli.connected !== true) return { status: 'disconnected', reason: 'eda_cli_disconnected' };
  if (cli.version_match !== true) return { status: 'incompatible', reason: 'eda_api_version_mismatch' };
  return { status: 'compatible', reason: null };
}

export function hostApiHandshakeTransition(previous, current) {
  const wasCompatible = previous?.status === 'compatible';
  const isCompatible = current?.status === 'compatible';
  return {
    invalidate: !isCompatible || !wasCompatible,
    recapture: isCompatible && !wasCompatible,
  };
}

export function buildHostPreflight({ hostTransport, capture, runMode, cli, extension } = {}) {
  const reasons = [];
  const nextSteps = [];
  const captureReady = hasObservedCapture(capture);
  const pcbReady = captureReady && capture.document_type === 'pcb';
  const transportReady = hostTransport?.status === 'connected';
  const mode = runMode?.status === 'observed' && VALID_MODES.has(runMode.mode)
    ? runMode.mode : null;
  const hostApi = resolveHostApiHandshake(cli);
  const chunkedIpc = ['supported', 'unsupported'].includes(hostTransport?.chunked_ipc)
    ? hostTransport.chunked_ipc : 'unknown';
  const localModeReady = mode === 'offline' || mode === 'half_offline';
  const cliReady = cli?.status === 'observed';
  const extensionReady = extension?.status === 'observed' && extension.complete === true &&
    extension.recognized === true && extension.dashboard_callback_registered === true;

  if (!captureReady) pushUnique(reasons, 'current_document_not_observed');
  if (captureReady && !pcbReady) pushUnique(reasons, 'current_document_not_pcb');
  if (!transportReady) pushUnique(reasons, 'kernel_transport_not_authenticated');
  if (hostApi.status !== 'compatible') pushUnique(reasons, hostApi.reason);
  if (!extensionReady) pushUnique(reasons, 'extension_registration_not_confirmed');
  if (!mode) pushUnique(reasons, 'run_mode_not_observed');
  else if (mode === 'online') pushUnique(reasons, 'online_mode_blocks_isolated_workflow');

  const readReady = captureReady && hostApi.status === 'compatible';
  const candidateReady = readReady && pcbReady && transportReady && cliReady && extensionReady && localModeReady;
  const writebackReady = false;

  if (!captureReady && hostApi.status === 'compatible') pushUnique(nextSteps, 'open_and_select_project_then_refresh');
  if (readReady && !pcbReady) pushUnique(nextSteps, 'select_pcb_document_then_refresh');
  if (!transportReady) pushUnique(nextSteps, 'authenticate_local_kernel');
  else if (chunkedIpc === 'unsupported') pushUnique(nextSteps, 'restart_local_kernel_for_chunked_ipc');
  else if (chunkedIpc === 'unknown') pushUnique(nextSteps, 'reconnect_to_refresh_kernel_capabilities');
  if (hostApi.status === 'unknown') pushUnique(nextSteps, 'authenticate_kernel_then_check_host_api');
  else if (hostApi.status === 'disconnected') pushUnique(nextSteps, 'restore_eda_cli_connection_then_check_host_api');
  else if (hostApi.status === 'incompatible') pushUnique(nextSteps, 'align_extension_and_eda_api_versions_then_reread');
  if (!extensionReady) pushUnique(nextSteps, 'repair_extension_registration_then_rerun_check');
  if (!mode) pushUnique(nextSteps, 'observe_eda_run_mode');
  else if (!localModeReady) pushUnique(nextSteps, 'use_user_selected_offline_isolated_session');
  pushUnique(nextSteps, 'keep_native_writeback_disabled_until_trusted_copy_binding');

  return {
    schema_version: 'pcb-agent-host-preflight/3',
    status: candidateReady ? 'candidate_ready' : readReady ? 'read_ready' : 'blocked',
    read_ready: readReady,
    candidate_ready: candidateReady,
    writeback_ready: writebackReady,
    host_api: hostApi,
    kernel_capabilities: { chunked_ipc: chunkedIpc },
    reasons,
    next_steps: nextSteps,
    evidence: {
      capture: capture?.status || 'unknown',
      document_type: capture?.document_type || 'unknown',
      kernel_transport: hostTransport?.status || 'unknown',
      cli: cli?.status || 'unknown',
      extension_registry: extension?.status || 'unknown',
      run_mode: mode || 'unknown',
    },
  };
}

export function summarizeChunkedIpcCapability(preflight) {
  const status = ['supported', 'unsupported'].includes(preflight?.kernel_capabilities?.chunked_ipc)
    ? preflight.kernel_capabilities.chunked_ipc : 'unknown';
  return {
    status,
    text: status === 'supported' ? '已支持'
      : status === 'unsupported' ? '不支持，大于 1 MiB 的任务将拒绝且不发送分块'
        : '未知，能力握手尚未确认',
    recovery_step: status === 'unsupported' ? 'restart_local_kernel_for_chunked_ipc'
      : preflight?.next_steps?.includes('reconnect_to_refresh_kernel_capabilities')
        ? 'reconnect_to_refresh_kernel_capabilities' : null,
  };
}
