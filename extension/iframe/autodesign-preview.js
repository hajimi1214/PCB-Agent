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
    if (x === null || y === null || diameter === null || diameter <= 0 ||
      typeof pad?.layer !== 'string' || !pad.layer) continue;
    rows.push({ id: typeof pad.id === 'string' ? pad.id : 'unknown', x, y, radius: diameter / 2, layer: pad.layer });
  }
  return rows;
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
export function renderAutodesignPreview(container, result) {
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

  const selected = result.selected;
  const components = componentGeometry(selected.placement?.placements);
  const pads = padGeometry(selected.pads);
  const { tracks, vias } = operationGeometry(selected.operations);
  const branchCount = routedBranchCount(selected.routing);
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
  description.textContent = `显示 ${components.length} 个器件包络、${pads.length} 个 Pad、${tracks.length} 段毫米走线和 ${vias.length} 个过孔候选。${NOTE}`;
  svg.append(title, description);

  const layers = [...new Set([...pads.map(pad => pad.layer), ...tracks.map(track => track.layer)])];
  const colors = layerColors(layers);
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
    svg.append(element(documentRef, 'circle', {
      cx: projectX(pad.x), cy: projectY(pad.y), r: Math.max(2.5, pad.radius * scale),
      fill: colors.get(pad.layer), stroke: '#ffffff', 'stroke-width': 1,
      'data-layer': pad.layer, 'aria-label': `Pad ${pad.id}，${pad.layer}`,
    }));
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
  note.textContent = `已选候选：${components.length} 个器件包络、${pads.length} 个 Pad、${branchCount} 条已布分支。` +
    (missingTracks ? '结果未提供可用的毫米走线操作，路径未绘制。' : '') +
    (vias.length ? ` ${vias.length} 个过孔为候选位置。` : '') + ` ${NOTE}`;
  container.replaceChildren(svg, note);
  return { status: 'rendered', componentCount: components.length, branchCount };
}
