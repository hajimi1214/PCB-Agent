import assert from 'node:assert/strict';
import test from 'node:test';
import { renderAutodesignPreview } from './autodesign-preview.js';

class Element {
  constructor(name = 'element') {
    this.name = name;
    this.attributes = new Map();
    this.children = [];
    this.listeners = new Map();
    this._textContent = '';
  }

  get textContent() { return this._textContent + this.children.map(child => child.textContent).join(''); }
  set textContent(value) { this._textContent = String(value); this.replaceChildren(); }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  addEventListener(name, listener) { this.listeners.set(name, listener); }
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
        { id: 'J1.1', kind: 'smd', x_mm: '2', y_mm: '3', diameter_mm: '0.4', layer: 'F.Cu' },
        { id: 'U1.1', kind: 'smd', x_mm: '10', y_mm: '3', diameter_mm: '0.4', layer: 'B.Cu' },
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
    const current = result();
    current.placement_grouping = {
      algorithm: 'greedy_modularity_v1', status: 'derived', basis: 'observed_pcb_ir_net_membership',
      cluster_count: 2, semantic_function_inferred: false,
    };
    const outcome = renderAutodesignPreview(container, current);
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
    assert.match(note.textContent, /2 个输入模型声明的 PCB-IR 连通簇/);
    assert.doesNotMatch(note.textContent, /已完成器件功能分类/);
    assert.doesNotMatch(svg.textContent, /9999|8888/, 'Grid-coordinate route paths are never projected as millimeters.');
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('renders plated drill stacks and NPTH mechanical keepouts distinctly', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const current = result();
    current.selected.pads.push(
      { id: 'J1.2', kind: 'tht', plated: true, layers: ['F.Cu', 'In1.Cu', 'B.Cu'],
        x_mm: '4', y_mm: '5', diameter_mm: '1.2', hole_diameter_mm: '0.4' },
      { id: 'MH1', kind: 'npth', plated: false, layers: ['F.Cu', 'In1.Cu', 'B.Cu'],
        x_mm: '7', y_mm: '5', diameter_mm: '0.8', hole_diameter_mm: '0.8' },
    );
    const container = new Element('container');

    const outcome = renderAutodesignPreview(container, current);

    assert.equal(outcome.status, 'rendered');
    const [svg] = container.children;
    const plated = svg.children.find(node => node.getAttribute('data-kind') === 'tht');
    const platedDrill = svg.children.find(node => node.getAttribute('data-kind') === 'tht-drill');
    const npth = svg.children.find(node => node.getAttribute('data-kind') === 'npth');
    const marks = svg.children.filter(node => node.getAttribute('data-kind') === 'npth-mark');
    assert.equal(plated.getAttribute('data-layers'), 'F.Cu,In1.Cu,B.Cu');
    assert.match(plated.getAttribute('aria-label'), /镀通层 F\.Cu、In1\.Cu、B\.Cu/);
    assert.ok(platedDrill);
    assert.equal(npth.getAttribute('data-layers'), 'F.Cu,In1.Cu,B.Cu');
    assert.match(npth.getAttribute('aria-label'), /全活动铜层机械禁布/);
    assert.equal(marks.length, 2);
    assert.match(svg.children.find(node => node.name === 'desc').textContent, /1 个全层禁布机械孔/);
    assert.match(container.children[1].textContent, /4 个 Pad/);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('renders the candidate board boundary and conservative static keepout AABBs', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const current = result();
    current.selected.preview_geometry = {
      board_bounds_mm: { min_x: '0', min_y: '0', max_x: '20', max_y: '10' },
      obstacles: [{ kind: 'cutout', bounds_mm: {
        min_x: '4', min_y: '2', max_x: '6.5', max_y: '5.5',
      }, layers: ['F.Cu', 'B.Cu'] }],
    };
    const container = new Element('container');

    renderAutodesignPreview(container, current);

    const [svg] = container.children;
    const boardOutline = svg.children.find(node => node.getAttribute('data-board-outline') === 'true');
    const cutout = svg.children.find(node => node.getAttribute('data-obstacle-kind') === 'cutout');
    assert.ok(boardOutline);
    assert.ok(cutout);
    assert.equal(cutout.getAttribute('data-layers'), 'F.Cu,B.Cu');
    assert.match(cutout.getAttribute('aria-label'), /AABB/);
    assert.match(svg.children.find(node => node.name === 'desc').textContent, /1 个保守 AABB 障碍/);
    current.selected.preview_geometry.obstacles_truncated = true;
    renderAutodesignPreview(container, current);
    assert.match(container.children[0].children.find(node => node.name === 'desc').textContent,
      /障碍显示已截断/);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('renders an observed nonrectangular board outline as its actual polygon', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const current = result();
    current.selected.preview_geometry = {
      board_bounds_mm: { min_x: '0', min_y: '0', max_x: '10', max_y: '6' },
      board_outline_points_mm: [
        { x: '0', y: '0' }, { x: '10', y: '0' }, { x: '10', y: '6' },
        { x: '7', y: '6' }, { x: '7', y: '4' }, { x: '4', y: '4' },
        { x: '4', y: '6' }, { x: '0', y: '6' },
      ],
      obstacles: [
        { kind: 'keepout', id: 'board-outline:outside-1', bounds_mm: {
          min_x: '4', min_y: '4', max_x: '7', max_y: '6',
        }, layers: ['F.Cu'] },
      ],
    };
    const container = new Element('container');

    renderAutodesignPreview(container, current);

    const [svg] = container.children;
    const outline = svg.children.find(node => node.getAttribute('data-board-outline') === 'true');
    assert.equal(outline.name, 'polygon');
    assert.equal(outline.getAttribute('aria-label'), '毫米多边形板框轮廓');
    assert.equal(outline.getAttribute('points').trim().split(/\s+/).length, 8);
    assert.equal(svg.children.filter(node => node.getAttribute('data-obstacle-kind') !== null).length, 0);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('renders observed board outline holes with even-odd fill semantics', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const current = result();
    current.selected.preview_geometry = {
      board_bounds_mm: { min_x: '0', min_y: '0', max_x: '10', max_y: '6' },
      board_outline_points_mm: [
        { x: '0', y: '0' }, { x: '10', y: '0' }, { x: '10', y: '6' }, { x: '0', y: '6' },
      ],
      board_outline_holes_mm: [[
        { x: '4', y: '2' }, { x: '6', y: '2' }, { x: '6', y: '4' }, { x: '4', y: '4' },
      ]],
      obstacles: [],
    };
    const container = new Element('container');

    renderAutodesignPreview(container, current);

    const [svg] = container.children;
    const outline = svg.children.find(node => node.getAttribute('data-board-outline') === 'true');
    assert.equal(outline.name, 'path');
    assert.equal(outline.getAttribute('fill-rule'), 'evenodd');
    assert.equal((outline.getAttribute('d').match(/Z/g) || []).length, 2);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('compares only candidate metrics present in the result and marks missing values unknown', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const container = new Element('container');
    const current = result();
    current.candidates = [
      {
        placement_candidate_id: 'a'.repeat(64),
        routing: { summary: { length_mm_estimate: '12.50', via_count: 0, bend_count: 2,
          negotiated_congestion_penalty: 40 } },
        placement_objectives: { hpwl: '8.25', functional_group_spread: '2' },
      },
      {
        placement_candidate_id: 'b'.repeat(64),
        routing: { summary: { via_count: 3, bend_count: 1 } },
        placement_objectives: { movement_from_current: '1.5' },
      },
    ];
    renderAutodesignPreview(container, current);

    const section = container.children.find(child => child.name === 'section');
    assert.ok(section);
    assert.match(section.textContent, /候选顺序不代表排名或推荐/);
    const table = section.children.find(child => child.name === 'table');
    assert.equal(table.getAttribute('aria-label'), '自动设计候选指标并排比较');
    const headerCells = table.children[0].children[0].children;
    assert.equal(headerCells[1].textContent, '候选 aaaaaaaaaaaa');
    assert.equal(headerCells[2].textContent, '候选 bbbbbbbbbbbb');
    const rows = table.children.find(child => child.name === 'tbody').children;
    assert.deepEqual(rows.map(row => row.children.slice(1).map(cell => cell.textContent)), [
      ['12.50', '未知'],
      ['0', '3'],
      ['2', '1'],
      ['40', '未知'],
      ['8.25', '未知'],
      ['2', '未知'],
      ['未知', '1.5'],
      ['未知', '未知'],
    ]);
    assert.match(section.textContent, /未知不表示 0/);
  } finally {
    if (priorDocument === undefined) delete globalThis.document;
    else globalThis.document = priorDocument;
  }
});

test('switches the read-only layout preview without changing the selected writeback candidate', () => {
  const priorDocument = globalThis.document;
  globalThis.document = documentRef;
  try {
    const container = new Element('container');
    const current = result();
    current.selected.placement_candidate_id = 'selected-a';
    current.candidates = [
      { placement_candidate_id: 'selected-a', routing: { summary: { via_count: 0 } } },
      { placement_candidate_id: 'alternate-b',
        placement: { placements: [{ reference: 'R2', center: { x: '15', y: '7', unit: 'mm' },
          envelope: { width: '2', height: '1', unit: 'mm' } }] },
        pads: [], operations: [], routing: { routes: [{ status: 'routed' }] },
        placement_objectives: { hpwl: '3' } },
    ];
    let previewCandidateId = null;

    renderAutodesignPreview(container, current, candidateId => { previewCandidateId = candidateId; });

    const comparison = container.children.find(child => child.name === 'section');
    const table = comparison.children.find(child => child.name === 'table');
    const previewRow = table.children.find(child => child.name === 'tfoot').children[0];
    const previewButton = previewRow.children[2].children[0];
    assert.equal(previewButton.textContent, '仅预览此候选');
    previewButton.listeners.get('click')();
    assert.equal(previewCandidateId, 'alternate-b');

    const [svg, updatedComparison, note] = container.children;
    assert.match(svg.textContent, /R2/);
    assert.doesNotMatch(svg.textContent, /J1|U1/);
    assert.match(note.textContent, /只读预览候选/);
    assert.match(note.textContent, /不改变算法选中候选或写回计划/);
    assert.ok(note.textContent.includes('路径/障碍不会推测绘制'));
    assert.equal(current.selected.placement_candidate_id, 'selected-a');
    const updatedTable = updatedComparison.children.find(child => child.name === 'table');
    assert.equal(updatedTable.children.find(child => child.name === 'tfoot').children[0].children[2]
      .children[0].textContent, '当前预览');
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
