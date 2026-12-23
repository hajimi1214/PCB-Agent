const VALID_MODES = new Set(['offline', 'half_offline', 'online']);

function hasObservedCapture(capture) {
  return capture?.status === 'observed' && capture.project_selected === true &&
    capture.current_document_selected === true;
}

function pushUnique(list, value) {
  if (!list.includes(value)) list.push(value);
}

export function buildHostPreflight({ hostTransport, capture, runMode, cli, extension } = {}) {
  const reasons = [];
  const nextSteps = [];
  const captureReady = hasObservedCapture(capture);
  const pcbReady = captureReady && capture.document_type === 'pcb';
  const transportReady = hostTransport?.status === 'connected';
  const mode = runMode?.status === 'observed' && VALID_MODES.has(runMode.mode)
    ? runMode.mode : null;
  const localModeReady = mode === 'offline' || mode === 'half_offline';
  const cliReady = cli?.status === 'observed';
  const extensionReady = extension?.status === 'observed' && extension.complete === true &&
    extension.recognized === true && extension.dashboard_callback_registered === true;

  if (!captureReady) pushUnique(reasons, 'current_document_not_observed');
  if (captureReady && !pcbReady) pushUnique(reasons, 'current_document_not_pcb');
  if (!transportReady) pushUnique(reasons, 'kernel_transport_not_authenticated');
  if (!cliReady) pushUnique(reasons, 'eda_cli_status_not_observed');
  if (!extensionReady) pushUnique(reasons, 'extension_registration_not_confirmed');
  if (!mode) pushUnique(reasons, 'run_mode_not_observed');
  else if (mode === 'online') pushUnique(reasons, 'online_mode_blocks_isolated_workflow');

  const readReady = captureReady;
  const candidateReady = readReady && pcbReady && transportReady && cliReady && extensionReady && localModeReady;
  const writebackReady = false;

  if (!readReady) pushUnique(nextSteps, 'open_and_select_project_then_refresh');
  if (readReady && !pcbReady) pushUnique(nextSteps, 'select_pcb_document_then_refresh');
  if (!transportReady) pushUnique(nextSteps, 'authenticate_local_kernel');
  if (!cliReady || !extensionReady) pushUnique(nextSteps, 'repair_extension_registration_then_rerun_check');
  if (!mode) pushUnique(nextSteps, 'observe_eda_run_mode');
  else if (!localModeReady) pushUnique(nextSteps, 'use_user_selected_offline_isolated_session');
  pushUnique(nextSteps, 'keep_native_writeback_disabled_until_trusted_copy_binding');

  return {
    schema_version: 'pcb-agent-host-preflight/1',
    status: candidateReady ? 'candidate_ready' : readReady ? 'read_ready' : 'blocked',
    read_ready: readReady,
    candidate_ready: candidateReady,
    writeback_ready: writebackReady,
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
