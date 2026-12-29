const COPPER_LAYER_TYPES = new Set(['SIGNAL', 'PLANE']);
const CAPTURE_LAYER_TYPES = new Set([
  'SIGNAL', 'PLANE', 'SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK', 'ASSEMBLY', 'OTHER', 'CUSTOM',
]);
const JOB_STATES = new Set(['queued', 'running', 'completed', 'canceled', 'failed']);
const SAFE_ERROR_CODE = /^(?:[A-Z][A-Z0-9_]{0,63}|[a-z][a-z0-9_]{0,63})$/;
const SAFE_JOB_ID = /^[A-Za-z0-9_-]{1,128}$/;

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isDenseArray(value) {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index += 1) {
    if (!Object.hasOwn(value, index)) return false;
  }
  return true;
}

function isObservedFact(value) {
  return isRecord(value) && value.status === 'observed' && value.reason === null;
}

function isNetName(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 1024 &&
    value.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(value);
}

function isSafeErrorCode(value) {
  return typeof value === 'string' && SAFE_ERROR_CODE.test(value);
}

function safeExternalErrorCode(error) {
  return isSafeErrorCode(error?.code) ? error.code : 'native_routing_api_failed';
}

function getDocumentMethod(api, methodName) {
  let document;
  let method;
  try {
    document = api?.pcb_Document;
    method = document?.[methodName];
  } catch {
    throw fail('native_routing_api_unavailable');
  }
  if (!isRecord(document) || typeof method !== 'function') {
    throw fail('native_routing_api_unavailable');
  }
  return { document, method };
}

async function invokeDocumentMethod(api, methodName, args) {
  const target = getDocumentMethod(api, methodName);
  try {
    return await target.method.apply(target.document, args);
  } catch (error) {
    throw fail(safeExternalErrorCode(error));
  }
}

function validateJobId(jobId) {
  if (typeof jobId !== 'string' || !SAFE_JOB_ID.test(jobId)) {
    throw fail('native_routing_job_id_invalid');
  }
}

export function nativeRoutingSaveEligible(status) {
  return isRecord(status) && status.state === 'completed' && status.partial === false;
}

function validateNativeRoutingRequest(request) {
  const expectedKeys = ['RoutingNets', 'existingPrimitiveMode', 'layers', 'optimization'];
  if (!isRecord(request) || Object.keys(request).sort().join(',') !== expectedKeys.join(',') ||
    request.existingPrimitiveMode !== 'keep' || request.optimization !== 1 ||
    !isDenseArray(request.RoutingNets) || request.RoutingNets.length === 0 ||
    request.RoutingNets.length > 1000 || !request.RoutingNets.every(isNetName) ||
    new Set(request.RoutingNets).size !== request.RoutingNets.length ||
    !isDenseArray(request.layers) || request.layers.length === 0 || request.layers.length > 256 ||
    !request.layers.every(layerId => Number.isSafeInteger(layerId) && layerId > 0) ||
    new Set(request.layers).size !== request.layers.length) {
    throw fail('native_routing_request_invalid');
  }
  return {
    RoutingNets: [...request.RoutingNets],
    layers: [...request.layers],
    existingPrimitiveMode: 'keep',
    optimization: 1,
  };
}

