import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStackupLayerCrosswalkCsv } from './stackup-layer-crosswalk-csv.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', reason });

function editorLayer(id, name, type = 'SIGNAL') {
  return {
    id: observed(id), name: observed(name), type: observed(type), layerStatus: observed(1),
  };
}

function physicalLayer(id, name, type = 'SIGNAL', overrides = {}) {
  return {
    layerId: observed(id), layerName: observed(name), layerType: observed(type), kind: observed('copper'),
    material: observed('Copper'), thickness: observed('0.035'), permittivity: unknown('not_applicable'),
    lossTangent: unknown('not_applicable'), isKeepIsland: observed(false), zIndex: observed(0),
    ...overrides,
  };
}

function snapshot(boardLayers, stackupLayers, stackup = observed({
  unit: observed('mm'), totalThickness: observed('1.6'), layers: observed(stackupLayers),
})) {
  return {
    project: observed({ uuid: 'project-1' }),
    currentDocument: observed({ uuid: 'pcb-1', documentType: 3 }),
    statistics: { copperLayers: observed({ count: boardLayers.length }) },
    details: { layers: boardLayers, stackup },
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

function keyed(header, values) {
  return Object.fromEntries(header.map((name, index) => [name, values[index]]));
}

test('crosswalk CSV retains summary, exact ID types, differences and unknown field reasons', () => {
  const formulaReason = '=1+1';
  const rows = parseCsv(buildStackupLayerCrosswalkCsv(snapshot(
    [editorLayer(1, 'Top', 'SIGNAL')],
    [
      physicalLayer(1, '=Top', 'SIGNAL', { thickness: unknown(formulaReason) }),
      physicalLayer(2, 'Core', 'DIELECTRIC', { kind: observed('dielectric'), layerType: observed('DIELECTRIC') }),
    ],
  ), '2026-12-11T00:00:00Z'));
  const [header, summary, matched, missing] = rows;
  const summaryRow = keyed(header, summary);
  const matchedRow = keyed(header, matched);
  const missingRow = keyed(header, missing);

  assert.ok(header.length > 0);
  assert.ok(rows.every(row => row.length === header.length), 'Every CSV row aligns to the schema header.');
  assert.equal(summaryRow.schema_id, 'pcb-agent-stackup-layer-crosswalk/2');
  assert.equal(summaryRow.row_type, 'summary');
  assert.equal(summaryRow.report_status, 'partial');
  assert.equal(summaryRow.mapping_interpretation,
    'native_id_equality_is_candidate_only;semantic_mapping_unconfirmed');
  assert.equal(summaryRow.candidate_count, '1');
  assert.equal(summaryRow.missing_count, '1');
  assert.equal(summaryRow.unknown_count, '0');
  assert.equal(matchedRow.native_id_type, 'number');
  assert.equal(matchedRow.native_id_json, '1');
  assert.equal(matchedRow.candidate_status, 'candidate');
  assert.equal(matchedRow.candidate_reason, '');
  assert.equal(matchedRow.name_comparison_status, 'mismatch');
  assert.equal(matchedRow.type_comparison_status, 'match');
  assert.equal(matchedRow.stackup_layer_id_type, 'number');
  assert.equal(matchedRow.stackup_layer_id_json, '1');
  assert.equal(matchedRow.stackup_layer_name_json, '"=Top"',
    'A string native label remains a JSON string rather than losing its original value type.');
  assert.equal(matchedRow.editor_layer_name_json, '"Top"');
  assert.equal(matchedRow.stackup_thickness_status, 'unknown');
  assert.equal(matchedRow.stackup_thickness_reason, `'${formulaReason}`,
    'Formula-like unknown reasons are escaped in the spreadsheet cell.');
  assert.equal(missingRow.candidate_status, 'missing');
  assert.equal(missingRow.candidate_reason, 'dielectric_has_no_editor_layer_id_candidate');
  assert.equal(missingRow.name_comparison_status, 'unknown');
  assert.equal(missingRow.type_comparison_status, 'unknown');
});

test('unobserved stackup emits an unknown summary row without fabricating missing layers', () => {
  const rows = parseCsv(buildStackupLayerCrosswalkCsv(snapshot(
    [], [], unknown('stackup_read_failed'),
  ), 'captured'));
  const [header, summary] = rows;
  const item = keyed(header, summary);

  assert.equal(rows.length, 2);
  assert.equal(item.row_type, 'summary');
  assert.equal(item.report_status, 'unknown');
  assert.equal(item.report_reason, 'stackup_read_failed');
  assert.equal(item.candidate_count, '0');
  assert.equal(item.missing_count, '0');
  assert.equal(item.unknown_count, '0');
  assert.equal(item.pcb_document_uuid, 'pcb-1');
});
