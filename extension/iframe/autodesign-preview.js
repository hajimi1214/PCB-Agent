const SVG_NS = 'http://www.w3.org/2000/svg';
const WIDTH = 720;
const HEIGHT = 460;
const MARGIN = 36;
const MAX_COORDINATE = 1e9;
const COMMON_LAYER_COLORS = new Map([
  ['F.Cu', '#176b87'],
  ['B.Cu', '#a64d79'],
]);
const FALLBACK_COLORS = ['#c56a18', '#45824c', '#6755a5', '#9b3f37'];
const NOTE = '布局/网格候选示意，单位 mm；不访问 EDA、不执行设计修改，也不证明原生 DRC、连通性或制造规则。';
const previewSelections = new WeakMap();

function numberMm(value) {
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === '')) return null;
  const number = Number(value);
  return Number.isFinite(number) && Math.abs(number) <= MAX_COORDINATE ? number : null;
}

function element(documentRef, name, attributes = {}) {
  const node = documentRef.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

function appendText(documentRef, parent, value, attributes = {}) {
  const node = element(documentRef, 'text', attributes);
  node.textContent = value;
  parent.append(node);
  return node;
}

function addBounds(bounds, x, y, radius = 0) {
  if (![x, y, radius].every(Number.isFinite) || radius < 0) return;
  bounds.minX = Math.min(bounds.minX, x - radius);
  bounds.minY = Math.min(bounds.minY, y - radius);
  bounds.maxX = Math.max(bounds.maxX, x + radius);
  bounds.maxY = Math.max(bounds.maxY, y + radius);
}

function componentGeometry(placements) {
  const rows = [];
  for (const placement of Array.isArray(placements) ? placements : []) {
    const center = placement?.center;
    const envelope = placement?.envelope;
    const x = center?.unit === 'mm' ? numberMm(center.x) : null;
    const y = center?.unit === 'mm' ? numberMm(center.y) : null;
    const width = envelope?.unit === 'mm' ? numberMm(envelope.width) : null;
    const height = envelope?.unit === 'mm' ? numberMm(envelope.height) : null;
    if (typeof placement?.reference !== 'string' || x === null || y === null ||
      width === null || height === null || width <= 0 || height <= 0) continue;
    rows.push({ reference: placement.reference, x, y, width, height });
  }
  return rows;
}

function padGeometry(pads) {
  const rows = [];
  for (const pad of Array.isArray(pads) ? pads : []) {
    const x = numberMm(pad?.x_mm);
    const y = numberMm(pad?.y_mm);
    const diameter = numberMm(pad?.diameter_mm);
    if (x === null || y === null || diameter === null || diameter <= 0) continue;
    if (pad.kind === 'npth' || pad.kind === 'tht') {
      const layers = Array.isArray(pad.layers) && pad.layers.length > 0 &&
        pad.layers.every(layer => typeof layer === 'string' && layer.length > 0)
        ? [...new Set(pad.layers)] : null;
      const holeDiameter = numberMm(pad.hole_diameter_mm);
      if (!layers || layers.length !== pad.layers.length || holeDiameter === null || holeDiameter <= 0) continue;
      if (pad.kind === 'npth') {
        if (pad.plated !== false || diameter !== holeDiameter) continue;
      } else if (pad.plated !== true || holeDiameter >= diameter) continue;
      rows.push({ id: typeof pad.id === 'string' ? pad.id : 'unknown', x, y,
        radius: diameter / 2, holeRadius: holeDiameter / 2, layers, kind: pad.kind });
      continue;
    }
    if (typeof pad.layer !== 'string' || !pad.layer || pad.kind !== 'smd') continue;
    rows.push({ id: typeof pad.id === 'string' ? pad.id : 'unknown', x, y,
      radius: diameter / 2, layer: pad.layer, layers: [pad.layer], kind: 'smd' });
  }
  return rows;
}

function obstacleGeometry(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return { board: null, obstacles: [] };
  const boardBounds = value.board_bounds_mm;
  const board = boardBounds && typeof boardBounds === 'object'
    ? Object.fromEntries(['min_x', 'min_y', 'max_x', 'max_y'].map(key => [key, numberMm(boardBounds[key])]))
    : null;
  const validBoard = board && Object.values(board).every(Number.isFinite) &&
    board.min_x < board.max_x && board.min_y < board.max_y ? board : null;
  const rawOutline = value.board_outline_points_mm;
  const boardOutline = Array.isArray(rawOutline) && rawOutline.length >= 3 && rawOutline.length <= 1024
    ? rawOutline.map(point => ({ x: numberMm(point?.x), y: numberMm(point?.y) }))
    : null;
  const validBoardOutline = boardOutline && boardOutline.every(point =>
    Number.isFinite(point.x) && Number.isFinite(point.y)) ? boardOutline : null;
  const rawOutlineHoles = value.board_outline_holes_mm;
  const parsedOutlineHoles = Array.isArray(rawOutlineHoles) && rawOutlineHoles.length <= 1024 &&
    rawOutlineHoles.reduce((total, ring) => total + (Array.isArray(ring) ? ring.length : 4097), 0) <= 4096
    ? rawOutlineHoles.map(ring => Array.isArray(ring) && ring.length >= 3
      ? ring.map(point => ({ x: numberMm(point?.x), y: numberMm(point?.y) })) : null)
    : null;
  const hasOutlineHoles = Object.hasOwn(value, 'board_outline_holes_mm');
  const validBoardOutlineHoles = hasOutlineHoles && validBoardOutline && parsedOutlineHoles &&
    parsedOutlineHoles.every(ring => Array.isArray(ring) && ring.every(point =>
      Number.isFinite(point.x) && Number.isFinite(point.y))) ? parsedOutlineHoles : [];
  const outlineHolesInvalid = hasOutlineHoles &&
    (!validBoardOutline || !parsedOutlineHoles || validBoardOutlineHoles.length !== parsedOutlineHoles.length);
  const supportedKinds = new Set(['cutout', 'hole', 'keepout', 'physical_pad_hole', 'unassigned_pad']);
  const obstacles = [];
  for (const row of Array.isArray(value.obstacles) ? value.obstacles.slice(0, 4096) : []) {
    if (typeof row?.id === 'string' && row.id.startsWith('board-outline:')) continue;
    const rawBounds = row?.bounds_mm;
    const bounds = rawBounds && typeof rawBounds === 'object'
      ? Object.fromEntries(['min_x', 'min_y', 'max_x', 'max_y'].map(key => [key, numberMm(rawBounds[key])]))
      : null;
    const layers = Array.isArray(row?.layers) && row.layers.length > 0 &&
      row.layers.every(layer => typeof layer === 'string' && layer.length > 0) ? row.layers : null;
    if (!bounds || !Object.values(bounds).every(Number.isFinite) ||
      bounds.min_x >= bounds.max_x || bounds.min_y >= bounds.max_y || !layers) continue;
    obstacles.push({
      kind: supportedKinds.has(row.kind) ? row.kind : 'keepout',
      bounds, layers: [...new Set(layers)],
    });
  }
  return { board: outlineHolesInvalid ? null : validBoard,
    boardOutline: outlineHolesInvalid ? null : validBoardOutline,
    boardOutlineHoles: validBoardOutlineHoles,
    obstacles, obstaclesTruncated: value.obstacles_truncated === true };
}

function operationGeometry(operations) {
  const tracks = [];
  const vias = [];
  for (const operation of Array.isArray(operations) ? operations : []) {
    if (operation?.type === 'track.create' && typeof operation.layer === 'string') {
      const x1 = numberMm(operation.start_mm?.x);
      const y1 = numberMm(operation.start_mm?.y);
      const x2 = numberMm(operation.end_mm?.x);
      const y2 = numberMm(operation.end_mm?.y);
      const width = numberMm(operation.width_mm);
      if (x1 !== null && y1 !== null && x2 !== null && y2 !== null && width !== null && width > 0) {
        tracks.push({ x1, y1, x2, y2, width, layer: operation.layer });
      }
    } else if (operation?.type === 'via.candidate') {
      const x = numberMm(operation.center_mm?.x);
      const y = numberMm(operation.center_mm?.y);
      const diameter = numberMm(operation.diameter_mm);
      if (x !== null && y !== null && diameter !== null && diameter > 0) {
        vias.push({ x, y, radius: diameter / 2, fromLayer: operation.from_layer, toLayer: operation.to_layer });
      }
    }
  }
  return { tracks, vias };
}

function routedBranchCount(routing) {
  return Array.isArray(routing?.routes)
    ? routing.routes.filter(route => route?.status === 'routed').length
    : 0;
}

function metricText(value, integer = false) {
  if ((typeof value !== 'number' && typeof value !== 'string') ||
    (typeof value === 'string' && value.trim() === '')) return '未知';
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || (integer && !Number.isInteger(numeric))) return '未知';
  return String(value).trim();
}

