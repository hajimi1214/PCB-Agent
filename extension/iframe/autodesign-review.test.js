import assert from 'node:assert/strict';
import test from 'node:test';
import { buildAutodesignReview } from './autodesign-review.js';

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
