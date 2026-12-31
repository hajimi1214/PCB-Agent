import assert from 'node:assert/strict';
import test from 'node:test';
import { captureSnapshot } from '../capture-fixture.js';
import { canonicalJson, sha256Hex, targetForSnapshot } from './ipc.js';
import { buildCandidateReselectionBaseline, buildCandidateReselectionFailureReview,
  buildCandidateReselectionReview, candidateReselectionReviewReceipt, buildCandidateReviewAudit,
  buildDesignApplyPlan, buildIncrementalRatlineApplyPlan, serializeDesignApplyPlanDryRun,
  inspectDesignApplyDryRunPackage,
  buildRoutingApplyPlan, createDesignApplyController, createOfficialEdaWriteHost } from './design-apply.js';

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

function completeConstraintCoverage() {
  return { status: 'complete', expected: 4, observed: 4, omitted_reason: null };
}

test('candidate review binds the current capture and rejects stale, partial, or unverified facts', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const result = { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
    eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
    constraint_coverage: completeConstraintCoverage(),
    copper_connectivity_verification: boardCopperVerification(), candidate_operations: [{ type: 'track.create' }] };
  const active = { taskId: 'route-current', taskType: 'routing.ir.plan', status: 'succeeded', target };
  const audit = buildCandidateReviewAudit({ active, result, currentTarget: target, resultTaskId: active.taskId });
  assert.equal(audit.eligible, true);
  assert.equal(audit.task_id, active.taskId);
  assert.equal(buildCandidateReviewAudit({ active, result, currentTarget: target }).eligible, false);
  assert.equal(buildCandidateReviewAudit({ active, result, currentTarget: target, resultTaskId: 'older-task' }).eligible, false);
  assert.equal(audit.capture_sha256, target.documents[0].capture_sha256);
  assert.deepEqual(audit.constraint_coverage, { status: 'complete', expected: 4, observed: 4 });
  assert.equal(audit.independent_grid_verification, 'pass');

  const partial = buildCandidateReviewAudit({ active, result: { ...result, status: 'partial_candidate' },
    currentTarget: target, resultTaskId: active.taskId });
  assert.ok(partial.reasons.includes('candidate_partial'));
  assert.equal(partial.eligible, false);
  const mismatchedCapture = buildCandidateReviewAudit({ active, result,
    currentTarget: { ...target, target_sha256: 'f'.repeat(64) }, resultTaskId: active.taskId });
  assert.ok(mismatchedCapture.reasons.includes('candidate_capture_mismatch'));
  const incompleteRules = buildCandidateReviewAudit({ active,
    result: { ...result, constraint_coverage: { status: 'partial', expected: 5, observed: 4 } },
    currentTarget: target, resultTaskId: active.taskId });
  assert.ok(incompleteRules.reasons.includes('constraint_coverage_incomplete'));
});

