import assert from 'node:assert/strict';
import test from 'node:test';
import { classifyNetlistGate } from './netlist-gate.js';
import { bindNativeNetlistComparisonTarget, compareNativeNetlists,
  proveNativeNetlistCaptureCoverage } from './native-netlist-compare.js';

function observed(value) { return { status: 'observed', value }; }
const CAPTURE_SHA256 = 'b'.repeat(64);

const snapshot = {
  project: observed({ uuid: 'project-test' }),
  board: observed({ pcbUuid: observed('pcb-test'), schematicUuid: observed('sch-test') }),
};

function drc(overrides = {}) {
  return {
    status: 'observed', state: 'passed', violationsTruncated: false, violations: [],
    reportedViolationCount: 0, checkedAt: 500,
    netlistCheck: { status: 'not_reported', checkedCount: 0, mismatchCount: 0 },
    ...overrides,
  };
}

function nativeSnapshot(side, netName) {
  const schematic = side === 'schematic';
  const snapshot = {
    project: observed({ uuid: 'project-test' }),
    currentDocument: observed({ documentType: schematic ? 1 : 3, uuid: schematic ? 'sch-test' : 'pcb-test' }),
    board: observed({ pcbUuid: observed('pcb-test'), schematicUuid: observed('sch-test') }),
    statistics: { components: observed({ count: 1 }) },
    details: { components: [{ primitiveId: observed('primitive-u1'), uniqueId: observed('u1'), designator: observed('U1') }] },
  };
  if (schematic) {
    snapshot.details.boardInventory = { value: [{
      parentProjectUuid: observed('project-test'), pcbUuid: observed('pcb-test'), schematicUuid: observed('sch-test'),
      current: observed(true), schematicPageCount: observed(1), schematicPageUuids: observed(['sch-test']),
    }] };
    snapshot.statistics.logicalPins = observed({ scope: 'current_schematic_page', count: 1 });
    snapshot.details.pins = [{ componentPrimitiveId: observed('primitive-u1'), number: observed('1') }];
  } else {
    snapshot.statistics.physicalPads = observed({ scope: 'current_pcb_document', count: 1 });
    snapshot.details.pads = [{ componentPrimitiveId: observed('primitive-u1'), number: observed('1'), net: observed(netName) }];
  }
  return snapshot;
}

function comparison(netMismatch = false, sequence = 1) {
  const schematicNetlist = { projectId: 'project-test', components: {
    u1: { props: { Designator: 'U1', 'Unique ID': 'u1' }, pinInfoMap: { p1: { number: '1', net: 'N1' } } },
  } };
  const pcbNet = netMismatch ? 'N2' : 'N1';
  const pcbNetlist = { projectId: 'project-test', components: {
    u1: { props: { Designator: 'U1', 'Unique ID': 'u1' }, pinInfoMap: { p1: { number: '1', net: pcbNet } } },
  } };
  const schematicCoverage = proveNativeNetlistCaptureCoverage(schematicNetlist, nativeSnapshot('schematic'), 'schematic',
    'c'.repeat(64));
  const pcbCoverage = proveNativeNetlistCaptureCoverage(pcbNetlist, nativeSnapshot('pcb', pcbNet), 'pcb', CAPTURE_SHA256);
  const result = compareNativeNetlists({ schematicNetlist, pcbNetlist, expectedProjectUuid: 'project-test',
    schematicSourceMetadata: { format: 'JLCEDA', coverage: schematicCoverage },
    pcbSourceMetadata: { format: 'JLCEDA', coverage: pcbCoverage } });
  return bindNativeNetlistComparisonTarget(result,
    { projectUuid: 'project-test', pcbUuid: 'pcb-test', schematicUuid: 'sch-test' }, sequence);
}

test('only a current-board netlist match followed by complete passing native DRC can unlock write', () => {
  const gate = classifyNetlistGate(drc(), snapshot, comparison(), 2, CAPTURE_SHA256);
  assert.equal(gate.status, 'passed');
  assert.equal(gate.canWrite, true);
});

test('mismatches, stale DRC, and incomplete DRC all fail closed', () => {
  assert.equal(classifyNetlistGate(drc(), snapshot, comparison(true), 2, CAPTURE_SHA256).canWrite, false);
  assert.equal(classifyNetlistGate(drc(), snapshot, comparison(), 1, CAPTURE_SHA256).canWrite, false);
  assert.equal(classifyNetlistGate(drc(), snapshot, comparison()).canWrite, false);
  assert.equal(classifyNetlistGate(drc({ violationsTruncated: true }), snapshot, comparison(), 2, CAPTURE_SHA256).canWrite, false);
  assert.equal(classifyNetlistGate(drc({ state: 'failed' }), snapshot, comparison(), 2, CAPTURE_SHA256).canWrite, false);
});

test('board identity mismatch and missing capture-coverage proof cannot unlock write', () => {
  const unbound = bindNativeNetlistComparisonTarget(comparison(),
    { projectUuid: 'other', pcbUuid: 'pcb-test', schematicUuid: 'sch-test' }, 2);
  assert.equal(classifyNetlistGate(drc(), snapshot, unbound, 3, CAPTURE_SHA256).canWrite, false);
  assert.equal(classifyNetlistGate(drc(), snapshot, {
    status: 'match', coverage_status: 'verified', sequence: 2,
    target: { projectUuid: 'project-test', pcbUuid: 'pcb-test', schematicUuid: 'sch-test' },
  }, 3, CAPTURE_SHA256).canWrite, false);
  assert.equal(classifyNetlistGate(drc(), snapshot, comparison(), 2, 'd'.repeat(64)).canWrite, false);
  assert.equal(classifyNetlistGate(drc(), snapshot).canWrite, false);
});
