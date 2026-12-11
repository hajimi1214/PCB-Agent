import test from 'node:test';
import assert from 'node:assert/strict';
import { buildBomCaptureCoverageCsv } from './bom-capture-coverage.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', value: null, reason });

function component(reference, addIntoBom, overrides = {}) {
  return {
    primitiveId: observed(`id-${reference}`),
    designator: observed(reference),
    name: observed('Controller'),
    uniqueId: observed(`unique-${reference}`),
    libraryComponentLibraryUuid: observed('device-library'),
    libraryComponentUuid: observed('device-id'),
    libraryComponentName: observed('Controller device'),
    footprintLibraryUuid: observed('footprint-library'),
    footprintUuid: observed('footprint-id'),
    footprintName: observed('QFN-32'),
    addIntoBom,
    ...overrides,
  };
}

function snapshot(components, coverage = observed({ count: components.length })) {
  return {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'schematic-page-1', documentType: 1 }),
    statistics: { components: coverage },
    details: { components },
  };
}

function parseCsv(csv) {
  const text = csv.replace(/^\uFEFF/, '').replace(/\r\n$/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') {
      row.push(cell);
      cell = '';
    } else if (character === '\n') {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else if (character !== '\r') cell += character;
  }
  row.push(cell);
  rows.push(row);
  return rows;
}

test('BOM coverage CSV counts true, false and unknown separately and retains component evidence', () => {
  const rows = parseCsv(buildBomCaptureCoverageCsv(snapshot([
    component('U1', observed(true)),
    component('R1', observed(false)),
    component('C1', unknown('api_missing:getState_AddIntoBom')),
  ]), '2026-12-11T00:00:00Z'));
  const [header, summary, ...items] = rows;
  const summaryRow = Object.fromEntries(header.map((name, index) => [name, summary[index]]));

  assert.equal(summaryRow.schema_id, 'pcb-agent-bom-capture-coverage/1');
  assert.equal(summaryRow.capture_scope, 'current_schematic_page');
  assert.equal(summaryRow.reported_component_count, '3');
  assert.equal(summaryRow.captured_component_count, '3');
  assert.equal(summaryRow.bom_included_true_count, '1');
  assert.equal(summaryRow.bom_included_false_count, '1');
  assert.equal(summaryRow.bom_inclusion_unknown_count, '1');
  assert.deepEqual(items.map(row => row[header.indexOf('add_into_bom_category')]), ['true', 'false', 'unknown']);
  assert.equal(items[2][header.indexOf('add_into_bom_reason')], 'api_missing:getState_AddIntoBom');
  assert.equal(items[0][header.indexOf('device_uuid')], 'device-id');
  assert.equal(items[1][header.indexOf('footprint_uuid')], 'footprint-id');
});

test('missing component count and non-boolean AddIntoBom values remain unknown with reasons', () => {
  const rows = parseCsv(buildBomCaptureCoverageCsv(snapshot([
    component('U1', observed('yes')),
    component('U2', unknown('getter_failed')),
  ], unknown('component_inventory_read_failed')), 'captured'));
  const [header, summary, ...items] = rows;
  const summaryRow = Object.fromEntries(header.map((name, index) => [name, summary[index]]));

  assert.equal(summaryRow.component_inventory_status, 'unknown');
  assert.equal(summaryRow.component_inventory_reason, 'component_inventory_read_failed');
  assert.equal(summaryRow.reported_component_count, 'UNKNOWN:component_inventory_read_failed');
  assert.equal(summaryRow.bom_included_true_count, '0');
  assert.equal(summaryRow.bom_included_false_count, '0');
  assert.equal(summaryRow.bom_inclusion_unknown_count, '2');
  assert.deepEqual(items.map(row => row[header.indexOf('add_into_bom_category')]), ['unknown', 'unknown']);
  assert.equal(items[0][header.indexOf('add_into_bom_raw_value')], 'yes');
  assert.equal(items[0][header.indexOf('add_into_bom_reason')], 'add_into_bom_value_not_boolean');
  assert.equal(items[1][header.indexOf('add_into_bom_raw_value')], 'UNKNOWN:getter_failed');
});

test('CSV quotes text safely and neutralizes formula-like component values', () => {
  const rows = parseCsv(buildBomCaptureCoverageCsv(snapshot([
    component('=U1', observed(true), { name: observed('Chip, "main"') }),
  ]), 'captured'));
  const [header, , item] = rows;

  assert.equal(item[header.indexOf('component_designator')], "'=U1");
  assert.equal(item[header.indexOf('component_name')], 'Chip, "main"');
  assert.equal(item[header.indexOf('add_into_bom_raw_value')], 'true');
});
