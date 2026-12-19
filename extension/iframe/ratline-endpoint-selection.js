function observedPadCount(pads, primitiveId) {
  if (!Array.isArray(pads)) return 0;
  return pads.filter(pad => pad?.primitiveId?.status === 'observed' &&
    pad.primitiveId.value === primitiveId).length;
}

/** Resolve only a distinct ratline endpoint pair uniquely present in captured Pads. */
export function resolveRatlineEndpointSelection(row, pads) {
  const startId = row?.startId;
  const endId = row?.endId;
  if (typeof startId !== 'string' || !startId || typeof endId !== 'string' || !endId) {
    return { status: 'unknown', reason: 'endpoint_id_unavailable' };
  }
  if (startId === endId) return { status: 'unknown', reason: 'endpoint_ids_not_distinct' };
  if (!Array.isArray(pads)) return { status: 'unknown', reason: 'pad_capture_unavailable' };

  const startMatches = observedPadCount(pads, startId);
  const endMatches = observedPadCount(pads, endId);
  if (startMatches !== 1 || endMatches !== 1) {
    return {
      status: 'unknown',
      reason: startMatches > 1 || endMatches > 1 ? 'endpoint_pad_ambiguous' : 'endpoint_pad_not_uniquely_captured',
    };
  }
  return { status: 'observed', startId, endId, ids: [startId, endId] };
}

export function buildRatlineRoutingPairs(capture, pads) {
  const rows = capture?.rows;
  if (capture?.status !== 'observed' || capture.complete !== true || capture.truncated !== false ||
    !Array.isArray(rows) || rows.length < 1 || rows.length > 1000 || !Array.isArray(pads)) {
    return { status: 'unknown', reason: 'ratline_inventory_incomplete', pairs: [] };
  }
  const seenRatlineIds = new Set();
  const seenPairs = new Set();
  const pairs = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row) ||
      typeof row.primitiveId !== 'string' || !row.primitiveId || row.primitiveId.length > 1024 ||
      typeof row.net !== 'string' || !row.net || row.net.length > 1024 || seenRatlineIds.has(row.primitiveId)) {
      return { status: 'unknown', reason: 'ratline_identity_or_net_invalid', pairs: [] };
    }
    seenRatlineIds.add(row.primitiveId);
    const endpoints = resolveRatlineEndpointSelection(row, pads);
    if (endpoints.status !== 'observed') {
      return { status: 'unknown', reason: endpoints.reason, pairs: [] };
    }
    const pairKey = JSON.stringify([row.net, ...endpoints.ids.slice().sort()]);
    if (seenPairs.has(pairKey)) {
      return { status: 'unknown', reason: 'ratline_endpoint_pair_duplicated', pairs: [] };
    }
    seenPairs.add(pairKey);
    pairs.push({ ratline_id: row.primitiveId, net_name: row.net,
      start_pad_id: endpoints.startId, end_pad_id: endpoints.endId });
  }
  return { status: 'observed', reason: null, pairs };
}

export function ratlineRowsSignature(rows) {
  if (!Array.isArray(rows)) return null;
  const values = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || typeof row.primitiveId !== 'string' ||
      typeof row.net !== 'string' || typeof row.startId !== 'string' || typeof row.endId !== 'string' ||
      typeof row.locked !== 'boolean' || !Number.isFinite(row.start?.x) || !Number.isFinite(row.start?.y) ||
      !Number.isFinite(row.end?.x) || !Number.isFinite(row.end?.y) || !Number.isFinite(row.length)) return null;
    values.push([
      row.primitiveId, row.net, row.startId, row.endId,
      row.start.x, row.start.y, row.end.x, row.end.y, row.length, row.locked,
    ]);
  }
  return JSON.stringify(values);
}
