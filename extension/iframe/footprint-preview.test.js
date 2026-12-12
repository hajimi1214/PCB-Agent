import assert from 'node:assert/strict';
import test from 'node:test';
import { createFootprintPreview } from './footprint-preview.js';

class Element {
  constructor(name = 'element') {
    this.name = name;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this.parentNode = null;
    this._textContent = '';
  }
  get textContent() { return this._textContent + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._textContent = String(value); this.replaceChildren(); }
  addEventListener(type, listener) { this.listeners.set(type, listener); }
  focus() { this.focused = true; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  append(...children) { for (const child of children) { child.parentNode = this; this.children.push(child); } }
  replaceChildren() { for (const child of this.children) child.parentNode = null; this.children = []; }
}

const documentRef = {
  createElement: name => new Element(name),
  createElementNS: (_namespace, name) => new Element(name),
};
const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });
const footprint = pads => ({ geometry: observed({ pads: observed(pads) }) });
function pad(overrides = {}) {
  return {
    padNumber: observed('1'), padId: observed('pad-1'), shape: observed('RECT'),
    x: observed(100), y: observed(200), width: observed(40), height: observed(20), rotation: observed(90),
    ...overrides,
  };
}
function fixture() {
  const svg = new Element('svg');
  const status = new Element();
  const details = new Element();
  return { svg, status, details, preview: createFootprintPreview({ svg, status, details, documentRef }) };
}

