import assert from 'node:assert/strict';
import test from 'node:test';
import { createGeometryPreview } from './geometry-preview.js';

class Element {
  constructor(name = 'element') {
    this.name = name;
    this.attributes = new Map();
    this.children = [];
    this._textContent = '';
  }

  get textContent() { return this._textContent + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._textContent = String(value); this.replaceChildren(); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  removeAttribute(name) { this.attributes.delete(name); }
  append(...children) { for (const child of children) { child.parentNode = this; this.children.push(child); } }
  replaceChildren(...children) { this.children = []; this.append(...children); }
}

const documentRef = {
  createElementNS: (_namespace, name) => new Element(name),
};

const validInput = {
  a: { kind: 'capsule', start: ['2', '5'], end: ['8', '5'], radius: '1' },
  b: { kind: 'polygon', outer: [['0', '0'], ['10', '0'], ['10', '10'], ['0', '10']], holes: [[['4', '4'], ['6', '4'], ['6', '6'], ['4', '6']]] },
};

test('renders a uniformly scaled capsule and evenodd polygon holes with a geometry-only label', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  assert.deepEqual(preview.render(validInput), { ok: true });
  assert.equal(svg.getAttribute('viewBox'), '0 0 640 360');
  assert.equal(svg.children.length, 3);
  const polygon = svg.children.find(child => child.name === 'path');
  const capsule = svg.children.find(child => child.name === 'line');
  assert.equal(polygon.getAttribute('fill-rule'), 'evenodd');
  assert.equal(capsule.getAttribute('stroke-linecap'), 'round');
  assert.match(status.textContent, /几何示意，仅用于试算预览，不代表 DRC 或工程坐标验证/);
  assert.match(svg.textContent, /几何示意，仅用于试算预览，不代表 DRC 或工程坐标验证/);
});

test('previews area input as one polygon with holes without claiming engineering or manufacturing facts', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  const input = {
    operation: 'area',
    context: { board_id: 'user-board', frame_id: 'user-frame', unit: 'mm' },
    polygon: validInput.b,
  };
  const original = JSON.stringify(input);

  assert.deepEqual(preview.render(input), { ok: true });
  assert.equal(svg.getAttribute('viewBox'), '0 0 640 360');
  assert.equal(svg.children.length, 2);
  const polygon = svg.children.find(child => child.name === 'path');
  assert.equal(polygon.getAttribute('fill-rule'), 'evenodd');
  assert.equal(polygon.getAttribute('d').match(/M /g).length, 2, 'Both the outer ring and the hole are drawn.');
  assert.equal(svg.children.filter(child => child.name === 'line').length, 0);
  assert.match(status.textContent, /用户输入.*不代表工程事实.*不验证 DRC 或制造规则/);
  assert.match(svg.getAttribute('aria-label'), /不代表工程事实/);
  assert.equal(JSON.stringify(input), original);

  assert.equal(preview.render({ ...input, polygon: validInput.a }).ok, false);
  assert.match(status.textContent, /面积预览必须使用多边形/);
  assert.equal(svg.children.length, 0);
});

