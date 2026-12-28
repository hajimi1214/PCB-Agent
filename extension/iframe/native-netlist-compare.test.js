import assert from 'node:assert/strict';
import test from 'node:test';
import { compareNativeNetlists } from './native-netlist-compare.js';

const PROJECT_UUID = 'project-private-uuid';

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

function component(designator, pins) {
  return {
    props: { Designator: designator },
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
  assert.ok(comparison.reasonCodes.includes('coverage_claim_unverified'));
  assert.equal(comparison.counts.net_assignment_mismatches, 0);
});

test('missing source metadata, unit evidence, and project identity remain unknown', () => {
  const declarations = netlist({ one: component('U1', [['a', '1', 'VCC']]) });
  const missingMetadata = compareNativeNetlists({
    schematicNetlist: declarations,
    pcbNetlist: declarations,
    expectedProjectUuid: PROJECT_UUID,
    pcbSourceMetadata: sourceMetadata('pcb'),
  });
  assert.equal(missingMetadata.status, 'unknown');
  assert.ok(missingMetadata.reasonCodes.includes('source_format_unknown'));

  const missingUnits = compare(declarations, declarations);
  assert.ok(missingUnits.reasonCodes.includes('source_units_unknown'));

  const wrongProject = netlist(declarations.components, 'another-project');
  const mismatchedProject = compare(declarations, wrongProject);
  assert.equal(mismatchedProject.status, 'unknown');
  assert.ok(mismatchedProject.reasonCodes.includes('project_mismatch'));
  assert.equal(mismatchedProject.counts.schematic_component_count, null);
});

test('duplicate Designators, duplicate pin numbers, and missing declaration fields remain unknown', () => {
  const pcbNetlist = netlist({ one: component('U1', [['a', '1', 'VCC']]) });
  const duplicateDesignators = netlist({
    one: component('U1', [['a', '1', 'VCC']]),
    two: component('U1', [['b', '2', 'GND']]),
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
