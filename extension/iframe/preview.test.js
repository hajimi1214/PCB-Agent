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
function snapshot(documentType, uuid, components = []) {
  return {
    status: 'observed',
    project: fact({ uuid: 'project-1' }),
    currentDocument: fact({ uuid, documentType }),
    details: { components },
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
