import assert from 'node:assert/strict';
import test from 'node:test';
import { compareNativeNetlists, proveNativeNetlistCaptureCoverage } from './native-netlist-compare.js';

const PROJECT_UUID = 'project-private-uuid';
const CAPTURE_SHA256 = 'a'.repeat(64);

function netlist(components, projectId = PROJECT_UUID) {
  return { projectId, components };
}

function sourceMetadata(side, overrides = {}) {
  return {
    format: 'JLCEDA',
    units: { status: 'unknown', source: 'not_exported' },
    coverage: { status: 'unknown' },
    side,
    ...overrides,
  };
}

function component(designator, pins, uniqueId = designator) {
  return {
    props: { Designator: designator, 'Unique ID': uniqueId },
    pinInfoMap: Object.fromEntries(pins.map(([key, number, net]) => [key, { number, net }])),
  };
}

function compare(schematicNetlist, pcbNetlist, overrides = {}) {
  return compareNativeNetlists({
    schematicNetlist,
    pcbNetlist,
    expectedProjectUuid: PROJECT_UUID,
    schematicSourceMetadata: sourceMetadata('schematic'),
    pcbSourceMetadata: sourceMetadata('pcb'),
    ...overrides,
  });
}

test('equal observed declarations remain unknown without independently proven coverage', () => {
  const schematicNetlist = netlist({ one: component('U1', [['internal-a', '1', 'VCC'], ['internal-b', '2', null]]) });
  const pcbNetlist = netlist({ two: component('U1', [['native-x', '2', ''], ['native-y', '1', 'VCC']]) });

  const comparison = compare(schematicNetlist, pcbNetlist);

  assert.equal(comparison.status, 'unknown');
  assert.equal(comparison.counts.schematic_component_count, 1);
  assert.equal(comparison.counts.pcb_pin_count, 2);
  assert.equal(comparison.counts.net_assignment_mismatches, 0);
  assert.ok(comparison.reasonCodes.includes('coverage_unknown'));
  assert.equal(comparison.device_pin_to_pad_mapping, 'unknown');
});

test('observed declaration differences retain concise counts while coverage is unknown', () => {
  const schematicNetlist = netlist({
    one: component('U1', [['a', '1', 'PRIVATE_NET_A'], ['b', '2', null]]),
    two: component('R2', [['c', '1', 'PRIVATE_NET_B']]),
  });
  const pcbNetlist = netlist({
    three: component('U1', [['d', '1', 'PRIVATE_NET_C'], ['e', '3', null]]),
    four: component('C3', [['f', '1', 'PRIVATE_NET_D']]),
  });

  const comparison = compare(schematicNetlist, pcbNetlist);

  assert.equal(comparison.status, 'unknown');
  assert.equal(comparison.counts.component_missing_from_pcb, 1);
  assert.equal(comparison.counts.component_extra_on_pcb, 1);
  assert.equal(comparison.counts.pin_missing_from_pcb, 2);
  assert.equal(comparison.counts.pin_extra_on_pcb, 2);
  assert.equal(comparison.counts.net_assignment_mismatches, 1);
  assert.ok(comparison.reasonCodes.includes('coverage_unknown'));
  const serialized = JSON.stringify(comparison);
  for (const secret of [PROJECT_UUID, 'U1', 'PRIVATE_NET_A', 'PRIVATE_NET_C']) assert.equal(serialized.includes(secret), false);
});

test('caller-supplied complete coverage is not accepted as proof', () => {
  const declarations = netlist({ one: component('U1', [['a', '1', 'VCC']]) });
  const comparison = compare(declarations, declarations, {
    schematicSourceMetadata: sourceMetadata('schematic', {
      units: { status: 'observed', source: 'native_api', value: '10mil' },
      coverage: { status: 'complete', scope: 'all_schematic_pages', pageCount: 2 },
    }),
    pcbSourceMetadata: sourceMetadata('pcb', {
      units: { status: 'observed', source: 'native_api', value: 'mil' },
      coverage: { status: 'complete', scope: 'whole_board' },
    }),
  });

  assert.equal(comparison.status, 'unknown');
  assert.ok(comparison.reasonCodes.includes('coverage_unknown'));
  assert.equal(comparison.counts.net_assignment_mismatches, 0);
});

