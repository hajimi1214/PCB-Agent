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
