import assert from 'node:assert/strict';
import test from 'node:test';
import { runPcbDrc } from './drc.js';

function violation(index = 1) {
  return {
    ruleName: 'Clearance', errorType: 'clearance', explanation: 'Below required spacing',
    globalIndex: `violation-${index}`, layerIds: [1], position: { x: 100, y: 200 },
    obj1: 'pad-a', obj1Type: 'pad', obj2: 'track-b', obj2Type: 'track',
    minDistance: 4, clearance: 6,
  };
}

function result(overrides = {}) {
  return {
    state: 'failed', totalCount: 1, failedItems: 0, checkedAt: 1234,
    groups: [{ name: 'Clearance', count: 1 }], violations: [violation()],
    ...overrides,
  };
}

test('runs explicit detailed DRC and returns bounded native result facts', async () => {
  let options;
  const output = await runPcbDrc({ pcb_Drc: { async checkDetailed(value) {
    options = value;
    return result();
  } } });

  assert.deepEqual(options, { includeGroups: true });
  assert.equal(output.status, 'observed');
  assert.equal(output.state, 'failed');
  assert.equal(output.totalCount, 1);
  assert.equal(output.failedItems, 0);
  assert.equal(output.checkedAt, 1234);
  assert.deepEqual(output.groups, [{ name: 'Clearance', count: 1 }]);
  assert.deepEqual(output.violations, [violation()]);
  assert.equal(output.violationsTruncated, false);
});

test('caps displayed violation details while preserving native counts', async () => {
  const output = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => result({
    state: 'incomplete', totalCount: 205, failedItems: 1,
    violations: Array.from({ length: 205 }, (_, index) => violation(index + 1)),
  }) } });

  assert.equal(output.status, 'observed');
  assert.equal(output.totalCount, 205);
  assert.equal(output.reportedViolationCount, 205);
  assert.equal(output.violations.length, 200);
  assert.equal(output.violationsTruncated, true);
});

test('reports omitted details as potentially truncated even when API returns fewer rows', async () => {
  const output = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => result({ totalCount: 4 }) } });
  assert.equal(output.status, 'observed');
  assert.equal(output.totalCount, 4);
  assert.equal(output.reportedViolationCount, 1);
  assert.equal(output.violationsTruncated, true);
});

test('missing or throwing API returns unknown without exposing exception text', async () => {
  const missing = await runPcbDrc({});
  const failed = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => { throw new Error('private raw diagnostic'); } } });

  assert.equal(missing.status, 'unknown');
  assert.equal(missing.reason, 'api_missing:pcb_Drc.checkDetailed');
  assert.equal(failed.status, 'unknown');
  assert.equal(failed.reason, 'drc_check_failed');
  assert.doesNotMatch(JSON.stringify(failed), /private raw diagnostic/);
});

test('rejects malformed result fields and inconsistent incomplete state', async () => {
  for (const malformed of [
    result({ state: 'maybe' }),
    result({ totalCount: -1 }),
    result({ violations: [{ ...violation(), position: { x: Infinity, y: 2 } }] }),
    result({ violations: [{ ...violation(), layerIds: Array(65).fill(1) }] }),
    result({ groups: [{ name: 'bad', count: -1 }] }),
    result({ failedItems: 1, state: 'failed' }),
    result({ violations: [violation(), violation(2)], totalCount: 1 }),
  ]) {
    const output = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => malformed } });
    assert.equal(output.status, 'unknown');
    assert.equal(output.reason, 'drc_result_invalid');
    assert.equal(output.state, 'unknown');
    assert.equal(output.violations.length, 0);
  }
});
