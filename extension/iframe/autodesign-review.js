import { sha256Hex } from './ipc.js';

const OBJECTIVE_FIELDS = Object.freeze([
  'via_count', 'route_length_mm', 'route_bend_count',
  'negotiated_congestion_penalty', 'hpwl', 'functional_group_spread',
  'movement_from_current', 'placement_spread',
]);
const REPAIR_CATEGORIES = new Set([
  'unrouted_nets', 'pad_contact', 'obstacle_clearance', 'net_clearance',
  'via_constraint', 'congestion', 'route_integrity', 'no_feasible_route',
]);
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const REPAIR_PATCH_FIELDS = new Set([
  'placement.functional_groups', 'placement.objectives', 'placement.nets',
]);

function safeMetric(value) {
  if (typeof value === 'string' && value.trim()) return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function differentialPairReview(rows) {
  if (!Array.isArray(rows) || rows.length === 0 || rows.length > 4096) return null;
  const verificationCounts = { pass: 0, fail: 0, unknown: 0 };
  const estimateCounts = { observed: 0, unknown: 0, not_routed: 0 };
  const pairs = rows.map((row, index) => {
    const verificationStatus = row?.status === 'pass' || row?.status === 'fail'
      ? row.status : 'unknown';
    verificationCounts[verificationStatus] += 1;
    const estimate = row?.software_grid_estimate;
    let estimateStatus = 'unknown';
    let metrics = null;
    if (estimate?.scope === 'software_grid_estimate_only' && estimate.status === 'not_routed') {
      estimateStatus = 'not_routed';
    } else if (estimate?.scope === 'software_grid_estimate_only' && estimate.status === 'observed') {
      const skew = estimate.length_skew_mm_estimate;
      const validSkew = typeof skew === 'string' && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(skew) &&
        Number.isFinite(Number(skew));
      if (validSkew && Number.isSafeInteger(estimate.via_count_per_leg) &&
          estimate.via_count_per_leg >= 0 && Number.isSafeInteger(estimate.bend_count_per_leg) &&
          estimate.bend_count_per_leg >= 0) {
        estimateStatus = 'observed';
        metrics = { length_skew_mm_estimate: skew, via_count_per_leg: estimate.via_count_per_leg,
          bend_count_per_leg: estimate.bend_count_per_leg };
      }
    } else if (estimate?.scope === 'software_grid_estimate_only' && estimate.status === 'unknown') {
      estimateStatus = 'unknown';
    }
    estimateCounts[estimateStatus] += 1;
    return { pair_index: index + 1, verification_status: verificationStatus,
      estimate_status: estimateStatus, metrics };
  });
  return { pair_count: pairs.length, verification_counts: verificationCounts,
    estimate_status_counts: estimateCounts, pairs };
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
    differential_pair_review: differentialPairReview(routing.differential_pair_verification),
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
    !['pcb-agent-autodesign-repair-feedback/1', 'pcb-agent-autodesign-repair-feedback/2'].includes(feedback.schema)) return null;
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

function plainRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function canonicalPackageJson(value) {
  if (value === null || typeof value === 'boolean' || typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw new Error('repair_review_package_number_invalid');
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return '[' + value.map(canonicalPackageJson).join(',') + ']';
  if (plainRecord(value)) return '{' + Object.keys(value).sort()
    .map(key => JSON.stringify(key) + ':' + canonicalPackageJson(value[key])).join(',') + '}';
  throw new Error('repair_review_package_value_invalid');
}

function reviewMetrics(value) {
  if (!plainRecord(value)) return null;
  const metrics = {};
  for (const field of OBJECTIVE_FIELDS) {
    const metric = value[field];
    if (metric !== null && metric !== undefined && safeMetric(metric) === null) return null;
    metrics[field] = metric === undefined ? null : safeMetric(metric);
  }
  return metrics;
}

function repairBindingIsComplete(review, active, result, currentTarget) {
  const binding = review?.repair_recompute;
  const candidate = result?.selected;
  const candidateId = candidate?.placement_candidate_id;
  const target = active?.target;
  const document = target?.documents?.length === 1 ? target.documents[0] : null;
  const changedFields = binding?.changed_fields;
  return review?.schema === 'pcb-agent/candidate-reselection-review/1' && review.status === 'accepted' &&
    review.verified === true && binding?.schema === 'pcb-agent-repair-recompute/1' &&
    typeof binding.repair_id === 'string' && binding.repair_id.length > 0 &&
    typeof binding.source_task_id === 'string' && binding.source_task_id.length > 0 &&
    binding.result_task_id === active?.taskId && review.result_task_id === active?.taskId &&
    active?.taskType === 'design.autoplan' && active.status === 'succeeded' &&
    SHA256_PATTERN.test(binding.target_sha256 || '') && binding.target_sha256 === target?.target_sha256 &&
    binding.target_sha256 === currentTarget?.target_sha256 &&
    SHA256_PATTERN.test(document?.capture_sha256 || '') &&
    SHA256_PATTERN.test(binding.source_input_sha256 || '') &&
    SHA256_PATTERN.test(binding.result_input_sha256 || '') && binding.result_input_sha256 === active.inputSha256 &&
    SHA256_PATTERN.test(binding.patch_sha256 || '') && binding.hard_constraints_preserved === true &&
    ['pass', 'fail', 'unknown'].includes(binding.before_independent_grid_verification) &&
    Array.isArray(changedFields) && changedFields.length > 0 && changedFields.every(field => REPAIR_PATCH_FIELDS.has(field)) &&
    binding.requested_candidate_id === candidateId && review.requested_candidate_id === candidateId &&
    review.selected_candidate_id === candidateId && binding.previous_candidate_id === review.previous_candidate_id &&
    SHA256_PATTERN.test(active.resultSha256 || '') && result?.schema === 'pcb-agent-autodesign/1' &&
    result.candidate_only === true && result.eda_written === false &&
    result.candidate_reselection?.status === 'recomputed_verified_candidate_selected' &&
    result.candidate_reselection?.requested_candidate_id === candidateId &&
    result.candidate_reselection?.selected_candidate_id === candidateId &&
    result.candidate_reselection?.independent_verification === 'pass' &&
    result.candidate_reselection?.eda_written === false && candidate?.eligible === true &&
    candidate.routing?.independent_verification?.status === 'pass';
}

export async function buildRepairCandidateReviewPackage({ active, currentTarget, review, result } = {}) {
  if (!repairBindingIsComplete(review, active, result, currentTarget)) return null;
  const candidate = result.selected;
  const binding = review.repair_recompute;
  const candidateSha256 = await sha256Hex(canonicalPackageJson(candidate));
  const payload = {
    schema: 'pcb-agent-repair-candidate-review/1',
    status: 'offline_review_only',
    binding: {
      source_task_id: binding.source_task_id,
      source_input_sha256: binding.source_input_sha256,
      result_task_id: active.taskId,
      result_input_sha256: binding.result_input_sha256,
      result_sha256: active.resultSha256,
      target_sha256: binding.target_sha256,
      capture_sha256: active.target.documents[0].capture_sha256,
      repair_id: binding.repair_id,
      source_candidate_id: binding.previous_candidate_id,
      selected_candidate_id: candidate.placement_candidate_id,
      patch_sha256: binding.patch_sha256,
      changed_fields: [...binding.changed_fields],
      candidate_sha256: candidateSha256,
    },
    decision: { status: 'accepted', verified: true },
    review: {
      metrics_before: reviewMetrics(review.metrics_before),
      metrics_after: reviewMetrics(review.metrics_after),
      deltas: reviewMetrics(review.deltas),
      before_independent_grid_verification: binding.before_independent_grid_verification,
      after_independent_grid_verification: review.independent_grid_verification,
    },
    read_only_scope: {
      mode: 'offline_review_only',
      authenticated_origin: false,
      eda_written: false,
      native_drc: 'not_performed',
      electrical_connectivity: 'not_performed',
      manufacturing_validation: 'not_performed',
      writeback_eligible: false,
    },
    candidate,
    limitations: [
      'This file is an untrusted local review artifact; its checksum is not an origin signature.',
      'It cannot restore or replace a current task, capture, candidate, write-back plan, or EDA state.',
      'Software grid verification is not native DRC, electrical connectivity, save/reopen, or manufacturing acceptance.',
    ],
  };
  return { ...payload, package_sha256: await sha256Hex(canonicalPackageJson(payload)) };
}

function compareCurrentPackageBinding(binding, current) {
  if (!plainRecord(current) || current.status !== 'accepted' || current.authenticated !== true) return 'unbound';
  if (current.targetSha256 !== binding.target_sha256 || current.captureSha256 !== binding.capture_sha256) {
    return 'target_changed';
  }
  return current.taskId === binding.result_task_id && current.taskInputSha256 === binding.result_input_sha256 &&
    current.resultSha256 === binding.result_sha256 && current.candidateId === binding.selected_candidate_id &&
    current.repairId === binding.repair_id && current.patchSha256 === binding.patch_sha256
    ? 'matched' : 'candidate_changed';
}

function invalidRepairPackage(reason) {
  return { status: 'invalid', comparison_status: 'package_damaged', reason };
}

function formatPackageMetric(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return typeof value === 'string' && value.length <= 48 &&
    /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) ? value : '未知';
}

export function summarizeRepairCandidateReviewPackage(inspected) {
  if (inspected?.status !== 'valid_read_only_package') {
    return { comparison_status: 'package_damaged',
      message: '审核包拒绝只读检查：审核包损坏或结构无效；没有载入候选、任务或写回授权。' };
  }
  const labels = {
    matched: '与当前目标/候选匹配（审核包仍未认证）',
    target_changed: 'PCB 目标或捕获已变化',
    candidate_changed: '当前任务或候选已变化',
    unbound: '过期或无当前绑定（当前没有可信审核回执可比较）',
  };
  const comparisonStatus = ['matched', 'target_changed', 'candidate_changed', 'unbound']
    .includes(inspected.comparison_status) ? inspected.comparison_status : 'unbound';
  const review = inspected.package.review;
  const before = review.metrics_before || {};
  const after = review.metrics_after || {};
  const comparisons = [
    '线长 ' + formatPackageMetric(before.route_length_mm) + '→' + formatPackageMetric(after.route_length_mm) + ' mm',
    '过孔 ' + formatPackageMetric(before.via_count) + '→' + formatPackageMetric(after.via_count),
    '转弯 ' + formatPackageMetric(before.route_bend_count) + '→' + formatPackageMetric(after.route_bend_count),
  ];
  return { comparison_status: comparisonStatus,
    message: '审核包有效但仅供审阅；' + labels[comparisonStatus] + '。前→后：' + comparisons.join('；') +
      '；网格复核 ' + review.before_independent_grid_verification + '→' + review.after_independent_grid_verification +
      '；修复范围 ' + inspected.package.binding.changed_fields.join('、') +
      '。未恢复当前候选，未产生写回资格。' };
}

export async function inspectRepairCandidateReviewPackage(value, current = null) {
  if (!plainRecord(value) || value.schema !== 'pcb-agent-repair-candidate-review/1' ||
    value.status !== 'offline_review_only' || !plainRecord(value.binding) || !plainRecord(value.decision) ||
    !plainRecord(value.review) || !plainRecord(value.read_only_scope) || !plainRecord(value.candidate) ||
    !Array.isArray(value.limitations)) return invalidRepairPackage('repair_review_package_schema_invalid');
  const { package_sha256: suppliedPackageSha256, ...payload } = value;
  if (!SHA256_PATTERN.test(suppliedPackageSha256 || '') ||
    await sha256Hex(canonicalPackageJson(payload)) !== suppliedPackageSha256) {
    return invalidRepairPackage('repair_review_package_checksum_mismatch');
  }
  const binding = value.binding;
  if (!SHA256_PATTERN.test(binding.target_sha256 || '') || !SHA256_PATTERN.test(binding.capture_sha256 || '') ||
    !SHA256_PATTERN.test(binding.source_input_sha256 || '') || !SHA256_PATTERN.test(binding.result_input_sha256 || '') ||
    !SHA256_PATTERN.test(binding.result_sha256 || '') || !SHA256_PATTERN.test(binding.patch_sha256 || '') ||
    !SHA256_PATTERN.test(binding.candidate_sha256 || '') ||
    await sha256Hex(canonicalPackageJson(value.candidate)) !== binding.candidate_sha256 ||
    binding.selected_candidate_id !== value.candidate.placement_candidate_id || value.candidate.eligible !== true ||
    value.candidate.routing?.independent_verification?.status !== 'pass' ||
    !['pass', 'fail', 'unknown'].includes(value.review.before_independent_grid_verification) ||
    !Array.isArray(binding.changed_fields) || binding.changed_fields.length === 0 ||
    binding.changed_fields.some(field => !REPAIR_PATCH_FIELDS.has(field)) ||
    value.decision.status !== 'accepted' || value.decision.verified !== true ||
    value.review.after_independent_grid_verification !== 'pass' ||
    value.read_only_scope.mode !== 'offline_review_only' || value.read_only_scope.authenticated_origin !== false ||
    value.read_only_scope.eda_written !== false || value.read_only_scope.native_drc !== 'not_performed' ||
    value.read_only_scope.electrical_connectivity !== 'not_performed' ||
    value.read_only_scope.manufacturing_validation !== 'not_performed' ||
    value.read_only_scope.writeback_eligible !== false) {
    return invalidRepairPackage('repair_review_package_binding_invalid');
  }
  const comparisonStatus = compareCurrentPackageBinding(binding, current);
  return {
    status: 'valid_read_only_package',
    comparison_status: comparisonStatus,
    binding_status: comparisonStatus === 'matched' ? 'matches_current_receipt_untrusted' : 'stale_or_unbound',
    origin_authenticated: false,
    writeback_eligible: false,
    package_sha256: suppliedPackageSha256,
    package: value,
  };
}
