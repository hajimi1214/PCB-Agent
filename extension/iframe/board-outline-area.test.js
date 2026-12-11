import assert from 'node:assert/strict';
import test from 'node:test';
import { buildCapturedBoardOutlineAreaInputs } from './board-outline-area.js';

const observed = value => ({ status: 'observed', value });
const outline = (id, source) => ({ kind: 'board_outline', primitiveId: observed(id), polygonSource: observed(source) });
const snapshot = rows => ({
  status: 'observed', currentDocument: observed({ documentType: 3, uuid: 'test-pcb' }),
  board: observed({ identity: observed('test-board'), pcbUuid: observed('test-pcb') }),
  details: { copperPrimitives: rows },
});

test('requires explicit supported units and never upgrades raw native coordinates to mm', () => {
  const input = snapshot([outline('a', ['R', 0, 0, 10, 20, 0, 0])]);
  assert.deepEqual(buildCapturedBoardOutlineAreaInputs(input), {
    status: 'unknown', rows: [], skipped: [], reason: 'unit_required',
  });
  assert.equal(buildCapturedBoardOutlineAreaInputs(input, { unit: 'native_svg_unit' }).reason, 'unit_unsupported');
  const model = buildCapturedBoardOutlineAreaInputs(input, { unit: 'mil' });
  assert.equal(model.status, 'ready');
  assert.deepEqual(model.rows[0].request, {
    operation: 'area', context: { board_id: 'test-board', frame_id: 'native-svg:test-pcb', unit: 'mil' },
    polygon: { kind: 'polygon', outer: [['0', '0'], ['10', '0'], ['10', '20'], ['0', '20']], holes: [] },
  });
  assert.ok(model.rows[0].limitationCodes.includes('user_supplied_unit_not_eda_verified'));
  assert.ok(model.rows[0].limitationCodes.includes('polygon_topology_to_be_validated_by_kernel'));
});

test('keeps every supported primitive independent, removes explicit duplicate closure and reports skipped shapes', () => {
  const input = snapshot([
    outline('closed', [0, 0, 'L', 5, 0, 5, 5, 0, 0]),
    outline('rectangle', ['R', 10, 10, 4, 5, 0, 0]),
    outline('curve', [0, 0, 'ARC', 90, 10, 10]),
    outline('complex', [[0, 0, 'L', 5, 0, 5, 5]]),
    outline('rounded', ['R', 10, 10, 4, 5, 0, 1]),
    { kind: 'board_outline', primitiveId: observed('unknown'), polygonSource: { status: 'unknown', reason: 'getter_failed' } },
  ]);
  const before = JSON.stringify(input);
  const result = buildCapturedBoardOutlineAreaInputs(input, { unit: 'mm' });
  assert.equal(result.status, 'ready');
  assert.deepEqual(result.rows.map(row => row.primitiveId), ['closed', 'rectangle']);
  assert.deepEqual(result.rows[0].request.polygon.outer, [['0', '0'], ['5', '0'], ['5', '5']]);
  assert.deepEqual(result.rows.map(row => row.request.polygon.holes), [[], []]);
  assert.deepEqual(result.skipped.map(row => row.reason), [
    'polygon_command_not_supported', 'complex_polygon_not_supported',
    'rotated_or_rounded_rectangle_not_supported', 'getter_failed',
  ]);
  assert.equal(JSON.stringify(input), before);
});

test('keeps unknown or ambiguous target identities out of area requests', () => {
  const shape = outline('duplicate', ['R', 0, 0, 10, 20, 0, 0]);
  assert.equal(buildCapturedBoardOutlineAreaInputs(snapshot([shape, shape]), { unit: 'mm' }).rows.length, 0);
  const unknown = snapshot([shape]);
  unknown.board = { status: 'unknown' };
  assert.equal(buildCapturedBoardOutlineAreaInputs(unknown, { unit: 'mm' }).reason, 'board_or_pcb_identity_not_observed');
  const wrongPcb = snapshot([shape]);
  wrongPcb.board.value.pcbUuid = observed('other-pcb');
  assert.equal(buildCapturedBoardOutlineAreaInputs(wrongPcb, { unit: 'mm' }).reason, 'board_pcb_identity_mismatch');
});