test('previews point-distance A/B markers and rejects malformed coordinates without changing decimal strings', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  const input = {
    operation: 'point_distance',
    context: { board_id: 'user-board', frame_id: 'user-frame', unit: 'mm' },
    precision: { quantum: '0.001', tolerance: '0', uncertainty: '0' },
    points: [['0.10000000000000000000001', '+02.5000'], ['3.10000000000000000000001', '6.5000']],
  };
  const original = JSON.stringify(input);

  assert.deepEqual(preview.render(input), { ok: true });
  assert.equal(JSON.stringify(input), original);
  const line = svg.children.find(child => child.name === 'line');
  const markers = svg.children.filter(child => child.name === 'circle');
  assert.equal(markers.length, 2);
  assert.deepEqual(markers.map(marker => marker.getAttribute('aria-label')), ['点 A', '点 B']);
  assert.notEqual(markers[0].getAttribute('stroke'), markers[1].getAttribute('stroke'));
  assert.notEqual(markers[0].getAttribute('r'), markers[1].getAttribute('r'));
  assert.deepEqual(markers.map(marker => [marker.getAttribute('cx'), marker.getAttribute('cy')]), [
    [line.getAttribute('x1'), line.getAttribute('y1')],
    [line.getAttribute('x2'), line.getAttribute('y2')],
  ]);
  assert.ok(Number(line.getAttribute('y1')) > Number(line.getAttribute('y2')), 'The shared projection keeps Y up.');
  assert.deepEqual(svg.children.filter(child => child.name === 'text').slice(0, 2).map(label => label.textContent), ['A', 'B']);
  assert.match(status.textContent, /点间几何距离，不代表焊盘边缘间距或DRC/);
  assert.match(svg.getAttribute('aria-label'), /点间几何距离，不代表焊盘边缘间距或DRC/);

  assert.deepEqual(preview.render({ ...input, points: [input.points[0], input.points[0]] }), { ok: true });
  const coincident = svg.children.filter(child => child.name === 'circle');
  assert.equal(coincident.length, 2);
  assert.equal(coincident[0].getAttribute('cx'), coincident[1].getAttribute('cx'));
  assert.equal(coincident[0].getAttribute('cy'), coincident[1].getAttribute('cy'));
  for (const marker of coincident) {
    for (const key of ['cx', 'cy', 'r']) assert.ok(Number.isFinite(Number(marker.getAttribute(key))));
  }

  for (const points of [null, [['0', '0']], [['0'], ['1', '2']], [['Infinity', '0'], ['1', '2']],
    [['0', '0'], ['1e309', '2']], [[null, '0'], ['1', '2']]]) {
    assert.equal(preview.render({ ...input, points }).ok, false);
    assert.equal(svg.children.length, 0);
    assert.equal(svg.getAttribute('viewBox'), null);
    assert.match(status.textContent, /几何预览错误/);
  }
});

test('renders a captured via circle beside a track capsule', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  const via = { kind: 'circle', center: ['2', '3'], radius: '0.5' };
  const track = { kind: 'capsule', start: ['0', '0'], end: ['4', '0'], radius: '0.25' };

  assert.deepEqual(preview.render({ a: via, b: track }), { ok: true });
  const circle = svg.children.find(child => child.name === 'circle');
  assert.ok(circle);
  assert.equal(circle.getAttribute('class'), 'geometry-via');
  assert.ok(Number(circle.getAttribute('r')) > 0);
  assert.equal(svg.children.filter(child => child.name === 'line').length, 1);
  assert.match(status.textContent, /不代表 DRC 或工程坐标验证/);
});

test('renders user-entered segment and capsule pairs', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  const capsule = { kind: 'capsule', start: ['0', '0'], end: ['4', '0'], radius: '0.5' };
  const segment = { kind: 'segment', start: ['0', '1'], end: ['4', '1'] };

  assert.deepEqual(preview.render({ a: capsule, b: segment }), { ok: true });
  assert.equal(svg.children.filter(child => child.name === 'line').length, 2);
  assert.equal(svg.children.find(child => child.name === 'line').getAttribute('stroke-linecap'), 'round');
  assert.match(status.textContent, /已绘制用户输入的图形/);
  assert.deepEqual(preview.render({ a: capsule, b: { ...capsule, start: ['0', '2'], end: ['4', '2'] } }), { ok: true });
  assert.equal(svg.children.filter(child => child.name === 'line').length, 2);
});

