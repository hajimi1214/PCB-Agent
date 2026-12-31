import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAutodesignReview, buildRepairCandidateReviewPackage,
  inspectRepairCandidateReviewPackage, summarizeRepairCandidateReviewPackage } from './autodesign-review.js';

function result() {
  return {
    schema: 'pcb-agent-autodesign/1', status: 'candidate', eligible_candidate_count: 1,
    pareto_candidate_ids: ['candidate-a'],
    selection: { policy: 'pareto_minimax_normalized_regret/1',
      objectives: ['via_count', 'route_length_mm', 'private_field'],
      selected_candidate_id: 'candidate-a' },
    selected: { placement_candidate_id: 'candidate-a', eligible: true, pareto_optimal: true,
      placement_objectives: { hpwl: '4.5', functional_group_spread: '2',
        movement_from_current: '0', placement_spread: '1' },
      routing: { summary: { routed_nets: 1, total_nets: 1, via_count: 0,
        length_mm_estimate: '8.25', bend_count: 2, negotiated_congestion_penalty: 40 },
        independent_verification: { status: 'pass' },
        differential_pair_verification: [
          { pair_id: 'private-pair-id', status: 'pass',
            positive_net_id: 'private-net-p', negative_net_id: 'private-net-n',
            software_grid_estimate: { pair_id: 'private-pair-id', status: 'observed',
              scope: 'software_grid_estimate_only', length_skew_mm_estimate: '0.125',
              via_count_per_leg: 1, bend_count_per_leg: 3 } },
          { pair_id: 'unrouted-private-pair', status: 'fail',
            software_grid_estimate: { status: 'not_routed', scope: 'software_grid_estimate_only',
              length_skew_mm_estimate: null, via_count_per_leg: null, bend_count_per_leg: null } },
          { pair_id: 'malformed-private-pair', status: 'pass',
            software_grid_estimate: { status: 'observed', scope: 'software_grid_estimate_only',
              length_skew_mm_estimate: 'NaN', via_count_per_leg: 1, bend_count_per_leg: 1 } },
        ] } },
    candidates: [],
    repair_feedback: {
      schema: 'pcb-agent-autodesign-repair-feedback/1',
      status: 'candidate',
      attempted_repair_count: 1,
      problem_classification: {
        categories: ['pad_contact', 'private_category'],
        affected_net_ids: ['private-net-id'],
      },
      repairs: [{ accepted: true, repair_id: 'private-repair-id' }],
      provenance: { source: 'repair', repair_id: 'private-repair-id' },
    },
  };
}

test('builds a bounded review summary without project or task identity', () => {
  const review = buildAutodesignReview(result(), 'imported_result');
  assert.equal(review.schema, 'pcb-agent-autodesign-review/1');
  assert.equal(review.source, 'imported_result');
  assert.equal(review.selected.routing_status, 'routed');
  assert.deepEqual(review.selected.metrics, { via_count: '0', route_length_mm: '8.25',
    route_bend_count: '2', negotiated_congestion_penalty: '40', hpwl: '4.5',
    functional_group_spread: '2', movement_from_current: '0', placement_spread: '1' });
  assert.deepEqual(review.selected.differential_pair_review, {
    pair_count: 3, verification_counts: { pass: 2, fail: 1, unknown: 0 },
    estimate_status_counts: { observed: 1, unknown: 1, not_routed: 1 },
    pairs: [
      { pair_index: 1, verification_status: 'pass', estimate_status: 'observed',
        metrics: { length_skew_mm_estimate: '0.125', via_count_per_leg: 1, bend_count_per_leg: 3 } },
      { pair_index: 2, verification_status: 'fail', estimate_status: 'not_routed', metrics: null },
      { pair_index: 3, verification_status: 'pass', estimate_status: 'unknown', metrics: null },
    ],
  });
  assert.deepEqual(review.selection.objectives, ['via_count', 'route_length_mm']);
  assert.equal(review.gate.native_drc, 'not_performed');
  assert.equal(review.gate.design_writes, 0);
  assert.deepEqual(review.repair_summary, {
    status: 'repair_selected', source: 'repair', selected_from_repair: true,
    attempted_count: 1, verified_count: 1, categories: ['pad_contact'], affected_net_count: 1,
  });
  assert.doesNotMatch(JSON.stringify(review),
    /private_field|task_id|target_sha256|project_id|net_name|private-net-id|private-repair-id|private-pair-id|private-net-p|private-net-n|malformed-private-pair/);
});

test('rejects non-autodesign input', () => {
  assert.equal(buildAutodesignReview({ schema: 'pcb-agent-task-receipt/1' }), null);
});

test('keeps repair-feedback v2 review compatible with the bounded v1 summary', () => {
  const value = result();
  value.repair_feedback.schema = 'pcb-agent-autodesign-repair-feedback/2';
  value.repair_feedback.repairs[0].rerun_patch = {
    schema: 'pcb-agent-design-repair-rerun-patch/1', status: 'available',
    placement: { objectives: { net_weight: '2' } },
    changed_fields: ['placement.objectives'], hard_constraints_preserved: true,
  };
  const review = buildAutodesignReview(value, 'task_result');
  assert.equal(review?.repair_summary?.status, 'repair_selected');
  assert.doesNotMatch(JSON.stringify(review), /rerun_patch|net_weight|placement.objectives/);
});

