import assert from 'node:assert/strict';
import test from 'node:test';
import { captureSnapshot } from '../capture-fixture.js';
import { targetForSnapshot } from './ipc.js';
import { buildDesignApplyPlan, createDesignApplyController } from './design-apply.js';

const observed = value => ({ status: 'observed', value, reason: null });

function result(operations) {
  return {
    schema: 'pcb-agent-autodesign/1', candidate_only: true, eda_written: false, drc_verified: false,
    selected: { placement_candidate_id: 'layout-1', eligible: true, operations,
      routing: { independent_verification: { status: 'pass' }, terminal_tree_verification: [] } },
  };
}

function unlockedSnapshot() {
  const snapshot = captureSnapshot('pcb');
  snapshot.details.components[0].primitiveLock = observed(false);
  snapshot.details.layers[0].name = observed('F.Cu');
  snapshot.details.layers[1].name = observed('In1.Cu');
  snapshot.details.layers[2].name = observed('In2.Cu');
  snapshot.details.layers[3].name = observed('B.Cu');
  return snapshot;
}

test('builds current-target plan with exact native mapping and mil conversion', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const layerIds = new Map([['F.Cu', 1], ['B.Cu', 2]]);
  const plan = await buildDesignApplyPlan({
    snapshot, target, netNames: new Map([['net:GND', 'GND']]), layerIds,
    result: result([
      { type: 'component.pose', reference: 'U1', center: { x: '2.54', y: '5.08' }, rotation_degrees: 180 },
      { type: 'track.create', net_id: 'net:GND', layer: 'F.Cu', start_mm: { x: '1', y: '2' },
        end_mm: { x: '3', y: '4' }, width_mm: '0.254' },
    ]),
  });

  assert.equal(plan.schema, 'pcb-agent-design-apply-plan/1');
  assert.equal(plan.operation_count, 2);
  assert.equal(plan.operations[0].primitive_id, 'component-1');
  assert.equal(plan.operations[0].before.rotation, 90);
  assert.equal(plan.operations[0].after.rotation, 180);
  assert.equal(plan.operations[1].net, 'GND');
  assert.equal(plan.operations[1].layer, 1);
  assert.ok(Math.abs(plan.operations[1].start.x - 39.37007874015748) < 1e-9);
});

test('rejects unmapped nets and unsafe vias, and maps explicit through vias', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const layerIds = new Map([['F.Cu', 1], ['B.Cu', 2]]);
  await assert.rejects(buildDesignApplyPlan({ snapshot, target, layerIds, netNames: new Map(),
    result: result([{ type: 'track.create', net_id: 'N-X', layer: 'F.Cu', start_mm: { x: 0, y: 0 },
      end_mm: { x: 1, y: 1 }, width_mm: 0.2 }]) }), error => error.code === 'design_apply_net_mapping_unknown');
  const viaPlan = await buildDesignApplyPlan({ snapshot, target, layerIds, netNames: new Map([['GND', 'GND']]),
    result: result([{ type: 'via.candidate', net_id: 'GND', via_type: 'through', from_layer: 'F.Cu', to_layer: 'B.Cu',
      center_mm: { x: 1, y: 1 }, diameter_mm: 0.6, drill_mm: 0.3 }]) });
  assert.equal(viaPlan.operations[0].type, 'via.create');
  await assert.rejects(buildDesignApplyPlan({ snapshot, target, layerIds, netNames: new Map([['GND', 'GND']]),
    result: result([{ type: 'via.candidate', net_id: 'GND', via_type: 'through', from_layer: 'F.Cu', to_layer: 'B.Cu',
      center_mm: { x: 1, y: 1 }, diameter_mm: 0.6, drill_mm: null }]) }),
  error => error.code === 'design_apply_via_drill_unknown');
  const locked = unlockedSnapshot();
  locked.details.components[0].primitiveLock = observed(true);
  await assert.rejects(buildDesignApplyPlan({ snapshot: locked, target: await targetForSnapshot(locked),
    netNames: new Map(), layerIds, result: result([{ type: 'component.pose', reference: 'U1',
      center: { x: 1, y: 1 }, rotation_degrees: 0 }]) }),
  error => error.code === 'design_apply_component_locked_or_unknown');
});

test('does not execute a plan when trusted native host binding is absent', async () => {
  let called = false;
  const controller = createDesignApplyController({ host: null, getSnapshot: async () => unlockedSnapshot() });
  await assert.rejects(controller.apply({ schema: 'pcb-agent-design-apply-plan/1', operations: [] }),
    error => error.code === 'design_apply_host_unavailable');
  assert.equal(called, false);
});
