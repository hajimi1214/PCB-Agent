import assert from 'node:assert/strict';
import test from 'node:test';
import { collectPcbPositions, createPcbPreview } from './preview.js';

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
  get lastChild() { return this.children.at(-1) ?? null; }
  addEventListener(type, handler) { this.listeners.set(type, handler); }
  focus() { this.focused = true; }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  append(...children) {
    for (const child of children) {
      child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) {
    for (const child of this.children) child.parentNode = null;
    this.children = [];
    this.append(...children);
  }
}

const documentRef = {
  createElement: name => new Element(name),
  createElementNS: (_namespace, name) => new Element(name),
};

function fact(value) { return { status: 'observed', value, reason: null }; }
function unknown(reason = 'not_observed') { return { status: 'unknown', value: null, reason }; }
function component(designator, x, y, rotation = 0, primitiveId = null) {
  return {
    primitiveId: primitiveId === null ? unknown('component_identity_unavailable') : fact(primitiveId),
    designator: fact(designator), x: fact(x), y: fact(y), rotation: fact(rotation),
    mirror: fact(false), layer: fact(1),
  };
}
function snapshot(documentType, uuid, components = [], pads = []) {
  return {
    status: 'observed',
    project: fact({ uuid: 'project-1' }),
    currentDocument: fact({ uuid, documentType }),
    details: { components, pads },
  };
}

function physicalPad(id, number, componentId, x, y, parentId = componentId) {
  return {
    primitiveId: id === null ? unknown('pad_identity_unavailable') : fact(id),
    number: number === null ? unknown('pad_number_unavailable') : fact(number),
    componentPrimitiveId: componentId === null ? unknown('pad_owner_unavailable') : fact(componentId),
    parentComponentPrimitiveId: parentId === null ? unknown('pad_parent_unavailable') : fact(parentId),
    x: x === null ? unknown('pad_x_unavailable') : fact(x),
    y: y === null ? unknown('pad_y_unavailable') : fact(y),
  };
}

test('position projection excludes unknown and non-finite coordinates or angles', () => {
  const rows = [
    component('U1', 12.5, 20.25, 90),
    { ...component('U2', 2, 3), x: unknown('coordinate_unknown') },
    component('U3', Number.POSITIVE_INFINITY, 4),
    { ...component('U4', 4, 5), rotation: fact(Number.NaN) },
  ];
  const model = collectPcbPositions(snapshot(3, 'pcb-1', rows));
  assert.equal(model.kind, 'positions');
  assert.equal(model.total, 4);
  assert.equal(model.skipped, 3);
  assert.deepEqual(model.components.map(item => item.designator), ['U1']);
  assert.ok(Number.isFinite(model.components[0].screenX));
  assert.ok(Number.isFinite(model.components[0].screenY));
  assert.equal(collectPcbPositions(snapshot(3, 'pcb-1', rows.slice(1))).kind, 'empty');
  assert.equal(collectPcbPositions({ ...snapshot(3, 'pcb-1', rows), status: 'unavailable' }).kind, 'unavailable');
});

test('preview selection shows observed details and clears when the focus leaves PCB', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const details = new Element('details');
  const preview = createPcbPreview({ svg, status, details, documentRef });

  preview.render(snapshot(3, 'pcb-1', [component('U1', 1, 2, 0), component('J2', 8, 9, 180)]));
  assert.equal(svg.children.length, 2);
  assert.match(details.textContent, /U1/);
  const direction = svg.children[0].children.find(child => child.name === 'line');
  assert.ok(Number(direction.getAttribute('x2')) > Number(direction.getAttribute('x1')));
  svg.listeners.get('click')({ target: svg.children[1] });
  assert.match(details.textContent, /J2/);
  assert.match(details.textContent, /X 8/);

  preview.render(snapshot(1, 'schematic-1', [component('OLD', 99, 99)]));
  assert.equal(svg.children.length, 0);
  assert.match(status.textContent, /当前焦点不是 PCB/);
  assert.doesNotMatch(details.textContent, /J2|OLD/);

  preview.render(snapshot(3, 'pcb-2', [component('R1', 3, 4)]));
  assert.equal(svg.children.length, 1);
  assert.match(details.textContent, /R1/);
  assert.doesNotMatch(details.textContent, /J2/);
  preview.clear('读取失败；当前 PCB 预览已清除。');
  assert.equal(svg.children.length, 0);
  assert.doesNotMatch(details.textContent, /R1/);
});