test('missing source metadata, coverage proof, and project identity remain unknown', () => {
  const declarations = netlist({ one: component('U1', [['a', '1', 'VCC']]) });
  const missingMetadata = compareNativeNetlists({
    schematicNetlist: declarations,
    pcbNetlist: declarations,
    expectedProjectUuid: PROJECT_UUID,
    pcbSourceMetadata: sourceMetadata('pcb'),
  });
  assert.equal(missingMetadata.status, 'unknown');
  assert.ok(missingMetadata.reasonCodes.includes('source_format_unknown'));

  const missingCoverage = compare(declarations, declarations);
  assert.ok(missingCoverage.reasonCodes.includes('coverage_unknown'));

  const wrongProject = netlist(declarations.components, 'another-project');
  const mismatchedProject = compare(declarations, wrongProject);
  assert.equal(mismatchedProject.status, 'unknown');
  assert.ok(mismatchedProject.reasonCodes.includes('project_mismatch'));
  assert.equal(mismatchedProject.counts.schematic_component_count, null);
});

test('duplicate Designators, duplicate pin numbers, and missing declaration fields remain unknown', () => {
  const pcbNetlist = netlist({ one: component('U1', [['a', '1', 'VCC']]) });
  const duplicateDesignators = netlist({
    one: component('U1', [['a', '1', 'VCC']], 'id-one'),
    two: component('U1', [['b', '2', 'GND']], 'id-two'),
  });
  assert.ok(compare(duplicateDesignators, pcbNetlist).reasonCodes.includes('duplicate_designator'));

  const duplicatePins = netlist({ one: component('U1', [['a', '1', 'VCC'], ['b', '1', 'GND']]) });
  assert.ok(compare(duplicatePins, pcbNetlist).reasonCodes.includes('duplicate_pin_number'));

  const missingNet = structuredClone(pcbNetlist);
  delete missingNet.components.one.pinInfoMap.a.net;
  assert.equal(compare(pcbNetlist, missingNet).status, 'unknown');
});

test('oversized inputs return unknown without exposing input content', () => {
  const oversized = ' '.repeat(4 * 1024 * 1024 + 1);
  const comparison = compareNativeNetlists({
    schematicNetlist: oversized,
    pcbNetlist: netlist({}),
    expectedProjectUuid: PROJECT_UUID,
    schematicSourceMetadata: sourceMetadata('schematic'),
    pcbSourceMetadata: sourceMetadata('pcb'),
  });

  assert.equal(comparison.status, 'unknown');
  assert.deepEqual(comparison.reasonCodes, ['input_too_large']);
  assert.equal(JSON.stringify(comparison).includes(PROJECT_UUID), false);
});

function observed(value) { return { status: 'observed', value }; }

function coverageSnapshot(side) {
  const schematic = side === 'schematic';
  const snapshot = {
    project: observed({ uuid: PROJECT_UUID }),
    currentDocument: observed({ documentType: schematic ? 1 : 3, uuid: schematic ? 'sch-1' : 'pcb-1' }),
    board: observed({ pcbUuid: observed('pcb-1'), schematicUuid: observed('sch-1') }),
    statistics: { components: observed({ count: 1 }) },
    details: {
      components: [{ primitiveId: observed('primitive-1'), uniqueId: observed('component-1'), designator: observed('U1') }],
    },
  };
  if (schematic) {
    snapshot.details.boardInventory = { value: [{
      parentProjectUuid: observed(PROJECT_UUID), pcbUuid: observed('pcb-1'), schematicUuid: observed('sch-1'),
      current: observed(true), schematicPageCount: observed(1), schematicPageUuids: observed(['sch-1']),
    }] };
    snapshot.statistics.logicalPins = observed({ scope: 'current_schematic_page', count: 2 });
    snapshot.details.pins = [
      { componentPrimitiveId: observed('primitive-1'), number: observed('1') },
      { componentPrimitiveId: observed('primitive-1'), number: observed('2') },
    ];
  } else {
    snapshot.statistics.physicalPads = observed({ scope: 'current_pcb_document', count: 2 });
    snapshot.details.pads = [
      { componentPrimitiveId: observed('primitive-1'), number: observed('1'), net: observed('VCC') },
      { componentPrimitiveId: observed('primitive-1'), number: observed('2'), net: observed(null) },
    ];
  }
  return snapshot;
}

