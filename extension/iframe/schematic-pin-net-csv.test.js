import assert from 'node:assert/strict';
import test from 'node:test';
import { buildSchematicPinNetCsv } from './schematic-pin-net-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function baseSnapshot(pins, logicalPins = observed({ count: pins.length }), explicitNoConnects = observed({ count: 0 })) {
  return {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'page-1', documentType: 1 }),
    board: observed({
      name: observed('Main, Board'),
      identity: observed('project-1/sch-1/pcb-1'),
      parentProjectUuid: observed('project-1'),
      schematicUuid: observed('sch-1'),
      pcbUuid: observed('pcb-1'),
    }),
    statistics: { logicalPins, explicitNoConnects },
    details: { pins },
  };
}

function pin(overrides = {}) {
  return {
    componentPrimitiveId: observed('component-1'),
    designator: observed('U1'),
    primitiveId: observed('pin-1'),
    number: observed('1'),
    name: observed('VCC'),
    net: observed('VCC'),
    noConnect: observed(false),
    ...overrides,
  };
}

test('schematic Pin-Net CSV preserves observed fields and protects CSV text', () => {
  const csv = buildSchematicPinNetCsv(baseSnapshot([pin({
    designator: observed('=U1'),
    name: observed('Power, "input"'),
    net: observed('VCC'),
    noConnect: observed(true),
  })], observed({ count: 1 }), observed({ count: 1 })), 'captured-at');
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.ok(csv.endsWith('\r\n'));
  assert.match(csv, /schema_id,row_type,project_uuid,document_uuid,document_type/);
  assert.match(csv, /pcb-agent-schematic-pin-net\/1,pin,project-1,page-1,1/);
  assert.match(csv, /,captured-at,observed,,1,observed,,1,component-1,'=U1,pin-1,1,"Power, ""input""",VCC,true\r\n$/);
  assert.match(csv, /Main, Board/);
});

test('unknown Net and explicit NC facts are kept separate, including observed-null Net', () => {
  const csv = buildSchematicPinNetCsv(baseSnapshot([
    pin({ net: observed(null), noConnect: observed(true) }),
    pin({ primitiveId: unknown('pin_id_unavailable'), net: unknown('netlist_missing'), noConnect: unknown('nc_unknown') }),
  ], observed({ count: 2 }), unknown('one_or_more_pin_no_connect_values_unknown')), 'captured-at');
  assert.match(csv, /component-1,U1,pin-1,1,VCC,,true\r\n/);
  assert.match(csv, /UNKNOWN:pin_id_unavailable,1,VCC,UNKNOWN:netlist_missing,UNKNOWN:nc_unknown\r\n/);
  assert.match(csv, /,unknown,one_or_more_pin_no_connect_values_unknown,UNKNOWN:one_or_more_pin_no_connect_values_unknown,/);
});

test('empty Pin rows produce a summary while preserving unknown and observed-zero coverage', () => {
  const csv = buildSchematicPinNetCsv(baseSnapshot([], unknown('pin_inventory_incomplete'), observed({ count: 0 })), 'captured-at');
  const rows = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(rows.length, 2);
  assert.match(rows[1], /^pcb-agent-schematic-pin-net\/1,summary,project-1,page-1,1/);
  assert.match(rows[1], /captured-at,unknown,pin_inventory_incomplete,UNKNOWN:pin_inventory_incomplete,observed,,0,/);
});
