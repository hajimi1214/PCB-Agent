import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAutodesignPreview } from './autodesign-preview.js';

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
  append(...children) { for (const child of children) this.children.push(child); }
  replaceChildren(...children) { this.children = [...children]; }
}

const documentRef = {
  createElement: name => new Element(name),
  createElementNS: (_namespace, name) => new Element(name),
};

function result() {
  return {
    schema: 'pcb-agent-autodesign/1',
    status: 'candidate',
    selected: {
      placement: { placements: [
        { reference: 'J1', center: { x: '2', y: '3', unit: 'mm' }, envelope: { width: '4', height: '2', unit: 'mm' } },
        { reference: 'U1', center: { x: '10', y: '3', unit: 'mm' }, envelope: { width: '2', height: '4', unit: 'mm' } },
      ] },
      pads: [
        { id: 'J1.1', x_mm: '2', y_mm: '3', diameter_mm: '0.4', layer: 'F.Cu' },
        { id: 'U1.1', x_mm: '10', y_mm: '3', diameter_mm: '0.4', layer: 'B.Cu' },
      ],
      operations: [
        { type: 'track.create', net_id: 'sig', layer: 'F.Cu', start_mm: { x: '2', y: '3' }, end_mm: { x: '6', y: '3' }, width_mm: '0.2' },
        { type: 'track.create', net_id: 'sig', layer: 'B.Cu', start_mm: { x: '6', y: '3' }, end_mm: { x: '10', y: '3' }, width_mm: '0.2' },
        { type: 'via.candidate', net_id: 'sig', center_mm: { x: '6', y: '3' }, from_layer: 'F.Cu', to_layer: 'B.Cu', diameter_mm: '0.6' },
      ],
      routing: { routes: [
        { net_id: 'sig', status: 'routed', path: [{ x: 9999, y: 9999 }] },
        { net_id: 'gnd', status: 'unrouted', path: [{ x: 8888, y: 8888 }] },
      ] },
    },
  };
}

test('renders selected millimeter envelopes, pads, layer-specific tracks and via candidates accessibly', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const container = new Element('container');
    const outcome = renderAutodesignPreview(container, result());
    assert.deepEqual(outcome, { status: 'rendered', componentCount: 2, branchCount: 1 });

    const [svg, note] = container.children;
    assert.equal(svg.name, 'svg');
    assert.equal(svg.getAttribute('role'), 'img');
    assert.equal(svg.getAttribute('aria-labelledby'), 'autodesign-preview-title autodesign-preview-desc');
    assert.match(svg.children.find(child => child.name === 'desc').textContent, /毫米走线/);
    assert.equal(svg.children.filter(child => child.name === 'rect').length, 2);
    assert.equal(svg.children.filter(child => child.name === 'line').length, 2);
    assert.equal(new Set(svg.children.filter(child => child.name === 'line').map(line => line.getAttribute('stroke'))).size, 2);
    assert.equal(svg.children.filter(child => child.name === 'circle' && child.getAttribute('data-layer')).length, 2);
    assert.equal(svg.children.filter(child => child.name === 'circle' &&
      child.getAttribute('aria-label')?.startsWith('过孔候选')).length, 1);
    assert.match(note.textContent, /布局\/网格候选示意，单位 mm/);
    assert.doesNotMatch(svg.textContent, /9999|8888/, 'Grid-coordinate route paths are never projected as millimeters.');
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('clears previous render for missing mm operations and empty or incompatible results', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const container = new Element('container');
    const current = result();
    current.selected.operations = [];
    assert.deepEqual(renderAutodesignPreview(container, current), {
      status: 'rendered', componentCount: 2, branchCount: 1,
    });
    assert.equal(container.children[0].children.filter(child => child.name === 'line').length, 0);
    assert.match(container.textContent, /路径未绘制/);

    assert.deepEqual(renderAutodesignPreview(container, { schema: 'pcb-agent-autodesign/1', status: 'infeasible', selected: null }), {
      status: 'empty', componentCount: 0, branchCount: 0,
    });
    assert.equal(container.children.some(child => child.name === 'svg'), false);
    assert.match(container.textContent, /没有可预览/);

    assert.deepEqual(renderAutodesignPreview(container, { schema: 'unsupported' }), {
      status: 'unavailable', componentCount: 0, branchCount: 0,
    });
    assert.equal(container.children.some(child => child.name === 'svg'), false);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});
