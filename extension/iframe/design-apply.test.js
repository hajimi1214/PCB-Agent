import assert from 'node:assert/strict';
import test from 'node:test';
import { captureSnapshot } from '../capture-fixture.js';
import { canonicalJson, sha256Hex, targetForSnapshot } from './ipc.js';
import { buildDesignApplyPlan, buildIncrementalRatlineApplyPlan, buildRoutingApplyPlan, createDesignApplyController, createOfficialEdaWriteHost } from './design-apply.js';

const observed = value => ({ status: 'observed', value, reason: null });

function result(operations) {
  return {
    schema: 'pcb-agent-autodesign/1', candidate_only: true, eda_written: false, drc_verified: false,
    selected: { placement_candidate_id: 'layout-1', eligible: true, operations,
      routing: { independent_verification: { status: 'pass' }, terminal_tree_verification: [] } },
  };
}

function boardCopperVerification(netId = 'net:GND') {
  return { schema: 'pcb-agent-board-copper-verification/1', status: 'pass',
    scope: 'all_captured_board_nets', checked_net_count: 1, expected_net_count: 1,
    per_net: [{ net_id: netId, status: 'pass' }], native_drc: 'not_performed',
    eda_access: false, design_writes: 0 };
}

function pairCopperVerification(pair) {
  return { schema: 'pcb-agent-selected-pair-copper-verification/1', status: 'pass',
    scope: 'selected_ratline_endpoint_pairs_only', checked_pair_count: 1, expected_pair_count: 1,
    pairs: [{ ratline_id: pair.ratline_id, net_id: pair.net_id,
      start_pad_id: pair.start_pad_id, end_pad_id: pair.end_pad_id,
      status: 'pass', scope: 'selected_ratline_pair', endpoint_connected: true,
      candidate_route_used: true }], native_drc: 'not_performed',
    whole_net_connectivity: 'not_proven', eda_access: false, design_writes: 0 };
}

function digestValue(value) {
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(digestValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, digestValue(value[key])]));
  }
  return value;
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

async function applyHarness({ failure, failTargetCheck, plan: suppliedPlan, afterAuthorizationSnapshot, afterSnapshot,
  authorize = async () => true, validateBeforeWrite = async () => true,
  currentBoard = { parentProjectUuid: 'project-1', schematic: { uuid: 'schematic-document-1' },
    pcb: { uuid: 'pcb-document-1' } }, currentMode = 'offline' } = {}) {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const plan = suppliedPlan || await buildDesignApplyPlan({
    snapshot, target, netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: result([{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
      start_mm: { x: 1, y: 2 }, end_mm: { x: 3, y: 4 }, width_mm: 0.254 }]),
  });
  const calls = [];
  let bindingReads = 0;
  let modeReads = 0;
  const readMode = () => typeof currentMode === 'function' ? currentMode(++modeReads) : currentMode;
  const api = {
    sys_Environment: {
      isOnlineMode: () => readMode() === 'online',
      isHalfOfflineMode: () => readMode() === 'half_offline',
      isOfflineMode: () => readMode() === 'offline',
    },
    pcb_Document: {
      beginCommandGroup: async () => { calls.push(['begin']); return 'group-1'; },
      commitCommandGroup: async groupId => { calls.push(['commit', groupId]); return true; },
      rollbackCommandGroup: async groupId => { calls.push(['rollback', groupId]); return true; },
      save: async () => { calls.push(['save']); return failure !== 'save'; },
    },
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({
      documentType: 3, uuid: 'pcb-document-1', parentProjectUuid: 'project-1',
    }) },
    dmt_Board: { getCurrentBoardInfo: async () =>
      typeof currentBoard === 'function' ? currentBoard() : currentBoard },
    pcb_PrimitiveLine: {
      create: async () => {
        if (failure === 'create') throw new Error('synthetic pre-commit failure');
        return { getState_PrimitiveId: () => 'track-1' };
      },
      get: async () => failure === 'readback' ? null : ({
        getState_PrimitiveId: () => 'track-1', getState_Net: () => 'GND', getState_Layer: () => 1,
        getState_StartX: () => 39.37007874015748, getState_StartY: () => 78.74015748031496,
        getState_EndX: () => 118.11023622047244, getState_EndY: () => 157.48031496062993,
        getState_LineWidth: () => 10,
      }),
    },
    pcb_PrimitiveVia: { create: async () => undefined, get: async () => undefined },
    pcb_PrimitiveComponent: { modify: async () => undefined, get: async () => undefined },
  };
  const host = createOfficialEdaWriteHost(api, () => {
    bindingReads += 1;
    return { status: bindingReads === failTargetCheck ? 'unbound' : 'bound',
      isolated: true, original_read_only: true, target };
  });
  let snapshotReadCount = 0;
  let currentSnapshot = snapshot;
  const controller = createDesignApplyController({ host, authorize: async (...args) => {
    const authorized = await authorize(...args);
    if (authorized === true && afterAuthorizationSnapshot) currentSnapshot = afterAuthorizationSnapshot;
    return authorized;
  }, validateBeforeWrite, getSnapshot: async () => {
    snapshotReadCount += 1;
    return snapshotReadCount > 2 && afterSnapshot ? afterSnapshot : currentSnapshot;
  } });
  return { calls, controller, plan };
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