export function buildNativeRoutingRequest(snapshot, ratlineCapture) {
  if (!isRecord(snapshot) || snapshot.status !== 'observed') {
    throw fail('native_routing_snapshot_unavailable');
  }

  const copperLayerFact = snapshot.statistics?.copperLayers;
  const capturedLayers = snapshot.details?.layers;
  if (!isObservedFact(copperLayerFact) || copperLayerFact.value?.scope !== 'current_pcb_document' ||
    !Number.isSafeInteger(copperLayerFact.value?.count) || copperLayerFact.value.count < 0 ||
    !isDenseArray(capturedLayers)) {
    throw fail('native_routing_layer_inventory_incomplete');
  }

  const layerIds = new Set();
  const enabledCopperLayers = [];
  for (const layer of capturedLayers) {
    if (!isRecord(layer) || !isObservedFact(layer.id) || !Number.isSafeInteger(layer.id.value) ||
      layer.id.value <= 0 || layerIds.has(layer.id.value) || !isObservedFact(layer.type) ||
      !CAPTURE_LAYER_TYPES.has(layer.type.value) || !isObservedFact(layer.layerStatus) ||
      ![0, 1, 2].includes(layer.layerStatus.value)) {
      throw fail('native_routing_layer_inventory_incomplete');
    }
    layerIds.add(layer.id.value);
    if (COPPER_LAYER_TYPES.has(layer.type.value) && layer.layerStatus.value !== 0) {
      enabledCopperLayers.push(layer.id.value);
    }
  }
  if (copperLayerFact.value.count !== enabledCopperLayers.length) {
    throw fail('native_routing_layer_inventory_incomplete');
  }
  if (enabledCopperLayers.length === 0) {
    throw fail('native_routing_no_enabled_copper_layers');
  }

  if (!isRecord(ratlineCapture) || ratlineCapture.status !== 'observed' ||
    ratlineCapture.reason !== null || ratlineCapture.complete !== true || ratlineCapture.truncated !== false ||
    !Number.isSafeInteger(ratlineCapture.total) || ratlineCapture.total < 0 ||
    !isDenseArray(ratlineCapture.rows) || ratlineCapture.total !== ratlineCapture.rows.length ||
    !(ratlineCapture.reportedTotal === null || ratlineCapture.reportedTotal === ratlineCapture.rows.length)) {
    throw fail('native_routing_ratline_capture_incomplete');
  }
  if (ratlineCapture.rows.length === 0) {
    throw fail('native_routing_no_ratlines');
  }

  const nets = [];
  const seenNets = new Set();
  for (const row of ratlineCapture.rows) {
    if (!isRecord(row) || !isNetName(row.net)) {
      throw fail('native_routing_ratline_capture_incomplete');
    }
    if (!seenNets.has(row.net)) {
      seenNets.add(row.net);
      nets.push(row.net);
    }
  }

  return validateNativeRoutingRequest({
    RoutingNets: nets,
    layers: enabledCopperLayers,
    existingPrimitiveMode: 'keep',
    optimization: 1,
  });
}

export async function startNativeRouting(api, request) {
  const safeRequest = validateNativeRoutingRequest(request);
  const handle = await invokeDocumentMethod(api, 'startAutoRouting', [safeRequest]);
  if (!isRecord(handle) || typeof handle.jobId !== 'string' || !SAFE_JOB_ID.test(handle.jobId)) {
    throw fail('native_routing_job_handle_invalid');
  }
  return { jobId: handle.jobId };
}

export async function getNativeRoutingStatus(api, jobId) {
  validateJobId(jobId);
  const status = await invokeDocumentMethod(api, 'getAutoJobStatus', [jobId]);
  if (status === undefined) throw fail('native_routing_job_not_found');
  if (!isRecord(status) || status.jobId !== jobId || !JOB_STATES.has(status.state) ||
    !Number.isSafeInteger(status.progress) || status.progress < 0 || status.progress > 100 ||
    !(status.partial === undefined || typeof status.partial === 'boolean')) {
    throw fail('native_routing_job_status_invalid');
  }

  let error = null;
  if (status.error !== undefined) {
    if (!isRecord(status.error) || typeof status.error.code !== 'string' ||
      typeof status.error.message !== 'string') {
      throw fail('native_routing_job_status_invalid');
    }
    error = { code: safeExternalErrorCode(status.error) };
  }
  return {
    jobId,
    state: status.state,
    progress: status.progress,
    partial: status.partial ?? null,
    error,
  };
}

export async function cancelNativeRouting(api, jobId) {
  validateJobId(jobId);
  const result = await invokeDocumentMethod(api, 'cancelAutoJob', [jobId]);
  if (typeof result !== 'boolean') throw fail('native_routing_cancel_result_invalid');
  return result;
}
