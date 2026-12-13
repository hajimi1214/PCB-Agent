import assert from 'node:assert/strict';
import test from 'node:test';
import { buildTaskInventoryCsv } from './task-inventory-csv.js';

test('model task inventory CSV preserves unknown counts and coverage', () => {
  const csv = buildTaskInventoryCsv({
    taskId: '=unsafe', taskType: 'model.validate', status: 'succeeded', inputSha256: 'a'.repeat(64),
    target: { target_sha256: 'b'.repeat(64) },
    result: { valid: true, inventory: {
      boards: { observed: 1, expected: 1, status: 'complete' },
      components: { observed: 14, expected: 14, status: 'complete' },
      logical_pins: { observed: 84, expected: null, status: 'unknown' },
      physical_pads: { observed: 96, expected: 96, status: 'partial' },
      nets: { observed: 19, expected: 19, status: 'complete' },
      explicit_nc: { observed: 8, expected: 8, status: 'complete' },
    } },
  });
  const [header, ...rows] = csv.slice(1).trimEnd().split('\r\n');
  assert.match(header, /object_type,observed,expected,coverage_status,scope/);
  assert.equal(rows.length, 6);
  assert.ok(rows[0].includes("pcb-agent-model-task-inventory/1,'=unsafe,model.validate,succeeded"));
  assert.ok(rows.some(row => row.endsWith('logical_pins,84,UNKNOWN,unknown,submitted_model_only_not_drc')));
  assert.ok(rows.some(row => row.endsWith('physical_pads,96,96,partial,submitted_model_only_not_drc')));
  assert.throws(() => buildTaskInventoryCsv({ taskType: 'model.validate', status: 'running', result: {} }),
    { message: 'model_task_inventory_unavailable' });
});