test('builds a reviewed writeback plan from a verified PCB-IR routing candidate', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const plan = await buildRoutingApplyPlan({
    snapshot, target, netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: {
      schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      copper_connectivity_verification: boardCopperVerification(),
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }],
    },
  });
  assert.equal(plan.schema, 'pcb-agent-design-apply-plan/1');
  assert.equal(plan.operation_count, 1);
  assert.equal(plan.operations[0].net, 'GND');
  assert.equal(plan.operations[0].layer, 1);
  assert.equal(plan.copper_connectivity_verification.status, 'pass');
  assert.equal(plan.copper_connectivity_verification.expected_net_count, 1);
  const copperTamperedPlan = { ...plan, copper_connectivity_verification: {
    ...plan.copper_connectivity_verification,
    per_net: [{ net_id: 'net:OTHER', status: 'pass' }],
  } };
  const copperTamperedHarness = await applyHarness({ plan: copperTamperedPlan });
  await assert.rejects(copperTamperedHarness.controller.apply(copperTamperedPlan),
    error => error.code === 'design_apply_plan_digest_invalid');
  assert.deepEqual(copperTamperedHarness.calls, []);
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }] },
  }), error => error.code === 'design_apply_copper_connectivity_unverified');
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      copper_connectivity_verification: { ...boardCopperVerification(), status: 'unknown' },
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }] },
  }), error => error.code === 'design_apply_copper_connectivity_unverified');
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'WRONG']]), layerIds: new Map([['F.Cu', 1]]),
    result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      copper_connectivity_verification: boardCopperVerification(),
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }] },
  }), error => error.code === 'design_apply_copper_connectivity_scope_mismatch');
});

test('rejects legacy routing plans without copper verification at execution', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const plan = await buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      copper_connectivity_verification: boardCopperVerification(),
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }] },
  });
  const { copper_connectivity_verification: ignored, ...legacyPlan } = plan;
  legacyPlan.plan_sha256 = await sha256Hex(canonicalJson(digestValue({ target: plan.target,
    candidate_id: plan.candidate_id, operations: plan.operations })));
  const harness = await applyHarness({ plan: legacyPlan });
  await assert.rejects(harness.controller.apply(legacyPlan),
    error => error.code === 'design_apply_copper_connectivity_unverified');
  assert.deepEqual(harness.calls, []);
});