test('recomputed candidate review is task-bound and requires explicit acceptance before planning', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const previousId = 'a'.repeat(64);
  const requestedId = 'b'.repeat(64);
  const sourceActive = { taskId: 'source-task', taskType: 'design.autoplan', status: 'succeeded', target };
  const sourceResult = {
    selected: { placement_candidate_id: previousId, eligible: true,
      routing: { independent_verification: { status: 'pass' }, summary: { length_mm_estimate: '20.0', via_count: 2 } },
      placement_objectives: { hpwl: '10.0' } },
    candidates: [{ placement_candidate_id: requestedId, eligible: true,
      routing: { independent_verification: { status: 'pass' }, summary: { length_mm_estimate: '18.0', via_count: 1 } },
      placement_objectives: { hpwl: '9.0' } }],
  };
  const baseline = buildCandidateReselectionBaseline({ active: sourceActive, result: sourceResult,
    currentTarget: target, resultTaskId: sourceActive.taskId, requestedCandidateId: requestedId });
  assert.ok(baseline);
  const sameCandidateResult = { selected: sourceResult.selected, candidates: [sourceResult.selected] };
  assert.equal(buildCandidateReselectionBaseline({ active: sourceActive, result: sameCandidateResult,
    currentTarget: target, resultTaskId: sourceActive.taskId, requestedCandidateId: previousId }), null,
  'ordinary preview reselection does not allow re-running the current candidate');
  const repairRecomputeBaseline = buildCandidateReselectionBaseline({ active: sourceActive, result: sameCandidateResult,
    currentTarget: target, resultTaskId: sourceActive.taskId, requestedCandidateId: previousId, allowSameCandidate: true });
  assert.equal(repairRecomputeBaseline?.same_candidate_recompute, true,
    'a user-adopted repair proposal can explicitly rerun the current candidate');
  const active = { taskId: 'recomputed-task', taskType: 'design.autoplan', status: 'succeeded', target };
  const rerunResult = {
    schema: 'pcb-agent-autodesign/1', status: 'candidate', candidate_only: true, eda_written: false,
    drc_verified: false, constraint_coverage: completeConstraintCoverage(),
    selected: { placement_candidate_id: requestedId, eligible: true, operations: [{ type: 'track.create' }],
      routing: { independent_verification: { status: 'pass' }, summary: { length_mm_estimate: '17.5', via_count: 1 } } },
    candidate_reselection: { schema: 'pcb-agent-candidate-reselection/1',
      status: 'recomputed_verified_candidate_selected', requested_candidate_id: requestedId,
      selected_candidate_id: requestedId, independent_verification: 'pass', eda_written: false },
  };
  const review = buildCandidateReselectionReview({ baseline, active, result: rerunResult,
    currentTarget: target, resultTaskId: active.taskId });
  assert.equal(review.status, 'pending_review');
  const audit = buildCandidateReviewAudit({ active, result: rerunResult, currentTarget: target,
    resultTaskId: active.taskId, reselectionReview: review });
  assert.equal(audit.eligible, false);
  assert.ok(audit.reasons.includes('candidate_reselection_review_not_accepted'));
  assert.equal(buildCandidateReviewAudit({ active, result: rerunResult, currentTarget: target,
    resultTaskId: active.taskId, reselectionReview: { ...review, status: 'accepted' } }).eligible, true);
  assert.equal(buildCandidateReviewAudit({ active, result: rerunResult, currentTarget: target,
    resultTaskId: active.taskId, reselectionReview: { ...review, status: 'rejected' } }).eligible, false);
  const missingReselectionMarker = { ...rerunResult };
  delete missingReselectionMarker.candidate_reselection;
  const missingMarkerReview = buildCandidateReselectionReview({ baseline, active,
    result: missingReselectionMarker, currentTarget: target, resultTaskId: active.taskId });
  const missingMarkerAudit = buildCandidateReviewAudit({ active, result: missingReselectionMarker,
    currentTarget: target, resultTaskId: active.taskId, reselectionReview: missingMarkerReview });
  assert.equal(missingMarkerAudit.eligible, false);
  assert.ok(missingMarkerAudit.reasons.includes('candidate_reselection_review_not_accepted'));
  assert.equal(buildCandidateReviewAudit({ active: { ...active, taskId: 'another-task' }, result: rerunResult,
    currentTarget: target, resultTaskId: 'another-task',
    reselectionReview: { ...review, status: 'accepted' } }).eligible, false);
  const receipt = candidateReselectionReviewReceipt(review);
  assert.equal(receipt.decision, 'pending_review');
  assert.equal(receipt.eda_written, false);
  assert.equal(Object.keys(receipt).some(key => /path|coordinate|project/i.test(key)), false);
  const failed = buildCandidateReselectionFailureReview({ baseline,
    active: { ...active, status: 'failed' }, reason: 'reselection_task_failed' });
  assert.equal(failed.status, 'failed');
  assert.equal(failed.result_task_id, active.taskId);
  const notSubmitted = buildCandidateReselectionFailureReview({ baseline: { ...baseline },
    active: sourceActive, reason: 'reselection_task_not_submitted' });
  assert.equal(notSubmitted.status, 'unverified');
});

