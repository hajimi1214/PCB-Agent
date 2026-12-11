import { collectBoardOutlines } from './board-outline-preview.js';

const LENGTH_UNITS = new Set(['mm', 'mil', '10mil', 'um', 'inch']);
const LIMITATIONS = [
  'user_supplied_unit_not_eda_verified',
  'single_outline_primitive_only',
  'holes_not_inferred_from_other_primitives',
  'polygon_topology_to_be_validated_by_kernel',
];

/** Candidate requests use the caller's explicit unit; native Polygon coordinates do not prove it. */
export function buildCapturedBoardOutlineAreaInputs(snapshot, { unit } = {}) {
  const result = { status: 'unknown', rows: [], skipped: [] };
  if (!unit) return { ...result, reason: 'unit_required' };
  if (!LENGTH_UNITS.has(unit)) return { ...result, reason: 'unit_unsupported' };

  const model = collectBoardOutlines(snapshot);
  if (model.status !== 'ready') {
    return { ...result, reason: model.reason,
      skipped: model.skipped.map(row => ({
        primitiveId: row.primitiveId?.status === 'observed' ? row.primitiveId.value : null,
        reason: row.reason,
      })),
    };
  }
  const boardId = snapshot.board?.status === 'observed' && snapshot.board.value?.identity?.status === 'observed'
    ? snapshot.board.value.identity.value : null;
  const pcbId = snapshot.currentDocument?.value?.uuid;
  if (typeof boardId !== 'string' || !boardId || typeof pcbId !== 'string' || !pcbId) {
    return { ...result, reason: 'board_or_pcb_identity_not_observed' };
  }
  const boardPcb = snapshot.board.value?.pcbUuid;
  if (boardPcb?.status === 'observed' && boardPcb.value !== pcbId) {
    return { ...result, reason: 'board_pcb_identity_mismatch' };
  }

  const primitives = snapshot.details.copperPrimitives.filter(row => row?.kind === 'board_outline');
  const ids = new Map();
  for (const row of primitives) {
    if (row.primitiveId?.status === 'observed') {
      const id = row.primitiveId.value;
      ids.set(id, (ids.get(id) || 0) + 1);
    }
  }
  result.skipped = model.skipped.map(row => ({
    primitiveId: row.primitiveId?.status === 'observed' ? row.primitiveId.value : null,
    reason: row.reason,
  }));
  for (const outline of model.outlines) {
    const primitiveId = outline.primitiveId?.status === 'observed' ? outline.primitiveId.value : null;
    if (typeof primitiveId !== 'string' || !primitiveId || ids.get(primitiveId) !== 1) {
      result.skipped.push({ primitiveId, reason: 'outline_primitive_identity_unknown_or_ambiguous' });
      continue;
    }
    const points = outline.points.slice();
    const first = points[0];
    const last = points.at(-1);
    if (first.x === last.x && first.y === last.y) points.pop();
    if (points.length < 3 || points.length > 1024) {
      result.skipped.push({ primitiveId, reason: 'outline_point_count_exceeds_geometry_request_limit' });
      continue;
    }
    result.rows.push({
      primitiveId,
      request: {
        operation: 'area',
        context: { board_id: boardId, frame_id: `native-svg:${pcbId}`, unit },
        polygon: { kind: 'polygon', outer: points.map(point => [String(point.x), String(point.y)]), holes: [] },
      },
      limitationCodes: [...LIMITATIONS],
    });
  }
  return { ...result, status: result.rows.length ? 'ready' : 'unknown',
    ...(result.rows.length ? {} : { reason: 'no_supported_board_outline_inputs' }) };
}