test('builds a target-bound append-only plan for verified locked native ratlines', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const pairSpec = { ratline_id: 'ratline-1', net_name: 'GND',
    start_pad_id: 'pad-1', end_pad_id: 'pad-2' };
  const pair = { ...pairSpec, net_id: 'net:GND' };
  const capture = { pcb_capture_sha256: target.documents[0].capture_sha256,
    pair_set_sha256: await sha256Hex(canonicalJson([pairSpec])) };
  const operations = [
    { type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
      start_mm: { x: '1', y: '2' }, end_mm: { x: '1.25', y: '2' }, width_mm: '0.254' },
    { type: 'track.create', net_id: 'net:GND', layer: 'B.Cu',
      start_mm: { x: '1.25', y: '2' }, end_mm: { x: '1.5', y: '2' }, width_mm: '0.254' },
    { type: 'via.candidate', net_id: 'net:GND', center_mm: { x: '1.25', y: '2' },
      from_layer: 'F.Cu', to_layer: 'B.Cu', via_type: 'through', diameter_mm: '0.6', drill_mm: '0.3' },
  ];
  const route = { status: 'routed', ratline_id: pair.ratline_id, net_id: pair.net_id,
    start_pad_id: pair.start_pad_id, end_pad_id: pair.end_pad_id,
    independent_grid_verification: 'pass',
    path: [{ x: 4, y: 8, layer: 'F.Cu' }, { x: 5, y: 8, layer: 'F.Cu' },
      { x: 5, y: 8, layer: 'B.Cu' }, { x: 6, y: 8, layer: 'B.Cu' }],
    vias: [{ x: 5, y: 8, from_layer: 'F.Cu', to_layer: 'B.Cu' }] };
  const selectedResult = { schema: 'pcb-agent-routing-ir/1', status: 'partial_candidate',
    candidate_only: true, eda_written: false, drc_verified: false,
    independent_grid_verification: 'pass', routing_scope: 'native_ratline_pairs',
    ratline_pair_count: 1, ratline_pair_provenance: [pair], ratline_capture_provenance: capture,
    omitted_nets: [], board: { grid_pitch_mm: '0.25' },
    copper_connectivity_verification: pairCopperVerification(pair),
    grid_transform: { frame_id: 'board-frame', coordinate_status: 'board_frame_grid_cell_centers',
      origin_mm: { x: '0', y: '0' }, pitch_mm: '0.25' },
    candidate_operations: operations, routes: [route] };
  const result = { ...selectedResult, incremental_mode: 'locked_native_ratline_routing',
    existing_geometry_policy: 'preserve_and_block', eda_access: false, design_writes: 0,
    manufacturing_verified: false, locked_component_count: 4, grid_pitch_mm_candidates: ['0.25'],
    selected_trial_index: 0, selected_grid_pitch_mm: '0.25',
    grid_retry: { candidate_grid_pitch_mm: ['0.25'], selected_trial_index: 0,
      selected_grid_pitch_mm: '0.25', selection_status: 'verified_ratline_pair_candidate_selected',
      trials: [{ trial_index: 0, attempt_id: 'grid-retry-0', grid_pitch_mm: '0.25',
        fresh_problem: true, fresh_router_state: true, status: 'partial_candidate',
        complete: false, eligible: true, independent_grid_verification: 'pass', result: selectedResult }] } };
  const plan = await buildIncrementalRatlineApplyPlan({ result, target, snapshot,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1], ['B.Cu', 2]]) });

  assert.equal(plan.operation_count, 3);
  assert.equal(plan.operations[0].net, 'GND');
  assert.equal(plan.operations[2].type, 'via.create');
  assert.equal(plan.incremental_ratline_route.mode, 'append_only_native_ratline_pairs');
  assert.equal(plan.incremental_ratline_route.pair_count, 1);
  assert.equal(plan.incremental_ratline_route.locked_component_count, 4);
  assert.equal(plan.incremental_ratline_route.pcb_capture_sha256, capture.pcb_capture_sha256);
  assert.equal(plan.copper_connectivity_verification.checked_pair_count, 1);
  assert.deepEqual(plan.copper_connectivity_verification,
    plan.incremental_ratline_route.copper_connectivity_verification);
  assert.match(plan.plan_sha256, /^[0-9a-f]{64}$/);
  await assert.rejects(buildIncrementalRatlineApplyPlan({ result: { ...result,
    ratline_pair_provenance: [{ ...pair, start_pad_id: 'stale-pad' }] }, target, snapshot,
  netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1], ['B.Cu', 2]]) }),
  error => error.code === 'design_apply_ratline_pair_set_mismatch');
  const alteredOperations = operations.map((operation, index) => index === 0
    ? { ...operation, end_mm: { x: '1.5', y: '2' } } : operation);
  await assert.rejects(buildIncrementalRatlineApplyPlan({ result: { ...result,
    candidate_operations: alteredOperations, grid_retry: { ...result.grid_retry,
      trials: [{ ...result.grid_retry.trials[0], result: { ...selectedResult,
        candidate_operations: alteredOperations } }] } }, target, snapshot,
  netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1], ['B.Cu', 2]]) }),
  error => error.code === 'design_apply_ratline_operation_path_mismatch');
  const tamperedPlan = { ...plan, incremental_ratline_route: {
    ...plan.incremental_ratline_route, locked_component_count: 5,
  } };
  const tamperedHarness = await applyHarness({ plan: tamperedPlan });
  await assert.rejects(tamperedHarness.controller.apply(tamperedPlan),
    error => error.code === 'design_apply_plan_digest_invalid');
  assert.deepEqual(tamperedHarness.calls, []);
  await assert.rejects(buildIncrementalRatlineApplyPlan({ result: { ...result,
    copper_connectivity_verification: { ...result.copper_connectivity_verification, status: 'unknown' } },
  target, snapshot, netNames: new Map([['net:GND', 'GND']]),
  layerIds: new Map([['F.Cu', 1], ['B.Cu', 2]]) }),
  error => error.code === 'design_apply_ratline_copper_connectivity_unverified');
});

