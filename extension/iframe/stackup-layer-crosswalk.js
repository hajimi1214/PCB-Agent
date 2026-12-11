function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function factValue(fact) {
  return fact?.status === 'observed' ? { known: true, value: fact.value } : {
    known: false,
    reason: typeof fact?.reason === 'string' && fact.reason ? fact.reason : 'field_not_observed',
  };
}

function nativeId(fact) {
  const read = factValue(fact);
  if (!read.known) return read;
  const value = read.value;
  if ((typeof value === 'string' && value.length > 0) ||
      (typeof value === 'number' && Number.isFinite(value))) return { known: true, value };
  return { known: false, reason: 'native_layer_id_invalid' };
}

function isDielectric(row) {
  const values = [row?.kind, row?.layerType]
    .filter(fact => fact?.status === 'observed')
    .map(fact => fact.value);
  return values.some(value => typeof value === 'string' && value.toLowerCase() === 'dielectric');
}

function compareText(stackupFact, boardFact, field) {
  const stackup = factValue(stackupFact);
  const board = factValue(boardFact);
  if (!stackup.known) return { status: 'unknown', reason: `stackup_${field}_${stackup.reason}` };
  if (!board.known) return { status: 'unknown', reason: `board_layer_${field}_${board.reason}` };
  if (typeof stackup.value !== 'string' || stackup.value.length === 0 ||
      typeof board.value !== 'string' || board.value.length === 0) {
    return { status: 'unknown', reason: `${field}_not_nonempty_text` };
  }
  return { status: stackup.value === board.value ? 'match' : 'mismatch', reason: null };
}

function inventoryAvailability(snapshot, boardLayers) {
  const statistic = snapshot?.statistics?.copperLayers;
  if (!Array.isArray(boardLayers)) return { available: false, reason: 'board_layer_inventory_unavailable' };
  if (statistic?.status === 'observed') {
    if (statistic.value?.count > 0 && boardLayers.length === 0) {
      return { available: false, reason: 'editor_layer_rows_missing_from_capture' };
    }
    return { available: true, reason: null };
  }
  if (statistic?.status === 'unknown' && statistic.reason === 'layer_type_or_status_unrecognized') {
    return { available: true, reason: null };
  }
  return {
    available: false,
    reason: statistic?.reason || 'board_layer_inventory_completeness_unknown',
  };
}

/**
 * Match physical stackup rows to editor layer rows by exact native ID only.
 * The result compares raw labels; it does not verify stackup order or DFM.
 */
export function buildStackupLayerCrosswalk(snapshot) {
  const boardLayers = Array.isArray(snapshot?.details?.layers) ? snapshot.details.layers : null;
  const stackupFact = snapshot?.details?.stackup;
  const stackupLayers = stackupFact?.status === 'observed' && Array.isArray(stackupFact.value?.layers?.value)
    ? stackupFact.value.layers.value : null;
  const availability = inventoryAvailability(snapshot, boardLayers);

  if (!stackupLayers) {
    return {
      status: 'unknown',
      reason: stackupFact?.reason || 'physical_stackup_not_observed',
      rows: [],
      summary: { unique: 0, missing: 0, ambiguous: 0, unknown: 0 },
    };
  }

  const boardIds = (boardLayers || []).map(row => nativeId(row?.id));
  const stackupIds = stackupLayers.map(row => nativeId(row?.layerId));
  const boardIdCounts = new Map();
  const stackupIdCounts = new Map();
  for (const id of boardIds) {
    if (id.known) boardIdCounts.set(id.value, (boardIdCounts.get(id.value) || 0) + 1);
  }
  for (const id of stackupIds) {
    if (id.known) stackupIdCounts.set(id.value, (stackupIdCounts.get(id.value) || 0) + 1);
  }
  const boardIdsComplete = boardIds.every(id => id.known);

  const rows = stackupLayers.map((stackupLayer, index) => {
    const id = stackupIds[index];
    const dielectric = isDielectric(stackupLayer);
    let status = 'unknown';
    let reason = id.known ? null : id.reason;
    let boardLayer = null;
    if (id.known && stackupIdCounts.get(id.value) > 1) {
      status = 'ambiguous';
      reason = 'duplicate_physical_stackup_layer_id';
    } else if (id.known) {
      const matches = (boardLayers || []).flatMap((row, rowIndex) =>
        boardIds[rowIndex].known && boardIds[rowIndex].value === id.value ? [{ row, rowIndex }] : []);
      if (matches.length > 1) {
        status = 'ambiguous';
        reason = 'duplicate_editor_layer_id';
      } else if (matches.length === 1) {
        status = 'unique';
        boardLayer = matches[0].row;
      } else if (!availability.available) {
        reason = availability.reason;
      } else if (!boardIdsComplete) {
        reason = 'editor_layer_ids_incomplete';
      } else {
        status = 'missing';
        reason = dielectric ? 'dielectric_has_no_editor_layer_id_match' : 'editor_layer_id_not_found';
      }
    }

    const nameComparison = status === 'unique'
      ? compareText(stackupLayer?.layerName, boardLayer?.name, 'name')
      : { status: 'unknown', reason: 'unique_editor_layer_match_required' };
    const typeComparison = dielectric
      ? { status: 'unknown', reason: 'dielectric_layer_type_not_compared_to_editor_copper_type' }
      : status === 'unique'
        ? compareText(stackupLayer?.layerType, boardLayer?.type, 'type')
        : { status: 'unknown', reason: 'unique_editor_layer_match_required' };

    return {
      stackup_index: index,
      native_id: stackupLayer?.layerId,
      match_status: status,
      reason,
      stackup_layer: stackupLayer,
      editor_layer: boardLayer ? {
        id: boardLayer.id,
        name: boardLayer.name,
        type: boardLayer.type,
        layerStatus: boardLayer.layerStatus,
      } : null,
      name_comparison: nameComparison,
      type_comparison: typeComparison,
    };
  });

  const summary = { unique: 0, missing: 0, ambiguous: 0, unknown: 0 };
  for (const row of rows) summary[row.match_status] += 1;
  return {
    status: rows.every(row => row.match_status === 'unique') ? 'observed' : 'partial',
    reason: null,
    rows,
    summary,
  };
}