test('offline apply-plan dry run rechecks the accepted candidate binding before serialization', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const previousId = 'c'.repeat(64);
  const requestedId = 'd'.repeat(64);
  const sourceActive = { taskId: 'dry-run-source', taskType: 'design.autoplan', status: 'succeeded', target };
  const sourceResult = { selected: { placement_candidate_id: previousId,
    routing: { summary: { length_mm_estimate: '18.0', via_count: 2 } } },
    candidates: [{ placement_candidate_id: requestedId, eligible: true,
      routing: { independent_verification: { status: 'pass' } } }] };
  const baseline = buildCandidateReselectionBaseline({ active: sourceActive, result: sourceResult,
    currentTarget: target, resultTaskId: sourceActive.taskId, requestedCandidateId: requestedId });
  assert.ok(baseline);
  const active = { taskId: 'dry-run-result', taskType: 'design.autoplan', status: 'succeeded', target };
  const result = { schema: 'pcb-agent-autodesign/1', status: 'candidate', candidate_only: true,
    eda_written: false, drc_verified: false, constraint_coverage: completeConstraintCoverage(),
    selected: { placement_candidate_id: requestedId, eligible: true,
      operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: 1, y: 2 }, end_mm: { x: 3, y: 4 }, width_mm: 0.2 }],
      routing: { independent_verification: { status: 'pass' }, terminal_tree_verification: [],
        summary: { length_mm_estimate: '17.5', via_count: 1 },
        routes: [{ net_id: 'net:GND', trace_width_requested_mm: '0.1', minimum_trace_width_mm: '0.2',
          trace_width_mm: '0.2', trace_width_selection: 'minimum_rule' }] } },
    candidate_reselection: { schema: 'pcb-agent-candidate-reselection/1',
      status: 'recomputed_verified_candidate_selected', requested_candidate_id: requestedId,
      selected_candidate_id: requestedId, independent_verification: 'pass', eda_written: false } };
  const pendingReview = buildCandidateReselectionReview({ baseline, active, result,
    currentTarget: target, resultTaskId: active.taskId });
  const reselectionReview = { ...pendingReview, status: 'accepted' };
  const candidateAudit = buildCandidateReviewAudit({ active, result, currentTarget: target,
    resultTaskId: active.taskId, reselectionReview });
  assert.equal(candidateAudit.eligible, true);
  assert.deepEqual(candidateAudit.trace_width_review, { schema: 'pcb-agent-trace-width-review/1',
    status: 'observed', truncated: false, nets: [{ net_ref: 'Net 1', requested_mm: '0.1',
      minimum_mm: '0.2', adopted_mm: '0.2', reason: 'minimum_rule' }] });
  const underwidthResult = { ...result, selected: { ...result.selected,
    operations: [{ ...result.selected.operations[0], width_mm: 0.2 },
      { ...result.selected.operations[0], end_mm: { x: 4, y: 4 }, width_mm: 0.1 }] } };
  const underwidthAudit = buildCandidateReviewAudit({ active, result: underwidthResult,
    currentTarget: target, resultTaskId: active.taskId, reselectionReview });
  assert.equal(underwidthAudit.eligible, false);
  assert.equal(underwidthAudit.trace_width_review.status, 'inconsistent');
  assert.ok(underwidthAudit.reasons.includes('candidate_trace_width_rules_inconsistent'));
  const underwidthReselection = buildCandidateReselectionReview({ baseline, active, result: underwidthResult,
    currentTarget: target, resultTaskId: active.taskId });
  assert.equal(underwidthReselection.verified, false);
  assert.ok(underwidthReselection.reasons.includes('candidate_trace_width_rules_inconsistent'));
  await assert.rejects(() => buildDesignApplyPlan({ result: underwidthResult, target, snapshot,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    planMetadata: { candidate_audit: underwidthAudit } }),
  error => error.code === 'design_apply_candidate_review_rejected');
  const partialWidthAudit = buildCandidateReviewAudit({ active,
    result: { ...result, selected: { ...result.selected,
      operations: [...result.selected.operations, { type: 'track.create', net_id: 'net:unknown', width_mm: 0.2 }],
      routing: { ...result.selected.routing, routes: [...result.selected.routing.routes,
        { net_id: 'net:unknown', trace_width_mm: '0.2' }] } } },
    currentTarget: target, resultTaskId: active.taskId, reselectionReview });
  assert.equal(partialWidthAudit.eligible, false);
  assert.ok(partialWidthAudit.reasons.includes('candidate_trace_width_rules_incomplete'));
  const plan = await buildDesignApplyPlan({ result, target, snapshot,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    planMetadata: { candidate_audit: candidateAudit } });
  const getCurrentState = () => ({ plan, active, currentTarget: target, resultTaskId: active.taskId,
    selectedCandidateId: requestedId, candidateAudit, reselectionReview, netlistGateReady: true });
  const exported = await serializeDesignApplyPlanDryRun({ plan, active, currentTarget: target,
    resultTaskId: active.taskId, selectedCandidateId: requestedId, candidateAudit, reselectionReview,
    netlistGateReady: true, getCurrentState });
  assert.equal(exported.status, 'ready');
  const envelope = JSON.parse(exported.json);
  assert.equal(envelope.schema, 'pcb-agent-design-apply-dry-run/1');
  assert.equal(envelope.mode, 'offline_review_only');
  assert.equal(envelope.native_write_performed, false);
  assert.equal(envelope.plugin_execution_authority, 'none');
  assert.equal(envelope.plan.plan_sha256, plan.plan_sha256);
  assert.deepEqual(envelope.candidate_review.trace_width_review, candidateAudit.trace_width_review);
  const inspected = await inspectDesignApplyDryRunPackage({ rawText: exported.json,
    currentTaskId: active.taskId, currentTargetSha256: target.target_sha256 });
  assert.equal(inspected.status, 'ready');
  assert.deepEqual(inspected.binding_warnings, []);
  assert.equal(inspected.summary.candidate_review.reselection.status, 'accepted');
  assert.deepEqual(inspected.summary.candidate_review.trace_width_review, candidateAudit.trace_width_review);
  assert.equal(inspected.summary.candidate_review.reselection.deltas.route_length_mm, '-0.500');
  const stalePackage = await inspectDesignApplyDryRunPackage({ rawText: exported.json,
    currentTaskId: 'a-different-task', currentTargetSha256: 'f'.repeat(64) });
  assert.deepEqual(stalePackage.binding_warnings, ['current_task_mismatch', 'current_capture_mismatch']);
  const tamperedPackage = await inspectDesignApplyDryRunPackage({
    rawText: JSON.stringify({ ...envelope, candidate_review: { ...envelope.candidate_review,
      reselection: { ...envelope.candidate_review.reselection, status: 'rejected' } } }),
  });
  assert.equal(tamperedPackage.status, 'rejected');
  assert.ok(tamperedPackage.reason_codes.includes('dry_run_candidate_review_invalid'));
  const inconsistentWidthReview = { ...envelope.candidate_review,
    trace_width_review: { ...envelope.candidate_review.trace_width_review,
      nets: [{ ...envelope.candidate_review.trace_width_review.nets[0], adopted_mm: '0.1' }] } };
  const inconsistentWidthPackage = await inspectDesignApplyDryRunPackage({ rawText: JSON.stringify({ ...envelope,
    candidate_review: inconsistentWidthReview,
    candidate_review_sha256: await sha256Hex(canonicalJson(digestValue(inconsistentWidthReview))) }) });
  assert.equal(inconsistentWidthPackage.status, 'rejected');
  assert.ok(inconsistentWidthPackage.reason_codes.includes('dry_run_candidate_review_invalid'));
  const legacyEnvelope = { ...envelope };
  delete legacyEnvelope.candidate_review;
  delete legacyEnvelope.candidate_review_sha256;
  const legacyPackage = await inspectDesignApplyDryRunPackage({ rawText: JSON.stringify(legacyEnvelope),
    currentTaskId: active.taskId, currentTargetSha256: target.target_sha256 });
  assert.equal(legacyPackage.status, 'ready');
  assert.equal(legacyPackage.summary.candidate_review.status, 'legacy_summary_unavailable');
  assert.equal(legacyPackage.summary.candidate_review.reselection, null);

  const staleBindings = await serializeDesignApplyPlanDryRun({ plan, active,
    currentTarget: { ...target, target_sha256: 'e'.repeat(64) }, resultTaskId: active.taskId,
    selectedCandidateId: requestedId, candidateAudit, reselectionReview, netlistGateReady: true });
  assert.equal(staleBindings.status, 'rejected');
  assert.equal(staleBindings.json, null);
  assert.ok(staleBindings.reason_codes.includes('capture_binding_mismatch'));

  const unaccepted = await serializeDesignApplyPlanDryRun({ plan, active, currentTarget: target,
    resultTaskId: active.taskId, selectedCandidateId: requestedId, candidateAudit,
    reselectionReview: { ...reselectionReview, status: 'pending_review' }, netlistGateReady: true });
  assert.equal(unaccepted.status, 'rejected');
  assert.equal(unaccepted.json, null);
  assert.ok(unaccepted.reason_codes.includes('reselection_review_not_currently_accepted'));

  const changedDuringExport = await serializeDesignApplyPlanDryRun({ plan, active, currentTarget: target,
    resultTaskId: active.taskId, selectedCandidateId: requestedId, candidateAudit, reselectionReview,
    netlistGateReady: true, getCurrentState: () => ({ ...getCurrentState(), active: { ...active, taskId: 'changed-task' } }) });
  assert.equal(changedDuringExport.status, 'rejected');
  assert.equal(changedDuringExport.json, null);
  assert.ok(changedDuringExport.reason_codes.includes('binding_changed_during_export'));
  const blockedUnderwidthExport = await serializeDesignApplyPlanDryRun({ plan, active, currentTarget: target,
    resultTaskId: active.taskId, selectedCandidateId: requestedId, candidateAudit: underwidthAudit,
    reselectionReview: underwidthReselection, netlistGateReady: true });
  assert.equal(blockedUnderwidthExport.status, 'rejected');
  assert.equal(blockedUnderwidthExport.json, null);
  assert.ok(blockedUnderwidthExport.reason_codes.includes('candidate_trace_width_rules_inconsistent'));

  const staleDigest = await serializeDesignApplyPlanDryRun({ plan: { ...plan, plan_sha256: '0'.repeat(64) },
    active, currentTarget: target, resultTaskId: active.taskId, selectedCandidateId: requestedId,
    candidateAudit, reselectionReview, netlistGateReady: true });
  assert.equal(staleDigest.status, 'rejected');
  assert.equal(staleDigest.json, null);
  assert.ok(staleDigest.reason_codes.includes('plan_digest_mismatch'));
});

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
  const result = {
    schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
    eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
    routing_objective: { profile: 'balanced', planar_cost: 1 },
    constraint_coverage: completeConstraintCoverage(),
    copper_connectivity_verification: boardCopperVerification(),
    routes: [{ net_id: 'net:GND', trace_width_requested_mm: '0.20', minimum_trace_width_mm: '0.254',
      trace_width_mm: '0.254', trace_width_selection: 'raised_to_captured_minimum' }],
    candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
      start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }],
  };
  const active = { taskId: 'route-task', taskType: 'routing.ir.plan', status: 'succeeded', target };
  const candidateAudit = buildCandidateReviewAudit({ active, result, currentTarget: target,
    resultTaskId: active.taskId });
  assert.equal(candidateAudit.trace_width_review.status, 'observed');
  const plan = await buildRoutingApplyPlan({
    snapshot, target, netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result, candidateAudit,
  });
  assert.equal(plan.schema, 'pcb-agent-design-apply-plan/1');
  assert.equal(plan.operation_count, 1);
  assert.equal(plan.operations[0].net, 'GND');
  assert.equal(plan.operations[0].layer, 1);
  assert.equal(plan.copper_connectivity_verification.status, 'pass');
  assert.equal(plan.copper_connectivity_verification.expected_net_count, 1);
  assert.deepEqual(plan.candidate_audit, candidateAudit);
  const underwidthResult = { ...result, candidate_operations: [
    { ...result.candidate_operations[0], width_mm: '0.20' },
  ] };
  const underwidthAudit = buildCandidateReviewAudit({ active, result: underwidthResult,
    currentTarget: target, resultTaskId: active.taskId });
  assert.equal(underwidthAudit.eligible, false);
  assert.ok(underwidthAudit.reasons.includes('candidate_trace_width_rules_inconsistent'));
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: underwidthResult, candidateAudit: underwidthAudit,
  }), error => error.code === 'design_apply_candidate_review_rejected');
  const copperTamperedPlan = { ...plan, copper_connectivity_verification: {
    ...plan.copper_connectivity_verification,
    per_net: [{ net_id: 'net:OTHER', status: 'pass' }],
  } };
  const copperTamperedHarness = await applyHarness({ plan: copperTamperedPlan });
  await assert.rejects(copperTamperedHarness.controller.apply(copperTamperedPlan),
    error => error.code === 'design_apply_plan_digest_invalid');
  assert.deepEqual(copperTamperedHarness.calls, []);
  const auditTamperedPlan = { ...plan, candidate_audit: { ...plan.candidate_audit,
    independent_grid_verification: 'unknown' } };
  const auditTamperedHarness = await applyHarness({ plan: auditTamperedPlan });
  await assert.rejects(auditTamperedHarness.controller.apply(auditTamperedPlan),
    error => error.code === 'design_apply_plan_digest_invalid');
  assert.deepEqual(auditTamperedHarness.calls, []);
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
      constraint_coverage: completeConstraintCoverage(),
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
      constraint_coverage: completeConstraintCoverage(),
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

