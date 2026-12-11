import assert from 'node:assert/strict';
import test from 'node:test';
import { buildStackupLayerCrosswalk } from './stackup-layer-crosswalk.js';

const observed = value => ({ status: 'observed', value });
const unknown = reason => ({ status: 'unknown', reason });

function editorLayer(id, name, type = 'SIGNAL') {
  return {
    id: observed(id), name: observed(name), type: observed(type), layerStatus: observed(1),
  };
}

function physicalLayer(id, name, type = 'SIGNAL', kind = 'COPPER') {
  return {
    layerId: observed(id), layerName: observed(name), layerType: observed(type), kind: observed(kind),
    material: observed('copper'), thickness: observed('0.035'), permittivity: unknown('not_applicable'),
    lossTangent: unknown('not_applicable'), isKeepIsland: unknown('not_applicable'), zIndex: observed(0),
  };
}

function snapshot(boardLayers, stackupLayers, copperLayers = observed({ count: boardLayers.length })) {
  return {
    statistics: { copperLayers },
    details: {
      layers: boardLayers,
      stackup: observed({
        unit: observed('mm'), totalThickness: observed('1.6'), layers: observed(stackupLayers),
      }),
    },
  };
}

test('crosswalk reports exact numeric and string ID equality as candidate correspondence', () => {
  const report = buildStackupLayerCrosswalk(snapshot(
    [editorLayer(11, 'Top', 'SIGNAL'), editorLayer('12', 'Bottom', 'PLANE')],
    [physicalLayer(11, 'Top', 'SIGNAL'), physicalLayer('12', 'Bottom', 'PLANE')],
  ));

  assert.equal(report.status, 'candidate');
  assert.deepEqual(report.summary, { candidate: 2, missing: 0, ambiguous: 0, unknown: 0 });
  assert.deepEqual(report.rows.map(row => row.match_status), ['candidate', 'candidate']);
  assert.deepEqual(report.rows.map(row => row.name_comparison.status), ['match', 'match']);
  assert.deepEqual(report.rows.map(row => row.type_comparison.status), ['match', 'match']);
  assert.equal(report.rows[0].editor_layer.id.value, 11);
  assert.equal(report.rows[1].stackup_layer.layerId.value, '12');
});

test('ID matching does not coerce strings to numbers and reports a complete-inventory miss', () => {
  const report = buildStackupLayerCrosswalk(snapshot(
    [editorLayer(11, 'Top')], [physicalLayer('11', 'Top')],
  ));

  assert.equal(report.rows[0].match_status, 'missing');
  assert.equal(report.rows[0].reason, 'editor_layer_id_candidate_not_found');
  assert.equal(report.rows[0].name_comparison.status, 'unknown');
});

test('duplicate editor or physical IDs remain ambiguous', () => {
  const duplicateEditor = buildStackupLayerCrosswalk(snapshot(
    [editorLayer(11, 'Top A'), editorLayer(11, 'Top B')], [physicalLayer(11, 'Top')],
  ));
  const duplicatePhysical = buildStackupLayerCrosswalk(snapshot(
    [editorLayer(11, 'Top')], [physicalLayer(11, 'Top A'), physicalLayer(11, 'Top B')],
  ));

  assert.equal(duplicateEditor.rows[0].match_status, 'ambiguous');
  assert.equal(duplicateEditor.rows[0].reason, 'duplicate_editor_layer_id');
  assert.deepEqual(duplicatePhysical.rows.map(row => row.match_status), ['ambiguous', 'ambiguous']);
  assert.ok(duplicatePhysical.rows.every(row => row.reason === 'duplicate_physical_stackup_layer_id'));
});

test('incomplete or unavailable editor IDs keep unmatched physical IDs unknown', () => {
  const incomplete = buildStackupLayerCrosswalk(snapshot(
    [editorLayer(12, 'Bottom'), { id: unknown('id_unavailable'), name: unknown('name_unavailable'),
      type: unknown('type_unavailable'), layerStatus: unknown('status_unavailable') }],
    [physicalLayer(11, 'Top')],
  ));
  const unavailable = buildStackupLayerCrosswalk(snapshot(
    [], [physicalLayer(11, 'Top')], unknown('layer_inventory_read_failed'),
  ));

  assert.equal(incomplete.rows[0].match_status, 'unknown');
  assert.equal(incomplete.rows[0].reason, 'editor_layer_ids_incomplete');
  assert.equal(unavailable.rows[0].match_status, 'unknown');
  assert.equal(unavailable.rows[0].reason, 'layer_inventory_read_failed');
});

test('reported copper layers with no captured layer rows do not produce a false missing match', () => {
  const report = buildStackupLayerCrosswalk(snapshot(
    [], [physicalLayer(11, 'Top')], observed({ count: 2 }),
  ));

  assert.equal(report.rows[0].match_status, 'unknown');
  assert.equal(report.rows[0].reason, 'editor_layer_rows_missing_from_capture');
});

test('dielectric rows are not compared as editor copper types', () => {
  const dielectric = physicalLayer(21, 'Core', 'DIELECTRIC', 'DIELECTRIC');
  const report = buildStackupLayerCrosswalk(snapshot(
    [editorLayer(21, 'Core', 'PLANE')], [dielectric],
  ));

  assert.equal(report.rows[0].match_status, 'candidate');
  assert.equal(report.rows[0].name_comparison.status, 'match');
  assert.equal(report.rows[0].type_comparison.status, 'unknown');
  assert.equal(report.rows[0].type_comparison.reason, 'dielectric_layer_type_not_compared_to_editor_copper_type');
});

test('missing native ID and unavailable stackup stay unknown with source reason', () => {
  const missingId = physicalLayer(null, 'Top');
  missingId.layerId = unknown('stackup_layer_id_unavailable');
  const noStackup = buildStackupLayerCrosswalk({
    statistics: { copperLayers: observed({ count: 0 }) },
    details: { layers: [], stackup: unknown('stackup_read_failed') },
  });
  const report = buildStackupLayerCrosswalk(snapshot([editorLayer(11, 'Top')], [missingId]));

  assert.equal(report.rows[0].match_status, 'unknown');
  assert.equal(report.rows[0].reason, 'stackup_layer_id_unavailable');
  assert.equal(noStackup.status, 'unknown');
  assert.equal(noStackup.reason, 'stackup_read_failed');
});
