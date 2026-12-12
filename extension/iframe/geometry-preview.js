const SVG_NS = 'http://www.w3.org/2000/svg';
const WIDTH = 640;
const HEIGHT = 360;
const MARGIN = 38;
const MAX_ABS_VALUE = 1e12;
const NOTE = '几何示意，仅用于试算预览，不代表 DRC 或工程坐标验证。';
const AREA_NOTE = '用户输入的多边形面积示意，不代表工程事实，不验证 DRC 或制造规则。';
const POINT_DISTANCE_NOTE = '点间几何距离，不代表焊盘边缘间距或DRC。';

function svgElement(documentRef, name, attributes = {}) {
  const element = documentRef.createElementNS(SVG_NS, name);
  for (const [key, value] of Object.entries(attributes)) element.setAttribute(key, String(value));
  return element;
}

function exactKeys(value, expected) {
  return value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).sort().join(',') === expected.slice().sort().join(',');
}

function coordinate(value) {
  if (typeof value !== 'number' && typeof value !== 'string') throw new Error('坐标必须是有限数字。');
  if (typeof value === 'string' && (value.length > 96 || !/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value))) {
    throw new Error('坐标必须是有限十进制数字。');
  }
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error('坐标必须是有限数字。');
  if (Math.abs(number) > MAX_ABS_VALUE) throw new Error('坐标超出可视化范围。');
  return number;
}

function point(value) {
  if (!Array.isArray(value) || value.length !== 2) throw new Error('点必须包含两个坐标。');
  return { x: coordinate(value[0]), y: coordinate(value[1]) };
}

function ring(value, name) {
  if (!Array.isArray(value) || value.length < 3 || value.length > 1024) {
    throw new Error(`${name}必须包含 3 到 1024 个点。`);
  }
  const points = value.map(point);
  if (new Set(points.map(({ x, y }) => `${x},${y}`)).size !== points.length) {
    throw new Error(`${name}不能包含重复点。`);
  }
  return points;
}

function shape(value, name) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.kind !== 'string') {
    throw new Error(`${name}形状格式无效。`);
  }
  if (value.kind === 'capsule') {
    if (!exactKeys(value, ['kind', 'start', 'end', 'radius'])) throw new Error(`${name}胶囊体字段无效。`);
    const radius = coordinate(value.radius);
    if (radius <= 0) throw new Error(`${name}胶囊体半径必须大于零。`);
    return { kind: 'capsule', start: point(value.start), end: point(value.end), radius };
  }
  if (value.kind === 'segment') {
    if (!exactKeys(value, ['kind', 'start', 'end'])) throw new Error(`${name}线段字段无效。`);
    return { kind: 'segment', start: point(value.start), end: point(value.end) };
  }
  if (value.kind === 'circle') {
    if (!exactKeys(value, ['kind', 'center', 'radius'])) throw new Error(`${name}圆形字段无效。`);
    const radius = coordinate(value.radius);
    if (radius <= 0) throw new Error(`${name}圆形半径必须大于零。`);
    return { kind: 'circle', center: point(value.center), radius };
  }
  if (value.kind === 'arc') {
    if (!exactKeys(value, ['kind', 'center', 'radius', 'start_degrees', 'sweep_degrees', 'width'])) {
      throw new Error(`${name}圆弧字段无效。`);
    }
    const radius = coordinate(value.radius);
    const startDegrees = coordinate(value.start_degrees);
    const sweepDegrees = coordinate(value.sweep_degrees);
    const width = coordinate(value.width);
    if (radius <= 0 || width < 0 || sweepDegrees === 0 || Math.abs(sweepDegrees) > 360) {
      throw new Error(`${name}圆弧半径、线宽或扫角无效。`);
    }
    return { kind: 'arc', center: point(value.center), radius, startDegrees, sweepDegrees, width };
  }
  if (value.kind === 'aabb') {
    if (!exactKeys(value, ['kind', 'lower', 'upper'])) throw new Error(`${name}包围盒字段无效。`);
    const lower = point(value.lower);
    const upper = point(value.upper);
    if (lower.x > upper.x || lower.y > upper.y) throw new Error(`${name}包围盒下界不能大于上界。`);
    return { kind: 'aabb', lower, upper };
  }
  if (value.kind === 'polygon') {
    if (!exactKeys(value, ['kind', 'outer', 'holes'])) throw new Error(`${name}多边形字段无效。`);
    if (!Array.isArray(value.holes) || value.holes.length > 32) throw new Error(`${name}洞区数量超出范围。`);
    return {
      kind: 'polygon',
      outer: ring(value.outer, `${name}外环`),
      holes: value.holes.map((hole, index) => ring(hole, `${name}洞区 ${index + 1}`)),
    };
  }
  throw new Error(`${name}包含不支持的形状类型：${value.kind}。`);
}

