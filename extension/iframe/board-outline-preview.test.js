import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBoardOutlineSource, collectBoardOutlines, createBoardOutlinePreview } from './board-outline-preview.js';

const observed = value => ({ status: 'observed', value });
const snapshot = rows => ({
  status: 'observed', currentDocument: observed({ documentType: 3 }),
  details: { copperPrimitives: rows },
});
const outline = source => ({ kind: 'board_outline', primitiveId: observed('outline'), polygonSource: observed(source) });

test('parses observed straight Polygon sources and plain rectangles without changing SVG coordinates', () => {
  const fact = observed([10, 20, 'L', 30, 20, 'L', 30, 40, 10, 40]);
  const original = JSON.stringify(fact);
  const model = parseBoardOutlineSource(fact);
  assert.equal(model.status, 'renderable');
  assert.equal(model.coordinateSystem, 'svg_y_down');
  assert.equal(model.closure, 'native_auto_close');
  assert.deepEqual(model.points, [{ x: 10, y: 20 }, { x: 30, y: 20 }, { x: 30, y: 40 }, { x: 10, y: 40 }]);
  assert.deepEqual(model.bounds, { minX: 10, minY: 20, maxX: 30, maxY: 40 });
  assert.equal(JSON.stringify(fact), original);
  assert.equal(parseBoardOutlineSource(observed([0, 0, 'L', 5, 0, 5, 5, 0, 0])).closure, 'explicit');
  const rectangle = parseBoardOutlineSource(observed(['R', -10, 20, 30, 40, 0, 0]));
  assert.equal(rectangle.kind, 'rectangle');
  assert.deepEqual(rectangle.bounds, { minX: -10, minY: 20, maxX: 20, maxY: 60 });
});

test('keeps unknown, unsupported commands, complex polygons and invalid coordinates explicit', () => {
  assert.deepEqual(parseBoardOutlineSource({ status: 'unknown', reason: 'getter_missing' }), {
    status: 'unknown', reason: 'getter_missing',
  });
  for (const source of [[0, 0, 'ARC', 90, 10, 10], [0, 0, 'CARC', 90, 10, 10], [0, 0, 'C', 1, 2, 3, 4, 5, 6],
    ['CIRCLE', 10, 20, 4], ['R', 0, 0, 10, 20, 90, 0], ['R', 0, 0, 10, 20, 0, 1], [[0, 0, 'L', 5, 0, 5, 5]]]) {
    assert.equal(parseBoardOutlineSource(observed(source)).status, 'unsupported', JSON.stringify(source));
  }
  for (const source of [null, [], [0, 0, 10, 10], [0, 0, 'L'], [0, 0, 'L', 1, 1],
    [0, 0, 'L', 1, 1, 2], [0, 0, 'L', 10, NaN, 10, 10], ['R', 0, 0, -10, 20, 0, 0],
    ['R', 0, 0, Infinity, 20, 0, 0], ['R', 0, 0, 10, 20, 0]]) {
    assert.equal(parseBoardOutlineSource(observed(source)).status, 'unknown', JSON.stringify(source));
  }
});

class Element {
  constructor(name) { this.name = name; this.attributes = new Map(); this.children = []; this.textContent = ''; }
  setAttribute(name, value) { this.attributes.set(name, value); }
  getAttribute(name) { return this.attributes.get(name); }
  replaceChildren() { this.children = []; }
  append(child) { this.children.push(child); }
}

test('renders only safe supported paths, reports skipped shapes and clears stale or non-PCB previews', () => {
  const svg = new Element('svg');
  const status = new Element('status');
  const renderer = createBoardOutlinePreview({ svg, status, documentRef: {
    createElementNS: (_namespace, name) => new Element(name),
  } });
  const input = snapshot([
    outline([0, 0, 'L', 10, 0, 10, 20, 0, 20]),
    outline(['R', 30, 40, 10, 20, 0, 0]),
    outline(['CIRCLE', 2, 3, 4]),
    { kind: 'line', polygonSource: observed([0, 0, 'L', 5, 0, 5, 5]) },
  ]);
  const model = renderer.render(input);
  assert.equal(model.status, 'ready');
  assert.equal(model.total, 3);
  assert.equal(model.outlines.length, 2);
  assert.equal(model.skipped[0].reason, 'polygon_command_not_supported');
  assert.deepEqual(collectBoardOutlines(input), model);
  assert.equal(svg.children.length, 2);
  assert.equal(svg.children[0].getAttribute('d'), 'M 0 0 L 10 0 L 10 20 L 0 20 Z');
  assert.equal(svg.children[0].getAttribute('fill'), 'none');
  assert.equal(svg.getAttribute('viewBox'), '-3 -3 46 66');
  assert.match(status.textContent, /显示 2 \/ 3.*跳过 1/);
  assert.match(status.textContent, /自动首尾闭合/);
  assert.match(status.textContent, /不验证板框拓扑、孔洞、DRC 或制造要求/);

  assert.equal(renderer.render(snapshot([outline(['R', 0, 0, 10, 20, 0, 1])])).status, 'unknown');
  assert.equal(svg.children.length, 0);
  assert.equal(svg.getAttribute('viewBox'), '0 0 1 1');
  assert.equal(renderer.render({ ...input, currentDocument: observed({ documentType: 2 }) }).reason, 'current_document_not_pcb');
  assert.equal(svg.children.length, 0);
});
