const MAX_VIOLATIONS = 200;
const MAX_GROUPS = 200;
const MAX_VALIDATION_ROWS = 20_000;
const STATES = new Set(['notChecked', 'checking', 'passed', 'failed', 'incomplete']);
const COMPARABLE_STATES = new Set(['passed', 'failed']);
const DRC_DIFF_SCHEMA = 'pcb-agent-drc-run-diff/1';
const DRC_DIFF_UNKNOWN_REASON = 'comparison_preconditions_not_met';
const NETLIST_ERROR_RULE = 'Import Changes';
const NETLIST_ERROR_TYPE = 'Netlist Error';

function unknown(reason) {
  return {
    status: 'unknown',
    reason,
    state: 'unknown',
    totalCount: null,
    failedItems: null,
    checkedAt: null,
    groups: null,
    reportedGroupCount: null,
    groupsTruncated: false,
    violations: [],
    reportedViolationCount: null,
    violationsTruncated: false,
    netlistCheck: { status: 'unknown', checkedCount: 0, mismatchCount: 0 },
  };
}

function isRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isCount(value) {
  return Number.isSafeInteger(value) && value >= 0;
}

function isText(value, maxLength = 1024) {
  return typeof value === 'string' && value.length <= maxLength;
}

function normalizeGroup(group) {
  if (!isRecord(group) || !isText(group.name, 256) || !isCount(group.count)) return null;
  return { name: group.name, count: group.count };
}

function normalizeViolation(violation) {
  if (!isRecord(violation) ||
    !isText(violation.ruleName, 256) || !isText(violation.errorType, 256) ||
    !isText(violation.explanation, 2048) || !isText(violation.globalIndex, 256) ||
    !isText(violation.obj1, 256) || !isText(violation.obj1Type, 256) ||
    !(violation.obj2 === undefined || isText(violation.obj2, 256)) ||
    !(violation.obj2Type === undefined || isText(violation.obj2Type, 256)) ||
    !Array.isArray(violation.layerIds) || violation.layerIds.length > 64 ||
    Array.from(violation.layerIds).some(id => !Number.isSafeInteger(id)) ||
    !isRecord(violation.position) || !Number.isFinite(violation.position.x) || !Number.isFinite(violation.position.y) ||
    !(violation.minDistance === undefined || Number.isFinite(violation.minDistance)) ||
    !(violation.clearance === undefined || Number.isFinite(violation.clearance))) return null;

  return {
    ruleName: violation.ruleName,
    errorType: violation.errorType,
    explanation: violation.explanation,
    globalIndex: violation.globalIndex,
    layerIds: [...violation.layerIds],
    position: { x: violation.position.x, y: violation.position.y },
    obj1: violation.obj1,
    obj1Type: violation.obj1Type,
    ...(violation.obj2 === undefined ? {} : { obj2: violation.obj2 }),
    ...(violation.obj2Type === undefined ? {} : { obj2Type: violation.obj2Type }),
    ...(violation.minDistance === undefined ? {} : { minDistance: violation.minDistance }),
    ...(violation.clearance === undefined ? {} : { clearance: violation.clearance }),
  };
}

function normalizeResult(result) {
  if (!isRecord(result) || !STATES.has(result.state) ||
    !isCount(result.totalCount) || !isCount(result.failedItems) ||
    !Array.isArray(result.violations) || result.violations.length > MAX_VALIDATION_ROWS ||
    result.violations.length > result.totalCount ||
    !(result.checkedAt === undefined || (Number.isSafeInteger(result.checkedAt) && result.checkedAt >= 0)) ||
    !(result.groups === undefined || (Array.isArray(result.groups) && result.groups.length <= MAX_VALIDATION_ROWS))) {
    return null;
  }
  if (result.failedItems > 0 && result.state !== 'incomplete') return null;

  const violations = [];
  for (let index = 0; index < result.violations.length; index += 1) {
    const normalized = normalizeViolation(result.violations[index]);
    if (!normalized) return null;
    if (index < MAX_VIOLATIONS) violations.push(normalized);
  }
  const mismatchCount = result.violations.reduce((count, violation) =>
    count + (violation.ruleName === NETLIST_ERROR_RULE && violation.errorType === NETLIST_ERROR_TYPE ? 1 : 0), 0);
  const netlistCheck = {
    status: mismatchCount > 0 ? 'blocked'
      : !['passed', 'failed'].includes(result.state) || result.totalCount > result.violations.length ? 'unknown'
        : 'not_reported',
    checkedCount: result.violations.length,
    mismatchCount,
  };

  let groups = null;
  let reportedGroupCount = null;
  let groupsTruncated = false;
  if (result.groups !== undefined) {
    groups = [];
    reportedGroupCount = result.groups.length;
    for (let index = 0; index < result.groups.length; index += 1) {
      const normalized = normalizeGroup(result.groups[index]);
      if (!normalized) return null;
      if (index < MAX_GROUPS) groups.push(normalized);
    }
    groupsTruncated = result.groups.length > MAX_GROUPS;
  }

  return {
    status: 'observed',
    reason: null,
    state: result.state,
    totalCount: result.totalCount,
    failedItems: result.failedItems,
    checkedAt: result.checkedAt ?? null,
    groups,
    reportedGroupCount,
    groupsTruncated,
    violations,
    reportedViolationCount: result.violations.length,
    violationsTruncated: result.violations.length > MAX_VIOLATIONS || result.totalCount > violations.length,
    netlistCheck,
  };
}