test('only live exact component and pin inventories prove whole-capture coverage', () => {
  const schematic = netlist({ component: component('U1', [['a', '1', 'VCC'], ['b', '2', null]], 'component-1') });
  const pcb = netlist({ component: component('U1', [['a', '1', 'VCC'], ['b', '2', null]], 'component-1') });
  const schematicCoverage = proveNativeNetlistCaptureCoverage(schematic, coverageSnapshot('schematic'), 'schematic', CAPTURE_SHA256);
  const pcbCoverage = proveNativeNetlistCaptureCoverage(pcb, coverageSnapshot('pcb'), 'pcb', CAPTURE_SHA256);
  assert.equal(schematicCoverage?.status, 'verified');
  assert.equal(pcbCoverage?.status, 'verified');

  const comparison = compareNativeNetlists({
    schematicNetlist: schematic, pcbNetlist: pcb, expectedProjectUuid: PROJECT_UUID,
    schematicSourceMetadata: { format: 'JLCEDA', coverage: schematicCoverage },
    pcbSourceMetadata: { format: 'JLCEDA', coverage: pcbCoverage },
  });
  assert.equal(comparison.status, 'match');
  assert.equal(comparison.coverage_status, 'verified');
});

test('array-shaped exports are supported, while incomplete live pad inventory cannot prove coverage', () => {
  const pcbArray = netlist([{ uniqueId: 'component-1', designator: 'U1', pins: [
    { number: '1', net: 'VCC' }, { number: '2', net: null },
  ] }]);
  const pcbCoverage = proveNativeNetlistCaptureCoverage(pcbArray, coverageSnapshot('pcb'), 'pcb', CAPTURE_SHA256);
  assert.equal(pcbCoverage?.status, 'verified');

  const incomplete = coverageSnapshot('pcb');
  incomplete.details.pads.pop();
  assert.equal(proveNativeNetlistCaptureCoverage(pcbArray, incomplete, 'pcb', CAPTURE_SHA256), null);

  const missingPinNumber = netlist([{ uniqueId: 'component-1', designator: 'U1', pins: [
    { net: 'VCC' }, { net: null },
  ] }]);
  assert.equal(proveNativeNetlistCaptureCoverage(missingPinNumber, coverageSnapshot('pcb'), 'pcb', CAPTURE_SHA256), null);
});

test('capture coverage cannot be reused after changing export content', () => {
  const schematic = netlist({ component: component('U1', [['a', '1', 'VCC'], ['b', '2', null]], 'component-1') });
  const pcb = netlist({ component: component('U1', [['a', '1', 'VCC'], ['b', '2', null]], 'component-1') });
  const schematicCoverage = proveNativeNetlistCaptureCoverage(schematic, coverageSnapshot('schematic'), 'schematic', CAPTURE_SHA256);
  const pcbCoverage = proveNativeNetlistCaptureCoverage(pcb, coverageSnapshot('pcb'), 'pcb', CAPTURE_SHA256);
  const changedPcb = structuredClone(pcb);
  changedPcb.components.component.pinInfoMap.a.net = 'OTHER';

  const comparison = compareNativeNetlists({
    schematicNetlist: schematic, pcbNetlist: changedPcb, expectedProjectUuid: PROJECT_UUID,
    schematicSourceMetadata: { format: 'JLCEDA', coverage: schematicCoverage },
    pcbSourceMetadata: { format: 'JLCEDA', coverage: pcbCoverage },
  });
  assert.equal(comparison.status, 'unknown');
  assert.ok(comparison.reasonCodes.includes('coverage_unknown'));
});
