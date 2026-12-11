import test from 'node:test';
import assert from 'node:assert/strict';
import { buildComponentInventoryCsv } from './component-inventory-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function baseSnapshot(components, coverage = observed({ count: components.length, scope: 'current_pcb_document' })) {
  return {
    project: observed({ uuid: 'project-1', friendlyName: 'Demo', name: 'demo' }),
    currentDocument: observed({ uuid: 'pcb-1', documentType: 3, parentProjectUuid: 'project-1' }),
    board: observed({
      name: observed('Main, Board'),
      identity: observed('project-1/sch-1/pcb-1'),
      parentProjectUuid: observed('project-1'),
      schematicUuid: observed('sch-1'),
      pcbUuid: observed('pcb-1'),
    }),
    statistics: { components: coverage },
    details: { components },
  };
}

function component(overrides = {}) {
  return {
    primitiveId: observed('U1'),
    designator: observed('U1'),
    name: observed('MCU'),
    uniqueId: observed('unique-1'),
    x: observed(12.5),
    y: observed(-4),
    rotation: observed(90),
    mirror: observed(false),
    layer: observed(1),
    primitiveLock: observed(true),
    componentType: observed('IC'),
    ...overrides,
  };
}

test('component inventory CSV contains identities, observed facts, escaping, and formula protection', () => {
  const csv = buildComponentInventoryCsv(baseSnapshot([component({
    designator: observed('=U1'),
    name: observed('MCU,\"quoted\"'),
    addIntoBom: observed(true),
    libraryComponentLibraryUuid: observed('device-library'),
    libraryComponentUuid: observed('device-123'),
    libraryComponentName: observed('MCU device'),
    footprintLibraryUuid: observed('footprint-library'),
    footprintUuid: observed('fp-456'),
    footprintName: observed('LQFP-48'),
    manufacturer: observed('Example Semi'),
    manufacturerId: observed('EX-123'),
    supplier: observed('JLC'),
    supplierId: observed('JLC-456'),
    otherProperty: observed({ Value: 'STM32', Voltage: '3.3V' }),
  })]), '2026-12-09T12:00:00.000Z');
  assert.deepEqual([...Buffer.from(csv).subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  assert.match(csv, /schema_id,row_type,project_uuid,document_uuid,document_type/);
  assert.match(csv, /pcb-agent-component-inventory\/3,component,project-1,pcb-1,3/);
  assert.match(csv, /,'=U1,"MCU,\""quoted\"""/);
  assert.match(csv, /Main, Board/);
  assert.match(csv, /2026-12-09T12:00:00\.000Z,observed,,1/);
  assert.match(csv, /,12\.5,-4,90,false,1,true,IC,true,device-library,device-123,MCU device,footprint-library,fp-456,LQFP-48,Example Semi,EX-123,JLC,JLC-456,"\{""Value"":""STM32"",""Voltage"":""3\.3V""\}"\r\n$/);
  assert.ok(csv.endsWith('\r\n'));
});

test('unknown fields and incomplete coverage are preserved without inventing BOM data', () => {
  const csv = buildComponentInventoryCsv(baseSnapshot([component({
    uniqueId: unknown('api_missing:getState_UniqueId'),
    x: unknown('getter_failed:getState_X'),
  })], unknown('component_inventory_read_failed')), undefined);
  assert.match(csv, /unknown,component_inventory_read_failed,UNKNOWN:component_inventory_read_failed/);
  assert.match(csv, /UNKNOWN:api_missing:getState_UniqueId,UNKNOWN:getter_failed:getState_X/);
  assert.match(csv, /UNKNOWN:capture_time_unavailable/);
  assert.match(csv, /UNKNOWN:component_libraryComponentUuid_unavailable/);
  assert.match(csv, /UNKNOWN:component_manufacturer_unavailable/);
  assert.match(csv, /UNKNOWN:component_addIntoBom_unavailable/);
  assert.match(csv, /UNKNOWN:component_otherProperty_unavailable/);
  assert.doesNotMatch(csv, /unit_price|stock_quantity|price_per_unit/);
});

test('empty component details emit a summary row and retain observed zero coverage', () => {
  const csv = buildComponentInventoryCsv(baseSnapshot([], observed({ count: 0, scope: 'current_pcb_document' })), 'captured');
  const rows = csv.replace(/^\uFEFF/, '').trimEnd().split('\r\n');
  assert.equal(rows.length, 2);
  assert.match(rows[1], /^pcb-agent-component-inventory\/3,summary,project-1,pcb-1,3/);
  assert.match(rows[1], /captured,observed,,0,/);
});
