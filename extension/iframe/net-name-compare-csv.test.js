import assert from 'node:assert/strict';
import test from 'node:test';
import { buildNetNameComparisonCsv } from './net-name-compare-csv.js';

function parseCsv(csv) {
  const text = csv.replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (quoted) {
      if (character === '"' && text[index + 1] === '"') { cell += '"'; index += 1; }
      else if (character === '"') quoted = false;
      else cell += character;
    } else if (character === '"') quoted = true;
    else if (character === ',') { row.push(cell); cell = ''; }
    else if (character === '\r' && text[index + 1] === '\n') {
      row.push(cell); rows.push(row); row = []; cell = ''; index += 1;
    } else cell += character;
  }
  return rows;
}

test('comparison CSV separates shared and one-sided names and escapes spreadsheet formulas', () => {
  const result = {
    status: 'partial', reason: ['pcb_net_inventory_count_mismatch'], limitations: ['connectivity_not_verified'],
    schematicUuid: 'schematic-1', schematicCount: 3, pcbCount: 2,
    schematicNames: ['GND', '=VLOOKUP(A1,B:C,2,FALSE)', 'SCL'], pcbNames: ['GND', 'VCC'],
    commonNames: ['GND'], schematicOnly: ['=VLOOKUP(A1,B:C,2,FALSE)', 'SCL'], pcbOnly: ['VCC'],
  };
  const csv = buildNetNameComparisonCsv(result, {
    projectUuid: 'project-1', pcbDocumentUuid: 'pcb-1', comparedAt: '2026-12-11T12:00:00.000Z',
  });
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.endsWith('\r\n'));
  const [header, ...rows] = parseCsv(csv);
  assert.equal(rows.length, 5);
  assert.ok(rows.every(row => row.length === header.length));
  assert.equal(rows[0][1], 'summary');
  assert.deepEqual(rows[0].slice(2, 5), ['partial', '["pcb_net_inventory_count_mismatch"]', '["connectivity_not_verified"]']);
  assert.deepEqual(rows[0].slice(9, 14), ['3', '2', '1', '2', '1']);
  assert.deepEqual(rows.slice(1).map(row => row[1]), [
    'common_name', 'schematic_only_name', 'schematic_only_name', 'pcb_only_name',
  ]);
  assert.equal(rows[2][15], "'=VLOOKUP(A1,B:C,2,FALSE)");
  assert.equal(rows[4][16], 'VCC');
  assert.equal(rows[0][5], 'schematic-1');
  assert.equal(rows[0][6], 'project-1');
  assert.equal(rows[0][7], 'pcb-1');
});

test('unavailable comparison keeps unknown counts and evidence explicit in a summary row', () => {
  const [header, summary] = parseCsv(buildNetNameComparisonCsv({
    status: 'unknown', reason: ['schematic_project_missing'], limitations: ['connectivity_not_verified'],
    schematicUuid: null, schematicCount: null, pcbCount: null,
    schematicNames: null, pcbNames: null, commonNames: null, schematicOnly: null, pcbOnly: null,
  }));
  assert.equal(summary.length, header.length);
  assert.equal(summary[1], 'summary');
  assert.equal(summary[2], 'unknown');
  assert.equal(summary[5], 'UNKNOWN:schematic_uuid_unavailable');
  assert.equal(summary[9], 'UNKNOWN:schematic_net_count_unavailable');
  assert.equal(summary[10], 'UNKNOWN:pcb_net_count_unavailable');
  assert.equal(summary[11], 'UNKNOWN:common_net_count_unavailable');
  assert.equal(summary[15], '');
});
