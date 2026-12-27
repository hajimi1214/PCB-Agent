import assert from 'node:assert/strict';
import test from 'node:test';
import { compareDrcRuns, runPcbDrc } from './drc.js';

function violation(index = 1) {
  return {
    ruleName: 'Clearance', errorType: 'clearance', explanation: 'Below required spacing',
    globalIndex: `violation-${index}`, layerIds: [1], position: { x: 100, y: 200 },
    obj1: 'pad-a', obj1Type: 'pad', obj2: 'track-b', obj2Type: 'track',
    minDistance: 4, clearance: 6,
  };
}

function netlistViolation(index = 1) {
  return { ...violation(index), ruleName: 'Import Changes', errorType: 'Netlist Error' };
}

function result(overrides = {}) {
  return {
    state: 'failed', totalCount: 1, failedItems: 0, checkedAt: 1234,
    groups: [{ name: 'Clearance', count: 1 }], violations: [violation()],
    ...overrides,
  };
}

function observedResult(violations, overrides = {}) {
  return {
    status: 'observed',
    state: 'failed',
    totalCount: violations.length,
    reportedViolationCount: violations.length,
    violationsTruncated: false,
    violations,
    ...overrides,
  };
}

function drcRun(target_key, violations, overrides = {}) {
  return { target_key, result: observedResult(violations, overrides) };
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

test('detects netlist errors after the displayed violation limit', async () => {
  const violations = Array.from({ length: 205 }, (_, index) => violation(index + 1));
  violations[200] = netlistViolation(201);
  violations[204] = netlistViolation(205);
  const output = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => result({
    state: 'incomplete', totalCount: 205, failedItems: 1, violations,
  }) } });

  assert.equal(output.violations.length, 200);
  assert.equal(output.violationsTruncated, true);
  assert.deepEqual(output.netlistCheck, { status: 'blocked', checkedCount: 205, mismatchCount: 2 });
});

test('reports netlist status as unknown when native violation details are omitted', async () => {
  const output = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => result({
    totalCount: 2, violations: [violation()],
  }) } });

  assert.equal(output.violationsTruncated, true);
  assert.deepEqual(output.netlistCheck, { status: 'unknown', checkedCount: 1, mismatchCount: 0 });
});

test('reports netlist status as not reported after scanning all returned violations', async () => {
  const output = await runPcbDrc({ pcb_Drc: { checkDetailed: async () => result({
    totalCount: 205, violations: Array.from({ length: 205 }, (_, index) => violation(index + 1)),
  }) } });

  assert.equal(output.violationsTruncated, true);
  assert.deepEqual(output.netlistCheck, { status: 'not_reported', checkedCount: 205, mismatchCount: 0 });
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

test('compares complete DRC runs as a violation multiset without exposing details', () => {
  const persistent = violation(1);
  const resolved = { ...violation(2), obj1: 'pad-resolved' };
  const introduced = { ...violation(3), obj1: 'pad-introduced' };
  const output = compareDrcRuns(
    drcRun('target-1', [persistent, persistent, resolved]),
    drcRun('target-1', [persistent, introduced, introduced]),
  );

  assert.deepEqual(output, {
    schema: 'pcb-agent-drc-run-diff/1',
    status: 'compared',
    reason: null,
    counts: { introduced: 2, resolved: 2, persistent: 1 },
    previousTotalCount: 3,
    currentTotalCount: 3,
  });
  assert.doesNotMatch(JSON.stringify(output), /violation-|pad-a|track-b|100|200/);
});

test('keeps a violation persistent when native order index and measured distance change', () => {
  const previous = violation(1);
  const current = { ...violation(99), minDistance: 5, clearance: 6 };
  const output = compareDrcRuns(
    drcRun('target-1', [previous]),
    drcRun('target-1', [current]),
  );

  assert.equal(output.status, 'compared');
  assert.deepEqual(output.counts, { introduced: 0, resolved: 0, persistent: 1 });
});

test('returns a fixed unknown reason when the DRC target changes', () => {
  const output = compareDrcRuns(
    drcRun('target-1', [violation(1)]),
    drcRun('target-2', [violation(2)]),
  );

  assert.deepEqual(output, {
    schema: 'pcb-agent-drc-run-diff/1',
    status: 'unknown',
    reason: 'comparison_preconditions_not_met',
    counts: null,
    previousTotalCount: 1,
    currentTotalCount: 1,
  });
});

test('returns a fixed unknown reason when either DRC result is truncated', () => {
  const output = compareDrcRuns(
    drcRun('target-1', [violation(1)]),
    drcRun('target-1', [violation(1)], { violationsTruncated: true, totalCount: 2 }),
  );

  assert.deepEqual(output, {
    schema: 'pcb-agent-drc-run-diff/1',
    status: 'unknown',
    reason: 'comparison_preconditions_not_met',
    counts: null,
    previousTotalCount: 1,
    currentTotalCount: 2,
  });
});
