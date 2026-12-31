import { canonicalJson, createTaskId, sha256Hex, targetForSnapshot } from './ipc.js';

const RESULT_SCHEMA = 'pcb-agent-autodesign/1';
const ROUTING_RESULT_SCHEMA = 'pcb-agent-routing-ir/1';
const PLAN_SCHEMA = 'pcb-agent-design-apply-plan/1';
const MAX_OPERATIONS = 10000;
const MM_TO_MIL = 39.37007874015748;
const MAX_COORDINATE_MIL = 1e9;
const MAX_WIDTH_MIL = 10000;
const OFFICIAL_HOSTS = new WeakSet();
const ACTIVE_APPLY_HOSTS = new WeakSet();

function fail(code) {
  const error = new Error(code);
  error.code = code;
  return error;
}

function record(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function text(value, code, maximum = 128) {
  if (typeof value !== 'string' || value.length === 0 || value.length > maximum || /[\u0000-\u001f]/.test(value)) throw fail(code);
  return value;
}

function millimetersToMil(value, code, maximum = MAX_COORDINATE_MIL) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || Math.abs(number) > maximum / MM_TO_MIL) throw fail(code);
  const mil = number * MM_TO_MIL;
  if (!Number.isFinite(mil) || Math.abs(mil) > maximum) throw fail(code);
  return mil;
}

function sameTarget(left, right) {
  return typeof left?.target_sha256 === 'string' && left.target_sha256 === right?.target_sha256;
}

function sameTargetIdentity(left, right) {
  const leftDocuments = Array.isArray(left?.documents) ? left.documents.filter(row => row?.kind === 'pcb') : [];
  const rightDocuments = Array.isArray(right?.documents) ? right.documents.filter(row => row?.kind === 'pcb') : [];
  return typeof left?.project?.native_id === 'string' && left.project.native_id === right?.project?.native_id &&
    typeof left?.board?.native_id === 'string' && left.board.native_id === right?.board?.native_id &&
    leftDocuments.length === 1 && rightDocuments.length === 1 &&
    typeof leftDocuments[0]?.native_id === 'string' && leftDocuments[0].native_id === rightDocuments[0]?.native_id;
}

function digestValue(value) {
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw fail('design_apply_digest_value_invalid');
    return String(value);
  }
  if (Array.isArray(value)) return value.map(digestValue);
  if (record(value)) return Object.fromEntries(Object.keys(value).sort().map(key => [key, digestValue(value[key])]));
  return value;
}

function planDigestInput(plan) {
  return { target: plan.target, candidate_id: plan.candidate_id, operations: plan.operations,
    ...(plan.candidate_audit ? { candidate_audit: plan.candidate_audit } : {}),
    ...(plan.routing_retry ? { routing_retry: plan.routing_retry } : {}),
    ...(plan.incremental_ratline_route ? { incremental_ratline_route: plan.incremental_ratline_route } : {}),
    ...(plan.copper_connectivity_verification
      ? { copper_connectivity_verification: plan.copper_connectivity_verification } : {}) };
}

function verifiedConstraintCoverage(result) {
  const coverage = result?.constraint_coverage;
  if (!record(coverage) || coverage.status !== 'complete' ||
      !Number.isSafeInteger(coverage.expected) || coverage.expected < 0 ||
      !Number.isSafeInteger(coverage.observed) || coverage.observed !== coverage.expected ||
      (coverage.omitted_reason !== null && coverage.omitted_reason !== undefined)) {
    throw fail('design_apply_constraint_coverage_incomplete');
  }
  return { status: coverage.status, expected: coverage.expected, observed: coverage.observed, omitted_reason: null };
}

function metricDecimal(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return String(value);
  if (typeof value === 'string' && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value)) return value;
  return null;
}