test('designator search highlights matches without hiding devices and clears on focus change', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const details = new Element('details');
  const search = new Element('search');
  const preview = createPcbPreview({ svg, status, details, search, documentRef });

  preview.render(snapshot(3, 'pcb-1', [component('U1', 1, 2), component('J2', 8, 9), component('R1', 4, 5)]));
  search.value = 'j2';
  search.listeners.get('input')();
  assert.equal(svg.children.length, 3);
  assert.match(svg.children[0].getAttribute('class'), /dimmed/);
  assert.match(svg.children[1].getAttribute('class'), /match/);
  assert.match(status.textContent, /匹配 1 个器件/);
  assert.match(details.textContent, /J2/);

  search.value = 'missing';
  search.listeners.get('input')();
  assert.equal(svg.children.length, 3);
  assert.ok(svg.children.every(marker => marker.getAttribute('class').includes('dimmed')));
  assert.match(status.textContent, /未找到匹配位号；仍显示全部器件/);
  assert.match(details.textContent, /没有匹配的已观测器件位号/);

  preview.render(snapshot(1, 'schematic-1', [component('OLD', 99, 99)]));
  assert.match(status.textContent, /当前焦点不是 PCB/);
  assert.doesNotMatch(status.textContent, /未找到匹配位号/);
  assert.equal(search.value, '');
  assert.equal(svg.children.length, 0);
});

test('marker keyboard navigation follows the active search and focuses the new selection', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const details = new Element('details');
  const search = new Element('search');
  const preview = createPcbPreview({ svg, status, details, search, documentRef });
  const navigate = (key, targetIndex) => {
    let prevented = false;
    svg.listeners.get('keydown')({
      key,
      target: svg.children[targetIndex],
      preventDefault() { prevented = true; },
    });
    return prevented;
  };

  preview.render(snapshot(3, 'pcb-1', [
    component('U1', 1, 2), component('R1', 3, 4), component('R2', 5, 6), component('J1', 7, 8),
  ]));
  search.value = 'r';
  search.listeners.get('input')();

  assert.equal(navigate('ArrowDown', 1), true);
  assert.match(details.textContent, /R2/);
  assert.match(svg.children[2].getAttribute('class'), /selected/);
  assert.equal(svg.children[2].focused, true);
  assert.equal(svg.children[0].getAttribute('aria-pressed'), 'false');
  assert.equal(navigate('ArrowRight', 2), true);
  assert.match(details.textContent, /R1/);
  assert.equal(svg.children[1].focused, true, 'Arrow navigation wraps to the first matching component.');
  assert.equal(navigate('Home', 2), true);
  assert.match(details.textContent, /R1/);
  assert.equal(navigate('End', 1), true);
  assert.match(details.textContent, /R2/);
  assert.equal(svg.children[2].focused, true);
  assert.equal(navigate('ArrowLeft', 2), true);
  assert.match(details.textContent, /R1/);

  search.value = 'missing';
  search.listeners.get('input')();
  const beforeDetails = details.textContent;
  const beforePressed = svg.children.map(marker => marker.getAttribute('aria-pressed'));
  assert.equal(navigate('ArrowDown', 0), false);
  assert.equal(details.textContent, beforeDetails);
  assert.deepEqual(svg.children.map(marker => marker.getAttribute('aria-pressed')), beforePressed);

  assert.equal(navigate('Enter', 3), true, 'Existing Enter selection remains available on a marker.');
  assert.match(details.textContent, /J1/);
});

test('Pad navigation selects only one observed component identity and clears designator search', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const details = new Element('details');
  const search = new Element('search');
  const preview = createPcbPreview({ svg, status, details, search, documentRef });

  preview.render(snapshot(3, 'pcb-1', [
    component('U1', 1, 2, 0, 'component-1'),
    component('R2', 8, 9, 90, 'component-2'),
  ]));
  search.value = 'r2';
  search.listeners.get('input')();
  assert.equal(svg.children[1].getAttribute('class').includes('match'), true);
  assert.equal(preview.selectComponentByPrimitiveId('component-1'), true);
  assert.equal(search.value, '');
  assert.match(details.textContent, /U1/);
  assert.match(details.textContent, /X 1/);
  assert.match(status.textContent, /仅显示.*器件中心与旋转方向/);
  assert.match(svg.children[0].getAttribute('class'), /selected/);
  assert.doesNotMatch(svg.children[1].getAttribute('class'), /dimmed/);

  preview.render(snapshot(3, 'pcb-2', [
    component('U1', 1, 2, 0, 'duplicate-id'),
    component('U2', 8, 9, 0, 'duplicate-id'),
  ]));
  assert.equal(preview.selectComponentByPrimitiveId('duplicate-id'), false);
  assert.equal(preview.selectComponentByPrimitiveId('missing-id'), false);
});