test('binds a verified routing retry selection into the writeback plan digest', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const result = {
    schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
    eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
    copper_connectivity_verification: boardCopperVerification(),
    board: { grid_pitch_mm: '0.25' }, grid_transform: { pitch_mm: '0.25' }, routes: [],
    grid_pitch_mm_candidates: ['0.125', '0.25'], selected_trial_index: 1,
    selected_grid_pitch_mm: '0.25',
    candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
      start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }],
    grid_retry: {
      candidate_grid_pitch_mm: ['0.125', '0.25'], selected_trial_index: 1,
      selected_grid_pitch_mm: '0.25', selection_status: 'verified_candidate_selected',
      trials: [
        { trial_index: 0, attempt_id: 'grid-retry-0', grid_pitch_mm: '0.125',
          fresh_problem: true, fresh_router_state: true, status: 'infeasible', complete: false,
          eligible: false, independent_grid_verification: 'fail', error_code: 'routing_ir_no_route' },
        { trial_index: 1, attempt_id: 'grid-retry-1', grid_pitch_mm: '0.25',
          fresh_problem: true, fresh_router_state: true, status: 'candidate', complete: true,
          eligible: true, independent_grid_verification: 'pass',
          result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
            eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
            copper_connectivity_verification: boardCopperVerification(),
            board: { grid_pitch_mm: '0.25' }, grid_transform: { pitch_mm: '0.25' },
            candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
              start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }],
            routes: [] } },
      ],
    },
  };
  const plan = await buildRoutingApplyPlan({
    snapshot, target, netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]), result,
  });
  assert.deepEqual(plan.routing_retry, {
    candidate_grid_pitch_mm: ['0.125', '0.25'],
    selected_trial_index: 1, selected_grid_pitch_mm: '0.25',
    selection_status: 'verified_candidate_selected',
    trials: [
      { trial_index: 0, attempt_id: 'grid-retry-0', grid_pitch_mm: '0.125',
        fresh_problem: true, fresh_router_state: true, status: 'infeasible', complete: false,
        eligible: false, independent_grid_verification: 'fail', error_code: 'routing_ir_no_route' },
      { trial_index: 1, attempt_id: 'grid-retry-1', grid_pitch_mm: '0.25',
        fresh_problem: true, fresh_router_state: true, status: 'candidate', complete: true,
        eligible: true, independent_grid_verification: 'pass',
        copper_connectivity_status: 'pass', copper_connectivity_checked: 1, copper_connectivity_expected: 1 },
    ],
  });
  assert.match(plan.plan_sha256, /^[0-9a-f]{64}$/);
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { ...result, grid_retry: { ...result.grid_retry, selected_trial_index: 0,
      selected_grid_pitch_mm: '0.125' } },
  }), error => error.code === 'design_apply_retry_selected_trial_invalid');
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { ...result, candidate_operations: [{ ...result.candidate_operations[0],
      end_mm: { x: '4', y: '4' } }] },
  }), error => error.code === 'design_apply_retry_selected_result_mismatch');
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { ...result, grid_retry: { ...result.grid_retry,
      trials: result.grid_retry.trials.map((trial, index) => index === 1
        ? { ...trial, result: { ...trial.result, copper_connectivity_verification: {
          ...trial.result.copper_connectivity_verification, status: 'unknown',
        } } } : trial) } },
  }), error => error.code === 'design_apply_copper_connectivity_unverified');
});