/** Run native PCB DRC only when the caller explicitly requests it. */
export async function runPcbDrc(api) {
  if (typeof api?.pcb_Drc?.checkDetailed !== 'function') {
    return unknown('api_missing:pcb_Drc.checkDetailed');
  }
  try {
    const result = await api.pcb_Drc.checkDetailed({ includeGroups: true });
    return normalizeResult(result) || unknown('drc_result_invalid');
  } catch {
    return unknown('drc_check_failed');
  }
}

function unknownDrcDiff(previousResult, currentResult) {
  return {
    schema: DRC_DIFF_SCHEMA,
    status: 'unknown',
    reason: DRC_DIFF_UNKNOWN_REASON,
    counts: null,
    previousTotalCount: isCount(previousResult?.totalCount) ? previousResult.totalCount : null,
    currentTotalCount: isCount(currentResult?.totalCount) ? currentResult.totalCount : null,
  };
}

function hasComparableDrcResult(result) {
  return isRecord(result) && result.status === 'observed' && COMPARABLE_STATES.has(result.state) &&
    isCount(result.totalCount) && Array.isArray(result.violations) &&
    result.violationsTruncated === false && result.reportedViolationCount === result.violations.length;
}

function violationMultiset(violations) {
  const counts = new Map();
  for (const violation of violations) {
    const normalized = normalizeViolation(violation);
    if (!normalized) return null;
    const signature = JSON.stringify({
      ruleName: normalized.ruleName,
      errorType: normalized.errorType,
      layerIds: [...normalized.layerIds].sort((left, right) => left - right),
      position: normalized.position,
      obj1: normalized.obj1,
      obj1Type: normalized.obj1Type,
      obj2: normalized.obj2 ?? null,
      obj2Type: normalized.obj2Type ?? null,
    });
    counts.set(signature, (counts.get(signature) || 0) + 1);
  }
  return counts;
}

/** Compare complete, observed DRC runs for the same target without exposing violation details. */
export function compareDrcRuns(previous, current) {
  const previousResult = previous?.result;
  const currentResult = current?.result;
  const targetKey = previous?.target_key;
  if (typeof targetKey !== 'string' || targetKey.trim().length === 0 || targetKey !== current?.target_key ||
    !hasComparableDrcResult(previousResult) || !hasComparableDrcResult(currentResult)) {
    return unknownDrcDiff(previousResult, currentResult);
  }

  const previousSignatures = violationMultiset(previousResult.violations);
  const currentSignatures = violationMultiset(currentResult.violations);
  if (!previousSignatures || !currentSignatures) return unknownDrcDiff(previousResult, currentResult);

  let introduced = 0;
  let resolved = 0;
  let persistent = 0;
  const signatures = new Set([...previousSignatures.keys(), ...currentSignatures.keys()]);
  for (const signature of signatures) {
    const previousCount = previousSignatures.get(signature) || 0;
    const currentCount = currentSignatures.get(signature) || 0;
    persistent += Math.min(previousCount, currentCount);
    resolved += Math.max(previousCount - currentCount, 0);
    introduced += Math.max(currentCount - previousCount, 0);
  }

  return {
    schema: DRC_DIFF_SCHEMA,
    status: 'compared',
    reason: null,
    counts: { introduced, resolved, persistent },
    previousTotalCount: previousResult.totalCount,
    currentTotalCount: currentResult.totalCount,
  };
}
