const OBJECTIVE_FIELDS = Object.freeze([
  'via_count', 'route_length_mm', 'route_bend_count',
  'negotiated_congestion_penalty', 'hpwl', 'functional_group_spread',
  'movement_from_current', 'placement_spread',
]);
const REPAIR_CATEGORIES = new Set([
  'unrouted_nets', 'pad_contact', 'obstacle_clearance', 'net_clearance',
  'via_constraint', 'congestion', 'route_integrity', 'no_feasible_route',
]);

function safeMetric(value) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function candidateReview(candidate) {
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return null;
  const routing = candidate.routing && typeof candidate.routing === 'object' ? candidate.routing : {};
  const summary = routing.summary && typeof routing.summary === 'object' ? routing.summary : {};
  const placement = candidate.placement_objectives && typeof candidate.placement_objectives === 'object'
    ? candidate.placement_objectives : {};
  const routingStatus = Number.isInteger(summary.routed_nets) && Number.isInteger(summary.total_nets)
    ? summary.routed_nets === summary.total_nets ? 'routed' : 'partial' : 'unknown';
  return {
    candidate_id: typeof candidate.placement_candidate_id === 'string'
      ? candidate.placement_candidate_id : null,
    eligible: candidate.eligible === true,
    pareto_optimal: candidate.pareto_optimal === true,
    routing_status: routingStatus,
    independent_verification_status: typeof routing.independent_verification?.status === 'string'
      ? routing.independent_verification.status : 'unknown',
    metrics: {
      via_count: safeMetric(summary.via_count),
      route_length_mm: safeMetric(summary.length_mm_estimate),
      route_bend_count: safeMetric(summary.bend_count),
      negotiated_congestion_penalty: safeMetric(summary.negotiated_congestion_penalty),
      hpwl: safeMetric(placement.hpwl),
      functional_group_spread: safeMetric(placement.functional_group_spread),
      movement_from_current: safeMetric(placement.movement_from_current),
      placement_spread: safeMetric(placement.placement_spread),
    },
  };
}

function repairSummary(result) {
  const feedback = result.repair_feedback;
  if (!feedback || typeof feedback !== 'object' || Array.isArray(feedback) ||
    feedback.schema !== 'pcb-agent-autodesign-repair-feedback/1') return null;
  const provenance = feedback.provenance && typeof feedback.provenance === 'object'
    ? feedback.provenance : {};
  const source = ['baseline', 'repair'].includes(provenance.source) ? provenance.source : 'unknown';
  const repairs = Array.isArray(feedback.repairs) ? feedback.repairs.slice(0, 2) : [];
  const attempted = feedback.attempted_repair_count;
  const attemptedCount = Number.isInteger(attempted) && attempted >= 0 && attempted <= 2
    ? attempted : repairs.length;
  const verifiedCount = repairs.filter(row => row?.accepted === true || (
    row?.result?.selected?.eligible === true &&
    row.result.selected.routing?.independent_verification?.status === 'pass')).length;
  const problem = feedback.problem_classification && typeof feedback.problem_classification === 'object'
    ? feedback.problem_classification : {};
  const categories = Array.isArray(problem.categories)
    ? [...new Set(problem.categories.filter(item => REPAIR_CATEGORIES.has(item)))].slice(0, REPAIR_CATEGORIES.size) : [];
  const affected = problem.affected_net_ids;
  const affectedNetCount = Array.isArray(affected) && affected.length <= 2048 ? affected.length : null;
  const status = source === 'repair' ? 'repair_selected'
    : attemptedCount > 0 ? 'baseline_retained'
      : feedback.status === 'blocked' ? 'repair_blocked'
        : feedback.status === 'no_actionable_issue' ? 'no_repair_needed' : 'unknown';
  return {
    status,
    source,
    selected_from_repair: source === 'repair',
    attempted_count: attemptedCount,
    verified_count: verifiedCount,
    categories,
    affected_net_count: affectedNetCount,
  };
}

export function buildAutodesignReview(result, source = 'unknown') {
  if (!result || typeof result !== 'object' || Array.isArray(result) ||
    result.schema !== 'pcb-agent-autodesign/1') return null;
  const candidates = Array.isArray(result.candidates)
    ? result.candidates.map(candidateReview).filter(Boolean) : [];
  const paretoIds = Array.isArray(result.pareto_candidate_ids)
    ? result.pareto_candidate_ids.filter(value => typeof value === 'string') : [];
  const selection = result.selection && typeof result.selection === 'object' ? result.selection : {};
  const selected = candidateReview(result.selected);
  const selectedId = typeof selection.selected_candidate_id === 'string'
    ? selection.selected_candidate_id : selected?.candidate_id || null;
  const objectives = Array.isArray(selection.objectives)
    ? selection.objectives.filter(value => OBJECTIVE_FIELDS.includes(value)) : OBJECTIVE_FIELDS;
  return {
    schema: 'pcb-agent-autodesign-review/1',
    status: result.status === 'candidate' ? 'candidate' : 'infeasible',
    source: ['task_result', 'imported_result'].includes(source) ? source : 'unknown',
    candidate_count: candidates.length,
    eligible_candidate_count: Number.isInteger(result.eligible_candidate_count)
      ? result.eligible_candidate_count : candidates.filter(candidate => candidate.eligible).length,
    pareto_candidate_count: paretoIds.length,
    pareto_candidate_ids: paretoIds,
    selected,
    selection: {
      policy: typeof selection.policy === 'string' ? selection.policy : 'unknown',
      objectives,
      selected_candidate_id: selectedId,
    },
    repair_summary: repairSummary(result),
    gate: {
      independent_verification: selected?.independent_verification_status || 'unknown',
      native_drc: 'not_performed',
      electrical_connectivity: 'not_performed',
      manufacturing_validation: 'not_performed',
      eda_access: false,
      design_writes: 0,
    },
    limitations: [
      'This is a software candidate review, not native EDA acceptance.',
      'Native DRC, electrical connectivity, manufacturing validation, save/reopen and write-back were not performed.',
      'The review summary intentionally excludes task identity, project identity, net names and geometry.',
    ],
  };
}
