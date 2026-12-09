import assert from 'node:assert/strict';
import test from 'node:test';
import { compareNetNameInventories } from './net-name-compare.js';

const statistic = count => ({ status: 'observed', value: { count, scope: 'current_pcb_document' }, reason: null });
const pcbRows = (...names) => names.map(value => ({ name: { status: 'observed', value } }));
const project = (schematicUuid, ...names) => ({ schematicUuid, nets: names.map(net => ({ net, wires: [] })) });
const compare = (schematicProjectNets, pcbNames, pcbNetsFact = statistic(pcbNames.length), schematicUuid = 'sch-1') =>
  compareNetNameInventories({
    pcbNetsFact,
    pcbNetRows: pcbRows(...pcbNames),
    schematicProjectNets,
    schematicUuid,
  });

test('compares exact Net name sets for one uniquely associated schematic', () => {
  const result = compare([project('other', 'A'), project('sch-1', 'VCC', 'GND')], ['GND', 'VCC']);
  assert.equal(result.status, 'observed');
  assert.deepEqual(result.reason, []);
  assert.deepEqual(result.commonNames, ['VCC', 'GND']);
  assert.deepEqual(result.schematicOnly, []);
  assert.deepEqual(result.pcbOnly, []);
  assert.ok(result.limitations.includes('net_name_comparison_does_not_verify_connectivity'));
});

test('reports exact-name differences without normalizing case', () => {
  const result = compare([project('sch-1', 'VCC', 'GND')], ['VCC', 'gnd']);
  assert.equal(result.status, 'observed');
  assert.deepEqual(result.commonNames, ['VCC']);
  assert.deepEqual(result.schematicOnly, ['GND']);
  assert.deepEqual(result.pcbOnly, ['gnd']);
});

test('unknown when the schematic association is missing, duplicated, or malformed', () => {
  assert.equal(compare([], ['GND']).reason[0], 'schematic_project_missing');
  assert.equal(compare([project('sch-1', 'GND'), project('sch-1', 'VCC')], ['GND']).reason[0], 'schematic_project_ambiguous');
  assert.equal(compare([{ schematicUuid: 'sch-1', nets: null }], ['GND']).reason[0], 'schematic_net_inventory_invalid');
  assert.equal(compare([project('sch-1', 'GND')], ['GND'], statistic(1), '').reason[0], 'schematic_uuid_unavailable');
});

test('partial PCB counts and duplicate names never yield a complete comparison', () => {
  const countMismatch = compare([project('sch-1', 'GND', 'VCC')], ['GND'], statistic(2));
  assert.equal(countMismatch.status, 'partial');
  assert.ok(countMismatch.reason.includes('pcb_net_inventory_count_mismatch'));
  assert.deepEqual(countMismatch.schematicOnly, ['VCC']);

  const duplicate = compare([project('sch-1', 'GND')], ['GND', 'GND']);
  assert.equal(duplicate.status, 'partial');
  assert.ok(duplicate.reason.includes('pcb_net_name_duplicate'));
  assert.deepEqual(duplicate.pcbNames, ['GND']);
});

test('unknown PCB name facts and malformed schematic names are retained as partial evidence', () => {
  const pcbNetsFact = statistic(2);
  const pcbNetRows = [
    { name: { status: 'observed', value: 'GND' } },
    { name: { status: 'unknown', reason: 'native_name_not_read' } },
  ];
  const result = compareNetNameInventories({
    pcbNetsFact,
    pcbNetRows,
    schematicProjectNets: [{ schematicUuid: 'sch-1', nets: [{ net: 'GND' }, { net: '' }] }],
    schematicUuid: 'sch-1',
  });
  assert.equal(result.status, 'partial');
  assert.ok(result.reason.includes('pcb_net_name_unknown'));
  assert.ok(result.reason.includes('schematic_net_name_invalid'));
  assert.deepEqual(result.commonNames, ['GND']);
  assert.deepEqual(result.pcbOnly, []);
});