function repairPackageContext() {
  const hash = 'a'.repeat(64);
  const candidate = { placement_candidate_id: 'candidate-repaired', eligible: true,
    placement_objectives: { hpwl: '3.2' },
    routing: { summary: { routed_nets: 3, total_nets: 3, via_count: 1, length_mm_estimate: '12.4' },
      independent_verification: { status: 'pass' } } };
  const active = { taskId: 'task-recomputed', taskType: 'design.autoplan', status: 'succeeded',
    inputSha256: hash, resultSha256: 'b'.repeat(64),
    target: { target_sha256: 'c'.repeat(64), documents: [{ capture_sha256: 'd'.repeat(64) }] } };
  const currentTarget = { target_sha256: active.target.target_sha256 };
  const repairRecompute = { schema: 'pcb-agent-repair-recompute/1', repair_id: 'repair-1',
    source_task_id: 'task-source', result_task_id: active.taskId, target_sha256: currentTarget.target_sha256,
    source_input_sha256: 'e'.repeat(64), result_input_sha256: active.inputSha256,
    patch_sha256: 'f'.repeat(64), requested_candidate_id: candidate.placement_candidate_id,
    previous_candidate_id: 'candidate-before', hard_constraints_preserved: true,
    before_independent_grid_verification: 'fail', changed_fields: ['placement.objectives'] };
  const review = { schema: 'pcb-agent/candidate-reselection-review/1', status: 'accepted', verified: true,
    result_task_id: active.taskId, source_task_id: 'task-source', target_sha256: currentTarget.target_sha256,
    requested_candidate_id: candidate.placement_candidate_id, previous_candidate_id: 'candidate-before',
    selected_candidate_id: candidate.placement_candidate_id, independent_grid_verification: 'pass',
    metrics_before: { via_count: 2, route_length_mm: '14.1' },
    metrics_after: { via_count: 1, route_length_mm: '12.4' },
    deltas: { via_count: -1, route_length_mm: '-1.7' }, repair_recompute: repairRecompute };
  const result = { schema: 'pcb-agent-autodesign/1', candidate_only: true, eda_written: false,
    selected: candidate,
    candidate_reselection: { status: 'recomputed_verified_candidate_selected',
      requested_candidate_id: candidate.placement_candidate_id,
      selected_candidate_id: candidate.placement_candidate_id, independent_verification: 'pass', eda_written: false } };
  const current = { authenticated: true, status: 'accepted', taskId: active.taskId,
    taskInputSha256: active.inputSha256, resultSha256: active.resultSha256,
    targetSha256: active.target.target_sha256, captureSha256: active.target.documents[0].capture_sha256,
    candidateId: candidate.placement_candidate_id, repairId: repairRecompute.repair_id,
    patchSha256: repairRecompute.patch_sha256 };
  return { active, currentTarget, review, result, current };
}

test('exports and reopens an accepted repair candidate package as untrusted read-only evidence', async () => {
  const context = repairPackageContext();
  const packageValue = await buildRepairCandidateReviewPackage(context);
  assert.equal(packageValue.schema, 'pcb-agent-repair-candidate-review/1');
  assert.equal(packageValue.review.before_independent_grid_verification, 'fail');
  assert.equal(packageValue.review.after_independent_grid_verification, 'pass');
  assert.equal(packageValue.read_only_scope.writeback_eligible, false);
  const inspected = await inspectRepairCandidateReviewPackage(packageValue, context.current);
  assert.equal(inspected.status, 'valid_read_only_package');
  assert.equal(inspected.binding_status, 'matches_current_receipt_untrusted');
  assert.equal(inspected.origin_authenticated, false);
  assert.equal(inspected.writeback_eligible, false);
});

test('marks stale bindings and rejects package or candidate tampering without activation', async () => {
  const context = repairPackageContext();
  const packageValue = await buildRepairCandidateReviewPackage(context);
  const stale = await inspectRepairCandidateReviewPackage(packageValue,
    { ...context.current, targetSha256: '9'.repeat(64) });
  assert.equal(stale.binding_status, 'stale_or_unbound');
  const tampered = structuredClone(packageValue);
  tampered.candidate.routing.summary.via_count = 0;
  assert.equal((await inspectRepairCandidateReviewPackage(tampered, context.current)).reason,
    'repair_review_package_checksum_mismatch');
  assert.equal(await buildRepairCandidateReviewPackage({ ...context,
    review: { ...context.review, status: 'pending_review' } }), null);
});

test('compares review packages as matched, target changed, candidate changed, or damaged', async () => {
  const context = repairPackageContext();
  const packageValue = await buildRepairCandidateReviewPackage(context);
  const matched = await inspectRepairCandidateReviewPackage(packageValue, context.current);
  assert.equal(matched.comparison_status, 'matched');
  assert.match(summarizeRepairCandidateReviewPackage(matched).message, /与当前目标\/候选匹配/);

  const targetChanged = await inspectRepairCandidateReviewPackage(packageValue,
    { ...context.current, captureSha256: '9'.repeat(64) });
  assert.equal(targetChanged.comparison_status, 'target_changed');
  assert.match(summarizeRepairCandidateReviewPackage(targetChanged).message, /PCB 目标或捕获已变化/);

  const candidateChanged = await inspectRepairCandidateReviewPackage(packageValue,
    { ...context.current, candidateId: 'candidate-other' });
  assert.equal(candidateChanged.comparison_status, 'candidate_changed');
  assert.match(summarizeRepairCandidateReviewPackage(candidateChanged).message, /当前任务或候选已变化/);

  const damaged = structuredClone(packageValue);
  damaged.candidate.eligible = false;
  const packageDamaged = await inspectRepairCandidateReviewPackage(damaged, context.current);
  assert.equal(packageDamaged.comparison_status, 'package_damaged');
  assert.match(summarizeRepairCandidateReviewPackage(packageDamaged).message, /审核包损坏或结构无效/);
  assert.equal((await inspectRepairCandidateReviewPackage(packageValue)).comparison_status, 'unbound');
});