function parseInput(input) {
  if (input?.operation === 'point_distance') {
    if (!Array.isArray(input.points) || input.points.length !== 2) throw new Error('点距预览必须包含两个点。');
    const [start, end] = input.points.map(point);
    return [
      { kind: 'segment', start, end },
      { kind: 'point', center: start, label: 'A' },
      { kind: 'point', center: end, label: 'B' },
    ];
  }
  if (input?.operation === 'area') {
    const polygon = shape(input.polygon, 'polygon');
    if (polygon.kind !== 'polygon') throw new Error('面积预览必须使用多边形。');
    return [polygon];
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || !('a' in input) || !('b' in input)) {
    throw new Error('几何输入必须包含 a 和 b 两个形状。');
  }
  const a = shape(input.a, 'a');
  const b = shape(input.b, 'b');
  return [a, b];
}

function shapePoints(value) {
  if (value.kind === 'capsule' || value.kind === 'segment') return [value.start, value.end];
  if (value.kind === 'circle' || value.kind === 'arc' || value.kind === 'point') return [value.center];
  if (value.kind === 'aabb') return [value.lower, value.upper];
  return [value.outer, ...value.holes].flat();
}

function boundsFor(shapes) {
  const points = shapes.flatMap(shapePoints);
  let minX = Math.min(...points.map(point => point.x));
  let maxX = Math.max(...points.map(point => point.x));
  let minY = Math.min(...points.map(point => point.y));
  let maxY = Math.max(...points.map(point => point.y));
  const radius = Math.max(...shapes.map(value => value.kind === 'arc' ? value.radius + value.width / 2
    : ['capsule', 'circle'].includes(value.kind) ? value.radius : 0));
  minX -= radius;
  maxX += radius;
  minY -= radius;
  maxY += radius;
  const spanX = Math.max(maxX - minX, Number.EPSILON);
  const spanY = Math.max(maxY - minY, Number.EPSILON);
  const scale = Math.min((WIDTH - 2 * MARGIN) / spanX, (HEIGHT - 2 * MARGIN) / spanY);
  const map = value => ({
    x: MARGIN + (value.x - minX) * scale,
    y: HEIGHT - MARGIN - (value.y - minY) * scale,
  });
  return { map, scale };
}

function coordinateText(value) {
  return Number.isInteger(value) ? String(value) : value.toFixed(3);
}

function polygonPath(polygon, map) {
  return [polygon.outer, ...polygon.holes].map(points => {
    const mapped = points.map(map);
    return `M ${mapped.map(point => `${coordinateText(point.x)} ${coordinateText(point.y)}`).join(' L ')} Z`;
  }).join(' ');
}

