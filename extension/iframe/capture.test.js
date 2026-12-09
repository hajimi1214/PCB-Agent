import assert from 'node:assert/strict';
import test from 'node:test';
import { captureCurrentScope } from './capture.js';

function pad(rotation) {
  return {
    getState_PrimitiveId: () => 'pad-1',
    getState_ParentComponentPrimitiveId: () => 'component-1',
    getState_PadNumber: () => '1',
    getState_Net: () => 'GND',
    getState_Layer: () => 1,
    getState_X: () => 100,
    getState_Y: () => 200,
    getState_Rotation: () => rotation,
    getState_Pad: () => ['RECT', 50, 40],
    getState_Hole: () => null,
  };
}

function pcbApi(globalRotation) {
  return {
    dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'project', name: 'test', friendlyName: 'Test' }) },
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: 'pcb', documentType: 3, parentProjectUuid: 'project' }) },
    dmt_Board: { getAllBoardsInfo: async () => [{ name: 'Board', parentProjectUuid: 'project', pcb: { uuid: 'pcb' }, schematic: { uuid: 'sch' } }] },
    pcb_PrimitiveComponent: { getAll: async () => [{
      getState_PrimitiveId: () => 'component-1',
      getAllPins: async () => [pad(-90.00000000000001)],
    }] },
    pcb_PrimitivePad: { getAll: async () => [pad(globalRotation)] },
    pcb_Net: { getAllNets: async () => [{ net: 'GND' }] },
    pcb_Layer: { getAllLayers: async () => [
      { id: 1, name: 'Top', type: 'SIGNAL', layerStatus: 1 },
      { id: 3, name: 'Inner1', type: 'PLANE', layerStatus: 2 },
      { id: 4, name: 'Inner2', type: 'PLANE', layerStatus: 0 },
      { id: 2, name: 'Bottom', type: 'SIGNAL', layerStatus: 1 },
    ] },
    pcb_PrimitiveLine: { getAll: async () => [{}, {}] },
    pcb_PrimitiveArc: { getAll: async () => [{}] },
    pcb_PrimitiveVia: { getAll: async () => [{}] },
    pcb_PrimitivePolyline: { getAll: async (_net, layer) => layer === 11 ? [{}, {}] : [] },
    pcb_PrimitivePour: { getAll: async () => [{}] },
  };
}

test('reconcile native pad angle rounding without accepting a changed angle', async () => {
  const snapshot = await captureCurrentScope(pcbApi(-90));
  assert.equal(snapshot.statistics.physicalPads.status, 'observed');
  assert.equal(snapshot.statistics.physicalPads.value.count, 1);
  assert.equal(snapshot.details.pads[0].rotation.value, -90.00000000000001);
  const changed = await captureCurrentScope(pcbApi(-89.999));
  assert.equal(changed.statistics.physicalPads.status, 'unknown');
});

test('capture PCB layers, used copper count, route primitives, and vias from read APIs', async () => {
  const snapshot = await captureCurrentScope(pcbApi(-90));
  assert.deepEqual(snapshot.statistics.copperLayers, {
    status: 'observed', value: { count: 3, scope: 'current_pcb_document' }, reason: null,
  });
  assert.deepEqual(snapshot.statistics.trackPrimitives.value, { count: 3, scope: 'current_pcb_document' });
  assert.deepEqual(snapshot.statistics.vias.value, { count: 1, scope: 'current_pcb_document' });
  assert.deepEqual(snapshot.statistics.boardOutlines.value, { count: 2, scope: 'current_pcb_document' });
  assert.deepEqual(snapshot.statistics.copperPours.value, { count: 1, scope: 'current_pcb_document' });
  assert.equal(snapshot.details.layers.length, 4);
  assert.equal(snapshot.details.layers[2].layerStatus.value, 0);
});

test('missing PCB structure APIs stay unknown instead of assuming a standard stackup', async () => {
  const api = pcbApi(-90);
  delete api.pcb_Layer;
  delete api.pcb_PrimitiveLine;
  delete api.pcb_PrimitiveArc;
  delete api.pcb_PrimitiveVia;
  delete api.pcb_PrimitivePolyline;
  delete api.pcb_PrimitivePour;
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.statistics.copperLayers.status, 'unknown');
  assert.equal(snapshot.statistics.trackPrimitives.status, 'unknown');
  assert.equal(snapshot.statistics.vias.status, 'unknown');
  assert.equal(snapshot.statistics.boardOutlines.status, 'unknown');
  assert.equal(snapshot.statistics.copperPours.status, 'unknown');
});
