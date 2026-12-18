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
        independent_verification: { status: 'pass' } } },
    candidates: [],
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
  assert.deepEqual(review.selection.objectives, ['via_count', 'route_length_mm']);
  assert.equal(review.gate.native_drc, 'not_performed');
  assert.equal(review.gate.design_writes, 0);
  assert.doesNotMatch(JSON.stringify(review), /private_field|task_id|target_sha256|project_id|net_name/);
});

test('rejects non-autodesign input', () => {
  assert.equal(buildAutodesignReview({ schema: 'pcb-agent-task-receipt/1' }), null);
});
