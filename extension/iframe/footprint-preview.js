const SVG_NS = 'http://www.w3.org/2000/svg';
const MAX_ABS_VALUE = 1e12;
const MAX_DECIMAL_LENGTH = 48;
const NOTE = '封装局部 mil；X 向右、Y 向下，SVG 直接使用原始旋转值，CAD 角度约定未验证；不代表 PCB 实例或 Pin→Pad 电气绑定。';
const OFFSET_NOTE = '封装局部中心位移参考；不是 Pad 边缘间距、PCB 实例间距、DRC 或制造检查；封装 mil 单位基于当前 API 文档，非真机业务校准。';

function normalizeDecimal(value) {
  let { coefficient, scale } = value;
  while (scale > 0 && coefficient % 10n === 0n) {
    coefficient /= 10n;
    scale -= 1;
  }
  return { coefficient, scale };
}

function decimalFromFact(fact) {
  if (fact?.status !== 'observed') return null;
  let value = fact.value;
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) return null;
    value = String(value);
  }
  if (typeof value !== 'string' || value.length > MAX_DECIMAL_LENGTH) return null;
  const match = /^(-?)(0|[1-9]\d*)(?:\.(\d+))?$/.exec(value);
  if (!match || (match[1] === '-' && match[2] === '0' && !match[3])) return null;
  const fraction = match[3] || '';
  const digits = `${match[2]}${fraction}`;
  return normalizeDecimal({
    coefficient: BigInt(`${match[1]}${digits}`),
    scale: fraction.length,
  });
}

function alignedCoefficients(left, right) {
  const scale = Math.max(left.scale, right.scale);
  return {
    scale,
    left: left.coefficient * (10n ** BigInt(scale - left.scale)),
    right: right.coefficient * (10n ** BigInt(scale - right.scale)),
  };
}

function subtractDecimal(left, right) {
  const aligned = alignedCoefficients(left, right);
  return normalizeDecimal({ coefficient: aligned.left - aligned.right, scale: aligned.scale });
}

function addDecimal(left, right) {
  const aligned = alignedCoefficients(left, right);
  return normalizeDecimal({ coefficient: aligned.left + aligned.right, scale: aligned.scale });
}

function multiplyDecimal(left, right) {
  return normalizeDecimal({
    coefficient: left.coefficient * right.coefficient,
    scale: left.scale + right.scale,
  });
}

function compareDecimal(left, right) {
  const aligned = alignedCoefficients(left, right);
  return aligned.left < aligned.right ? -1 : aligned.left > aligned.right ? 1 : 0;
}

function decimalText(value, signed = false) {
  const normalized = normalizeDecimal(value);
  const negative = normalized.coefficient < 0n;
  const absolute = (negative ? -normalized.coefficient : normalized.coefficient).toString();
  const sign = negative ? '-' : signed && normalized.coefficient > 0n ? '+' : '';
  if (!normalized.scale) return `${sign}${absolute}`;
  const padded = absolute.padStart(normalized.scale + 1, '0');
  const splitAt = padded.length - normalized.scale;
  return `${sign}${padded.slice(0, splitAt)}.${padded.slice(splitAt)}`;
}

function observedPadId(row) {
  const fact = row?.padId;
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.length > 0
    ? fact.value : null;
}

function centerOffsetText(selectedRow, rows, idCounts) {
  const selectedId = observedPadId(selectedRow);
  if (!selectedId || idCounts.get(selectedId) !== 1) {
    return `最近两个同封装 Pad 中心位移：未知（selected_pad_id_not_unique_or_unavailable）。${OFFSET_NOTE}`;
  }
  const selectedX = decimalFromFact(selectedRow.x);
  const selectedY = decimalFromFact(selectedRow.y);
  if (!selectedX || !selectedY) {
    return `最近两个同封装 Pad 中心位移：未知（selected_pad_center_unavailable_or_invalid）。${OFFSET_NOTE}`;
  }

  const candidates = [];
  for (const [index, row] of rows.entries()) {
    const padId = observedPadId(row);
    if (!padId || padId === selectedId || idCounts.get(padId) !== 1) continue;
    const x = decimalFromFact(row.x);
    const y = decimalFromFact(row.y);
    if (!x || !y) continue;
    const deltaX = subtractDecimal(x, selectedX);
    const deltaY = subtractDecimal(y, selectedY);
    const distanceSquared = addDecimal(multiplyDecimal(deltaX, deltaX), multiplyDecimal(deltaY, deltaY));
    candidates.push({ padId, index, deltaX, deltaY, distanceSquared });
  }
  candidates.sort((left, right) => compareDecimal(left.distanceSquared, right.distanceSquared) ||
    (left.padId < right.padId ? -1 : left.padId > right.padId ? 1 : left.index - right.index));
  if (candidates.length < 2) {
    return `最近两个同封装 Pad 中心位移：未知（two_unique_observed_neighbor_centers_required）。${OFFSET_NOTE}`;
  }

  const vectors = candidates.slice(0, 2).map(({ padId, deltaX, deltaY }) =>
    `ID ${padId} ΔX ${decimalText(deltaX, true)} mil · ΔY ${decimalText(deltaY, true)} mil`);
  return `同一封装局部坐标系内最近两个 Pad 中心位移（向量从所选 Pad 指向邻 Pad）：${vectors.join('；')}。${OFFSET_NOTE}`;
}