test('Pad raw positions stay textual and require unique observed owner and identity', () => {
  const components = [component('U1', 0, 0, 0, 'component-1'), component('R2', 100, 100, 90, 'component-2')];
  const pads = [
    physicalPad('pad-1', '1', 'component-1', -10, 5),
    physicalPad('pad-2', '1', 'component-1', 10, 5),
    physicalPad('pad-no-owner', '2', null, 20, 0),
    physicalPad('pad-bad-owner', '3', 'missing-component', 30, 0),
    physicalPad('pad-no-x', '4', 'component-2', null, 10),
    physicalPad('duplicate-pad', '5', 'component-2', 100, 110),
    physicalPad('duplicate-pad', '6', 'component-2', 110, 110),
  ];
  const source = snapshot(3, 'pcb-1', components, pads);
  const model = collectPcbPositions(source);
  assert.equal(model.pads.length, 2);
  assert.deepEqual(model.pads.map(pad => pad.row.primitiveId.value), ['pad-1', 'pad-2']);
  assert.equal(model.padCount, pads.length);
  assert.ok(model.pads.every(pad => !Object.hasOwn(pad, 'screenX') && !Object.hasOwn(pad, 'screenY')));

  const svg = new Element('svg');
  const status = new Element('status');
  const details = new Element('details');
  const preview = createPcbPreview({ svg, status, details, documentRef });
  preview.render(source);
  assert.equal(svg.children.filter(marker => marker.name === 'g').length, 2,
    'The spatial plot contains component markers only.');
  assert.match(status.textContent, /2 个唯一器件归属的 Pad 可按 ID 查看原始 X\/Y 字段（坐标框架与锚点未验证）/);
  assert.match(status.textContent, /5 个 Pad 因归属、ID 或坐标未知\/歧义未标记/);
  assert.equal(preview.selectPadByPrimitiveId('pad-1'), true);
  assert.match(details.textContent, /U1/);
  assert.match(details.textContent, /物理 Pad 1 · ID pad-1/);
  assert.match(details.textContent, /X -10 \/ Y 5 mil/);
  assert.match(details.textContent, /坐标框架及几何锚点未验证.*不叠加到器件位置图.*Pin→Pad 电气映射/);
  assert.equal(svg.children.filter(marker => marker.name === 'g').length, 2);
  assert.equal(preview.selectPadByPrimitiveId('pad-2'), true);
  assert.match(details.textContent, /物理 Pad 1 · ID pad-2/);
  assert.equal(preview.selectPadByPrimitiveId('duplicate-pad'), false);
});

test('duplicate component identities cannot own a Pad position marker', () => {
  const duplicateComponents = [
    component('U1', 0, 0, 0, 'component-1'),
    component('U2', 10, 10, 0, 'component-1'),
  ];
  const model = collectPcbPositions(snapshot(3, 'pcb-1', duplicateComponents,
    [physicalPad('pad-1', '1', 'component-1', 5, 5)]));
  assert.equal(model.pads.length, 0);
});

test('a uniquely owned Pad raw position remains readable without a component spatial preview', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const details = new Element('details');
  const preview = createPcbPreview({ svg, status, details, documentRef });
  preview.render(snapshot(3, 'pcb-1', [
    { ...component('U1', 1, 2, 0, 'component-1'), x: unknown('component_x_missing') },
  ], [physicalPad('pad-1', '1', 'component-1', 12.5, -4)]));
  assert.equal(svg.children.length, 0);
  assert.equal(preview.selectPadByPrimitiveId('pad-1'), true);
  assert.match(details.textContent, /U1 · 物理 Pad 1 · ID pad-1/);
  assert.match(details.textContent, /API 原始 X 12\.5 \/ Y -4 mil/);
  assert.match(details.textContent, /坐标框架及几何锚点未验证.*不叠加到器件位置图/);
  assert.match(status.textContent, /没有可观测的有限器件中心和旋转角度/);
});