test('accepts the retry provenance digest and carries its plan into the write transaction', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const plan = await buildRoutingApplyPlan({
    snapshot, target, netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: {
      schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      copper_connectivity_verification: boardCopperVerification(),
      board: { grid_pitch_mm: '0.125' }, grid_transform: { pitch_mm: '0.125' }, routes: [],
      grid_pitch_mm_candidates: ['0.125'], selected_trial_index: 0,
      selected_grid_pitch_mm: '0.125',
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }],
      grid_retry: {
        candidate_grid_pitch_mm: ['0.125'], selected_trial_index: 0,
        selected_grid_pitch_mm: '0.125', selection_status: 'verified_candidate_selected',
        trials: [{ trial_index: 0, attempt_id: 'grid-retry-0', grid_pitch_mm: '0.125',
          fresh_problem: true, fresh_router_state: true, status: 'candidate', complete: true,
          eligible: true, independent_grid_verification: 'pass',
          result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
            eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
            copper_connectivity_verification: boardCopperVerification(),
            board: { grid_pitch_mm: '0.125' }, grid_transform: { pitch_mm: '0.125' },
            candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
              start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }],
            routes: [] } }],
      },
    },
  });
  const harness = await applyHarness({ plan });
  const result = await harness.controller.apply(plan);
  assert.equal(result.status, 'save_requested');
  assert.equal(result.plan_sha256, plan.plan_sha256);
  assert.ok(harness.calls.some(([name]) => name === 'commit'));
  assert.ok(harness.calls.some(([name]) => name === 'save'));

  const tamperedPlan = { ...plan, routing_retry: { ...plan.routing_retry,
    selected_grid_pitch_mm: '0.25' } };
  const tamperedHarness = await applyHarness({ plan: tamperedPlan });
  await assert.rejects(tamperedHarness.controller.apply(tamperedPlan),
    error => error.code === 'design_apply_plan_digest_invalid');
  assert.deepEqual(tamperedHarness.calls, []);
});

test('accepts post-write capture changes when the isolated PCB identity remains stable', async () => {
  const snapshot = unlockedSnapshot();
  const afterSnapshot = unlockedSnapshot();
  afterSnapshot.details.components[0].primitiveLock = observed(true);
  const originalTarget = await targetForSnapshot(snapshot);
  const afterTarget = await targetForSnapshot(afterSnapshot);
  assert.notEqual(afterTarget.target_sha256, originalTarget.target_sha256);
  assert.equal(afterTarget.project.native_id, originalTarget.project.native_id);
  assert.equal(afterTarget.documents[0].native_id, originalTarget.documents[0].native_id);
  const plan = await buildDesignApplyPlan({
    snapshot, target: originalTarget, netNames: new Map([['net:GND', 'GND']]),
    layerIds: new Map([['F.Cu', 1]]),
    result: result([{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
      start_mm: { x: 1, y: 2 }, end_mm: { x: 3, y: 4 }, width_mm: 0.254 }]),
  });
  const harness = await applyHarness({ plan, afterSnapshot });
  const applied = await harness.controller.apply(plan);
  assert.equal(applied.status, 'save_requested');
  assert.equal(applied.persistence, 'not_independently_verified');
});

test('rejects captured pad/net changes during authorization before opening a write group', async () => {
  const afterAuthorizationSnapshot = unlockedSnapshot();
  afterAuthorizationSnapshot.details.pads[0].net = observed('VCC');
  const harness = await applyHarness({ afterAuthorizationSnapshot });
  const changedTarget = await targetForSnapshot(afterAuthorizationSnapshot);
  assert.notEqual(changedTarget.target_sha256, harness.plan.target.target_sha256);
  assert.equal(changedTarget.project.native_id, harness.plan.target.project.native_id);
  assert.equal(changedTarget.board.native_id, harness.plan.target.board.native_id);
  assert.equal(changedTarget.documents[0].native_id, harness.plan.target.documents[0].native_id);

  await assert.rejects(harness.controller.apply(harness.plan),
    error => error.code === 'design_apply_target_drift_before_write');
  assert.equal(harness.calls.some(([name]) => name === 'begin'), false);
  assert.deepEqual(harness.calls, []);
});

test('rejects if final evidence validation closes after authorization before opening a write group', async () => {
  const harness = await applyHarness({ validateBeforeWrite: async () => false });
  await assert.rejects(harness.controller.apply(harness.plan),
    error => error.code === 'design_apply_pre_dispatch_validation_failed');
  assert.deepEqual(harness.calls, []);
});

test('does not execute a plan when trusted native host binding is absent', async () => {
  let called = false;
  const controller = createDesignApplyController({ host: null, getSnapshot: async () => unlockedSnapshot() });
  await assert.rejects(controller.apply({ schema: 'pcb-agent-design-apply-plan/1', operations: [] }),
    error => error.code === 'design_apply_host_unavailable');
  assert.equal(called, false);
});

