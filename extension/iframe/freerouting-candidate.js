import { canonicalJson, sha256Hex } from './ipc.js';

export const MAX_ROUTING_FILE_BYTES = 650_000;

function bytesToBase64(bytes) {
  const chunks = [];
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    chunks.push(String.fromCharCode(...bytes.subarray(offset, offset + chunkSize)));
  }
  return btoa(chunks.join(''));
}

function decodeBase64(value) {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0 ||
      !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  let binary;
  try {
    binary = atob(value);
  } catch {
    throw new Error('freerouting_candidate_result_invalid');
  }
  if (binary.length < 1 || binary.length > MAX_ROUTING_FILE_BYTES) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

export async function encodeDsnFile(file) {
  if (!file || typeof file.arrayBuffer !== 'function') {
    throw new Error('freerouting_candidate_input_unavailable');
  }
  if (!Number.isSafeInteger(file.size) || file.size < 1 || file.size > MAX_ROUTING_FILE_BYTES) {
    throw new Error('freerouting_candidate_input_limit_exceeded');
  }
  let bytes;
  try {
    bytes = new Uint8Array(await file.arrayBuffer());
  } catch {
    throw new Error('freerouting_candidate_input_unavailable');
  }
  if (bytes.length !== file.size || bytes.length > MAX_ROUTING_FILE_BYTES) {
    throw new Error('freerouting_candidate_input_limit_exceeded');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('freerouting_candidate_input_invalid');
  }
  if (!text.trimStart().startsWith('(pcb')) throw new Error('freerouting_candidate_input_invalid');
  return bytesToBase64(bytes);
}

export async function decodeCandidateSes(result) {
  if (!result || result.schema !== 'pcb-agent-freerouting-candidate/1' ||
      result.status !== 'candidate_ready' || result.algorithm !== 'freerouting_local_cli' ||
      result.eda_written !== false || result.native_drc !== 'not_performed' ||
      result.independent_verification !== 'not_performed' ||
      !Number.isSafeInteger(result.output_bytes) || !/^[0-9a-f]{64}$/.test(result.output_ses_sha256 || '')) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  const bytes = decodeBase64(result.ses_base64);
  if (bytes.length !== result.output_bytes || await sha256Hex(bytes) !== result.output_ses_sha256) {
    throw new Error('freerouting_candidate_result_invalid');
  }
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error('freerouting_candidate_result_invalid');
  }
  if (!text.trimStart().startsWith('(session')) throw new Error('freerouting_candidate_result_invalid');
  return bytes;
}

export async function buildFreeroutingImportGuardPlan(target, result) {
  if (!target || !/^[0-9a-f]{64}$/.test(target.target_sha256 || '') ||
      !result || result.schema !== 'pcb-agent-freerouting-candidate/1' ||
      result.status !== 'candidate_ready' || !/^[0-9a-f]{64}$/.test(result.output_ses_sha256 || '') ||
      !Number.isSafeInteger(result.output_bytes) || result.output_bytes < 1 ||
      result.eda_written !== false || result.native_drc !== 'not_performed' ||
      result.independent_verification !== 'not_performed') {
    throw new Error('freerouting_candidate_result_invalid');
  }
  const digestInput = {
    schema: 'pcb-agent-freerouting-import-attempt/1',
    target_sha256: target.target_sha256,
    candidate_sha256: result.output_ses_sha256,
    candidate_bytes: result.output_bytes,
  };
  return {
    schema: digestInput.schema,
    target,
    candidate_sha256: digestInput.candidate_sha256,
    candidate_bytes: digestInput.candidate_bytes,
    plan_sha256: await sha256Hex(canonicalJson(digestInput)),
  };
}

function observedInventoryCount(snapshot, key, rows) {
  const fact = snapshot?.statistics?.[key];
  return fact?.status === 'observed' && Number.isSafeInteger(fact.value?.count) &&
    fact.value.count === rows.length ? fact.value.count : null;
}

function sortedCanonicalRows(rows) {
  return rows.map(row => canonicalJson(row)).sort();
}