function svgElement(documentRef, name, attributes = {}) {
  const element = documentRef.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function factText(fact) {
  return fact?.status === 'observed' && (typeof fact.value === 'string' || typeof fact.value === 'number' || typeof fact.value === 'boolean')
    ? String(fact.value) : `未知（${fact?.reason || 'not_observed'}）`;
}

function originalHoleText(row) {
  const holeType = row?.holeType;
  if (holeType?.status !== 'observed') return factText(holeType);
  if (holeType.value === null) return '无孔（API null）';
  if (typeof holeType.value !== 'string') return `未知（${holeType.reason || 'hole_type_invalid'}）`;
  if (holeType.value === 'ROUND') return `ROUND，孔径 ${factText(row.holeDiameter)} mil`;
  if (holeType.value === 'SLOT') {
    const slotSize = row.slotSize;
    if (slotSize?.status !== 'observed' || !slotSize.value || typeof slotSize.value !== 'object') {
      return `SLOT，尺寸 ${factText(slotSize)}`;
    }
    const dimension = (value, key) => Number.isFinite(value) ? `${value} mil` : `未知（slot_${key}_invalid）`;
    return `SLOT，宽 ${dimension(slotSize.value.width, 'width')} × 长 ${dimension(slotSize.value.length, 'length')}`;
  }
  if (holeType.value === 'RECT' || holeType.value === 'ROUND_RECT') {
    return `${holeType.value}，尺寸映射未知`;
  }
  return `${holeType.value}，尺寸未知`;
}

function originalLayerIdsText(fact) {
  if (fact?.status !== 'observed') return factText(fact);
  if (!Array.isArray(fact.value)) return '未知（layer_ids_invalid）';
  try { return JSON.stringify(fact.value); } catch { return `未知（${fact?.reason || 'layer_ids_unavailable'}）`; }
}

function padGeometry(row) {
  const keys = ['x', 'y', 'width', 'height', 'rotation'];
  if (keys.some(key => row?.[key]?.status !== 'observed' || !Number.isFinite(row[key].value)) ||
      row.width.value <= 0 || row.height.value <= 0) {
    return { reason: 'pad_geometry_unknown_or_invalid' };
  }
  const [x, y, width, height, rotation] = keys.map(key => row[key].value);
  if ([x, y, width, height, rotation].some(value => Math.abs(value) > MAX_ABS_VALUE)) {
    return { reason: 'pad_geometry_out_of_range' };
  }
  const angle = (rotation % 360) * Math.PI / 180;
  const halfX = (Math.abs(Math.cos(angle)) * width + Math.abs(Math.sin(angle)) * height) / 2;
  const halfY = (Math.abs(Math.sin(angle)) * width + Math.abs(Math.cos(angle)) * height) / 2;
  const bounds = { minX: x - halfX, maxX: x + halfX, minY: y - halfY, maxY: y + halfY };
  if (!(bounds.maxX > bounds.minX && bounds.maxY > bounds.minY)) return { reason: 'pad_bounds_not_renderable' };
  const shape = row.shape?.status === 'observed' ? row.shape.value : null;
  const contour = shape === 'ELLIPSE' ? 'ellipse' : shape === 'OVAL' ? 'oval' : 'envelope';
  return { row, x, y, width, height, rotation, bounds, contour };
}

export function createFootprintPreview({ svg, status, details, documentRef = globalThis.document }) {
  let pads = [];
  let footprintRows = [];
  let idCounts = new Map();
  let markers = [];
  let fullViewBox = null;
  let zoomed = false;

  function focusPadView(pad) {
    const { minX, minY, maxX, maxY } = pad.bounds;
    const width = maxX - minX;
    const height = maxY - minY;
    const viewBox = [minX - width * 0.1, minY - height * 0.1, width * 1.2, height * 1.2];
    if (viewBox.every(Number.isFinite) && viewBox[2] > 0 && viewBox[3] > 0) {
      svg.setAttribute('viewBox', viewBox.join(' '));
    }
  }

  function select(index) {
    const pad = pads[index];
    if (!pad) return;
    if (zoomed) focusPadView(pad);
    else if (fullViewBox) svg.setAttribute('viewBox', fullViewBox);
    markers.forEach((marker, markerIndex) => {
      marker.group.setAttribute('aria-pressed', String(markerIndex === index));
      marker.shape.setAttribute('stroke', markerIndex === index ? '#0c5876' : '#7b8790');
      marker.shape.setAttribute('stroke-width', markerIndex === index ? '2.5' : '1.25');
    });
    details.replaceChildren();
    const heading = documentRef.createElement('strong');
    heading.textContent = `Pad ${factText(pad.row.padNumber)} · ID ${factText(pad.row.padId)}`;
    const facts = documentRef.createElement('p');
    facts.className = 'preview-facts';
    const contourNote = pad.contour === 'ellipse' ? '按尺寸绘制椭圆轮廓。'
      : pad.contour === 'oval' ? '按尺寸绘制长圆（胶囊）轮廓。'
        : '虚线仅表示尺寸包围框，不是真实轮廓。';
    facts.textContent = `局部 X ${factText(pad.row.x)} mil · Y ${factText(pad.row.y)} mil · 宽 ${factText(pad.row.width)} mil · 高 ${factText(pad.row.height)} mil · 旋转原值 ${factText(pad.row.rotation)}° · 形状 ${factText(pad.row.shape)}。${contourNote}孔及板层形状未绘制。`;
    const nativeFacts = documentRef.createElement('p');
    nativeFacts.className = 'preview-facts';
    nativeFacts.textContent = `原始孔字段：${originalHoleText(pad.row)} · 层 ID：${originalLayerIdsText(pad.row.layerIds)}。仅显示 API 字段，不代表孔位验证。`;
    const centerOffsets = documentRef.createElement('p');
    centerOffsets.className = 'preview-facts';
    centerOffsets.textContent = centerOffsetText(pad.row, footprintRows, idCounts);
    const zoomButton = documentRef.createElement('button');
    zoomButton.type = 'button';
    zoomButton.className = 'secondary footprint-pad-zoom-toggle';
    zoomButton.textContent = zoomed ? '显示整个封装' : '放大此 Pad';
    zoomButton.addEventListener('click', () => {
      zoomed = !zoomed;
      select(index);
    });
    const zoomNote = documentRef.createElement('p');
    zoomNote.className = 'message footprint-pad-zoom-note';
    zoomNote.textContent = '放大视图以当前 Pad 的旋转后尺寸包围框为范围；虚线仅表示尺寸包围框，不是真实轮廓，也不代表制造验证。';
    details.append(heading, facts, nativeFacts, centerOffsets, zoomButton, zoomNote);
  }

  function indexFrom(target) {
    while (target && target !== svg) {
      const index = target.getAttribute?.('data-footprint-pad-index');
      if (index !== null && index !== undefined) return Number(index);
      target = target.parentNode;
    }
    return -1;
  }

  svg.addEventListener('click', event => select(indexFrom(event.target)));
  svg.addEventListener('keydown', event => {
    const index = indexFrom(event.target);
    if (index < 0) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      select(index);
      return;
    }

    const forward = event.key === 'ArrowRight' || event.key === 'ArrowDown';
    const backward = event.key === 'ArrowLeft' || event.key === 'ArrowUp';
    if (!forward && !backward && event.key !== 'Home' && event.key !== 'End') return;
    if (!markers.length) return;

    const nextIndex = event.key === 'Home' ? 0
      : event.key === 'End' ? markers.length - 1
        : (index + (forward ? 1 : -1) + markers.length) % markers.length;
    event.preventDefault();
    select(nextIndex);
    markers[nextIndex]?.group.focus?.();
  });

  function render(footprintRecord) {
    pads = [];
    footprintRows = [];
    idCounts = new Map();
    markers = [];
    fullViewBox = null;
    zoomed = false;
    svg.replaceChildren();
    details.replaceChildren();
    svg.setAttribute('viewBox', '0 0 1 1');
    svg.setAttribute('role', 'group');
    svg.setAttribute('aria-label', '封装局部 Pad 尺寸示意，可选择焊盘查看原始数据');
    const geometry = footprintRecord?.geometry;
    const padFacts = geometry?.status === 'observed' ? geometry.value?.pads : null;
    if (padFacts?.status !== 'observed' || !Array.isArray(padFacts.value)) {
      status.textContent = `封装 Pad 几何未知（${geometry?.reason || padFacts?.reason || 'footprint_pad_geometry_unavailable'}）。${NOTE}`;
      return;
    }
    const rows = padFacts.value;
    footprintRows = rows;
    for (const row of rows) {
      const padId = observedPadId(row);
      if (padId) idCounts.set(padId, (idCounts.get(padId) || 0) + 1);
    }
    if (!rows.length) {
      status.textContent = `封装 API 返回 0 个 Pad。${NOTE}`;
      return;
    }
    const skipped = new Map();
    for (const row of rows) {
      const pad = padGeometry(row);
      if (pad.reason) skipped.set(pad.reason, (skipped.get(pad.reason) || 0) + 1);
      else pads.push(pad);
    }
    const skippedCount = rows.length - pads.length;
    const skipNote = skippedCount ? `跳过 ${skippedCount}（${[...skipped].map(([reason, count]) => `${reason}: ${count}`).join('；')}）。` : '';
    if (!pads.length) {
      status.textContent = `显示 0 / ${rows.length} 个 Pad；${skipNote}${NOTE}`;
      return;
    }
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const pad of pads) {
      minX = Math.min(minX, pad.bounds.minX);
      minY = Math.min(minY, pad.bounds.minY);
      maxX = Math.max(maxX, pad.bounds.maxX);
      maxY = Math.max(maxY, pad.bounds.maxY);
    }
    const margin = Math.max(maxX - minX, maxY - minY) * 0.1;
    const viewBox = [minX - margin, minY - margin, maxX - minX + 2 * margin, maxY - minY + 2 * margin];
    if (viewBox.some(value => !Number.isFinite(value)) || viewBox[2] <= 0 || viewBox[3] <= 0) {
      pads = [];
      status.textContent = `显示 0 / ${rows.length} 个 Pad；跳过 ${rows.length}（footprint_bounds_not_renderable）。${NOTE}`;
      return;
    }
    svg.setAttribute('viewBox', viewBox.join(' '));
    fullViewBox = viewBox.join(' ');
    const fontSize = Math.max(viewBox[2], viewBox[3]) / 45;
    for (const [index, pad] of pads.entries()) {
      const label = `Pad ${factText(pad.row.padNumber)} · ID ${factText(pad.row.padId)}`;
      const group = svgElement(documentRef, 'g', { role: 'button', tabindex: '0',
        'aria-label': label, 'aria-pressed': 'false', 'data-footprint-pad-index': index, style: 'cursor:pointer' });
      const title = svgElement(documentRef, 'title');
      const actualContour = pad.contour === 'ellipse' || pad.contour === 'oval';
      title.textContent = `${label}，形状 ${factText(pad.row.shape)}${actualContour ? '' : '，虚线尺寸包围框，不是真实轮廓'}`;
      const transform = `translate(${pad.x} ${pad.y}) rotate(${pad.rotation})`;
      const shape = pad.contour === 'ellipse'
        ? svgElement(documentRef, 'ellipse', {
          cx: 0, cy: 0, rx: pad.width / 2, ry: pad.height / 2, transform,
          fill: '#d8ecf2', 'vector-effect': 'non-scaling-stroke',
        })
        : svgElement(documentRef, 'rect', {
          x: -pad.width / 2, y: -pad.height / 2, width: pad.width, height: pad.height,
          transform,
          fill: pad.contour === 'oval' ? '#d8ecf2' : 'none',
          'vector-effect': 'non-scaling-stroke',
          ...(pad.contour === 'oval'
            ? { rx: Math.min(pad.width, pad.height) / 2, ry: Math.min(pad.width, pad.height) / 2 }
            : { 'stroke-dasharray': '4 3' }),
        });
      const text = svgElement(documentRef, 'text', { x: pad.x, y: pad.y,
        'text-anchor': 'middle', 'dominant-baseline': 'central', 'font-size': fontSize, fill: '#273844' });
      text.textContent = factText(pad.row.padNumber);
      group.append(title, shape, text);
      svg.append(group);
      markers.push({ group, shape });
    }
    const ellipses = pads.filter(pad => pad.contour === 'ellipse').length;
    const ovals = pads.filter(pad => pad.contour === 'oval').length;
    const envelopes = pads.length - ellipses - ovals;
    const contourSummary = [
      ellipses && `${ellipses} 个椭圆`,
      ovals && `${ovals} 个长圆轮廓`,
      envelopes && `${envelopes} 个虚线尺寸包围框不是真实轮廓`,
    ].filter(Boolean).join('；');
    status.textContent = `显示 ${pads.length} / ${rows.length} 个 Pad；${skipNote}${contourSummary ? `${contourSummary}。` : ''}${NOTE}`;
    select(0);
  }

  function selectByPadId(padId) {
    if (idCounts.get(padId) !== 1) return false;
    const matches = pads.flatMap((pad, index) =>
      observedPadId(pad.row) === padId ? [index] : []);
    if (matches.length !== 1) return false;
    select(matches[0]);
    return true;
  }

  return { render, selectByPadId };
}