function candidateComparison(documentRef, candidates, previewCandidateId, onPreview) {
  if (candidates.length < 2) return null;
  const table = documentRef.createElement('table');
  table.setAttribute('class', 'autodesign-candidate-comparison');
  table.setAttribute('aria-label', '自动设计候选指标并排比较');
  const head = documentRef.createElement('thead');
  const headerRow = documentRef.createElement('tr');
  const metricHeader = documentRef.createElement('th');
  metricHeader.setAttribute('scope', 'col');
  metricHeader.textContent = '指标';
  headerRow.append(metricHeader);
  candidates.forEach(candidate => {
    const header = documentRef.createElement('th');
    const id = typeof candidate?.placement_candidate_id === 'string'
      ? candidate.placement_candidate_id
      : '';
    header.setAttribute('scope', 'col');
    if (id) {
      header.setAttribute('title', id);
      header.setAttribute('aria-label', `候选 ${id}`);
    }
    header.textContent = id ? `候选 ${id.slice(0, 12)}` : '候选 ID 未知';
    headerRow.append(header);
  });
  head.append(headerRow);
  table.append(head);

  const metrics = [
    ['估算走线长度（mm）', candidate => metricText(candidate?.routing?.summary?.length_mm_estimate)],
    ['过孔数', candidate => metricText(candidate?.routing?.summary?.via_count, true)],
    ['走线转弯数', candidate => metricText(candidate?.routing?.summary?.bend_count, true)],
    ['协商拥塞惩罚（算法成本）', candidate => metricText(candidate?.routing?.summary?.negotiated_congestion_penalty, true)],
    ['HPWL 布局目标（mm）', candidate => metricText(candidate?.placement_objectives?.hpwl)],
    ['拓扑/指定组跨度目标（mm）', candidate => metricText(candidate?.placement_objectives?.functional_group_spread)],
    ['位姿移动目标（mm）', candidate => metricText(candidate?.placement_objectives?.movement_from_current)],
    ['布局分散目标（mm）', candidate => metricText(candidate?.placement_objectives?.placement_spread)],
  ];
  const body = documentRef.createElement('tbody');
  for (const [label, readValue] of metrics) {
    const row = documentRef.createElement('tr');
    const heading = documentRef.createElement('th');
    heading.setAttribute('scope', 'row');
    heading.textContent = label;
    row.append(heading);
    for (const candidate of candidates) {
      const cell = documentRef.createElement('td');
      cell.textContent = readValue(candidate);
      row.append(cell);
    }
    body.append(row);
  }
  table.append(body);
  const foot = documentRef.createElement('tfoot');
  const previewRow = documentRef.createElement('tr');
  const previewHeading = documentRef.createElement('th');
  previewHeading.setAttribute('scope', 'row');
  previewHeading.textContent = '只读布局预览';
  previewRow.append(previewHeading);
  for (const candidate of candidates) {
    const cell = documentRef.createElement('td');
    const id = typeof candidate?.placement_candidate_id === 'string'
      ? candidate.placement_candidate_id : '';
    const button = documentRef.createElement('button');
    button.setAttribute('type', 'button');
    button.className = 'secondary';
    button.textContent = id && id === previewCandidateId ? '当前预览' : '仅预览此候选';
    button.disabled = !id || id === previewCandidateId;
    if (id && id !== previewCandidateId) button.addEventListener('click', () => onPreview(id));
    cell.append(button);
    previewRow.append(cell);
  }
  foot.append(previewRow);
  table.append(foot);

  const note = documentRef.createElement('p');
  note.textContent = '仅显示结果实际提供的估算指标；未知不表示 0，候选顺序不代表排名或推荐。预览按钮只切换只读布局示意，不改变算法选中候选或写回计划。';
  const section = documentRef.createElement('section');
  section.setAttribute('aria-label', '自动设计候选比较');
  section.append(table, note);
  return section;
}