function freeroutingReadbackProjection(snapshot) {
  const details = snapshot?.details;
  const statistics = snapshot?.statistics;
  if (snapshot?.status !== 'observed' || !details || typeof details !== 'object' ||
      !statistics || typeof statistics !== 'object') return { invalid: 'freerouting_readback_snapshot_shape_invalid' };
  const arrayKeys = ['components', 'pads', 'nets', 'layers', 'copperPrimitives',
    'pouredCopperRegions', 'constraintRegions', 'primitiveInventory'];
  if (arrayKeys.some(key => !Array.isArray(details[key]))) return { invalid: 'freerouting_readback_detail_inventory_missing' };
  const componentCount = observedInventoryCount(snapshot, 'components', details.components);
  const padCount = observedInventoryCount(snapshot, 'physicalPads', details.pads);
  const netCount = observedInventoryCount(snapshot, 'nets', details.nets);
  const pourRegionCount = observedInventoryCount(snapshot, 'pouredCopperRegions', details.pouredCopperRegions);
  const constraintCount = observedInventoryCount(snapshot, 'constraintRegions', details.constraintRegions);
  const primitiveCount = observedInventoryCount(snapshot, 'primitiveInventory', details.primitiveInventory);
  if ([componentCount, padCount, netCount, pourRegionCount, constraintCount, primitiveCount].includes(null)) {
    return { invalid: 'freerouting_readback_statistic_inventory_incomplete' };
  }
  const layerIds = new Set();
  const activeCopperLayerIds = new Set();
  for (const layer of details.layers) {
    const id = layer?.id?.status === 'observed' ? layer.id.value : null;
    const type = layer?.type?.status === 'observed' ? layer.type.value : null;
    const status = layer?.layerStatus?.status === 'observed' ? layer.layerStatus.value : null;
    if (!Number.isSafeInteger(id) || layerIds.has(id) ||
        !['SIGNAL', 'PLANE', 'SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK', 'ASSEMBLY', 'OTHER', 'CUSTOM'].includes(type) ||
        ![0, 1, 2].includes(status)) return { invalid: 'freerouting_readback_layer_inventory_invalid' };
    layerIds.add(id);
    if (['SIGNAL', 'PLANE'].includes(type) && status !== 0) activeCopperLayerIds.add(id);
  }
  if (observedInventoryCount(snapshot, 'copperLayers', [...activeCopperLayerIds]) !== activeCopperLayerIds.size) {
    return { invalid: 'freerouting_readback_copper_layer_inventory_incomplete' };
  }
  const primitiveIds = new Set();
  const inventoryRows = details.primitiveInventory;
  for (const row of inventoryRows) {
    if (!row || typeof row.primitiveId !== 'string' || !row.primitiveId || primitiveIds.has(row.primitiveId) ||
        !Number.isSafeInteger(row.layerId) || typeof row.type !== 'string') {
      return { invalid: 'freerouting_readback_primitive_inventory_invalid' };
    }
    primitiveIds.add(row.primitiveId);
  }
  const routeInventoryRows = inventoryRows.filter(row => row.type === 'Via' ||
    (['Line', 'Arc'].includes(row.type) && activeCopperLayerIds.has(row.layerId)));
  const staticInventoryRows = inventoryRows.filter(row => !routeInventoryRows.includes(row));
  const copperPrimitiveIds = new Set();
  const routeCopperRows = [];
  const staticCopperRows = [];
  const boardOutlineCount = details.copperPrimitives.filter(row => row?.kind === 'board_outline').length;
  const copperPourCount = details.copperPrimitives.filter(row => row?.kind === 'copper_pour').length;
  for (const row of details.copperPrimitives) {
    const id = row?.primitiveId?.status === 'observed' ? row.primitiveId.value : null;
    if (typeof row?.kind !== 'string' || typeof id !== 'string' || !id || copperPrimitiveIds.has(id)) {
      return { invalid: 'freerouting_readback_copper_inventory_invalid' };
    }
    copperPrimitiveIds.add(id);
    let isRoute = row.kind === 'via';
    if (row.kind === 'line' || row.kind === 'arc') {
      const layerId = row.layer?.status === 'observed' ? row.layer.value : null;
      if (!Number.isSafeInteger(layerId)) return { invalid: 'freerouting_readback_route_layer_unknown' };
      isRoute = activeCopperLayerIds.has(layerId);
    }
    if (isRoute) routeCopperRows.push(row);
    else staticCopperRows.push(row);
  }
  if (observedInventoryCount(snapshot, 'trackPrimitives', details.copperPrimitives.filter(row =>
    row?.kind === 'line' || row?.kind === 'arc')) !== details.copperPrimitives.filter(row =>
    row?.kind === 'line' || row?.kind === 'arc').length ||
      observedInventoryCount(snapshot, 'vias', details.copperPrimitives.filter(row => row?.kind === 'via')) !==
        details.copperPrimitives.filter(row => row?.kind === 'via').length ||
      observedInventoryCount(snapshot, 'boardOutlines', details.copperPrimitives.filter(row =>
        row?.kind === 'board_outline')) !== boardOutlineCount ||
      observedInventoryCount(snapshot, 'copperPours', details.copperPrimitives.filter(row =>
        row?.kind === 'copper_pour')) !== copperPourCount ||
      routeInventoryRows.length !== routeCopperRows.length ||
      routeInventoryRows.some(row => !copperPrimitiveIds.has(row.primitiveId)) ||
      routeCopperRows.some(row => !routeInventoryRows.some(item => item.primitiveId === row.primitiveId?.value))) {
    return { invalid: 'freerouting_readback_route_inventory_mismatch' };
  }
  const staticNets = details.nets.map(row => ({ name: row?.name ?? null,
    explicitNetClassNames: row?.explicitNetClassNames ?? null }));
  return {
    components: sortedCanonicalRows(details.components),
    pads: sortedCanonicalRows(details.pads),
    nets: sortedCanonicalRows(staticNets),
    layers: sortedCanonicalRows(details.layers),
    pouredCopperRegions: sortedCanonicalRows(details.pouredCopperRegions),
    constraintRegions: sortedCanonicalRows(details.constraintRegions),
    staticCopperPrimitives: sortedCanonicalRows(staticCopperRows),
    staticPrimitiveInventory: sortedCanonicalRows(staticInventoryRows),
    route_primitive_count: routeCopperRows.length,
  };
}

