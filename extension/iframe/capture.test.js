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