function drawShape(documentRef, svg, value, map, scale) {
  if (value.kind === 'point') {
    const center = map(value.center);
    const isA = value.label === 'A';
    svg.append(svgElement(documentRef, 'circle', {
      cx: coordinateText(center.x), cy: coordinateText(center.y), r: isA ? 7 : 4,
      class: 'geometry-point', 'aria-label': `点 ${value.label}`,
      fill: isA ? 'none' : '#de7d2f', stroke: isA ? '#206f83' : '#de7d2f', 'stroke-width': 2,
    }));
    const label = svgElement(documentRef, 'text', {
      x: coordinateText(center.x + (isA ? -12 : 12)), y: coordinateText(center.y + 18),
      'text-anchor': isA ? 'end' : 'start', class: 'geometry-label',
    });
    label.textContent = value.label;
    svg.append(label);
    return;
  }
  if (value.kind === 'arc') {
    const center = map(value.center);
    const radius = value.radius * scale;
    const attributes = {
      class: 'geometry-track', fill: 'none',
      // Zero-width arcs are centerlines, so keep a visible one-pixel guide.
      'stroke-width': coordinateText(value.width > 0 ? value.width * scale : 1),
    };
    if (Math.abs(value.sweepDegrees) === 360) {
      svg.append(svgElement(documentRef, 'circle', {
        ...attributes, cx: coordinateText(center.x), cy: coordinateText(center.y), r: coordinateText(radius),
      }));
      return;
    }
    const onCircle = degrees => {
      const radians = (degrees % 360) * Math.PI / 180;
      return map({ x: value.center.x + value.radius * Math.cos(radians),
        y: value.center.y + value.radius * Math.sin(radians) });
    };
    const start = onCircle(value.startDegrees);
    const end = onCircle(value.startDegrees + value.sweepDegrees);
    const largeArc = Math.abs(value.sweepDegrees) > 180 ? 1 : 0;
    const sweep = value.sweepDegrees > 0 ? 0 : 1;
    svg.append(svgElement(documentRef, 'path', {
      ...attributes,
      d: `M ${coordinateText(start.x)} ${coordinateText(start.y)} A ${coordinateText(radius)} ${coordinateText(radius)} 0 ${largeArc} ${sweep} ${coordinateText(end.x)} ${coordinateText(end.y)}`,
    }));
    return;
  }
  if (value.kind === 'aabb') {
    const lower = map(value.lower);
    const upper = map(value.upper);
    svg.append(svgElement(documentRef, 'rect', {
      x: coordinateText(lower.x), y: coordinateText(upper.y),
      width: coordinateText(upper.x - lower.x), height: coordinateText(lower.y - upper.y),
      class: 'geometry-region',
    }));
    return;
  }
  if (value.kind === 'polygon') {
    const polygon = svgElement(documentRef, 'path', {
      d: polygonPath(value, map),
      class: 'geometry-region',
      'fill-rule': 'evenodd',
      'clip-rule': 'evenodd',
    });
    svg.append(polygon);
    return;
  }
  if (value.kind === 'circle') {
    const center = map(value.center);
    svg.append(svgElement(documentRef, 'circle', {
      cx: coordinateText(center.x), cy: coordinateText(center.y),
      r: coordinateText(value.radius * scale), class: 'geometry-via',
    }));
    return;
  }
  const start = map(value.start);
  const end = map(value.end);
  const line = svgElement(documentRef, 'line', {
    x1: coordinateText(start.x), y1: coordinateText(start.y),
    x2: coordinateText(end.x), y2: coordinateText(end.y),
    class: 'geometry-track',
    ...(value.kind === 'capsule' ? {
      'stroke-width': coordinateText(value.radius * 2 * scale),
      'stroke-linecap': 'round',
    } : {}),
  });
  svg.append(line);
}

/**
 * Render user supplied geometry as a visual aid only. Coordinates are parsed
 * to finite JavaScript numbers for screen placement and never used for design
 * decisions or sent back as a validated engineering fact.
 */
export function createGeometryPreview({ svg, status, documentRef = globalThis.document }) {
  function clear(message = '尚未生成几何示意。') {
    svg.replaceChildren();
    svg.removeAttribute?.('viewBox');
    status.textContent = message;
  }

  function render(input) {
    clear('正在解析用户输入几何…');
    try {
      const shapes = parseInput(input);
      const note = input.operation === 'point_distance' ? POINT_DISTANCE_NOTE : input.operation === 'area' ? AREA_NOTE : NOTE;
      const { map, scale } = boundsFor(shapes);
      svg.setAttribute('viewBox', `0 0 ${WIDTH} ${HEIGHT}`);
      svg.setAttribute('aria-label', note);
      for (const value of shapes.sort((left, right) => left.kind === 'polygon' ? -1 : right.kind === 'polygon' ? 1 : 0)) {
        drawShape(documentRef, svg, value, map, scale);
      }
      const label = svgElement(documentRef, 'text', { x: 12, y: 22, class: 'geometry-label' });
      label.textContent = note;
      svg.append(label);
      status.textContent = `${note} 已绘制用户输入的图形。`;
      return { ok: true };
    } catch (error) {
      const message = error instanceof Error ? error.message : '几何输入无法预览。';
      clear(`几何预览错误：${message}`);
      return { ok: false, reason: message };
    }
  }

  return { render, clear };
}