test('renders ordered AABB bounds on the shared Y-up frame and rejects reversed bounds', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  const input = {
    a: { kind: 'aabb', lower: ['-4', '-2'], upper: ['2', '1'] },
    b: { kind: 'aabb', lower: ['3', '4'], upper: ['4', '6'] },
  };
  const original = JSON.stringify(input);

  assert.deepEqual(preview.render(input), { ok: true });
  const rectangles = svg.children.filter(child => child.name === 'rect');
  assert.deepEqual(rectangles.map(rect => ['x', 'y', 'width', 'height'].map(key => rect.getAttribute(key))), [
    ['38', '215.500', '213', '106.500'],
    ['286.500', '38', '35.500', '71'],
  ]);
  assert.equal(rectangles[0].getAttribute('class'), 'geometry-region');
  assert.equal(JSON.stringify(input), original, 'Preview leaves the submitted bounds unchanged.');
  assert.equal(preview.render({ ...input, a: { ...input.a, lower: ['3', '-2'] } }).ok, false);
  assert.match(status.textContent, /包围盒下界不能大于上界/);
  assert.equal(svg.children.length, 0);
});

test('previews arc sweep direction, full circles and width without claiming a geometry result', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  const arc = { kind: 'arc', center: ['0', '0'], radius: '2', start_degrees: '0', sweep_degrees: '90', width: '0' };
  const input = { a: arc, b: { ...arc, sweep_degrees: '-270' } };
  const original = JSON.stringify(input);

  assert.deepEqual(preview.render(input), { ok: true });
  const paths = svg.children.filter(child => child.name === 'path');
  assert.deepEqual(paths.map(path => path.getAttribute('d')), [
    'M 322 180 A 142 142 0 0 0 180 38',
    'M 322 180 A 142 142 0 1 1 180.000 38',
  ]);
  assert.equal(paths[0].getAttribute('fill'), 'none');
  assert.equal(paths[0].getAttribute('stroke-width'), '1');
  assert.equal(JSON.stringify(input), original);

  assert.deepEqual(preview.render({
    a: { ...arc, sweep_degrees: '360', width: '1' },
    b: { ...arc, sweep_degrees: '-360', width: '1' },
  }), { ok: true });
  const circles = svg.children.filter(child => child.name === 'circle');
  assert.equal(circles.length, 2);
  assert.equal(svg.children.filter(child => child.name === 'path').length, 0);
  assert.equal(circles[0].getAttribute('r'), '113.600');
  assert.equal(circles[0].getAttribute('stroke-width'), '56.800');
  assert.match(status.textContent, /不代表 DRC 或工程坐标验证/);
  for (const invalid of [{ radius: '0' }, { width: '-1' }, { sweep_degrees: '0' }, { sweep_degrees: '361' },
    { start_degrees: 'Infinity' }, { extra: 'unexpected' }]) {
    assert.equal(preview.render({ a: { ...arc, ...invalid }, b: arc }).ok, false);
    assert.equal(svg.children.length, 0);
  }
});

test('invalid, unsupported and out-of-range input clears old geometry', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const preview = createGeometryPreview({ svg, status, documentRef });
  preview.render(validInput);
  assert.equal(svg.children.length, 3);
  const invalid = preview.render({ a: { kind: 'rectangle', width: '2' }, b: validInput.b });
  assert.equal(invalid.ok, false);
  assert.equal(svg.children.length, 0);
  assert.match(status.textContent, /不支持的形状类型/);
  preview.render({ a: { kind: 'circle', center: ['0', '0'], radius: '0' }, b: validInput.b });
  assert.equal(svg.children.length, 0);
  assert.match(status.textContent, /圆形半径必须大于零/);
  preview.render({ a: { ...validInput.a, start: ['Infinity', '0'] }, b: validInput.b });
  assert.equal(svg.children.length, 0);
  assert.match(status.textContent, /有限十进制数字/);
  preview.render({ a: { ...validInput.a, radius: '1000000000001' }, b: validInput.b });
  assert.equal(svg.children.length, 0);
  assert.match(status.textContent, /超出可视化范围/);
  preview.clear('读取失败；预览已清除。');
  assert.equal(svg.children.length, 0);
  assert.equal(status.textContent, '读取失败；预览已清除。');
});