test('refuses a routing writeback plan when captured constraints are partial', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  await assert.rejects(buildRoutingApplyPlan({ snapshot, target,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1]]),
    result: { schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      eda_written: false, drc_verified: false, independent_grid_verification: 'pass',
      constraint_coverage: { status: 'partial', expected: 5, observed: 4, omitted_reason: 'rule_unknown' },
      copper_connectivity_verification: boardCopperVerification(),
      candidate_operations: [{ type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '3', y: '4' }, width_mm: '0.254' }] },
  }), error => error.code === 'design_apply_constraint_coverage_incomplete');
});

test('rejects partial locked-native-ratline candidates before writeback review', async () => {
  const snapshot = unlockedSnapshot();
  const target = await targetForSnapshot(snapshot);
  const result = { schema: 'pcb-agent-routing-ir/1', status: 'partial_candidate',
    candidate_only: true, eda_written: false, drc_verified: false,
    independent_grid_verification: 'pass', routing_scope: 'native_ratline_pairs',
    constraint_coverage: completeConstraintCoverage(), candidate_operations: [
      { type: 'track.create', net_id: 'net:GND', layer: 'F.Cu',
        start_mm: { x: '1', y: '2' }, end_mm: { x: '1.25', y: '2' }, width_mm: '0.254' },
    ] };

  await assert.rejects(buildIncrementalRatlineApplyPlan({ result, target, snapshot,
    netNames: new Map([['net:GND', 'GND']]), layerIds: new Map([['F.Cu', 1], ['B.Cu', 2]]) }),
  error => error.code === 'design_apply_candidate_partial');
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
      constraint_coverage: completeConstraintCoverage(),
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
            constraint_coverage: completeConstraintCoverage(),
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