export function verifyFreeroutingImportReadback(beforeSnapshot, afterSnapshot) {
  let before;
  let after;
  try {
    before = freeroutingReadbackProjection(beforeSnapshot);
    after = freeroutingReadbackProjection(afterSnapshot);
  } catch {
    return { status: 'unknown', reason: 'freerouting_readback_inventory_unserializable' };
  }
  if (!before || !after || before.invalid || after.invalid) return { status: 'unknown', reason: before?.invalid || after?.invalid ||
    'freerouting_readback_inventory_incomplete' };
  const beforeRouteCount = before.route_primitive_count;
  const afterRouteCount = after.route_primitive_count;
  delete before.route_primitive_count;
  delete after.route_primitive_count;
  if (canonicalJson(before) !== canonicalJson(after)) {
    return { status: 'fail', reason: 'freerouting_readback_nonrouting_changed',
      route_primitive_count_before: beforeRouteCount, route_primitive_count_after: afterRouteCount };
  }
  return { status: 'pass', reason: null, route_primitive_count_before: beforeRouteCount,
    route_primitive_count_after: afterRouteCount };
}

export async function downloadCandidateSes(result, { documentRef = globalThis.document, urlApi = globalThis.URL } = {}) {
  if (typeof documentRef?.createElement !== 'function' || typeof urlApi?.createObjectURL !== 'function' ||
      typeof urlApi?.revokeObjectURL !== 'function') throw new Error('freerouting_candidate_download_unavailable');
  const bytes = await decodeCandidateSes(result);
  const url = urlApi.createObjectURL(new Blob([bytes], { type: 'application/octet-stream' }));
  try {
    const link = documentRef.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-freerouting-candidate.ses';
    documentRef.body.append(link);
    link.click();
    link.remove();
  } finally {
    setTimeout(() => urlApi.revokeObjectURL(url), 1000);
  }
}