function layerColors(layers) {
  const colors = new Map(COMMON_LAYER_COLORS);
  let fallbackIndex = 0;
  for (const layer of layers) {
    if (!colors.has(layer)) {
      const color = FALLBACK_COLORS[fallbackIndex] || `hsl(${(fallbackIndex * 137.508) % 360} 62% 42%)`;
      colors.set(layer, color);
      fallbackIndex += 1;
    }
  }
  return colors;
}

function clearWithMessage(container, documentRef, status, message) {
  const note = documentRef.createElement('p');
  note.textContent = `${message} ${NOTE}`;
  container.replaceChildren(note);
  return { status, componentCount: 0, branchCount: 0 };
}

/** Render only the selected autodesign candidate's explicit millimeter geometry. */
export function renderAutodesignPreview(container, result, onPreviewCandidate = null) {
  const documentRef = container?.ownerDocument || globalThis.document;
  if (!container || typeof container.replaceChildren !== 'function' || !documentRef?.createElementNS) {
    return { status: 'unavailable', componentCount: 0, branchCount: 0 };
  }

  if (!result || typeof result !== 'object') {
    return clearWithMessage(container, documentRef, 'empty', '暂无自动设计候选结果。');
  }
  if (result.schema !== 'pcb-agent-autodesign/1') {
    return clearWithMessage(container, documentRef, 'unavailable', '无法识别自动设计结果格式。');
  }
  if (result.status !== 'candidate' || !result.selected || typeof result.selected !== 'object') {
    return clearWithMessage(container, documentRef, 'empty', '当前结果没有可预览的已选候选。');
  }

  const candidates = Array.isArray(result.candidates) ? result.candidates : [];
  const previousSelection = previewSelections.get(container);
  const preferredId = previousSelection?.result === result
    ? previousSelection.candidateId : result.selected.placement_candidate_id;
  const selected = preferredId && preferredId !== result.selected.placement_candidate_id
    ? candidates.find(candidate => candidate?.placement_candidate_id === preferredId) || result.selected
    : result.selected;
  const alternatePreview = selected !== result.selected;
  if (!alternatePreview) previewSelections.set(container, { result, candidateId: result.selected.placement_candidate_id });
  const components = componentGeometry(selected.placement?.placements);
  const pads = padGeometry(selected.pads);
  const previewGeometrySource = alternatePreview && !selected.preview_geometry && result.selected.preview_geometry
    ? { board_bounds_mm: result.selected.preview_geometry.board_bounds_mm,
      board_outline_points_mm: result.selected.preview_geometry.board_outline_points_mm,
      board_outline_holes_mm: result.selected.preview_geometry.board_outline_holes_mm, obstacles: [] }
    : selected.preview_geometry;
  const previewGeometry = obstacleGeometry(previewGeometrySource);
  const { tracks, vias } = operationGeometry(selected.operations);
  const branchCount = routedBranchCount(selected.routing);
  const mechanicalHoleCount = pads.filter(pad => pad.kind === 'npth').length;
  if (!components.length && !pads.length && !tracks.length && !vias.length) {
    return clearWithMessage(container, documentRef, 'empty', '已选候选没有可绘制的毫米坐标。');
  }

  const bounds = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const component of components) {
    addBounds(bounds, component.x, component.y);
    bounds.minX = Math.min(bounds.minX, component.x - component.width / 2);
    bounds.minY = Math.min(bounds.minY, component.y - component.height / 2);
    bounds.maxX = Math.max(bounds.maxX, component.x + component.width / 2);
    bounds.maxY = Math.max(bounds.maxY, component.y + component.height / 2);
  }
  for (const pad of pads) addBounds(bounds, pad.x, pad.y, pad.radius);
  if (previewGeometry.board) {
    const board = previewGeometry.board;
    bounds.minX = Math.min(bounds.minX, board.min_x);
    bounds.minY = Math.min(bounds.minY, board.min_y);
    bounds.maxX = Math.max(bounds.maxX, board.max_x);
    bounds.maxY = Math.max(bounds.maxY, board.max_y);
  }
  for (const point of previewGeometry.boardOutline || []) addBounds(bounds, point.x, point.y);
  for (const ring of previewGeometry.boardOutlineHoles || []) {
    for (const point of ring) addBounds(bounds, point.x, point.y);
  }
  for (const obstacle of previewGeometry.obstacles) {
    bounds.minX = Math.min(bounds.minX, obstacle.bounds.min_x);
    bounds.minY = Math.min(bounds.minY, obstacle.bounds.min_y);
    bounds.maxX = Math.max(bounds.maxX, obstacle.bounds.max_x);
    bounds.maxY = Math.max(bounds.maxY, obstacle.bounds.max_y);
  }
  for (const track of tracks) {
    addBounds(bounds, track.x1, track.y1, track.width / 2);
    addBounds(bounds, track.x2, track.y2, track.width / 2);
  }
  for (const via of vias) addBounds(bounds, via.x, via.y, via.radius);

  let spanX = bounds.maxX - bounds.minX;
  let spanY = bounds.maxY - bounds.minY;
  if (!Number.isFinite(spanX) || !Number.isFinite(spanY)) {
    return clearWithMessage(container, documentRef, 'unavailable', '候选坐标范围无法显示。');
  }
  spanX ||= 1;
  spanY ||= 1;
  const scale = Math.min((WIDTH - 2 * MARGIN) / spanX, (HEIGHT - 2 * MARGIN) / spanY);
  const viewWidth = WIDTH;
  const viewHeight = HEIGHT;
  const offsetX = (viewWidth - spanX * scale) / 2;
  const offsetY = (viewHeight - spanY * scale) / 2;
  const projectX = x => offsetX + (x - bounds.minX) * scale;
  const projectY = y => viewHeight - offsetY - (y - bounds.minY) * scale;
  const svg = element(documentRef, 'svg', {
    xmlns: SVG_NS,
    width: viewWidth,
    height: viewHeight,
    viewBox: `0 0 ${viewWidth} ${viewHeight}`,
    role: 'img',
    'aria-labelledby': 'autodesign-preview-title autodesign-preview-desc',
  });
  const title = element(documentRef, 'title', { id: 'autodesign-preview-title' });
  title.textContent = '自动设计已选布局与布线候选预览';
  const description = element(documentRef, 'desc', { id: 'autodesign-preview-desc' });
  description.textContent = ['显示 ', components.length, ' 个器件包络、', pads.length,
    ' 个 Pad（含 ', mechanicalHoleCount, ' 个全层禁布机械孔）、', previewGeometry.obstacles.length,
    ' 个保守 AABB 障碍', previewGeometry.obstaclesTruncated ? '（障碍显示已截断）' : '',
    '、', tracks.length, ' 段毫米走线和 ', vias.length, ' 个过孔候选。', NOTE].join('');
  svg.append(title, description);

  const layers = [...new Set([...pads.flatMap(pad => pad.layers), ...tracks.map(track => track.layer)])];
  const colors = layerColors(layers);
  if (previewGeometry.board) {
    const board = previewGeometry.board;
    if (previewGeometry.boardOutline) {
      if (previewGeometry.boardOutlineHoles.length) {
        const rings = [previewGeometry.boardOutline, ...previewGeometry.boardOutlineHoles];
        const pathData = rings.map(ring => 'M ' + ring.map(point =>
          String(projectX(point.x)) + ' ' + String(projectY(point.y))).join(' L ') + ' Z').join(' ');
        svg.append(element(documentRef, 'path', {
          d: pathData, fill: '#f1f5f9', 'fill-opacity': 0.22, 'fill-rule': 'evenodd',
          'clip-rule': 'evenodd', stroke: '#334155', 'stroke-width': 2,
          'data-board-outline': 'true', 'aria-label': '毫米含孔多边形板框轮廓',
        }));
      } else {
        svg.append(element(documentRef, 'polygon', {
          points: previewGeometry.boardOutline.map(point =>
            String(projectX(point.x)) + ',' + String(projectY(point.y))).join(' '),
          fill: '#f1f5f9', 'fill-opacity': 0.22, stroke: '#334155', 'stroke-width': 2,
          'data-board-outline': 'true', 'aria-label': '毫米多边形板框轮廓',
        }));
      }
    } else {
      svg.append(element(documentRef, 'rect', {
        x: projectX(board.min_x), y: projectY(board.max_y),
        width: (board.max_x - board.min_x) * scale,
        height: (board.max_y - board.min_y) * scale,
        fill: 'none', stroke: '#334155', 'stroke-width': 2,
        'data-board-outline': 'true', 'aria-label': '毫米板框范围',
      }));
    }
  }
  const obstacleStyles = {
    cutout: { fill: '#f8dddd', stroke: '#a62323', label: '板框切除区域' },
    hole: { fill: '#f8dddd', stroke: '#a62323', label: '机械孔保守障碍' },
    physical_pad_hole: { fill: '#f8dddd', stroke: '#a62323', label: 'Pad 机械孔保守障碍' },
    unassigned_pad: { fill: '#e8dff4', stroke: '#6755a5', label: '未分配 Pad 保守障碍' },
    keepout: { fill: '#fdebcf', stroke: '#a35b00', label: '禁布区/物理区保守障碍' },
  };
  for (const obstacle of previewGeometry.obstacles) {
    const style = obstacleStyles[obstacle.kind];
    const box = obstacle.bounds;
    svg.append(element(documentRef, 'rect', {
      x: projectX(box.min_x), y: projectY(box.max_y),
      width: (box.max_x - box.min_x) * scale,
      height: (box.max_y - box.min_y) * scale,
      fill: style.fill, 'fill-opacity': 0.28,
      stroke: style.stroke, 'stroke-width': 1.5, 'stroke-dasharray': '5 3',
      'data-obstacle-kind': obstacle.kind,
      'data-layers': obstacle.layers.join(','),
      'aria-label': style.label + '，AABB，层 ' + obstacle.layers.join('、'),
    }));
  }
  for (const track of tracks) {
    svg.append(element(documentRef, 'line', {
      x1: projectX(track.x1), y1: projectY(track.y1),
      x2: projectX(track.x2), y2: projectY(track.y2),
      stroke: colors.get(track.layer),
      'stroke-width': Math.max(1.25, track.width * scale),
      'stroke-linecap': 'round',
      'data-layer': track.layer,
      'aria-label': `${track.layer} 走线候选`,
    }));
  }
  for (const component of components) {
    const x = projectX(component.x - component.width / 2);
    const y = projectY(component.y + component.height / 2);
    svg.append(element(documentRef, 'rect', {
      x, y, width: component.width * scale, height: component.height * scale,
      fill: '#e8edf1', stroke: '#334155', 'stroke-width': 1.5,
      'aria-label': `${component.reference} 器件包络`,
    }));
    appendText(documentRef, svg, component.reference, {
      x: projectX(component.x), y: projectY(component.y),
      'text-anchor': 'middle', 'dominant-baseline': 'central', fill: '#17212b',
      'font-size': 12,
    });
  }
  for (const pad of pads) {
    const circle = {
      cx: projectX(pad.x), cy: projectY(pad.y), r: Math.max(2.5, pad.radius * scale),
      'data-kind': pad.kind,
    };
    if (pad.kind === 'smd') {
      svg.append(element(documentRef, 'circle', {
        ...circle, fill: colors.get(pad.layer), stroke: '#ffffff', 'stroke-width': 1,
        'data-layer': pad.layer, 'aria-label': 'Pad ' + pad.id + '，' + pad.layer,
      }));
    } else if (pad.kind === 'tht') {
      svg.append(element(documentRef, 'circle', {
        ...circle, fill: '#d8af63', stroke: '#604513', 'stroke-width': 1.5,
        'data-layers': pad.layers.join(','),
        'aria-label': 'Pad ' + pad.id + '，镀通层 ' + pad.layers.join('、') + '，孔径 ' +
          (pad.holeRadius * 2) + ' mm',
      }));
      svg.append(element(documentRef, 'circle', {
        cx: circle.cx, cy: circle.cy, r: Math.max(1.5, pad.holeRadius * scale),
        fill: '#ffffff', stroke: '#604513', 'stroke-width': 1,
        'data-kind': 'tht-drill', 'aria-label': 'Pad ' + pad.id + ' 钻孔',
      }));
    } else {
      svg.append(element(documentRef, 'circle', {
        ...circle, fill: '#f8dddd', stroke: '#a62323', 'stroke-width': 2,
        'stroke-dasharray': '4 2', 'data-layers': pad.layers.join(','),
        'aria-label': 'NPTH ' + pad.id + '，全活动铜层机械禁布，孔径 ' +
          (pad.holeRadius * 2) + ' mm',
      }));
      svg.append(element(documentRef, 'line', {
        x1: circle.cx - circle.r * 0.7, y1: circle.cy - circle.r * 0.7,
        x2: circle.cx + circle.r * 0.7, y2: circle.cy + circle.r * 0.7,
        stroke: '#a62323', 'stroke-width': 1.5, 'data-kind': 'npth-mark',
      }));
      svg.append(element(documentRef, 'line', {
        x1: circle.cx - circle.r * 0.7, y1: circle.cy + circle.r * 0.7,
        x2: circle.cx + circle.r * 0.7, y2: circle.cy - circle.r * 0.7,
        stroke: '#a62323', 'stroke-width': 1.5, 'data-kind': 'npth-mark',
      }));
    }
  }
  for (const via of vias) {
    svg.append(element(documentRef, 'circle', {
      cx: projectX(via.x), cy: projectY(via.y), r: Math.max(3, via.radius * scale),
      fill: '#f8d775', stroke: '#6b4b00', 'stroke-width': 1.5,
      'aria-label': `过孔候选 ${via.fromLayer || '未知层'} 至 ${via.toLayer || '未知层'}`,
    }));
  }
  layers.forEach((layer, index) => {
    const y = viewHeight - 12 - index * 18;
    svg.append(element(documentRef, 'circle', { cx: 14, cy: y - 4, r: 4, fill: colors.get(layer) }));
    appendText(documentRef, svg, layer, { x: 24, y, fill: '#334155', 'font-size': 12 });
  });

  const note = documentRef.createElement('p');
  const missingTracks = branchCount > 0 && tracks.length === 0;
  const grouping = result.placement_grouping;
  let groupingNote = '';
  if (grouping?.basis === 'observed_pcb_ir_net_membership' &&
    grouping.semantic_function_inferred === false) {
    if (grouping.status === 'derived' && Number.isInteger(grouping.cluster_count) && grouping.cluster_count > 0) {
      groupingNote = `布局使用 ${grouping.cluster_count} 个输入模型声明的 PCB-IR 连通簇作为软目标；未作器件功能分类或电气连通验收。`;
    } else if (grouping.status === 'omitted') {
      groupingNote = 'PCB-IR 连通簇软目标因规模限制跳过；硬约束未放宽。';
    }
  }
  note.textContent = [alternatePreview ? '只读预览候选：' : '已选候选：', components.length, ' 个器件包络、', pads.length,
    ' 个 Pad（含 ', mechanicalHoleCount, ' 个全层禁布机械孔）、', branchCount, ' 条已布分支。',
    previewGeometry.obstaclesTruncated ? '预览障碍数量已达上限。' : ''].join('') +
    (missingTracks ? '结果未提供可用的毫米走线操作，路径未绘制。' : '') +
    (alternatePreview ? '仅供布局对照，不改变算法选中候选或写回计划；此候选未提供的路径/障碍不会推测绘制。' : '') +
    (vias.length ? ` ${vias.length} 个过孔为候选位置。` : '') +
    (groupingNote ? ` ${groupingNote}` : '') + ` ${NOTE}`;
  const comparison = candidateComparison(documentRef, candidates, selected.placement_candidate_id, candidateId => {
    previewSelections.set(container, { result, candidateId });
    if (typeof onPreviewCandidate === 'function') onPreviewCandidate(candidateId);
    renderAutodesignPreview(container, result, onPreviewCandidate);
  });
  container.replaceChildren(...(comparison ? [svg, comparison, note] : [svg, note]));
  return { status: 'rendered', componentCount: components.length, branchCount };
}