function metricCount(value) {
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

const TRACE_WIDTH_REASONS = new Set([
  'minimum_rule', 'requested_width', 'raised_to_captured_minimum', 'within_captured_minimum',
]);
const TRACE_WIDTH_DECIMAL = /^(?:0|[1-9]\d*)(?:\.\d+)?$/;

function positiveWidth(value) {
  const text = metricDecimal(value);
  if (typeof text !== 'string' || !TRACE_WIDTH_DECIMAL.test(text) || Number(text) <= 0) return null;
  const [whole, fraction] = text.split('.');
  const normalizedFraction = fraction?.replace(/0+$/, '');
  return normalizedFraction ? `${whole}.${normalizedFraction}` : whole;
}

function compareWidth(left, right) {
  const [leftWhole, leftFraction = ''] = left.split('.');
  const [rightWhole, rightFraction = ''] = right.split('.');
  const scale = Math.max(leftFraction.length, rightFraction.length);
  const leftValue = BigInt(leftWhole + leftFraction.padEnd(scale, '0'));
  const rightValue = BigInt(rightWhole + rightFraction.padEnd(scale, '0'));
  return leftValue === rightValue ? 0 : leftValue < rightValue ? -1 : 1;
}

function unknownTraceWidthReview(status = 'unknown') {
  return { schema: 'pcb-agent-trace-width-review/1', status, truncated: false, nets: [] };
}

function candidateTraceWidthReview(active, result) {
  const selected = active?.taskType === 'design.autoplan' ? result?.selected : result;
  const routes = active?.taskType === 'design.autoplan'
    ? selected?.routing?.routes : result?.routes;
  const operations = active?.taskType === 'design.autoplan'
    ? selected?.operations : result?.candidate_operations;
  if (!Array.isArray(routes) || routes.length === 0) return unknownTraceWidthReview();
  const byNet = new Map();
  routes.forEach((route, index) => {
    if (!record(route)) return;
    const key = typeof route.net_id === 'string' && route.net_id ? route.net_id : `route:${index}`;
    if (!byNet.has(key)) byNet.set(key, { routeRows: [], operationWidths: [] });
    byNet.get(key).routeRows.push(route);
  });
  if (Array.isArray(operations)) {
    operations.forEach(operation => {
      if (!record(operation) || operation.type !== 'track.create' ||
          typeof operation.net_id !== 'string' || !operation.net_id) return;
      if (!byNet.has(operation.net_id)) byNet.set(operation.net_id, { routeRows: [], operationWidths: [] });
      const width = positiveWidth(operation.width_mm);
      byNet.get(operation.net_id).operationWidths.push(width);
    });
  }
  const netGroups = [...byNet.values()];
  const truncated = netGroups.length > 2048;
  const nets = netGroups.slice(0, 2048).map((group, index) => {
    const fieldValues = field => group.routeRows.map(row =>
      Object.hasOwn(row, field) && row[field] !== null ? positiveWidth(row[field]) : null);
    const values = field => [...new Set(fieldValues(field).filter(value => value !== null))];
    const requestedValues = values('trace_width_requested_mm');
    const minimumValues = values('minimum_trace_width_mm');
    const adoptedValues = [...new Set([
      ...values('trace_width_mm'), ...group.operationWidths.filter(value => value !== null),
    ])];
    const reasonValues = [...new Set(group.routeRows.map(row => row.trace_width_selection)
      .filter(value => typeof value === 'string'))];
    const invalidNumeric = ['trace_width_requested_mm', 'minimum_trace_width_mm', 'trace_width_mm']
      .some(field => group.routeRows.some(row => Object.hasOwn(row, field) && row[field] !== null &&
        positiveWidth(row[field]) === null)) || group.operationWidths.includes(null);
    const minimumIsPresent = group.routeRows.some(row =>
      Object.hasOwn(row, 'minimum_trace_width_mm') && row.minimum_trace_width_mm !== null);
    const requested = requestedValues.length === 1 ? requestedValues[0] : null;
    const minimum = minimumValues.length === 1 ? minimumValues[0] : null;
    const adopted = adoptedValues.length === 1 ? adoptedValues[0] : null;
    const reason = reasonValues.length === 1 && TRACE_WIDTH_REASONS.has(reasonValues[0])
      ? reasonValues[0] : null;
    const incompleteRuleFields = minimumIsPresent && group.routeRows.some(row =>
      !positiveWidth(row.trace_width_requested_mm) || !positiveWidth(row.minimum_trace_width_mm) ||
      !positiveWidth(row.trace_width_mm) || !TRACE_WIDTH_REASONS.has(row.trace_width_selection));
    let inconsistent = invalidNumeric || requestedValues.length > 1 || minimumValues.length > 1 ||
      adoptedValues.length > 1 || reasonValues.length > 1 ||
      (reasonValues.length === 1 && !TRACE_WIDTH_REASONS.has(reasonValues[0]));
    if (minimumIsPresent && requested && minimum && adopted && reason) {
      const compare = compareWidth(requested, minimum);
      const expected = compare < 0 ? minimum : requested;
      const expectedReasons = compare < 0
        ? new Set(['minimum_rule', 'raised_to_captured_minimum'])
        : new Set(['requested_width', 'within_captured_minimum']);
      if (compareWidth(adopted, expected) !== 0 || !expectedReasons.has(reason)) inconsistent = true;
    }
    return { net_ref: `Net ${index + 1}`, requested_mm: requested, minimum_mm: minimum,
      adopted_mm: adopted, reason: reason || 'unknown',
      minimum_present: minimumIsPresent, incomplete_rule_fields: incompleteRuleFields, inconsistent };
  });
  const inconsistent = nets.some(row => row.inconsistent);
  const anyMinimum = nets.some(row => row.minimum_present);
  const incomplete = truncated || (anyMinimum && nets.some(row => !row.minimum_present || row.incomplete_rule_fields));
  const status = inconsistent ? 'inconsistent' : incomplete ? 'incomplete' : anyMinimum ? 'observed'
    : nets.every(row => row.adopted_mm !== null) ? 'not_observed' : 'unknown';
  return { schema: 'pcb-agent-trace-width-review/1', status, truncated,
    nets: nets.map(({ net_ref, requested_mm, minimum_mm, adopted_mm, reason }) =>
      ({ net_ref, requested_mm, minimum_mm, adopted_mm, reason })) };
}

function sanitizedTraceWidthReview(value) {
  if (!record(value) || value.schema !== 'pcb-agent-trace-width-review/1' ||
      !['observed', 'not_observed', 'incomplete', 'inconsistent', 'unknown'].includes(value.status) ||
      typeof value.truncated !== 'boolean' || !Array.isArray(value.nets) || value.nets.length > 2048) return null;
  const nets = [];
  for (const [index, row] of value.nets.entries()) {
    if (!record(row) || Object.keys(row).sort().join(',') !==
        'adopted_mm,minimum_mm,net_ref,reason,requested_mm' || row.net_ref !== `Net ${index + 1}` ||
        !['requested_width', 'minimum_rule', 'raised_to_captured_minimum',
          'within_captured_minimum', 'unknown'].includes(row.reason)) return null;
    const widths = ['requested_mm', 'minimum_mm', 'adopted_mm'].map(key =>
      row[key] === null ? null : positiveWidth(row[key]));
    if (['requested_mm', 'minimum_mm', 'adopted_mm'].some((key, position) =>
        row[key] !== null && widths[position] === null)) return null;
    nets.push({ net_ref: row.net_ref, requested_mm: widths[0], minimum_mm: widths[1],
      adopted_mm: widths[2], reason: row.reason });
  }
  if (value.status === 'observed' && (value.truncated || nets.length === 0 || nets.some(row =>
      row.requested_mm === null || row.minimum_mm === null || row.adopted_mm === null || row.reason === 'unknown'))) return null;
  if (value.status === 'not_observed' && nets.some(row => row.minimum_mm !== null)) return null;
  if (value.status === 'observed' && nets.some(row => {
    const comparison = compareWidth(row.requested_mm, row.minimum_mm);
    const expected = comparison < 0 ? row.minimum_mm : row.requested_mm;
    const expectedReasons = comparison < 0
      ? ['minimum_rule', 'raised_to_captured_minimum']
      : ['requested_width', 'within_captured_minimum'];
    return compareWidth(row.adopted_mm, expected) !== 0 || !expectedReasons.includes(row.reason);
  })) return null;
  return { schema: value.schema, status: value.status, truncated: value.truncated, nets };
}

export function candidateReselectionMetrics(candidate) {
  const summary = candidate?.routing?.summary;
  const objectives = candidate?.placement_objectives;
  return {
    route_length_mm: metricDecimal(summary?.length_mm_estimate),
    via_count: metricCount(summary?.via_count),
    bend_count: metricCount(summary?.bend_count),
    congestion_penalty: metricCount(summary?.negotiated_congestion_penalty),
    hpwl_mm: metricDecimal(objectives?.hpwl),
    functional_group_spread_mm: metricDecimal(objectives?.functional_group_spread),
    movement_from_current_mm: metricDecimal(objectives?.movement_from_current),
    placement_spread_mm: metricDecimal(objectives?.placement_spread),
  };
}

function candidateMetricDeltas(before, after) {
  return Object.fromEntries(Object.keys(before).map(key => {
    const left = before[key];
    const right = after[key];
    if (left === null || right === null || !Number.isFinite(Number(left)) || !Number.isFinite(Number(right))) {
      return [key, null];
    }
    const delta = Number(right) - Number(left);
    const cleanDelta = Math.abs(delta) < 0.0005 ? 0 : delta;
    return [key, (cleanDelta > 0 ? '+' : '') + cleanDelta.toFixed(3)];
  }));
}

const RESELECTION_METRIC_KEYS = ['route_length_mm', 'via_count', 'bend_count', 'congestion_penalty',
  'hpwl_mm', 'functional_group_spread_mm', 'movement_from_current_mm', 'placement_spread_mm'];

function sanitizedReselectionMetrics(value) {
  return Object.fromEntries(RESELECTION_METRIC_KEYS.map(key => {
    const raw = value?.[key];
    const decimal = key.endsWith('_mm') ? metricDecimal(raw)
      : (Number.isSafeInteger(raw) && raw >= 0 ? raw : null);
    return [key, decimal];
  }));
}

function dryRunCandidateReviewSummary(candidateAudit, reselectionReview) {
  const reselection = candidateAudit?.candidate_reselection_review ? {
    status: reselectionReview?.status === 'accepted' && reselectionReview?.verified === true ? 'accepted' : 'unverified',
    source_task_ref: typeof reselectionReview?.source_task_id === 'string' ? reselectionReview.source_task_id.slice(0, 12) : null,
    result_task_ref: typeof reselectionReview?.result_task_id === 'string' ? reselectionReview.result_task_id.slice(0, 12) : null,
    previous_candidate_ref: typeof reselectionReview?.previous_candidate_id === 'string'
      ? reselectionReview.previous_candidate_id.slice(0, 12) : null,
    requested_candidate_ref: typeof reselectionReview?.requested_candidate_id === 'string'
      ? reselectionReview.requested_candidate_id.slice(0, 12) : null,
    metrics_before: sanitizedReselectionMetrics(reselectionReview?.metrics_before),
    metrics_after: sanitizedReselectionMetrics(reselectionReview?.metrics_after),
    deltas: Object.fromEntries(RESELECTION_METRIC_KEYS.map(key => {
      const value = reselectionReview?.deltas?.[key];
      return [key, typeof value === 'string' && /^[+-]?(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(value) ? value : null];
    })),
  } : null;
  return {
    schema: 'pcb-agent-design-apply-dry-run-review/1',
    status: candidateAudit?.eligible === true ? 'accepted_for_dry_run_review' : 'rejected',
    task_ref: typeof candidateAudit?.task_id === 'string' ? candidateAudit.task_id.slice(0, 12) : null,
    target_ref: typeof candidateAudit?.target_sha256 === 'string' ? candidateAudit.target_sha256.slice(0, 12) : null,
    candidate_ref: typeof candidateAudit?.candidate_id === 'string' ? candidateAudit.candidate_id.slice(0, 12) : null,
    routing_strategy: typeof candidateAudit?.routing_strategy === 'string' && /^[a-z0-9_/-]{1,80}$/i.test(candidateAudit.routing_strategy)
      ? candidateAudit.routing_strategy : 'unknown',
    constraint_coverage: {
      status: typeof candidateAudit?.constraint_coverage?.status === 'string'
        ? candidateAudit.constraint_coverage.status : 'unknown',
      expected: Number.isSafeInteger(candidateAudit?.constraint_coverage?.expected)
        ? candidateAudit.constraint_coverage.expected : null,
      observed: Number.isSafeInteger(candidateAudit?.constraint_coverage?.observed)
        ? candidateAudit.constraint_coverage.observed : null,
    },
    independent_grid_verification: typeof candidateAudit?.independent_grid_verification === 'string'
      ? candidateAudit.independent_grid_verification : 'unknown',
    trace_width_review: sanitizedTraceWidthReview(candidateAudit?.trace_width_review) || unknownTraceWidthReview(),
    rejection_reasons: Array.isArray(candidateAudit?.reasons)
      ? candidateAudit.reasons.filter(reason => typeof reason === 'string' && /^[a-z0-9_-]{1,64}$/i.test(reason)) : [],
    reselection,
  };
}

export function buildCandidateReselectionBaseline({ active, result, currentTarget, resultTaskId, requestedCandidateId,
  allowSameCandidate = false }) {
  const candidate = result?.candidates?.find(row => row?.placement_candidate_id === requestedCandidateId);
  if (active?.taskType !== 'design.autoplan' || active.status !== 'succeeded' ||
      typeof active.taskId !== 'string' || active.taskId !== resultTaskId ||
      !active.target?.target_sha256 || active.target.target_sha256 !== currentTarget?.target_sha256 ||
      typeof requestedCandidateId !== 'string' || !/^[0-9a-f]{64}$/.test(requestedCandidateId) ||
      (requestedCandidateId === result?.selected?.placement_candidate_id && allowSameCandidate !== true) ||
      candidate?.eligible !== true || candidate.routing?.independent_verification?.status !== 'pass' ||
      !result?.selected?.placement_candidate_id) return null;
  return {
    schema: 'pcb-agent/candidate-reselection-baseline/1',
    source_task_id: active.taskId,
    target_sha256: active.target.target_sha256,
    requested_candidate_id: requestedCandidateId,
    previous_candidate_id: result.selected.placement_candidate_id,
    ...(requestedCandidateId === result.selected.placement_candidate_id ? { same_candidate_recompute: true } : {}),
    metrics_before: candidateReselectionMetrics(result.selected),
  };
}

export function buildCandidateReselectionReview({ baseline, active, result, currentTarget, resultTaskId }) {
  const reasons = [];
  const metadata = result?.candidate_reselection;
  const selected = result?.selected;
  const gridStatus = selected?.routing?.independent_verification?.status || 'unknown';
  const traceWidthReview = candidateTraceWidthReview(active, result);
  if (!record(baseline) || baseline.schema !== 'pcb-agent/candidate-reselection-baseline/1') {
    reasons.push('baseline_missing');
  }
  if (active?.taskType !== 'design.autoplan' || active.status !== 'succeeded' ||
      typeof resultTaskId !== 'string' || !resultTaskId || active.taskId !== resultTaskId ||
      active.taskId === baseline?.source_task_id) reasons.push('result_task_binding_mismatch');
  if (!baseline?.target_sha256 || baseline.target_sha256 !== currentTarget?.target_sha256 ||
      active?.target?.target_sha256 !== currentTarget?.target_sha256) reasons.push('capture_binding_mismatch');
  if (result?.schema !== 'pcb-agent-autodesign/1' || result.status !== 'candidate' ||
      result.candidate_only !== true || result.eda_written !== false || result.drc_verified !== false ||
      selected?.eligible !== true || gridStatus !== 'pass') reasons.push('recomputed_candidate_not_verified');
  if (traceWidthReview.status === 'incomplete') reasons.push('candidate_trace_width_rules_incomplete');
  if (traceWidthReview.status === 'inconsistent') reasons.push('candidate_trace_width_rules_inconsistent');
  if (metadata?.schema !== 'pcb-agent-candidate-reselection/1' ||
      metadata.status !== 'recomputed_verified_candidate_selected' ||
      metadata.requested_candidate_id !== baseline?.requested_candidate_id ||
      metadata.selected_candidate_id !== metadata.requested_candidate_id ||
      metadata.selected_candidate_id !== selected?.placement_candidate_id ||
      metadata.independent_verification !== 'pass' || metadata.eda_written !== false) {
    reasons.push('reselection_result_mismatch');
  }
  const metricsAfter = candidateReselectionMetrics(selected);
  const metricsBefore = record(baseline?.metrics_before) ? baseline.metrics_before : candidateReselectionMetrics(null);
  const verified = reasons.length === 0;
  return {
    schema: 'pcb-agent/candidate-reselection-review/1',
    status: verified ? 'pending_review' : 'unverified',
    verified,
    reasons,
    source_task_id: typeof baseline?.source_task_id === 'string' ? baseline.source_task_id : null,
    result_task_id: typeof resultTaskId === 'string' ? resultTaskId : null,
    target_sha256: typeof currentTarget?.target_sha256 === 'string' ? currentTarget.target_sha256 : null,
    requested_candidate_id: typeof baseline?.requested_candidate_id === 'string'
      ? baseline.requested_candidate_id : null,
    previous_candidate_id: typeof baseline?.previous_candidate_id === 'string'
      ? baseline.previous_candidate_id : null,
    selected_candidate_id: typeof selected?.placement_candidate_id === 'string'
      ? selected.placement_candidate_id : null,
    independent_grid_verification: gridStatus,
    metrics_before: metricsBefore,
    metrics_after: metricsAfter,
    deltas: candidateMetricDeltas(metricsBefore, metricsAfter),
  };
}

export function buildCandidateReselectionFailureReview({ baseline, active, reason }) {
  const failureReasons = new Set([
    'reselection_task_failed', 'reselection_task_cancelled', 'reselection_task_outcome_unknown',
    'reselection_task_not_submitted', 'reselection_result_not_trusted',
  ]);
  const metricsBefore = record(baseline?.metrics_before) ? baseline.metrics_before : candidateReselectionMetrics(null);
  return {
    schema: 'pcb-agent/candidate-reselection-review/1',
    status: ['reselection_task_outcome_unknown', 'reselection_task_not_submitted',
      'reselection_result_not_trusted'].includes(reason) ? 'unverified' : 'failed',
    verified: false,
    reasons: [failureReasons.has(reason) ? reason : 'reselection_task_failed'],
    source_task_id: typeof baseline?.source_task_id === 'string' ? baseline.source_task_id : null,
    result_task_id: typeof active?.taskId === 'string' ? active.taskId : null,
    target_sha256: typeof active?.target?.target_sha256 === 'string'
      ? active.target.target_sha256 : (typeof baseline?.target_sha256 === 'string' ? baseline.target_sha256 : null),
    requested_candidate_id: typeof baseline?.requested_candidate_id === 'string'
      ? baseline.requested_candidate_id : null,
    previous_candidate_id: typeof baseline?.previous_candidate_id === 'string'
      ? baseline.previous_candidate_id : null,
    selected_candidate_id: null,
    independent_grid_verification: 'unknown',
    metrics_before: metricsBefore,
    metrics_after: Object.fromEntries(Object.keys(metricsBefore).map(key => [key, null])),
    deltas: Object.fromEntries(Object.keys(metricsBefore).map(key => [key, null])),
  };
}

export function candidateReselectionReviewReceipt(review) {
  if (!record(review) || review.schema !== 'pcb-agent/candidate-reselection-review/1' ||
      review.verified !== true || !['pending_review', 'accepted', 'rejected'].includes(review.status)) return null;
  const prefix = value => typeof value === 'string' ? value.slice(0, 12) : null;
  return {
    schema: 'pcb-agent-candidate-reselection-export/1',
    decision: review.status,
    source_task_ref: prefix(review.source_task_id),
    result_task_ref: prefix(review.result_task_id),
    target_ref: prefix(review.target_sha256),
    previous_candidate_ref: prefix(review.previous_candidate_id),
    requested_candidate_ref: prefix(review.requested_candidate_id),
    selected_candidate_ref: prefix(review.selected_candidate_id),
    metrics_before: review.metrics_before,
    metrics_after: review.metrics_after,
    deltas: review.deltas,
    independent_grid_verification: review.independent_grid_verification,
    native_drc: 'not_performed',
    eda_written: false,
  };
}

export async function serializeDesignApplyPlanDryRun({ plan, active, currentTarget, resultTaskId,
  selectedCandidateId, candidateAudit, reselectionReview = null, netlistGateReady = false, getCurrentState = null }) {
  const reasons = [];
  if (!record(plan) || plan.schema !== PLAN_SCHEMA || !Array.isArray(plan.operations) ||
      !Number.isSafeInteger(plan.operation_count) || plan.operation_count < 1 ||
      plan.operation_count !== plan.operations.length) {
    reasons.push('plan_invalid');
  }
  if (!active || active.status !== 'succeeded' ||
      !['design.autoplan', 'routing.ir.plan', 'routing.ir.retry'].includes(active.taskType) ||
      typeof active.taskId !== 'string' || active.taskId !== resultTaskId) {
    reasons.push('task_binding_mismatch');
  }
  if (!currentTarget?.target_sha256 || active?.target?.target_sha256 !== currentTarget.target_sha256 ||
      plan?.target?.target_sha256 !== currentTarget.target_sha256) {
    reasons.push('capture_binding_mismatch');
  }
  if (!record(candidateAudit) || candidateAudit.schema !== 'pcb-agent/candidate-review/1' ||
      candidateAudit.task_id !== active?.taskId ||
      candidateAudit.target_sha256 !== currentTarget?.target_sha256 ||
      !record(plan?.candidate_audit) || canonicalJson(plan.candidate_audit) !== canonicalJson(candidateAudit)) {
    reasons.push('candidate_review_mismatch');
  }
  if (record(candidateAudit) && candidateAudit.eligible !== true) {
    const auditReasons = Array.isArray(candidateAudit.reasons)
      ? candidateAudit.reasons.filter(reason => typeof reason === 'string' && /^[a-z0-9_-]{1,64}$/i.test(reason))
      : [];
    reasons.push(...(auditReasons.length ? auditReasons : ['candidate_review_mismatch']));
  }
  if (typeof selectedCandidateId !== 'string' || !selectedCandidateId ||
      plan?.candidate_id !== selectedCandidateId) reasons.push('candidate_binding_mismatch');
  if (netlistGateReady !== true) reasons.push('current_drc_gate_unavailable');
  if (candidateAudit?.candidate_reselection_review) {
    const review = reselectionReview;
    if (!record(review) || review.schema !== 'pcb-agent/candidate-reselection-review/1' ||
        review.verified !== true || review.status !== 'accepted' ||
        review.result_task_id !== active?.taskId || review.target_sha256 !== currentTarget?.target_sha256 ||
        review.selected_candidate_id !== selectedCandidateId ||
        candidateAudit.candidate_reselection_review.status !== 'accepted' ||
        candidateAudit.candidate_reselection_review.result_task_id !== active?.taskId ||
        candidateAudit.candidate_reselection_review.selected_candidate_id !== selectedCandidateId) {
      reasons.push('reselection_review_not_currently_accepted');
    }
  }
  if (record(plan) && plan.schema === PLAN_SCHEMA && Array.isArray(plan.operations) &&
      Number.isSafeInteger(plan.operation_count) && plan.operation_count > 0 &&
      plan.operation_count === plan.operations.length) {
    try {
      const expectedDigest = await sha256Hex(canonicalJson(digestValue(planDigestInput(plan))));
      if (plan.plan_sha256 !== expectedDigest) reasons.push('plan_digest_mismatch');
    } catch {
      reasons.push('plan_digest_unverifiable');
    }
  }
  const candidateReview = dryRunCandidateReviewSummary(candidateAudit, reselectionReview);
  let candidateReviewSha256;
  try {
    candidateReviewSha256 = await sha256Hex(canonicalJson(digestValue(candidateReview)));
  } catch {
    reasons.push('candidate_review_unverifiable');
  }
  if (typeof getCurrentState === 'function') {
    let live;
    try { live = getCurrentState(); } catch { live = null; }
    if (!record(live) || live.plan !== plan || live.active?.taskId !== active?.taskId ||
        live.active?.taskType !== active?.taskType || live.active?.status !== 'succeeded' ||
        live.resultTaskId !== resultTaskId || live.currentTarget?.target_sha256 !== currentTarget?.target_sha256 ||
        live.selectedCandidateId !== selectedCandidateId || live.netlistGateReady !== true ||
        !record(live.candidateAudit) || canonicalJson(live.candidateAudit) !== canonicalJson(candidateAudit) ||
        canonicalJson(live.reselectionReview || null) !== canonicalJson(reselectionReview || null)) {
      reasons.push('binding_changed_during_export');
    }
  }
  if (reasons.length) return { status: 'rejected', reason_codes: [...new Set(reasons)], json: null };
  const envelope = {
    schema: 'pcb-agent-design-apply-dry-run/1',
    mode: 'offline_review_only',
    status: 'ready_for_manual_review',
    task_id: active.taskId,
    target_sha256: currentTarget.target_sha256,
    candidate_id: selectedCandidateId,
    plan_sha256: plan.plan_sha256,
    candidate_review: candidateReview,
    candidate_review_sha256: candidateReviewSha256,
    native_write_performed: false,
    plugin_execution_authority: 'none',
    plan: JSON.parse(JSON.stringify(plan)),
  };
  return { status: 'ready', reason_codes: [], json: JSON.stringify(envelope, null, 2) };
}

export async function inspectDesignApplyDryRunPackage({ rawText, currentTaskId = null, currentTargetSha256 = null }) {
  const rejected = reason => ({ status: 'rejected', reason_codes: [reason], summary: null });
  if (typeof rawText !== 'string') return rejected('dry_run_input_invalid');
  if (rawText.length > 2 * 1024 * 1024) return rejected('dry_run_file_too_large');
  let envelope;
  try { envelope = JSON.parse(rawText); } catch { return rejected('dry_run_json_invalid'); }
  if (!record(envelope) || envelope.schema !== 'pcb-agent-design-apply-dry-run/1' ||
      envelope.mode !== 'offline_review_only' || envelope.status !== 'ready_for_manual_review' ||
      envelope.native_write_performed !== false || envelope.plugin_execution_authority !== 'none') {
    return rejected('dry_run_schema_or_authority_invalid');
  }
  const plan = envelope.plan;
  if (!record(plan) || plan.schema !== PLAN_SCHEMA || !Array.isArray(plan.operations) ||
      !Number.isSafeInteger(plan.operation_count) || plan.operation_count < 1 ||
      plan.operation_count !== plan.operations.length ||
      plan.operations.length > MAX_OPERATIONS || !record(plan.candidate_audit) ||
      plan.candidate_audit.schema !== 'pcb-agent/candidate-review/1' || plan.candidate_audit.eligible !== true ||
      typeof plan.candidate_audit.task_id !== 'string' || !plan.target?.target_sha256 ||
      !/^[0-9a-f]{64}$/.test(plan.target.target_sha256) ||
      plan.candidate_audit.target_sha256 !== plan.target.target_sha256 ||
      plan.candidate_id !== envelope.candidate_id || envelope.task_id !== plan.candidate_audit.task_id ||
      envelope.target_sha256 !== plan.target.target_sha256 || envelope.plan_sha256 !== plan.plan_sha256) {
    return rejected('dry_run_plan_binding_invalid');
  }
  try {
    const expectedPlanSha256 = await sha256Hex(canonicalJson(digestValue(planDigestInput(plan))));
    if (expectedPlanSha256 !== plan.plan_sha256) return rejected('dry_run_plan_digest_mismatch');
    const operationCounts = new Map();
    for (const operation of plan.operations) {
      const type = typeof operation?.type === 'string' && /^[a-z0-9_.-]{1,64}$/i.test(operation.type)
        ? operation.type : 'unknown';
      operationCounts.set(type, (operationCounts.get(type) || 0) + 1);
    }
    const bindingWarnings = [];
    if (typeof currentTaskId === 'string' && currentTaskId && currentTaskId !== envelope.task_id) {
      bindingWarnings.push('current_task_mismatch');
    }
    if (typeof currentTargetSha256 === 'string' && currentTargetSha256 &&
        currentTargetSha256 !== envelope.target_sha256) bindingWarnings.push('current_capture_mismatch');
    let safeCandidateReview;
    if (envelope.candidate_review === undefined && envelope.candidate_review_sha256 === undefined) {
      safeCandidateReview = {
        schema: 'pcb-agent-design-apply-dry-run-review/1',
        status: 'legacy_summary_unavailable',
        task_ref: plan.candidate_audit.task_id.slice(0, 12),
        target_ref: plan.target.target_sha256.slice(0, 12),
        candidate_ref: plan.candidate_id.slice(0, 12),
        routing_strategy: typeof plan.candidate_audit.routing_strategy === 'string'
          ? plan.candidate_audit.routing_strategy : 'unknown',
        constraint_coverage: { status: typeof plan.candidate_audit.constraint_coverage?.status === 'string'
          ? plan.candidate_audit.constraint_coverage.status : 'unknown',
        expected: Number.isSafeInteger(plan.candidate_audit.constraint_coverage?.expected)
          ? plan.candidate_audit.constraint_coverage.expected : null,
        observed: Number.isSafeInteger(plan.candidate_audit.constraint_coverage?.observed)
          ? plan.candidate_audit.constraint_coverage.observed : null },
        independent_grid_verification: typeof plan.candidate_audit.independent_grid_verification === 'string'
          ? plan.candidate_audit.independent_grid_verification : 'unknown',
        trace_width_review: unknownTraceWidthReview(),
        rejection_reasons: Array.isArray(plan.candidate_audit.reasons)
          ? plan.candidate_audit.reasons.filter(reason => typeof reason === 'string' && /^[a-z0-9_-]{1,64}$/i.test(reason))
            .slice(0, 16) : [],
        reselection: null,
      };
    } else {
      const review = envelope.candidate_review;
      if (!record(review) || review.schema !== 'pcb-agent-design-apply-dry-run-review/1' ||
        review.status !== 'accepted_for_dry_run_review' || !Array.isArray(review.rejection_reasons) ||
        review.rejection_reasons.some(reason => typeof reason !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(reason)) ||
        canonicalJson(review.rejection_reasons) !== canonicalJson(plan.candidate_audit.reasons || []) ||
        review.task_ref !== plan.candidate_audit.task_id.slice(0, 12) ||
        review.target_ref !== plan.target.target_sha256.slice(0, 12) ||
        review.candidate_ref !== plan.candidate_id.slice(0, 12) ||
        typeof envelope.candidate_review_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(envelope.candidate_review_sha256) ||
        await sha256Hex(canonicalJson(digestValue(review))) !== envelope.candidate_review_sha256) {
        return rejected('dry_run_candidate_review_invalid');
      }
      const hasReviewTraceWidths = Object.hasOwn(review, 'trace_width_review');
      const hasAuditTraceWidths = Object.hasOwn(plan.candidate_audit, 'trace_width_review');
      const reviewTraceWidths = hasReviewTraceWidths
        ? sanitizedTraceWidthReview(review.trace_width_review) : null;
      const auditTraceWidths = hasAuditTraceWidths
        ? sanitizedTraceWidthReview(plan.candidate_audit.trace_width_review) : null;
      if (hasReviewTraceWidths !== hasAuditTraceWidths ||
          (hasReviewTraceWidths && (!reviewTraceWidths || !auditTraceWidths ||
            ['incomplete', 'inconsistent'].includes(reviewTraceWidths.status) ||
            canonicalJson(reviewTraceWidths) !== canonicalJson(auditTraceWidths)))) {
        return rejected('dry_run_candidate_review_invalid');
      }
      const auditHasReselection = Boolean(plan.candidate_audit.candidate_reselection_review);
      if (auditHasReselection !== Boolean(review.reselection) ||
        (review.reselection && (review.reselection.status !== 'accepted' ||
          review.reselection.result_task_ref !== plan.candidate_audit.candidate_reselection_review.result_task_id?.slice(0, 12))) ||
        review.routing_strategy !== plan.candidate_audit.routing_strategy ||
        review.independent_grid_verification !== plan.candidate_audit.independent_grid_verification ||
        canonicalJson(review.constraint_coverage) !== canonicalJson(plan.candidate_audit.constraint_coverage)) {
        return rejected('dry_run_reselection_review_invalid');
      }
      safeCandidateReview = {
      schema: review.schema,
      status: review.status,
      task_ref: review.task_ref,
      target_ref: review.target_ref,
      candidate_ref: review.candidate_ref,
      routing_strategy: review.routing_strategy,
      constraint_coverage: { status: review.constraint_coverage.status,
        expected: review.constraint_coverage.expected, observed: review.constraint_coverage.observed },
      independent_grid_verification: review.independent_grid_verification,
      trace_width_review: reviewTraceWidths || unknownTraceWidthReview(),
      rejection_reasons: review.rejection_reasons.slice(0, 16),
      reselection: review.reselection ? {
        status: review.reselection.status,
        source_task_ref: review.reselection.source_task_ref,
        result_task_ref: review.reselection.result_task_ref,
        previous_candidate_ref: review.reselection.previous_candidate_ref,
        requested_candidate_ref: review.reselection.requested_candidate_ref,
        metrics_before: sanitizedReselectionMetrics(review.reselection.metrics_before),
        metrics_after: sanitizedReselectionMetrics(review.reselection.metrics_after),
        deltas: Object.fromEntries(RESELECTION_METRIC_KEYS.map(key => {
          const value = review.reselection.deltas?.[key];
          return [key, typeof value === 'string' && /^[+-]?(?:0|[1-9]\d*)(?:\.\d{1,3})?$/.test(value) ? value : null];
        })),
      } : null,
      };
    }
    return {
      status: 'ready',
      reason_codes: [],
      binding_warnings: bindingWarnings,
      summary: {
        task_ref: envelope.task_id.slice(0, 12),
        target_ref: envelope.target_sha256.slice(0, 12),
        candidate_ref: envelope.candidate_id.slice(0, 12),
        plan_sha256: envelope.plan_sha256,
        operation_count: plan.operation_count,
        operation_types: Object.fromEntries(operationCounts),
        candidate_review: safeCandidateReview,
        plugin_execution_authority: 'none',
        native_write_performed: false,
      },
    };
  } catch {
    return rejected('dry_run_integrity_check_failed');
  }
}

export function buildCandidateReviewAudit({ active, result, currentTarget, resultTaskId = null, reselectionReview = null }) {
  const target = active?.target;
  const pcbDocuments = Array.isArray(target?.documents)
    ? target.documents.filter(document => document?.kind === 'pcb') : [];
  const pcbDocument = pcbDocuments.length === 1 ? pcbDocuments[0] : null;
  const coverage = result?.constraint_coverage;
  const constraintCoverageComplete = record(coverage) && coverage.status === 'complete' &&
    Number.isSafeInteger(coverage.expected) && coverage.expected >= 0 &&
    Number.isSafeInteger(coverage.observed) && coverage.observed === coverage.expected &&
    (coverage.omitted_reason === null || coverage.omitted_reason === undefined);
  const gridStatus = active?.taskType === 'design.autoplan'
    ? result?.selected?.routing?.independent_verification?.status || 'unknown'
    : result?.independent_grid_verification || 'unknown';
  const routingStrategy = result?.routing_objective?.profile ||
    result?.selected?.routing?.selected_routing_order ||
    result?.selected?.routing?.routing_order ||
    (active?.taskType === 'design.autoplan' ? 'autodesign-selected' : 'unknown');
  const reasons = [];
  const traceWidthReview = candidateTraceWidthReview(active, result);
  if (active?.status !== 'succeeded' || !result || typeof resultTaskId !== 'string' ||
      resultTaskId.length === 0 || active.taskId !== resultTaskId) {
    reasons.push(active?.status === 'failed' ? 'candidate_task_failed'
      : active?.status === 'outcome_unknown' ? 'candidate_task_outcome_unknown'
        : 'candidate_not_latest_successful_task');
  }
  if (!target?.target_sha256 || target.target_sha256 !== currentTarget?.target_sha256) {
    reasons.push('candidate_capture_mismatch');
  }
  if (!pcbDocument || !/^[0-9a-f]{64}$/.test(pcbDocument.capture_sha256 || '')) {
    reasons.push('candidate_capture_version_unknown');
  }
  if (!constraintCoverageComplete) reasons.push('constraint_coverage_incomplete');
  if (traceWidthReview.status === 'incomplete') reasons.push('candidate_trace_width_rules_incomplete');
  if (traceWidthReview.status === 'inconsistent') reasons.push('candidate_trace_width_rules_inconsistent');
  if (gridStatus !== 'pass') reasons.push(gridStatus === 'fail' ? 'independent_grid_verification_failed'
    : 'independent_grid_verification_unverified');
  if (result?.status !== 'candidate') {
    reasons.push(result?.status === 'partial_candidate' ? 'candidate_partial' : 'candidate_not_complete');
  }
  if (active?.taskType === 'design.autoplan') {
    if (result?.candidate_only !== true || result.eda_written !== false || result.drc_verified !== false ||
        result?.selected?.eligible !== true || !Array.isArray(result?.selected?.operations) ||
        result.selected.operations.length === 0) reasons.push('candidate_not_independently_eligible');
  } else if (result?.candidate_only !== true || result.eda_written !== false || result.drc_verified !== false ||
      !Array.isArray(result?.candidate_operations) || result.candidate_operations.length === 0) {
    reasons.push('candidate_not_independently_eligible');
  }
  if (active?.taskType !== 'design.autoplan' && result?.copper_connectivity_verification?.status !== 'pass') {
    reasons.push('candidate_copper_verification_unverified');
  }
  const currentReselectionReview = reselectionReview?.schema === 'pcb-agent/candidate-reselection-review/1' &&
    reselectionReview.result_task_id === active?.taskId && reselectionReview.source_task_id !== active?.taskId;
  if ((result?.candidate_reselection || currentReselectionReview) &&
      (result?.candidate_reselection?.schema !== 'pcb-agent-candidate-reselection/1' ||
      reselectionReview?.schema !== 'pcb-agent/candidate-reselection-review/1' ||
      reselectionReview.verified !== true || reselectionReview.status !== 'accepted' ||
      reselectionReview.result_task_id !== active?.taskId || reselectionReview.target_sha256 !== target?.target_sha256 ||
      reselectionReview.selected_candidate_id !== result?.selected?.placement_candidate_id ||
      reselectionReview.requested_candidate_id !== result?.candidate_reselection?.requested_candidate_id)) {
    reasons.push('candidate_reselection_review_not_accepted');
  }
  return {
    schema: 'pcb-agent/candidate-review/1',
    task_id: typeof active?.taskId === 'string' ? active.taskId : null,
    candidate_id: active?.taskType === 'design.autoplan'
      ? (typeof result?.selected?.placement_candidate_id === 'string' ? result.selected.placement_candidate_id : null)
      : 'routing-ir-candidate',
    eligible: reasons.length === 0,
    reasons,
    capture_sha256: pcbDocument?.capture_sha256 || null,
    target_sha256: target?.target_sha256 || null,
    routing_strategy: routingStrategy,
    constraint_coverage: {
      status: typeof coverage?.status === 'string' ? coverage.status : 'unknown',
      expected: Number.isSafeInteger(coverage?.expected) ? coverage.expected : null,
      observed: Number.isSafeInteger(coverage?.observed) ? coverage.observed : null,
    },
    independent_grid_verification: gridStatus,
    trace_width_review: traceWidthReview,
    candidate_status: typeof result?.status === 'string' ? result.status : 'unknown',
    candidate_reselection_review: result?.candidate_reselection
      ? { status: typeof reselectionReview?.status === 'string' ? reselectionReview.status : 'unverified',
        result_task_id: reselectionReview?.result_task_id || null,
        selected_candidate_id: reselectionReview?.selected_candidate_id || null }
      : null,
    error_code: /^[a-z0-9_-]{1,64}$/i.test(active?.error?.code || '') ? active.error.code : null,
  };
}

function verifiedCandidate(result) {
  if (!record(result) || result.schema !== RESULT_SCHEMA || result.candidate_only !== true || result.eda_written === true || result.drc_verified === true) throw fail('design_apply_result_invalid');
  const selected = result.selected;
  if (!record(selected) || selected.eligible !== true || selected.routing?.independent_verification?.status !== 'pass' ||
    (Array.isArray(selected.routing?.terminal_tree_verification) && selected.routing.terminal_tree_verification.some(item => item.status !== 'pass'))) {
    throw fail('design_apply_candidate_not_verified');
  }
  if (!Array.isArray(selected.operations) || selected.operations.length === 0 || selected.operations.length > MAX_OPERATIONS) throw fail('design_apply_operations_invalid');
  return selected;
}

function verifiedCopperConnectivity(result, { ratlineOnly = false } = {}) {
  const verification = result?.copper_connectivity_verification;
  const code = ratlineOnly
    ? 'design_apply_ratline_copper_connectivity_unverified'
    : 'design_apply_copper_connectivity_unverified';
  if (!record(verification) || verification.status !== 'pass' ||
    verification.eda_access !== false || verification.design_writes !== 0 ||
    verification.native_drc !== 'not_performed') {
    throw fail(code);
  }
  if (!ratlineOnly) {
    const expected = verification.expected_net_count;
    const checked = verification.checked_net_count;
    const rows = verification.per_net;
    if (verification.schema !== 'pcb-agent-board-copper-verification/1' ||
      verification.scope !== 'all_captured_board_nets' || !Number.isSafeInteger(expected) || expected <= 0 ||
      checked !== expected || !Array.isArray(rows) || rows.length !== expected ||
      rows.some(row => !record(row) || row.status !== 'pass' ||
        typeof row.net_id !== 'string' || row.net_id.length === 0) ||
      new Set(rows.map(row => row.net_id)).size !== expected) {
      throw fail(code);
    }
    return { schema: verification.schema, status: 'pass', scope: verification.scope,
      checked_net_count: checked, expected_net_count: expected,
      per_net: rows.map(row => ({ net_id: row.net_id, status: 'pass' })),
      native_drc: verification.native_drc, eda_access: false, design_writes: 0 };
  }
  const expected = result?.ratline_pair_count;
  const checked = verification.checked_pair_count;
  const rows = verification.pairs;
  const provenance = result?.ratline_pair_provenance;
  if (verification.schema !== 'pcb-agent-selected-pair-copper-verification/1' ||
    verification.scope !== 'selected_ratline_endpoint_pairs_only' ||
    verification.whole_net_connectivity !== 'not_proven' ||
    !Number.isSafeInteger(expected) || expected <= 0 || checked !== expected ||
    verification.expected_pair_count !== expected || !Array.isArray(provenance) ||
    provenance.length !== expected || !Array.isArray(rows) || rows.length !== expected) {
    throw fail(code);
  }
  const expectedPairs = new Map(provenance.map(pair => [pair?.ratline_id, pair]));
  const verifiedPairs = new Map(rows.map(pair => [pair?.ratline_id, pair]));
  if (expectedPairs.size !== expected || verifiedPairs.size !== expected ||
    [...expectedPairs].some(([id, pair]) => {
      const verified = verifiedPairs.get(id);
      return !record(verified) || verified.status !== 'pass' ||
        verified.scope !== 'selected_ratline_pair' || verified.endpoint_connected !== true ||
        verified.candidate_route_used !== true || verified.net_id !== pair.net_id ||
        verified.start_pad_id !== pair.start_pad_id || verified.end_pad_id !== pair.end_pad_id;
    })) {
    throw fail(code);
  }
  return { schema: verification.schema, status: 'pass', scope: verification.scope,
    checked_pair_count: checked, expected_pair_count: expected,
    pairs: [...expectedPairs].map(([ratline_id, pair]) => ({ ratline_id,
      net_id: pair.net_id, start_pad_id: pair.start_pad_id, end_pad_id: pair.end_pad_id,
      status: 'pass', scope: 'selected_ratline_pair', endpoint_connected: true,
      candidate_route_used: true })),
    native_drc: verification.native_drc, whole_net_connectivity: 'not_proven',
    eda_access: false, design_writes: 0 };
}

function verifiedRoutingPlanCopperConnectivity(plan) {
  if (plan.candidate_id === 'routing-ir-candidate') {
    return verifiedCopperConnectivity({
      copper_connectivity_verification: plan.copper_connectivity_verification,
    });
  }
  const incremental = plan.incremental_ratline_route;
  if (!record(incremental)) throw fail('design_apply_copper_connectivity_unverified');
  const verification = verifiedCopperConnectivity({
    ratline_pair_count: incremental.pair_count,
    ratline_pair_provenance: incremental.pairs,
    copper_connectivity_verification: plan.copper_connectivity_verification,
  }, { ratlineOnly: true });
  if (canonicalJson(verification) !== canonicalJson(incremental.copper_connectivity_verification)) {
    throw fail('design_apply_ratline_copper_connectivity_unverified');
  }
  return verification;
}

function verifyBoardCopperNetCrosswalk(verification, snapshot, netNames) {
  const capturedNets = snapshot?.details?.nets;
  const expected = verification.expected_net_count;
  if (!(netNames instanceof Map) || netNames.size !== expected ||
    !Array.isArray(capturedNets) || capturedNets.length !== expected) {
    throw fail('design_apply_copper_connectivity_scope_mismatch');
  }
  const capturedNames = capturedNets.map(row => row?.name?.status === 'observed'
    ? row.name.value : null);
  const uniqueCapturedNames = new Set(capturedNames);
  const mappedNames = verification.per_net.map(row => netNames.get(row.net_id));
  if (capturedNames.some(name => typeof name !== 'string' || name.length === 0) ||
    uniqueCapturedNames.size !== expected || mappedNames.some(name => typeof name !== 'string' ||
      !uniqueCapturedNames.has(name)) || new Set(mappedNames).size !== expected ||
    [...uniqueCapturedNames].some(name => !mappedNames.includes(name))) {
    throw fail('design_apply_copper_connectivity_scope_mismatch');
  }
}

function routingRetryMetadata(result, { ratlineOnly = false } = {}) {
  if (result.grid_retry === undefined) return null;
  const retry = result.grid_retry;
  if (!record(retry) || !Array.isArray(retry.candidate_grid_pitch_mm) ||
    retry.candidate_grid_pitch_mm.length < 1 || retry.candidate_grid_pitch_mm.length > 3 ||
    !Array.isArray(retry.trials) || retry.trials.length !== retry.candidate_grid_pitch_mm.length ||
    retry.selection_status !== (ratlineOnly ? 'verified_ratline_pair_candidate_selected' : 'verified_candidate_selected') ||
    !Number.isSafeInteger(retry.selected_trial_index) ||
    retry.selected_trial_index < 0 || retry.selected_trial_index >= retry.trials.length ||
    typeof retry.selected_grid_pitch_mm !== 'string' ||
    retry.selected_grid_pitch_mm !== retry.candidate_grid_pitch_mm[retry.selected_trial_index]) {
    throw fail('design_apply_retry_metadata_invalid');
  }
  const pitches = retry.candidate_grid_pitch_mm.map(value =>
    text(value, 'design_apply_retry_pitch_invalid'));
  const trials = retry.trials.map((trial, index) => {
    if (!record(trial) || trial.trial_index !== index ||
      typeof trial.attempt_id !== 'string' ||
      trial.grid_pitch_mm !== pitches[index] ||
      typeof trial.status !== 'string' || typeof trial.complete !== 'boolean' ||
      typeof trial.eligible !== 'boolean' || typeof trial.independent_grid_verification !== 'string' ||
      trial.fresh_problem !== true || trial.fresh_router_state !== true ||
      (ratlineOnly ? trial.complete !== false : trial.eligible !== trial.complete) ||
      (trial.eligible && trial.independent_grid_verification !== 'pass')) {
      throw fail('design_apply_retry_trial_invalid');
    }
    const summary = {
      trial_index: index,
      attempt_id: text(trial.attempt_id, 'design_apply_retry_attempt_id_invalid'),
      grid_pitch_mm: pitches[index],
      fresh_problem: trial.fresh_problem,
      fresh_router_state: trial.fresh_router_state,
      status: text(trial.status, 'design_apply_retry_trial_status_invalid'),
      complete: trial.complete,
      eligible: trial.eligible,
      independent_grid_verification: text(
        trial.independent_grid_verification, 'design_apply_retry_trial_verification_invalid',
      ),
    };
    if (trial.eligible) {
      const copperVerification = verifiedCopperConnectivity(trial.result, { ratlineOnly });
      summary.copper_connectivity_status = copperVerification.status;
      summary.copper_connectivity_checked = ratlineOnly
        ? copperVerification.checked_pair_count : copperVerification.checked_net_count;
      summary.copper_connectivity_expected = ratlineOnly
        ? copperVerification.expected_pair_count : copperVerification.expected_net_count;
    }
    if (trial.error_code !== undefined) {
      summary.error_code = text(trial.error_code, 'design_apply_retry_trial_error_invalid');
    }
    return summary;
  });
  const selected = trials[retry.selected_trial_index];
  if (!selected.eligible || (!ratlineOnly && !selected.complete) ||
    selected.independent_grid_verification !== 'pass') {
    throw fail('design_apply_retry_selected_trial_invalid');
  }
  const selectedResult = retry.trials[retry.selected_trial_index].result;
  const resultCopperVerification = verifiedCopperConnectivity(result, { ratlineOnly });
  const selectedCopperVerification = verifiedCopperConnectivity(selectedResult, { ratlineOnly });
  if (result.selected_trial_index !== retry.selected_trial_index ||
    result.selected_grid_pitch_mm !== retry.selected_grid_pitch_mm ||
    canonicalJson(result.grid_pitch_mm_candidates) !== canonicalJson(pitches) ||
    !record(selectedResult) || selectedResult.schema !== result.schema ||
    selectedResult.status !== (ratlineOnly ? 'partial_candidate' : 'candidate') || selectedResult.candidate_only !== true ||
    selectedResult.eda_written !== false || selectedResult.drc_verified !== false ||
    selectedResult.independent_grid_verification !== 'pass' ||
    canonicalJson(resultCopperVerification) !== canonicalJson(selectedCopperVerification) ||
    (ratlineOnly && (selectedResult.routing_scope !== 'native_ratline_pairs' ||
      canonicalJson(selectedResult.ratline_pair_provenance) !== canonicalJson(result.ratline_pair_provenance) ||
      canonicalJson(selectedResult.ratline_capture_provenance) !== canonicalJson(result.ratline_capture_provenance))) ||
    result.board?.grid_pitch_mm !== pitches[retry.selected_trial_index] ||
    selectedResult.board?.grid_pitch_mm !== pitches[retry.selected_trial_index] ||
    result.grid_transform?.pitch_mm !== pitches[retry.selected_trial_index] ||
    selectedResult.grid_transform?.pitch_mm !== pitches[retry.selected_trial_index] ||
    !Array.isArray(selectedResult.candidate_operations) || !Array.isArray(selectedResult.routes) ||
    !Array.isArray(result.routes) ||
    canonicalJson(selectedResult.candidate_operations) !== canonicalJson(result.candidate_operations) ||
    canonicalJson(selectedResult.routes) !== canonicalJson(result.routes)) {
    throw fail('design_apply_retry_selected_result_mismatch');
  }
  return {
    candidate_grid_pitch_mm: pitches,
    trials,
    selected_trial_index: retry.selected_trial_index,
    selected_grid_pitch_mm: text(retry.selected_grid_pitch_mm, 'design_apply_retry_pitch_invalid'),
    selection_status: retry.selection_status,
  };
}

function nativeNetName(netId, netNames) {
  const name = netNames instanceof Map ? netNames.get(netId) : undefined;
  if (typeof name !== 'string' || name.length === 0 || name.length > 256) throw fail('design_apply_net_mapping_unknown');
  return text(name, 'design_apply_net_invalid', 256);
}

function nativeMil(value, code, maximum = MAX_COORDINATE_MIL) {
  const number = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(number) || Math.abs(number) > maximum) throw fail(code);
  return number;
}

function operationPlan(operation, index, netNames, layerIds, componentRows) {
  if (!record(operation) || typeof operation.type !== 'string') throw fail('design_apply_operation_unsupported');
  if (operation.type === 'track.create') {
    const net = nativeNetName(operation.net_id, netNames);
    const layer = layerIds instanceof Map ? layerIds.get(operation.layer) : undefined;
    if (!Number.isSafeInteger(layer)) throw fail('design_apply_layer_crosswalk_unverified');
    const start = { x: millimetersToMil(operation.start_mm?.x, 'design_apply_coordinate_invalid'), y: millimetersToMil(operation.start_mm?.y, 'design_apply_coordinate_invalid') };
    const end = { x: millimetersToMil(operation.end_mm?.x, 'design_apply_coordinate_invalid'), y: millimetersToMil(operation.end_mm?.y, 'design_apply_coordinate_invalid') };
    const width = millimetersToMil(operation.width_mm, 'design_apply_width_invalid', MAX_WIDTH_MIL);
    if (width <= 0 || (start.x === end.x && start.y === end.y)) throw fail('design_apply_track_degenerate');
    return { index, type: operation.type, net, layer, start, end, width };
  }
  if (operation.type === 'via.candidate') {
    const net = nativeNetName(operation.net_id, netNames);
    const fromLayer = layerIds instanceof Map ? layerIds.get(operation.from_layer) : undefined;
    const toLayer = layerIds instanceof Map ? layerIds.get(operation.to_layer) : undefined;
    if (!Number.isSafeInteger(fromLayer) || !Number.isSafeInteger(toLayer) || fromLayer === toLayer) {
      throw fail('design_apply_via_layer_crosswalk_unverified');
    }
    if (operation.via_type !== 'through') throw fail('design_apply_via_type_unsupported');
    const center = { x: millimetersToMil(operation.center_mm?.x, 'design_apply_coordinate_invalid'),
      y: millimetersToMil(operation.center_mm?.y, 'design_apply_coordinate_invalid') };
    const diameter = millimetersToMil(operation.diameter_mm, 'design_apply_via_diameter_invalid', MAX_WIDTH_MIL);
    if (operation.drill_mm === null || operation.drill_mm === undefined) throw fail('design_apply_via_drill_unknown');
    const drill = millimetersToMil(operation.drill_mm, 'design_apply_via_drill_invalid', MAX_WIDTH_MIL);
    if (diameter <= 0 || drill <= 0 || drill >= diameter) throw fail('design_apply_via_geometry_invalid');
    return { index, type: 'via.create', net, center, from_layer: operation.from_layer,
      to_layer: operation.to_layer, via_type: 0, diameter, drill };
  }
  if (operation.type === 'component.pose') {
    const reference = text(operation.reference, 'design_apply_component_reference_invalid');
    const rows = Array.isArray(componentRows) ? componentRows.filter(row =>
      row?.designator?.status === 'observed' && row.designator.value === reference) : [];
    if (rows.length !== 1 || rows[0].primitiveId?.status !== 'observed' ||
      typeof rows[0].primitiveId.value !== 'string' || !rows[0].primitiveId.value) {
      throw fail('design_apply_component_identity_unknown');
    }
    const component = rows[0];
    if (component.primitiveLock?.status !== 'observed' || component.primitiveLock.value !== false) {
      throw fail('design_apply_component_locked_or_unknown');
    }
    const before = { x: nativeMil(component.x?.value, 'design_apply_component_pose_unknown'),
      y: nativeMil(component.y?.value, 'design_apply_component_pose_unknown'),
      rotation: nativeMil(component.rotation?.value, 'design_apply_component_pose_unknown', 360) };
    const after = { x: millimetersToMil(operation.center?.x, 'design_apply_coordinate_invalid'),
      y: millimetersToMil(operation.center?.y, 'design_apply_coordinate_invalid'),
      rotation: Number(operation.rotation_degrees) };
    if (!Number.isFinite(after.rotation) || ![0, 90, 180, 270].includes(after.rotation)) throw fail('design_apply_rotation_unsupported');
    return { index, type: operation.type, reference, primitive_id: component.primitiveId.value, before, after };
  }
  throw fail('design_apply_operation_unsupported');
}

export async function buildDesignApplyPlan({ result, target, snapshot, netNames, layerIds, planMetadata = null }) {
  if (snapshot?.currentDocument?.status !== 'observed' || snapshot.currentDocument.value?.documentType !== 3 ||
    !Array.isArray(target?.documents) || target.documents.length !== 1 || target.documents[0]?.kind !== 'pcb') {
    throw fail('design_apply_pcb_target_required');
  }
  const currentTarget = await targetForSnapshot(snapshot);
  if (!sameTarget(target, currentTarget)) throw fail('design_apply_target_changed');
  if (!snapshot.statistics?.physicalPads || snapshot.statistics.physicalPads.status !== 'observed' ||
    !snapshot.statistics.nets || snapshot.statistics.nets.status !== 'observed') throw fail('design_apply_capture_incomplete');
  const observedLayerNames = new Map();
  for (const layer of Array.isArray(snapshot.details?.layers) ? snapshot.details.layers : []) {
    if (layer?.name?.status !== 'observed' || typeof layer.name.value !== 'string' ||
      layer.id?.status !== 'observed' || !Number.isSafeInteger(layer.id.value) ||
      layer.type?.status !== 'observed' || !['SIGNAL', 'PLANE'].includes(layer.type.value) ||
      layer.layerStatus?.status !== 'observed' || layer.layerStatus.value === 0) continue;
    const rows = observedLayerNames.get(layer.name.value) || [];
    rows.push(layer.id.value);
    observedLayerNames.set(layer.name.value, rows);
  }
  if (!(layerIds instanceof Map) || Array.from(layerIds.entries()).some(([name, id]) =>
    !Array.isArray(observedLayerNames.get(name)) || observedLayerNames.get(name).length !== 1 || observedLayerNames.get(name)[0] !== id)) {
    throw fail('design_apply_layer_crosswalk_unverified');
  }
  const selected = verifiedCandidate(result);
  const actualTraceWidths = candidateTraceWidthReview({ taskType: 'design.autoplan' }, result);
  if (['incomplete', 'inconsistent'].includes(actualTraceWidths.status)) {
    throw fail('design_apply_candidate_review_rejected');
  }
  if (record(planMetadata) && Object.hasOwn(planMetadata, 'candidate_audit')) {
    const audit = planMetadata.candidate_audit;
    const auditedTraceWidths = sanitizedTraceWidthReview(audit?.trace_width_review);
    if (!record(audit) || audit.schema !== 'pcb-agent/candidate-review/1' || audit.eligible !== true ||
        audit.candidate_id !== selected.placement_candidate_id || audit.target_sha256 !== target.target_sha256 ||
        !auditedTraceWidths || ['incomplete', 'inconsistent'].includes(auditedTraceWidths.status) ||
        canonicalJson(auditedTraceWidths) !== canonicalJson(actualTraceWidths)) {
      throw fail('design_apply_candidate_review_rejected');
    }
  }
  const componentRows = snapshot?.details?.components;
  const operations = selected.operations.map((operation, index) => operationPlan(operation, index, netNames, layerIds, componentRows));
  const planExtras = record(planMetadata) &&
    (Object.hasOwn(planMetadata, 'routing_retry') || Object.hasOwn(planMetadata, 'incremental_ratline_route') ||
      Object.hasOwn(planMetadata, 'copper_connectivity_verification') || Object.hasOwn(planMetadata, 'candidate_audit'))
    ? planMetadata : planMetadata ? { routing_retry: planMetadata } : {};
  const plan = { schema: PLAN_SCHEMA, target: JSON.parse(JSON.stringify(target)),
    candidate_id: text(selected.placement_candidate_id, 'design_apply_candidate_id_invalid'), operations,
    operation_count: operations.length, ...planExtras };
  return { ...plan, plan_sha256: await sha256Hex(canonicalJson(digestValue(planDigestInput(plan)))) };
}

export async function buildRoutingApplyPlan({ result, target, snapshot, netNames, layerIds, candidateAudit = null }) {
  if (!record(result) || result.schema !== ROUTING_RESULT_SCHEMA || result.candidate_only !== true ||
    result.eda_written === true || result.drc_verified === true || result.status !== 'candidate' ||
    result.independent_grid_verification !== 'pass' || !Array.isArray(result.candidate_operations) ||
    result.candidate_operations.length === 0) {
    throw fail('design_apply_routing_candidate_not_verified');
  }
  if (candidateAudit && (candidateAudit.schema !== 'pcb-agent/candidate-review/1' ||
      candidateAudit.eligible !== true || candidateAudit.target_sha256 !== target?.target_sha256)) {
    throw fail('design_apply_candidate_review_rejected');
  }
  const copperConnectivity = verifiedCopperConnectivity(result);
  const capturedNetCount = snapshot?.statistics?.nets?.status === 'observed'
    ? snapshot.statistics.nets.value?.count : null;
  if (!Number.isSafeInteger(capturedNetCount) ||
    copperConnectivity.expected_net_count !== capturedNetCount) {
    throw fail('design_apply_copper_connectivity_scope_mismatch');
  }
  verifyBoardCopperNetCrosswalk(copperConnectivity, snapshot, netNames);
  verifiedConstraintCoverage(result);
  const retryMetadata = routingRetryMetadata(result);
  return buildDesignApplyPlan({
    result: {
      schema: RESULT_SCHEMA, candidate_only: true, eda_written: false, drc_verified: false,
      selected: {
        placement_candidate_id: 'routing-ir-candidate', eligible: true,
        operations: result.candidate_operations,
        routing: { independent_verification: { status: 'pass' }, terminal_tree_verification: [],
          routes: result.routes },
      },
    },
    target,
    snapshot,
    netNames,
    layerIds,
    planMetadata: {
      ...(retryMetadata ? { routing_retry: retryMetadata } : {}),
      copper_connectivity_verification: copperConnectivity,
      ...(candidateAudit ? { candidate_audit: candidateAudit } : {}),
    },
  });
}


export async function buildIncrementalRatlineApplyPlan({ result, target, snapshot, netNames, layerIds }) {
  if (result?.schema === ROUTING_RESULT_SCHEMA && result.status === 'partial_candidate') {
    throw fail('design_apply_candidate_partial');
  }
  throw fail('design_apply_incremental_ratline_candidate_not_verified');
}

function abortIfRequested(signal) {
  if (signal?.aborted) throw fail('design_apply_cancelled');
}

function requireHost(host) {
  const required = ['getBinding', 'assertTarget', 'beginCommandGroup', 'commitCommandGroup', 'rollbackCommandGroup', 'createTrack', 'createVia', 'modifyComponent', 'save', 'readback'];
  if (!record(host) || host.capability !== 'pcb-agent.native-design-write.v1' || required.some(method => typeof host[method] !== 'function')) throw fail('design_apply_host_unavailable');
  if (!OFFICIAL_HOSTS.has(host)) throw fail('design_apply_host_untrusted');
  return host;
}

function numberMatches(actual, expected) {
  return Number.isFinite(actual) && Math.abs(actual - expected) <= Math.max(1e-7, Math.abs(expected) * 1e-10);
}

export function createOfficialEdaWriteHost(api, resolveRegisteredBinding) {
  if (!record(api) || typeof resolveRegisteredBinding !== 'function' ||
    typeof api.sys_Environment?.isOnlineMode !== 'function' ||
    typeof api.sys_Environment?.isHalfOfflineMode !== 'function' ||
    typeof api.sys_Environment?.isOfflineMode !== 'function' ||
    typeof api.pcb_Document?.beginCommandGroup !== 'function' ||
    typeof api.pcb_Document?.commitCommandGroup !== 'function' ||
    typeof api.pcb_Document?.rollbackCommandGroup !== 'function' ||
    typeof api.pcb_Document?.save !== 'function' ||
    typeof api.dmt_SelectControl?.getCurrentDocumentInfo !== 'function' ||
    typeof api.dmt_Board?.getCurrentBoardInfo !== 'function' ||
    typeof api.pcb_PrimitiveLine?.create !== 'function' || typeof api.pcb_PrimitiveLine?.get !== 'function' ||
    typeof api.pcb_PrimitiveVia?.create !== 'function' || typeof api.pcb_PrimitiveVia?.get !== 'function' ||
    typeof api.pcb_PrimitiveComponent?.modify !== 'function' || typeof api.pcb_PrimitiveComponent?.get !== 'function') {
    throw fail('design_apply_official_api_unavailable');
  }
  const expected = new Map();
  const host = {
    capability: 'pcb-agent.native-design-write.v1',
    getBinding: () => resolveRegisteredBinding(),
    async assertTarget(target) {
      try {
        const [binding, document, board] = await Promise.all([
          resolveRegisteredBinding(), api.dmt_SelectControl.getCurrentDocumentInfo(),
          api.dmt_Board.getCurrentBoardInfo(),
        ]);
        const modes = [api.sys_Environment.isOnlineMode(), api.sys_Environment.isHalfOfflineMode(),
          api.sys_Environment.isOfflineMode()];
        if (modes.some(value => typeof value !== 'boolean') || modes.filter(Boolean).length !== 1 || modes[2] !== true) {
          return false;
        }
        const expectedDocument = target?.documents?.find(item => item?.kind === 'pcb');
        const boardIdentity = [board?.parentProjectUuid, board?.schematic?.uuid, board?.pcb?.uuid];
        return Boolean(binding?.status === 'bound' && binding.isolated === true &&
          binding.original_read_only === true && sameTarget(target, binding.target) &&
          expectedDocument?.native_id && document?.documentType === 3 &&
          document.uuid === expectedDocument.native_id &&
          document.parentProjectUuid === target?.project?.native_id &&
          boardIdentity.every(value => typeof value === 'string' && value.length > 0) &&
          boardIdentity[0] === target.project.native_id && boardIdentity[2] === expectedDocument.native_id &&
          boardIdentity.join('/') === target?.board?.native_id);
      } catch {
        return false;
      }
    },
    async beginCommandGroup(name) {
      return api.pcb_Document.beginCommandGroup(name);
    },
    async commitCommandGroup(groupId) {
      return api.pcb_Document.commitCommandGroup(groupId);
    },
    async rollbackCommandGroup(groupId) {
      return api.pcb_Document.rollbackCommandGroup(groupId);
    },
    async createTrack(operation) {
      const line = await api.pcb_PrimitiveLine.create(operation.net, operation.layer,
        operation.start.x, operation.start.y, operation.end.x, operation.end.y, operation.width, false);
      const id = line?.getState_PrimitiveId?.();
      if (typeof id === 'string' && id) expected.set(id, { ...operation });
      return typeof id === 'string' && id ? { id } : undefined;
    },
    async createVia(operation) {
      const via = await api.pcb_PrimitiveVia.create(operation.net, operation.center.x, operation.center.y,
        operation.drill, operation.diameter, operation.via_type);
      const id = via?.getState_PrimitiveId?.();
      if (typeof id === 'string' && id) expected.set(id, { ...operation });
      return typeof id === 'string' && id ? { id } : undefined;
    },
    async modifyComponent(operation) {
      const modified = await api.pcb_PrimitiveComponent.modify(operation.primitive_id, {
        x: operation.after.x, y: operation.after.y, rotation: operation.after.rotation,
      });
      if (modified?.getState_PrimitiveId?.() !== operation.primitive_id) return undefined;
      expected.set(operation.primitive_id, { ...operation });
      return { id: operation.primitive_id };
    },
    async save() {
      return api.pcb_Document.save();
    },
    async readback(created, { mode = 'present' } = {}) {
      if (!['present', 'restored'].includes(mode)) return { status: 'fail', reason: 'readback_mode_invalid' };
      for (const item of created) {
        const operation = expected.get(item.id);
        if (!operation) return { status: 'fail', reason: 'readback_expectation_missing' };
        if (mode === 'restored' && (item.type === 'track.create' || item.type === 'via.create')) {
          const primitive = item.type === 'track.create'
            ? await Promise.resolve().then(() => api.pcb_PrimitiveLine.get(item.id)).catch(() => undefined)
            : await Promise.resolve().then(() => api.pcb_PrimitiveVia.get(item.id)).catch(() => undefined);
          if (primitive !== undefined) return { status: 'fail', reason: 'rollback_primitive_still_present' };
          continue;
        }
        if (item.type === 'track.create') {
          const line = await api.pcb_PrimitiveLine.get(item.id);
          if (!line || line.getState_PrimitiveId() !== item.id || line.getState_Net() !== operation.net ||
            line.getState_Layer() !== operation.layer || !numberMatches(line.getState_StartX(), operation.start.x) ||
            !numberMatches(line.getState_StartY(), operation.start.y) || !numberMatches(line.getState_EndX(), operation.end.x) ||
            !numberMatches(line.getState_EndY(), operation.end.y) || !numberMatches(line.getState_LineWidth(), operation.width)) {
            return { status: 'fail', reason: 'track_readback_mismatch' };
          }
        } else if (item.type === 'via.create') {
          const via = await api.pcb_PrimitiveVia.get(item.id);
          if (!via || via.getState_PrimitiveId() !== item.id || via.getState_Net() !== operation.net ||
            !numberMatches(via.getState_X(), operation.center.x) || !numberMatches(via.getState_Y(), operation.center.y) ||
            !numberMatches(via.getState_HoleDiameter(), operation.drill) ||
            !numberMatches(via.getState_Diameter(), operation.diameter) ||
            via.getState_ViaType() !== operation.via_type) {
            return { status: 'fail', reason: 'via_readback_mismatch' };
          }
        } else {
          const component = await api.pcb_PrimitiveComponent.get(item.id);
          const expectedPose = mode === 'restored' ? operation.before : operation.after;
          if (!component || component.getState_PrimitiveId() !== item.id ||
            !numberMatches(component.getState_X(), expectedPose.x) ||
            !numberMatches(component.getState_Y(), expectedPose.y) ||
            !numberMatches(component.getState_Rotation(), expectedPose.rotation)) {
            return { status: 'fail', reason: mode === 'restored' ? 'component_restore_mismatch' : 'component_readback_mismatch' };
          }
        }
      }
      return { status: 'pass', verified_count: created.length, persistence: 'not_independently_verified' };
    },
  };
  OFFICIAL_HOSTS.add(host);
  return host;
}

export function createDesignApplyController({ host, authorize = async () => false, validateBeforeWrite = async () => true, getSnapshot }) {
  return {
    async apply(plan, { signal } = {}) {
      const nativeHost = requireHost(host);
      if (!record(plan) || plan.schema !== PLAN_SCHEMA || !Array.isArray(plan.operations)) throw fail('design_apply_plan_invalid');
      if (plan.candidate_id === 'routing-ir-candidate' || plan.incremental_ratline_route !== undefined) {
        verifiedRoutingPlanCopperConnectivity(plan);
      }
      abortIfRequested(signal);
      const currentTarget = await targetForSnapshot(await getSnapshot());
      if (!sameTarget(plan.target, currentTarget)) throw fail('design_apply_target_changed');
      const digest = await sha256Hex(canonicalJson(digestValue(planDigestInput(plan))));
      if (digest !== plan.plan_sha256) throw fail('design_apply_plan_digest_invalid');
      const binding = await nativeHost.getBinding();
      if (!record(binding) || binding.status !== 'bound' || binding.isolated !== true || binding.original_read_only !== true || !sameTarget(plan.target, binding.target)) throw fail('design_apply_binding_untrusted');
      if (await authorize(plan) !== true) throw fail('design_apply_user_authorization_required');
      abortIfRequested(signal);
      const postAuthorizationTarget = await targetForSnapshot(await getSnapshot());
      if (!sameTarget(plan.target, postAuthorizationTarget)) throw fail('design_apply_target_drift_before_write');
      if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_before_write');
      if (await validateBeforeWrite(plan, { signal }) !== true) throw fail('design_apply_pre_dispatch_validation_failed');
      if (ACTIVE_APPLY_HOSTS.has(nativeHost)) throw fail('design_apply_busy');
      ACTIVE_APPLY_HOSTS.add(nativeHost);
      const attemptId = createTaskId();
      let groupId = null;
      const created = [];
      let commitAttempted = false;
      try {
        const opened = await nativeHost.beginCommandGroup(`PCB-Agent ${plan.candidate_id}`);
        groupId = typeof opened === 'string' ? opened : opened?.groupId;
        if (typeof groupId !== 'string' || groupId.length === 0) throw fail('design_apply_command_group_failed');
        for (const operation of plan.operations) {
          abortIfRequested(signal);
          if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_during_write');
          const primitive = operation.type === 'track.create'
            ? await nativeHost.createTrack(operation)
            : operation.type === 'via.create'
              ? await nativeHost.createVia(operation)
              : await nativeHost.modifyComponent(operation);
          if (!record(primitive) || typeof primitive.id !== 'string' || primitive.id.length === 0) throw fail('design_apply_create_unknown');
          created.push({ operation_index: operation.index, type: operation.type, id: primitive.id });
          if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_after_write');
        }
        abortIfRequested(signal);
        if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_before_commit');
        commitAttempted = true;
        if (await nativeHost.commitCommandGroup(groupId) !== true) throw fail('design_apply_commit_failed');
        if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_after_commit');
        abortIfRequested(signal);
        if (await nativeHost.save() !== true) throw fail('design_apply_save_failed');
        if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_after_save');
        abortIfRequested(signal);
        const readback = await nativeHost.readback(created);
        if (!record(readback) || readback.status !== 'pass') throw fail('design_apply_readback_failed');
        if (await nativeHost.assertTarget(plan.target) !== true) throw fail('design_apply_target_drift_after_readback');
        const afterTarget = await targetForSnapshot(await getSnapshot());
        if (!sameTargetIdentity(plan.target, afterTarget)) throw fail('design_apply_target_changed_after_write');
        return { status: 'save_requested', persistence: 'not_independently_verified', plan_sha256: plan.plan_sha256, attempt_id: attemptId, created, readback };
      } catch (error) {
        let rollback = commitAttempted ? 'not_attempted_after_commit' : 'unknown';
        if (!commitAttempted && typeof groupId === 'string') {
          try {
            const targetStable = await nativeHost.assertTarget(plan.target);
            const reverted = targetStable === true && await nativeHost.rollbackCommandGroup(groupId);
            if (reverted === true && await nativeHost.assertTarget(plan.target) === true &&
                await nativeHost.save() === true && await nativeHost.assertTarget(plan.target) === true &&
                (await nativeHost.readback(created, { mode: 'restored' }))?.status === 'pass' &&
                await nativeHost.assertTarget(plan.target) === true) rollback = 'pass';
            else if (reverted === false) rollback = 'failed';
          } catch { }
        }
        const failure = fail(error?.code || 'design_apply_failed');
        failure.attempt_id = attemptId;
        failure.status = rollback === 'pass' ? 'rolled_back' : 'outcome_unknown';
        failure.rollback = rollback;
        failure.created = created;
        throw failure;
      } finally {
        ACTIVE_APPLY_HOSTS.delete(nativeHost);
      }
    },
  };
}
