const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_ABS_VALUE = 1e12;
const NOTE = '按 Polygon 的 SVG 坐标（Y 向下）单独显示；不与器件坐标叠加，不验证板框拓扑、孔洞、DRC 或制造要求。';

/** Interpret only the documented straight-line and unrotated square-corner forms. */
export function parseBoardOutlineSource(fact) {
  if (fact?.status !== 'observed') {
    return { status: 'unknown', reason: fact?.reason || 'polygon_source_not_observed' };
  }
  const source = fact.value;
  if (!Array.isArray(source) || source.length > 8192) {
    return { status: 'unknown', reason: 'polygon_source_invalid' };
  }
  if (source.some(Array.isArray)) {
    return { status: 'unsupported', reason: 'complex_polygon_not_supported' };
  }
  let points;
  let kind;
  let closure;
  const finite = value => typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_ABS_VALUE;
  if (source[0] === 'R') {
    if (source.length !== 7 || !source.slice(1).every(finite)) {
      return { status: 'unknown', reason: 'rectangle_source_invalid' };
    }
    const [, x, y, width, height, rotation, round] = source;
    if (rotation !== 0 || round !== 0) {
      return { status: 'unsupported', reason: 'rotated_or_rounded_rectangle_not_supported' };
    }
    if (!(width > 0 && height > 0)) {
      return { status: 'unknown', reason: 'rectangle_size_invalid' };
    }
    points = [{ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height }];
    kind = 'rectangle';
    closure = 'rectangle';
  } else {
    if (source.some(value => typeof value === 'string' && value !== 'L')) {
      return { status: 'unsupported', reason: 'polygon_command_not_supported' };
    }
    if (!finite(source[0]) || !finite(source[1]) || source[2] !== 'L') {
      return { status: 'unknown', reason: 'linear_polygon_source_invalid' };
    }
    points = [{ x: source[0], y: source[1] }];
    for (let index = 2; index < source.length;) {
      if (source[index] === 'L') index += 1;
      if (!finite(source[index]) || !finite(source[index + 1])) {
        return { status: 'unknown', reason: 'linear_polygon_source_invalid' };
      }
      points.push({ x: source[index], y: source[index + 1] });
      index += 2;
    }
    if (new Set(points.map(point => `${point.x},${point.y}`)).size < 3) {
      return { status: 'unknown', reason: 'polygon_has_fewer_than_three_points' };
    }
    kind = 'linear';
    const first = points[0];
    const last = points.at(-1);
    closure = first.x === last.x && first.y === last.y ? 'explicit' : 'native_auto_close';
  }
  if (!points.every(point => finite(point.x) && finite(point.y))) {
    return { status: 'unknown', reason: 'polygon_coordinate_out_of_range' };
  }
  const xs = points.map(point => point.x);
  const ys = points.map(point => point.y);
  const bounds = { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) };
  if (!(bounds.maxX > bounds.minX && bounds.maxY > bounds.minY)) {
    return { status: 'unknown', reason: 'polygon_bounds_not_renderable' };
  }
  return { status: 'renderable', kind, points, bounds, closure, coordinateSystem: 'svg_y_down' };
}

/** No inferred board area or relationship between separate outline primitives. */
export function collectBoardOutlines(snapshot) {
  const model = { status: 'unknown', outlines: [], skipped: [], total: 0, bounds: null };
  if (snapshot?.status !== 'observed' || snapshot.currentDocument?.status !== 'observed') {
    return { ...model, reason: 'pcb_snapshot_not_observed' };
  }
  if (snapshot.currentDocument.value?.documentType !== 3) {
    return { ...model, reason: 'current_document_not_pcb' };
  }
  const rows = Array.isArray(snapshot.details?.copperPrimitives)
    ? snapshot.details.copperPrimitives.filter(row => row?.kind === 'board_outline') : [];
  model.total = rows.length;
  for (const [sourceIndex, row] of rows.entries()) {
    const parsed = parseBoardOutlineSource(row.polygonSource);
    const outline = { sourceIndex, primitiveId: row.primitiveId, ...parsed };
    if (parsed.status === 'renderable') model.outlines.push(outline);
    else model.skipped.push(outline);
  }
  if (!model.outlines.length) return { ...model, reason: 'no_renderable_board_outline' };
  const bounds = model.outlines.map(outline => outline.bounds);
  model.bounds = {
    minX: Math.min(...bounds.map(bound => bound.minX)), minY: Math.min(...bounds.map(bound => bound.minY)),
    maxX: Math.max(...bounds.map(bound => bound.maxX)), maxY: Math.max(...bounds.map(bound => bound.maxY)),
  };
  return { ...model, status: 'ready' };
}

export function createBoardOutlinePreview({ svg, status, documentRef = globalThis.document }) {
  return {
    render(snapshot) {
      const model = collectBoardOutlines(snapshot);
      svg.replaceChildren();
      svg.setAttribute('viewBox', '0 0 1 1');
      svg.setAttribute('role', 'img');
      svg.setAttribute('aria-label', '已捕获的 PCB 板框 Polygon 独立示意');
      const skipped = model.skipped.length
        ? `跳过 ${model.skipped.length}（${[...new Set(model.skipped.map(row => row.reason))].join('、')}）。` : '';
      if (model.status !== 'ready') {
        status.textContent = `显示 0 / ${model.total} 个板框图元。${skipped}${model.reason}。${NOTE}`;
        return model;
      }
      const { minX, minY, maxX, maxY } = model.bounds;
      const padding = Math.max(maxX - minX, maxY - minY) * 0.05;
      svg.setAttribute('viewBox', [minX - padding, minY - padding, maxX - minX + 2 * padding, maxY - minY + 2 * padding].join(' '));
      for (const outline of model.outlines) {
        const path = documentRef.createElementNS(SVG_NS, 'path');
        path.setAttribute('d', outline.points.map((point, index) => `${index ? 'L' : 'M'} ${point.x} ${point.y}`).join(' ') + ' Z');
        path.setAttribute('fill', 'none');
        path.setAttribute('stroke', '#0c5876');
        path.setAttribute('stroke-width', '1.5');
        path.setAttribute('vector-effect', 'non-scaling-stroke');
        path.setAttribute('data-outline-index', String(outline.sourceIndex));
        svg.append(path);
      }
      const autoClosed = model.outlines.filter(outline => outline.closure === 'native_auto_close').length;
      status.textContent = `显示 ${model.outlines.length} / ${model.total} 个板框图元。${skipped}` +
        (autoClosed ? `${autoClosed} 个按官方 Polygon 语义自动首尾闭合。` : '') + NOTE;
      return model;
    },
  };
}
