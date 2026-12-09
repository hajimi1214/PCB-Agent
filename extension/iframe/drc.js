const MAX_VIOLATIONS = 200;
const MAX_GROUPS = 200;
const MAX_VALIDATION_ROWS = 20_000;
const STATES = new Set(['notChecked', 'checking', 'passed', 'failed', 'incomplete']);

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