test('rejects a Board relation change even when the focused PCB document UUID is unchanged', async () => {
  const harness = await applyHarness({ currentBoard: {
    parentProjectUuid: 'project-1', schematic: { uuid: 'schematic-document-1' },
    pcb: { uuid: 'other-pcb-document' },
  } });
  await assert.rejects(harness.controller.apply(harness.plan),
    error => error.code === 'design_apply_target_drift_before_write');
  assert.deepEqual(harness.calls, []);
});

test('fails closed when current Board identity cannot be read', async () => {
  const harness = await applyHarness({ currentBoard: () => { throw new Error('board_info_failed'); } });
  await assert.rejects(harness.controller.apply(harness.plan),
    error => error.code === 'design_apply_target_drift_before_write');
  assert.deepEqual(harness.calls, []);
});

test('does not commit or roll back a write group after the focused Board changes', async () => {
  let boardReads = 0;
  const expectedBoard = {
    parentProjectUuid: 'project-1', schematic: { uuid: 'schematic-document-1' },
    pcb: { uuid: 'pcb-document-1' },
  };
  const changedBoard = {
    parentProjectUuid: 'project-1', schematic: { uuid: 'schematic-document-1' },
    pcb: { uuid: 'other-pcb-document' },
  };
  const harness = await applyHarness({ currentBoard: () => ++boardReads <= 2 ? expectedBoard : changedBoard });
  await assert.rejects(harness.controller.apply(harness.plan), error => {
    assert.equal(error.code, 'design_apply_target_drift_after_write');
    assert.equal(error.status, 'outcome_unknown');
    return true;
  });
  assert.equal(harness.calls.some(row => row[0] === 'commit'), false);
  assert.equal(harness.calls.some(row => row[0] === 'rollback'), false);
  assert.equal(harness.calls.some(row => row[0] === 'save'), false);
});

test('rejects writeback in online mode and stops if mode changes during authorization', async t => {
  await t.test('online mode at preflight', async () => {
    const harness = await applyHarness({ currentMode: 'online' });
    await assert.rejects(harness.controller.apply(harness.plan),
      error => error.code === 'design_apply_target_drift_before_write');
    assert.deepEqual(harness.calls, []);
  });
  await t.test('switch to online after user authorization', async () => {
    const harness = await applyHarness({ currentMode: modeRead => modeRead <= 3 ? 'offline' : 'online' });
    await assert.rejects(harness.controller.apply(harness.plan), error => {
      assert.equal(error.code, 'design_apply_target_drift_during_write');
      assert.equal(error.status, 'outcome_unknown');
      return true;
    });
    assert.deepEqual(harness.calls, [['begin']]);
  });
});

for (const failure of ['target', 'save', 'readback']) {
  test(`keeps post-commit ${failure} failure outcome unknown without undoing another command`, async () => {
    const harness = await applyHarness({ failure: failure === 'target' ? undefined : failure,
      failTargetCheck: failure === 'target' ? 6 : undefined });
    await assert.rejects(harness.controller.apply(harness.plan), error => {
      assert.equal(error.status, 'outcome_unknown');
      assert.equal(error.rollback, 'not_attempted_after_commit');
      assert.equal(typeof error.attempt_id, 'string');
      assert.equal(error.created.length, 1);
      assert.deepEqual(error.created[0], { operation_index: 0, type: 'track.create', id: 'track-1' });
      return true;
    });
    assert.ok(harness.calls.some(([name]) => name === 'commit'));
    assert.equal(harness.calls.filter(([name]) => name === 'rollback').length, 0);
    assert.equal(harness.calls.filter(([name]) => name === 'save').length, failure === 'target' ? 0 : 1);
  });
}

test('rolls back only the uncommitted command group and confirms restored readback', async () => {
  const apiFailure = await applyHarness({ failure: 'create' });
  await assert.rejects(apiFailure.controller.apply(apiFailure.plan), error => {
    assert.equal(error.status, 'rolled_back');
    assert.equal(error.rollback, 'pass');
    assert.deepEqual(error.created, []);
    return true;
  });
  assert.ok(apiFailure.calls.some(([name, groupId]) => name === 'rollback' && groupId === 'group-1'));
  assert.ok(apiFailure.calls.some(([name]) => name === 'save'));
  assert.equal(apiFailure.calls.some(([name]) => name === 'commit'), false);
});