test('draws supported local shapes and dashed envelopes with rotation-aware bounds', () => {
  const { svg, status, preview } = fixture();
  preview.render(footprint([
    pad(),
    pad({ padId: observed('pad-2'), shape: observed('OVAL'), x: observed(160) }),
    pad({ padId: observed('pad-3'), shape: observed('ELLIPSE'), x: observed(220), width: observed(30), height: observed(10), rotation: observed(15) }),
    pad({ padId: observed('pad-4'), shape: observed('POLYGON'), x: observed(280) }),
  ]));
  assert.equal(svg.children.length, 4);
  const rect = svg.children[0].children.find(child => child.name === 'rect');
  assert.equal(rect.getAttribute('transform'), 'translate(100 200) rotate(90)');
  assert.equal(rect.getAttribute('width'), '40');
  assert.equal(rect.getAttribute('height'), '20');
  assert.equal(rect.getAttribute('stroke-dasharray'), '4 3');
  const oval = svg.children[1].children.find(child => child.name === 'rect');
  assert.equal(oval.getAttribute('rx'), '10');
  assert.equal(oval.getAttribute('ry'), '10');
  assert.equal(oval.getAttribute('stroke-dasharray'), null);
  const ellipse = svg.children[2].children.find(child => child.name === 'ellipse');
  assert.equal(ellipse.getAttribute('rx'), '15');
  assert.equal(ellipse.getAttribute('ry'), '5');
  assert.equal(ellipse.getAttribute('transform'), 'translate(220 200) rotate(15)');
  const polygonEnvelope = svg.children[3].children.find(child => child.name === 'rect');
  assert.equal(polygonEnvelope.getAttribute('stroke-dasharray'), '4 3');
  const [x, y, width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
  assert.ok(x < 90 && x + width > 300 && y < 180 && y + height > 220);
  assert.match(status.textContent, /显示 4 \/ 4/);
  assert.match(status.textContent, /1 个椭圆；1 个长圆轮廓；2 个虚线尺寸包围框不是真实轮廓/);
  assert.match(status.textContent, /X 向右、Y 向下.*CAD 角度约定未验证/);
});

test('click and keyboard selection keep duplicate Pad numbers distinct by ID and show original values', () => {
  const { svg, details, preview } = fixture();
  preview.render(footprint([pad(), pad({ padId: observed('pad-2'), x: observed(-50), rotation: observed(-45) })]));
  assert.match(details.textContent, /ID pad-1/);
  svg.listeners.get('click')({ target: svg.children[1].children[2] });
  assert.match(details.textContent, /Pad 1 · ID pad-2/);
  assert.match(details.textContent, /局部 X -50 mil.*旋转原值 -45°/);
  assert.equal(svg.children[1].getAttribute('aria-pressed'), 'true');
  let prevented = false;
  svg.listeners.get('keydown')({ target: svg.children[0], key: 'Enter', preventDefault() { prevented = true; } });
  assert.equal(prevented, true);
  assert.match(details.textContent, /ID pad-1/);
  assert.equal(svg.children[1].getAttribute('aria-pressed'), 'false');
});

test('Pad marker keyboard navigation wraps over drawable Pads and keeps focus and details in sync', () => {
  const { svg, details, preview } = fixture();
  preview.render(footprint([
    pad(),
    pad({ padId: observed('unrenderable'), x: observed(150), width: observed(0) }),
    pad({ padId: observed('pad-3'), padNumber: observed('3'), x: observed(200) }),
    pad({ padId: observed('pad-4'), padNumber: observed('4'), x: observed(300) }),
  ]));
  assert.equal(svg.children.length, 3, 'Pads with unsupported geometry are absent from the selectable marker sequence.');

  const press = (key, target, expectedPrevented = true) => {
    let prevented = false;
    svg.listeners.get('keydown')({ key, target, preventDefault() { prevented = true; } });
    assert.equal(prevented, expectedPrevented);
  };

  press('ArrowRight', svg.children[0]);
  assert.match(details.textContent, /ID pad-3/);
  assert.equal(svg.children[1].getAttribute('aria-pressed'), 'true');
  assert.equal(svg.children[1].focused, true);

  press('ArrowDown', svg.children[1]);
  assert.match(details.textContent, /ID pad-4/);
  press('ArrowRight', svg.children[2]);
  assert.match(details.textContent, /ID pad-1/, 'Forward navigation wraps to the first drawable Pad.');
  press('ArrowLeft', svg.children[0]);
  assert.match(details.textContent, /ID pad-4/, 'Backward navigation wraps to the last drawable Pad.');
  press('ArrowUp', svg.children[2]);
  assert.match(details.textContent, /ID pad-3/);
  press('Home', svg.children[1]);
  assert.match(details.textContent, /ID pad-1/);
  press('End', svg.children[0]);
  assert.match(details.textContent, /ID pad-4/);
  assert.equal(svg.children[2].focused, true);

  press('ArrowRight', svg, false);
  assert.match(details.textContent, /ID pad-4/, 'Keys from outside a Pad marker do not change selection.');
  press('Enter', svg.children[0]);
  assert.match(details.textContent, /ID pad-1/, 'Enter remains a supported marker selection key.');
  press(' ', svg.children[2]);
  assert.match(details.textContent, /ID pad-4/, 'Space remains a supported marker selection key.');
});

test('selected Pad can be focused and the full-footprint view restored', () => {
  const { svg, details, preview } = fixture();
  preview.render(footprint([
    pad(),
    pad({ padId: observed('pad-2'), padNumber: observed('2'), x: observed(300), y: observed(240) }),
  ]));
  const fullViewBox = svg.getAttribute('viewBox');
  let zoomButton = details.children.find(child => child.className === 'secondary footprint-pad-zoom-toggle');
  assert.ok(zoomButton);
  assert.equal(zoomButton.textContent, '放大此 Pad');
  assert.match(details.children.find(child => child.className === 'message footprint-pad-zoom-note').textContent,
    /虚线仅表示尺寸包围框，不是真实轮廓.*不代表制造验证/);

  zoomButton.listeners.get('click')();
  const focusedViewBox = svg.getAttribute('viewBox').split(' ').map(Number);
  assert.deepEqual(focusedViewBox, [88, 176, 24, 48], 'The rotated Pad bounds receive 10% margin on each side.');
  assert.equal(details.children.find(child => child.className === 'secondary footprint-pad-zoom-toggle').textContent,
    '显示整个封装');

  svg.listeners.get('click')({ target: svg.children[1] });
  const nextPadViewBox = svg.getAttribute('viewBox').split(' ').map(Number);
  assert.equal((nextPadViewBox[0] + nextPadViewBox[2] / 2), 300,
    'Selecting another Pad while focused moves the view to that Pad.');
  assert.equal((nextPadViewBox[1] + nextPadViewBox[3] / 2), 240);
  assert.match(details.textContent, /ID pad-2/);
  zoomButton = details.children.find(child => child.className === 'secondary footprint-pad-zoom-toggle');
  assert.equal(zoomButton.textContent, '显示整个封装');
  zoomButton.listeners.get('click')();
  assert.equal(svg.getAttribute('viewBox'), fullViewBox, 'Fit restores the exact full-footprint viewBox.');
  assert.equal(details.children.find(child => child.className === 'secondary footprint-pad-zoom-toggle').textContent,
    '放大此 Pad');
});

test('unknown and non-renderable footprints do not expose a Pad zoom button', () => {
  const { svg, details, preview } = fixture();
  preview.render({ geometry: unknown('library_unavailable') });
  assert.equal(details.children.some(child => child.className === 'secondary footprint-pad-zoom-toggle'), false);
  preview.render(footprint([pad({ width: observed(0) })]));
  assert.equal(svg.children.length, 0);
  assert.equal(details.children.some(child => child.className === 'secondary footprint-pad-zoom-toggle'), false);
});

test('selects a captured preview Pad by its unique native ID', () => {
  const { svg, preview } = fixture();
  preview.render(footprint([pad(), pad({ padId: observed('pad-2'), padNumber: observed('1') })]));
  assert.equal(preview.selectByPadId('pad-2'), true);
  assert.equal(svg.children[0].getAttribute('aria-pressed'), 'false');
  assert.equal(svg.children[1].getAttribute('aria-pressed'), 'true');
  assert.equal(preview.selectByPadId('missing'), false);
});

test('does not select a Pad when its native ID is duplicated', () => {
  const { svg, preview } = fixture();
  preview.render(footprint([pad(), pad({ padNumber: observed('2') })]));
  assert.equal(preview.selectByPadId('pad-1'), false);
  assert.equal(svg.children[0].getAttribute('aria-pressed'), 'true');
  assert.equal(svg.children[1].getAttribute('aria-pressed'), 'false');
});

test('selected Pad details show raw hole fields and layer IDs without implying hole-position validation', () => {
  const { svg, details, preview } = fixture();
  preview.render(footprint([
    pad({ holeType: observed(null), layerIds: observed([1, 4]) }),
    pad({ padId: observed('round-pad'), holeType: observed('ROUND'), holeDiameter: observed(12), layerIds: observed([1]) }),
    pad({ padId: observed('slot-pad'), holeType: observed('SLOT'), slotSize: observed({ width: 2.5, length: 15.5 }), layerIds: observed([1, 4]) }),
    pad({ padId: observed('unknown-pad'), holeType: unknown('hole_type_not_captured'), layerIds: unknown('layer_ids_not_captured') }),
  ]));

  assert.match(details.textContent, /原始孔字段：无孔（API null） · 层 ID：\[1,4\]/);
  svg.listeners.get('click')({ target: svg.children[1] });
  assert.match(details.textContent, /ROUND，孔径 12 mil · 层 ID：\[1\]/);
  svg.listeners.get('click')({ target: svg.children[2] });
  assert.match(details.textContent, /SLOT，宽 2\.5 mil × 长 15\.5 mil · 层 ID：\[1,4\]/);
  svg.listeners.get('click')({ target: svg.children[3] });
  assert.match(details.textContent, /未知（hole_type_not_captured） · 层 ID：未知（layer_ids_not_captured）/);
  assert.match(details.textContent, /仅显示 API 字段，不代表孔位验证/);
});

test('selected Pad shows the two nearest exact local center vectors without a Euclidean distance', () => {
  const { details, preview } = fixture();
  preview.render(footprint([
    pad({ padId: observed('origin'), x: observed(0), y: observed(0) }),
    pad({ padId: observed('zeta'), x: observed(0.5), y: observed(0) }),
    pad({ padId: observed('alpha'), x: observed('0.3000'), y: observed(0.4) }),
    pad({ padId: observed('near'), x: observed(0.49999999999999994), y: observed(0) }),
  ]));

  assert.match(details.textContent,
    /同一封装局部坐标系内最近两个 Pad 中心位移.*ID near ΔX \+0\.49999999999999994 mil · ΔY 0 mil；ID alpha ΔX \+0\.3 mil · ΔY \+0\.4 mil/);
  assert.match(details.textContent, /ID alpha ΔX \+0\.3 mil/, 'Trailing fractional zeros normalize without changing the exact delta.');
  assert.doesNotMatch(details.textContent, /ID zeta/);
  assert.match(details.textContent,
    /封装局部中心位移参考；不是 Pad 边缘间距、PCB 实例间距、DRC 或制造检查；封装 mil 单位基于当前 API 文档，非真机业务校准/);
  assert.doesNotMatch(details.textContent, /欧氏净距|distance|√/);
});

test('duplicate or missing IDs and invalid coordinates yield unknown offsets without blocking the preview', () => {
  const { svg, details, preview } = fixture();
  preview.render(footprint([
    pad({ padId: observed('origin'), x: observed(0), y: observed(0) }),
    pad({ padId: observed('duplicate'), x: observed(1) }),
    pad({ padId: observed('duplicate'), x: observed(2) }),
    pad({ padId: unknown('pad_id_not_captured'), x: observed(3) }),
    pad({ padId: observed('scientific'), x: observed('1e-7') }),
    pad({ padId: observed('unknown-coordinate'), x: unknown('x_not_captured') }),
  ]));

  assert.equal(svg.children.length, 4, 'Invalid coordinate rows are skipped while drawable Pads remain available.');
  assert.match(details.textContent, /最近两个同封装 Pad 中心位移：未知（two_unique_observed_neighbor_centers_required）/);
  assert.match(details.textContent, /不是 Pad 边缘间距、PCB 实例间距、DRC 或制造检查/);

  svg.listeners.get('click')({ target: svg.children[1] });
  assert.match(details.textContent, /未知（selected_pad_id_not_unique_or_unavailable）/,
    'A selected Pad with a duplicate ID cannot be used as a coordinate reference.');
});

test('reports skipped invalid geometry and clears stale drawing for unknown or empty Pad inventories', () => {
  const { svg, details, status, preview } = fixture();
  preview.render(footprint([
    pad(), pad({ x: unknown('x_missing') }), pad({ width: observed(0) }), pad({ y: observed(1e20) }),
  ]));
  assert.equal(svg.children.length, 1);
  assert.match(status.textContent, /显示 1 \/ 4.*跳过 3.*pad_geometry_unknown_or_invalid: 2.*pad_geometry_out_of_range: 1/);
  preview.render({ geometry: unknown('library_unavailable') });
  assert.equal(svg.children.length, 0);
  assert.equal(details.textContent, '');
  assert.equal(svg.getAttribute('viewBox'), '0 0 1 1');
  assert.match(status.textContent, /封装 Pad 几何未知（library_unavailable）/);
  preview.render(footprint([]));
  assert.match(status.textContent, /返回 0 个 Pad/);
  assert.equal(svg.children.length, 0);
  assert.equal(details.textContent, '');
});
