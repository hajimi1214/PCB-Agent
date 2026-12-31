import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { canonicalJson, deriveSessionKey, hmacSha256Hex, responseAuthMac, sha256Hex } from './ipc.js';
import { ModelValidationTasks } from './tasks.js';
import { buildImportRecoveryDiagnosticReceipt, transitionImportRecovery } from './import-recovery.js';
import { buildRepairCandidateReviewPackage } from './autodesign-review.js';

const extensionVersion = JSON.parse(readFileSync(new URL('../extension.json', import.meta.url), 'utf8')).version;

class Element {
  constructor() {
    this.textContent = '';
    this.className = '';
    this.value = '';
    this.attributes = new Map();
    this.listeners = new Map();
    this.children = [];
    this.disabled = true;
    this.clickCount = 0;
  }

  addEventListener(type, handler) { this.listeners.set(type, handler); }
  async click() { this.clickCount += 1; await this.listeners.get('click')?.(); }
  getAttribute(key) { return this.attributes.get(key) ?? null; }
  setAttribute(key, value) { this.attributes.set(key, value); }
  removeAttribute(key) { this.attributes.delete(key); }
  get lastChild() { return this.children.at(-1) ?? null; }
  append(...children) {
    for (const child of children) {
      child.parentNode = this;
      this.children.push(child);
    }
  }
  replaceChildren(...children) { this.children = []; this.append(...children); }
  remove() {
    if (!this.parentNode) return;
    this.parentNode.children = this.parentNode.children.filter(child => child !== this);
    this.parentNode = null;
  }
}

const panelDocument = nodes => {
  const createdElements = [];
  return {
    body: new Element(),
    createdElements,
    getElementById: id => nodes.get(id),
    createElement: () => { const element = new Element(); createdElements.push(element); return element; },
    createElementNS: () => new Element(),
  };
};

function factValue(grid, label) {
  const index = grid.children.findIndex(child => child.textContent === label);
  return grid.children[index + 1];
}

function deepText(element) {
  return [element?.textContent || '', ...(element?.children || []).map(deepText)].join(' ');
}

let importedPanel;
let panelNodes;

test('autodesign draft drops only superseded captured routing overrides', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { reconcileAutodesignRulesWithCapture, isAutodesignResultInvalidated, resolveCurrentAutodesignResult } =
      await import('./panel.js?draft-rule-refresh');
    const snapshot = { statistics: { routingRuleFacts: { status: 'observed', value: {
      trace_width_mm: { status: 'observed', value: { value: '0.25', unit: 'mm' } },
      clearance_mm: { status: 'unknown', reason: 'safe_spacing_not_observed' },
      via_diameter_mm: { status: 'observed', value: { value: '0.60', unit: 'mm' } },
    } } } };
    const result = reconcileAutodesignRulesWithCapture({ trace_width_mm: '0.20', clearance_mm: '0.10',
      via_diameter_mm: '0.60', minimum_trace_width_mm: '0.18', allowed_layers_by_net: { 'net:A': ['F.Cu'] } },
    { trace_width_mm: '0.20', clearance_mm: '0.10', via_diameter_mm: '0.60' }, snapshot);
    assert.deepEqual(result.clearedFields, ['trace_width_mm', 'clearance_mm']);
    assert.equal(Object.hasOwn(result.rules, 'trace_width_mm'), false);
    assert.equal(Object.hasOwn(result.rules, 'clearance_mm'), false, 'unknown current facts must not reuse old captured values');
    assert.equal(result.rules.via_diameter_mm, '0.60', 'unchanged captured facts are retained');
    assert.equal(result.rules.minimum_trace_width_mm, '0.18', 'unmatched explicit user rules are preserved');
    assert.deepEqual(result.rules.allowed_layers_by_net, { 'net:A': ['F.Cu'] });
    const numericallyUnchanged = reconcileAutodesignRulesWithCapture({ trace_width_mm: '0.20' },
      { trace_width_mm: '0.2' }, { statistics: { routingRuleFacts: { status: 'observed', value: {
        trace_width_mm: { status: 'observed', value: { value: '0.20', unit: 'mm' } },
      } } } });
    assert.equal(numericallyUnchanged.rules.trace_width_mm, '0.20',
      'equivalent numeric formatting must not clear an unchanged captured rule');
    assert.deepEqual(numericallyUnchanged.clearedFields, []);
    const manualOverride = reconcileAutodesignRulesWithCapture({ trace_width_mm: '0.22' },
      { trace_width_mm: '0.20' }, snapshot);
    assert.equal(manualOverride.rules.trace_width_mm, '0.22', 'a value not matching the old capture remains user-controlled');
    const staleTask = { taskType: 'design.autoplan', taskId: 'old-task', result: { schema: 'pcb-agent-autodesign/1' } };
    const refreshedTask = { taskType: 'design.autoplan', taskId: 'new-task', result: { schema: 'pcb-agent-autodesign/1' } };
    assert.equal(isAutodesignResultInvalidated(staleTask, 'old-task'), true);
    assert.equal(isAutodesignResultInvalidated(refreshedTask, 'old-task'), false);
    assert.equal(isAutodesignResultInvalidated({ taskType: 'routing.ir.plan', taskId: 'old-task' }, 'old-task'), false);
    assert.equal(resolveCurrentAutodesignResult(staleTask, { invalidatedTaskId: 'old-task' }), null,
      'the invalidated task result cannot be reused by candidate review');
    const currentResult = { schema: 'pcb-agent-autodesign/1', selected: { placement_candidate_id: 'current' } };
    assert.equal(resolveCurrentAutodesignResult(refreshedTask, { invalidatedTaskId: 'old-task',
      currentTaskId: 'new-task', currentResult }), currentResult, 'a new task can bind its own fresh candidate');
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel explains a conservative common width selected across routed layers', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(nodes);
  try {
    const { renderNetRuleInventory } = await import('./panel.js?multilayer-width-display');
    const observed = value => ({ status: 'observed', value, reason: null });
    renderNetRuleInventory({ status: 'observed', value: { count: 1, classCount: 0, netCount: 1,
      memberCount: 0, coverage: 'complete', configurationName: observed('Test') } },
    [{ type: 'net', name: 'GND', fields: {} }], { status: 'observed', value: {
      trace_width_mm: { status: 'observed', value: { value: '1.27', unit: 'mm',
        selection: 'maximum_layer_default_within_all_layer_bounds' } },
      clearance_mm: { status: 'unknown' }, via_diameter_mm: { status: 'unknown' },
      via_clearance_mm: { status: 'unknown' }, per_net: {},
    } });
    assert.match(deepText(nodes.get('net-rule-inventory')),
      /线宽：1\.27 mm（跨层最大默认值，已核对全部层范围）/);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('repair proposal preview is capture-bound and requires passing software verification', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.match(html, /id="design-repair-proposal"/);
  assert.match(html, /id="retry-design-repair"[^>]*>预览所选修复提案/);
  assert.match(html, /id="accept-design-repair-preview"/);
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { applyDesignRepairRerunPatch, assessRepairRecomputeOutcome, buildDesignRepairProposalPreview,
      isDesignRepairProposalPreviewCurrent, resultWithAdoptedRepairCandidate } =
      await import('./panel.js?repair-proposal-preview-contract');
    const target = { target_sha256: 'a'.repeat(64) };
    const before = { placement_candidate_id: 'source-candidate', eligible: false,
      routing: { independent_verification: { status: 'fail' }, summary: { length_mm_estimate: '12.0', via_count: 3 } } };
    const after = { placement_candidate_id: 'repaired-candidate', eligible: true,
      routing: { independent_verification: { status: 'pass' }, summary: { length_mm_estimate: '8.5', via_count: 1 } } };
    const active = { taskType: 'design.autoplan', status: 'succeeded', taskId: 'repair-task', target,
      inputSha256: 'c'.repeat(64),
      result: { selected: before } };
    const baseInput = { board_id: 'board-1', rules: { clearance_mm: '0.2' },
      placement: { board: { width_mm: '20' }, functional_groups: [] } };
    const feedback = { schema: 'pcb-agent-autodesign-repair-feedback/2', selected_repair_id: 'repair-1',
      baseline: { selected: before }, repairs: [{ repair_id: 'repair-1', source_candidate_id: 'source-candidate',
        accepted: true,
        classification: ['unrouted_nets', 'congestion'], affected_net_ids: ['net-a'], movable_components: ['U1', 'R1'],
        strategy: 'functional_groups', strategy_reason: 'group the affected unlocked components',
        rerun_patch: { schema: 'pcb-agent-design-repair-rerun-patch/1', status: 'available',
          placement: { functional_groups: [{ name: 'safe-group', components: ['U1', 'R1'], weight: '2' }] },
          changed_fields: ['placement.functional_groups'], hard_constraints_preserved: true },
        hard_constraints_preserved: true, changes: { 'placement.functional_groups': { action: 'append',
          group: { name: 'safe-group', components: ['U1', 'R1'] } } },
        result: { selected: after } }] };
    const preview = buildDesignRepairProposalPreview({ active, feedback, repairId: 'repair-1', currentTarget: target, sourceInput: baseInput });
    assert.equal(preview.status, 'ready');
    assert.equal(preview.adoptable, true);
    assert.deepEqual(preview.summary.triggering_issues, ['未布网络', '拥塞']);
    assert.equal(preview.summary.change_scope.field, 'placement.functional_groups');
    assert.equal(preview.summary.before.independent_grid_verification, 'fail');
    assert.equal(preview.summary.after.independent_grid_verification, 'pass');
    assert.equal(preview.summary.eda_written, false);
    assert.equal(preview.summary.native_drc, 'not_performed');
    assert.equal(preview.summary.rerun_patch_available, true);
    assert.equal(preview.summary.rerun_input_bound, true);
    const rerun = applyDesignRepairRerunPatch(baseInput, preview.rerunPatch);
    assert.equal(rerun.status, 'ready');
    assert.deepEqual(rerun.input.rules, baseInput.rules);
    assert.deepEqual(rerun.input.placement.board, baseInput.placement.board);
    assert.equal(rerun.input.placement.functional_groups[0].name, 'safe-group');
    assert.equal(applyDesignRepairRerunPatch(baseInput, { ...preview.rerunPatch, placement: { routing: {} },
      changed_fields: ['placement.routing'] }).status, 'unavailable',
      'a patch that touches a hard field cannot be submitted');
    const repairBinding = { schema: 'pcb-agent-repair-recompute/1', repairId: 'repair-1',
      sourceTaskId: 'repair-task', resultTaskId: 'rerun-task', targetSha256: target.target_sha256,
      sourceInputSha256: active.inputSha256, resultInputSha256: 'd'.repeat(64), patchSha256: 'e'.repeat(64),
      requestedCandidateId: 'repaired-candidate', previousCandidateId: 'source-candidate',
      hardConstraintsPreserved: true, changedFields: ['placement.functional_groups'] };
    const rerunActive = { taskType: 'design.autoplan', status: 'succeeded', taskId: 'rerun-task', target,
      inputSha256: repairBinding.resultInputSha256 };
    const rerunResult = { schema: 'pcb-agent-autodesign/1', status: 'candidate', candidate_only: true, eda_written: false,
      selected: after, candidate_reselection: { status: 'recomputed_verified_candidate_selected',
        requested_candidate_id: 'repaired-candidate',
        selected_candidate_id: 'repaired-candidate', independent_verification: 'pass', eda_written: false } };
    assert.deepEqual(assessRepairRecomputeOutcome({ context: repairBinding, active: rerunActive,
      result: rerunResult, currentTarget: target }), { verified: true, reason: null });
    assert.equal(assessRepairRecomputeOutcome({ context: repairBinding, active: rerunActive,
      result: { ...rerunResult, selected: { ...after, eligible: false } }, currentTarget: target }).verified, false,
    'a rerun result without an eligible independently verified candidate is rejected');
    assert.equal(assessRepairRecomputeOutcome({ context: repairBinding, active: rerunActive,
      result: rerunResult, currentTarget: { target_sha256: 'f'.repeat(64) } }).verified, false,
    'a changed capture invalidates the rerun binding');
    const adopted = resultWithAdoptedRepairCandidate(active.result, preview);
    assert.equal(adopted.selected, after);
    assert.equal(adopted.selection.policy, 'user_confirmed_repair_preview/1');
    assert.equal(adopted.design_writes, 0);
    assert.equal(adopted.eda_written, false);
    assert.equal(resultWithAdoptedRepairCandidate(active.result, { ...preview, adoptable: false }), null);
    assert.equal(isDesignRepairProposalPreviewCurrent(preview, active, feedback, target, baseInput), true);
    assert.equal(isDesignRepairProposalPreviewCurrent(preview, active, feedback,
      { target_sha256: 'b'.repeat(64) }, baseInput), false, 'a refreshed capture invalidates this preview');
    assert.equal(isDesignRepairProposalPreviewCurrent(preview, { ...active, taskId: 'replacement-task' }, feedback, target, baseInput),
      false, 'a replacement task invalidates this preview');
    const failedAfter = { ...feedback, repairs: [{ ...feedback.repairs[0], result: { selected: { ...after,
      eligible: false, routing: { independent_verification: { status: 'fail' } } } } }] };
    const rejected = buildDesignRepairProposalPreview({ active, feedback: failedAfter, repairId: 'repair-1', currentTarget: target });
    assert.equal(rejected.adoptable, false, 'a repair without eligible/pass software verification cannot be adopted');
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('trace-width candidate rejection gives the capture-and-rerun recovery path', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(nodes);
  try {
    const { candidateAuditStatusMessage } = await import('./panel.js?trace-width-recovery');
    const audit = { eligible: false, reasons: ['candidate_trace_width_rules_inconsistent'],
      constraint_coverage: { status: 'complete', observed: 6, expected: 6 },
      independent_grid_verification: 'pass', capture_sha256: 'a'.repeat(64),
      routing_strategy: 'balanced', trace_width_review: { status: 'inconsistent', nets: [] } };
    const currentFacts = { status: 'observed', value: { trace_width_mm: { status: 'observed',
      value: { value: '0.25', unit: 'mm', selection: 'maximum_layer_default_within_all_layer_bounds' } } } };
    candidateAuditStatusMessage(audit, currentFacts, 'a'.repeat(64));
    assert.match(nodes.get('design-apply-candidate-audit').textContent,
      /隔离副本核对\/修正规则.*读取当前文档.*生成自动设计输入草稿.*重新运行/);
    assert.match(nodes.get('design-apply-candidate-audit').textContent,
      /当前捕获共用线宽 0\.25 mm：跨层最大默认值，已核对全部层 min\/max/);
    candidateAuditStatusMessage(audit, currentFacts, 'b'.repeat(64));
    assert.doesNotMatch(nodes.get('design-apply-candidate-audit').textContent, /当前捕获共用线宽/);
    assert.equal(nodes.get('design-apply-candidate-audit').className, 'message bad');
  } finally {
    globalThis.document = previousDocument;
  }
});

async function waitFor(predicate, attempts = 100) {
  for (let index = 0; index < attempts; index += 1) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw new Error('Panel did not reach the expected state: ' +
    (panelNodes?.get('runtime-state')?.textContent || 'runtime-unknown') + ' · ' +
    (panelNodes?.get('message')?.textContent || 'message-unknown'));
}

test('routing objective comparison explains estimated length-via tradeoff', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { formatRoutingObjectiveComparison } = await import('./panel.js?routing-objective-summary');
    const balanced = { label: '平衡', lengthMm: '16.485', viaCount: 0, measuredCount: 1, totalCount: 1, status: 'candidate', verification: 'pass' };
    const shorter = { label: '短路径优先', lengthMm: '10.000', viaCount: 2, measuredCount: 1, totalCount: 1, status: 'candidate', verification: 'pass' };
    const summary = formatRoutingObjectiveComparison(balanced, shorter, 'shorter_planar_path');
    assert.match(summary, /平衡：16\.485 mm · 0 vias/);
    assert.match(summary, /短路径优先：10\.000 mm · 2 vias/);
    assert.match(summary, /当前候选：短路径优先/);
    assert.match(summary, /不是原生 DRC/);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('offline design-plan dry-run refuses stale state without creating a download', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  let blobCreationCount = 0;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  URL.createObjectURL = () => { blobCreationCount += 1; return 'blob:dry-run'; };
  URL.revokeObjectURL = () => {};
  try {
    await import('./panel.js?dry-run-export-stale-state');
    await nodes.get('export-design-apply-plan').click();
    assert.equal(blobCreationCount, 0);
    assert.match(nodes.get('design-apply-status').textContent, /没有创建下载文件或写入 EDA/);
    assert.match(nodes.get('design-apply-plan-json').textContent, /未生成任何写回内容/);
  } finally {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel locally reviews a dry-run package without restoring an executable plan', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const taskId = 'dry-run-task-123456';
  const targetSha256 = 'a'.repeat(64);
  const candidateId = 'b'.repeat(64);
  const candidateAudit = { schema: 'pcb-agent/candidate-review/1', task_id: taskId,
    candidate_id: candidateId, eligible: true, reasons: [], target_sha256: targetSha256,
    routing_strategy: 'balanced', constraint_coverage: { status: 'complete', expected: 4, observed: 4 },
    trace_width_review: { schema: 'pcb-agent-trace-width-review/1', status: 'observed', truncated: false,
      nets: [{ net_ref: 'Net 1', requested_mm: '0.1', minimum_mm: '0.2', adopted_mm: '0.2', reason: 'minimum_rule' }] },
    independent_grid_verification: 'pass', candidate_reselection_review: { status: 'accepted',
      result_task_id: taskId, selected_candidate_id: candidateId } };
  const plan = { schema: 'pcb-agent-design-apply-plan/1', target: { target_sha256: targetSha256 },
    candidate_id: candidateId, operations: [{ type: 'track.create' }], operation_count: 1, candidate_audit: candidateAudit };
  const normalizeDigestValues = value => {
    if (typeof value === 'number') return String(value);
    if (Array.isArray(value)) return value.map(normalizeDigestValues);
    if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort()
      .map(key => [key, normalizeDigestValues(value[key])]));
    return value;
  };
  const digestInput = { target: plan.target, candidate_id: plan.candidate_id, operations: plan.operations,
    candidate_audit: plan.candidate_audit };
  plan.plan_sha256 = await sha256Hex(canonicalJson(normalizeDigestValues(digestInput)));
  const candidateReview = { schema: 'pcb-agent-design-apply-dry-run-review/1',
    status: 'accepted_for_dry_run_review', task_ref: taskId.slice(0, 12),
    target_ref: targetSha256.slice(0, 12), candidate_ref: candidateId.slice(0, 12),
    routing_strategy: 'balanced', constraint_coverage: candidateAudit.constraint_coverage,
    independent_grid_verification: 'pass', rejection_reasons: [],
    trace_width_review: candidateAudit.trace_width_review,
    reselection: { status: 'accepted', source_task_ref: 'source-task12',
      result_task_ref: taskId.slice(0, 12), previous_candidate_ref: 'c'.repeat(12),
      requested_candidate_ref: 'd'.repeat(12),
      metrics_before: { route_length_mm: '18.0' }, metrics_after: { route_length_mm: '17.5' },
      deltas: { route_length_mm: '-0.500' } } };
  const envelope = { schema: 'pcb-agent-design-apply-dry-run/1', mode: 'offline_review_only',
    status: 'ready_for_manual_review', task_id: taskId, target_sha256: targetSha256, candidate_id: candidateId,
    plan_sha256: plan.plan_sha256, candidate_review: candidateReview,
    candidate_review_sha256: await sha256Hex(canonicalJson(normalizeDigestValues(candidateReview))),
    native_write_performed: false, plugin_execution_authority: 'none', plan };
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    await import('./panel.js?dry-run-package-read-only-review');
    const fileInput = nodes.get('design-apply-dry-run-file');
    fileInput.files = [{ size: JSON.stringify(envelope).length, text: async () => JSON.stringify(envelope) }];
    await nodes.get('inspect-design-apply-dry-run').click();
    assert.match(nodes.get('design-apply-dry-run-status').textContent, /本地结构与摘要核对/);
    assert.match(nodes.get('design-apply-dry-run-summary').textContent, /18.0 → 17.5 mm/);
    assert.ok(nodes.get('design-apply-dry-run-summary').textContent.includes(
      'Net 1：请求 0.1 / 最小 0.2 → 采用 0.2 mm'));
    assert.match(nodes.get('design-apply-dry-run-summary').textContent, /无 EDA 执行权限|不启用写回/);
    assert.equal(nodes.get('apply-design-candidate').disabled, true);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);
    assert.equal(fileInput.value, '');
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('authentication failure state callback immediately disables the real task controls', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousLocation = globalThis.location;
  const previousNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  const token = 'synthetic-panel-pairing-token-0123456789';
  let copiedOrigin;
  const navigatorFixture = { clipboard: { async writeText(value) { copiedOrigin = value; } } };
  let receive;
  let challenge;
  let sessionKey;
  let tamperTaskResponse = false;
  let responseCounter = 100;
  let socketRegisterCount = 0;
  let socketSendCount = 0;
  const submittedTasks = [];
  const taskStatusRequests = [];
  let exportedBomCostCsv;
  let exportedGeometryJson;
  let exportedHostDiagnostics;
  const cliStatusRequests = [];
  const cliExtensionStatusRequests = [];
  let cliStatusResult = { connected: true, version_match: true, client_version: '4.1.126.e878aa07',
    bridge_version: '4.1.126.e878aa07', mode: 'online' };
  let cliStatusError = null;
  let cliExtensionStatusResult = { recognized: true, dashboard_callback_registered: true,
    session_count: 2, inspected_sessions: 2, complete: true };
  const cliCapabilityRequests = [];
  let cliCapabilityResult = {
    schema_version: 'jlc-eda-cli-capabilities/1',
    source: 'installed_cli_api_reference',
    capabilities: {
      pcb_stackup_read: { documented: true, visibility: 'beta' },
      schematic_bom_export: { documented: true, visibility: 'beta' },
      pcb_bom_export: { documented: true, visibility: 'beta' },
      pcb_net_length_read: { documented: true, visibility: 'public' },
      pcb_netlist_export: { documented: true, visibility: 'beta' },
      schematic_source_component_get: { documented: true, visibility: 'public' },
    },
  };
  const bomCostFixtureResult = {
    order_quantity: 2,
    original: {
      name: 'original', replacement_count: 0, requires_user_confirmation: false,
      total_cost: { status: 'unknown', currency: null, total: null, reason: 'missing_price' },
      items: [{ reference: 'U1', original_part_number: 'MCU-1', selected_part_number: 'MCU-1', package: 'QFN', quantity: 2,
        stock_quantity: null, lead_time_days: null, manufacturing_difficulty: null,
        cost: { status: 'unknown', currency: null, total: null, unit_price: null, reason: 'price_unknown', source: null, updated_at: null, price_break_quantity: null },
        reason: 'current_selection_preserved', requires_user_confirmation: false }],
    },
    economic: {
      name: 'economic', replacement_count: 1, requires_user_confirmation: true,
      total_cost: { status: 'observed', currency: 'CNY', total: '12.50' },
      items: [{ reference: 'U1', original_part_number: 'MCU-1', selected_part_number: 'MCU-2', brand: 'NXP', package: 'QFN', quantity: 2,
        stock_quantity: 100, lead_time_days: 3, manufacturing_difficulty: 1,
        cost: { status: 'observed', currency: 'CNY', total: '12.50', unit_price: '6.25', source: 'user_quote', updated_at: '2026-12-11', price_break_quantity: 10 },
        reason: 'preferred_brand_tiebreak_lowest_cost', requires_user_confirmation: true }],
    },
    stable_supply: { name: 'stable_supply', replacement_count: 0, requires_user_confirmation: false,
      total_cost: { status: 'unknown', currency: null, total: null, reason: 'price_unknown' },
      items: [{ reference: 'U2', original_part_number: 'REG-1', selected_part_number: 'REG-1', brand: 'TI', package: 'SOT-23', quantity: 2,
        stock_quantity: 1000, lead_time_days: 2, manufacturing_difficulty: 1,
        cost: { status: 'unknown', currency: null, total: null, unit_price: null, reason: 'price_unknown', source: null, updated_at: null, price_break_quantity: null },
        reason: 'preferred_brand_tiebreak_best_supply', requires_user_confirmation: false }] },
    budget_assessment: { currency: 'CNY', amount: '20.00', scenarios: {
      original: { status: 'unknown', reason: 'total_cost_unknown' },
      economic: { status: 'within_budget', reason: null },
      stable_supply: { status: 'unknown', reason: 'total_cost_unknown' },
    } },
  };
  const storageValues = new Map();
  let focusedDocumentType = 3;
  let projectUnavailable = false;
  let geometryTrackOrigin = 0;
  let geometryTracks = [];
  let geometryViaX = 21;
  let geometryVias = [];
  let differentialPairRows = [];
  const fixturePad = {
    getState_PrimitiveId: () => 'panel-pad',
    getState_ParentComponentPrimitiveId: () => 'panel-component',
    getState_PadNumber: () => '1',
    getState_Net: () => 'GND',
    getState_Layer: () => 1,
    getState_X: () => 10,
    getState_Y: () => 20,
    getState_Rotation: () => 0,
    getState_Pad: () => ['RECT', 10, 10],
    getState_Hole: () => null,
    getState_PadType: () => 0,
    getState_HoleOffsetX: () => 0,
    getState_HoleOffsetY: () => 0,
    getState_HoleRotation: () => 0,
    getState_Metallization: () => false,
    getState_PrimitiveLock: () => false,
  };
  const fixtureComponent = {
    getState_PrimitiveId: () => 'panel-component',
    getState_Designator: () => 'R1',
    getAllPins: async () => [fixturePad],
  };
  const emitResponse = async (request, status, result) => {
    const response = {
      protocol: 'pcb-agent-ipc/1', kind: 'response',
      message_id: `00000000-0000-0000-0000-${String(responseCounter++).padStart(12, '0')}`,
      in_reply_to: request.message_id, task_id: request.task_id, status, result, auth_mac: null,
    };
    if (sessionKey) response.auth_mac = await responseAuthMac(sessionKey, response);
    if (tamperTaskResponse && request.operation === 'task.submit') response.auth_mac = '0'.repeat(64);
    receive({ data: JSON.stringify(response) });
  };
  const api = {
    sys_Environment: { isOnlineMode: () => true, isHalfOfflineMode: () => false, isOfflineMode: () => false },
    dmt_Project: { async getCurrentProjectInfo() {
      return projectUnavailable ? null : { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' };
    } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return {
      uuid: focusedDocumentType === 3 ? 'panel-pcb' : 'panel-schematic-page',
      documentType: focusedDocumentType, parentProjectUuid: 'panel-project',
    }; } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project',
        schematic: { uuid: 'panel-schematic', page: [{ uuid: 'panel-schematic-page', name: '主控制页' }] },
        pcb: { uuid: 'panel-pcb' } }];
    } },
    sch_PrimitiveComponent: { async getAll() { return []; } },
    sch_Net: { async getCurrentProjectAllNets() { return [{ schematicUuid: 'panel-schematic', nets: [] }]; } },
    pcb_PrimitiveComponent: { async getAll() { return [fixtureComponent]; } },
    pcb_PrimitivePad: { async getAll() { return [fixturePad]; } },
    pcb_Net: { async getAllNets() { return [{ net: 'GND', length: 1 }]; } },
    pcb_PrimitiveLine: { async getAll() { return geometryTracks; } },
    pcb_PrimitiveArc: { async getAll() { return []; } },
    pcb_PrimitiveVia: { async getAll() { return geometryVias; } },
    pcb_PrimitivePolyline: { async getAll() { return [
      {
        getState_PrimitiveId: () => 'outline-preview-rectangle',
        getState_Layer: () => 11,
        getState_Polygon: () => ({ getSource: () => ['R', 10, 20, 30, 40, 0, 0] }),
      },
      {
        getState_PrimitiveId: () => 'outline-preview-curve',
        getState_Layer: () => 11,
        getState_Polygon: () => ({ getSource: () => [0, 0, 'ARC', 90, 10, 10] }),
      },
    ]; } },
    pcb_Layer: { async getAllLayers() { return [
      { id: 1, name: 'Top', type: 'SIGNAL', layerStatus: 1 },
      { id: 2, name: 'Bottom', type: 'SIGNAL', layerStatus: 1 },
    ]; }, async getStackup() { return {
      totalThickness: '1.6', unit: 'mm', layers: [{ layerId: 1, layerName: 'Top', layerType: 'SIGNAL',
        kind: 'copper', material: 'Copper', thickness: '0.035', permittivity: '4.2',
        lossTangent: '0.02', isKeepIsland: false, zIndex: 0 }],
    }; } },
    pcb_Drc: {
      async getAllDifferentialPairs() { return structuredClone(differentialPairRows); },
      async getAllNetClasses() { return [{ name: 'POWER', nets: ['GND'], color: null }]; },
      async getCurrentRuleConfigurationName() { return 'Panel Rules'; },
      async getNetRules() { return [{ type: 'netClass', name: 'POWER', Track: 'WideTracks',
        sub: [{ name: 'GND', Track: 'Default Track' }] },
      { type: 'net', name: 'GND', Track: 'default' }]; },
    },
    pcb_Document: { async getRatlines() { return { items: [], hasMore: false, total: 0 }; } },
    sys_Storage: {
      async getExtensionUserConfig(key) { return structuredClone(storageValues.get(key)); },
      async setExtensionUserConfig(key, value) { storageValues.set(key, structuredClone(value)); return true; },
    },
    sys_WebSocket: {
      register(_id, _uri, messageHandler, connectedHandler) {
        socketRegisterCount += 1;
        receive = messageHandler;
        queueMicrotask(connectedHandler);
      },
      close() {},
      send(_id, data) {
        socketSendCount += 1;
        const request = JSON.parse(data);
        void (async () => {
          if (request.operation === 'session.hello') {
            assert.equal(request.payload.client_version, extensionVersion);
            challenge = {
              protocol: 'pcb-agent-ipc/1',
              challenge_id: '00000000-0000-0000-0000-000000000021',
              session_id: '00000000-0000-0000-0000-000000000022',
              client_nonce: request.payload.client_nonce,
              server_nonce: 'panel_fixture_server_nonce_0123456789', expires_in_ms: 60_000,
            };
            await emitResponse(request, 'challenge', challenge);
          } else if (request.operation === 'session.prove') {
            const message = ['pcb-agent-ipc/1', challenge.challenge_id, challenge.session_id, challenge.client_nonce, challenge.server_nonce].join('\0');
            assert.equal(request.payload.proof, await hmacSha256Hex(token, message));
            sessionKey = await deriveSessionKey(token, message, request.payload.proof);
            await emitResponse(request, 'succeeded', { authenticated: true, session_id: challenge.session_id, protocol: 'pcb-agent-ipc/1', kernel_version: '0.1.0', capabilities: ['model.validate', 'geometry.evaluate', 'bom.cost.optimize', 'design.autoplan', 'routing.ir.plan', 'transport.task_submit_chunked'] });
          } else if (request.operation === 'health.get') {
            await emitResponse(request, 'succeeded', { ready: true, protocol: 'pcb-agent-ipc/1', kernel_version: '0.1.0', capabilities: ['model.validate', 'geometry.evaluate', 'bom.cost.optimize', 'design.autoplan', 'routing.ir.plan', 'transport.task_submit_chunked'] });
          } else if (request.operation === 'eda.status.get') {
            cliStatusRequests.push(request);
            if (cliStatusError) {
              const response = {
                protocol: 'pcb-agent-ipc/1', kind: 'response',
                message_id: `00000000-0000-0000-0000-${String(responseCounter++).padStart(12, '0')}`,
                in_reply_to: request.message_id, task_id: null, status: 'failed',
                error: { code: cliStatusError, retryable: false }, auth_mac: null,
              };
              response.auth_mac = await responseAuthMac(sessionKey, response);
              receive({ data: JSON.stringify(response) });
            } else {
              await emitResponse(request, 'succeeded', cliStatusResult);
            }
          } else if (request.operation === 'eda.extension.status.get') {
            cliExtensionStatusRequests.push(request);
            await emitResponse(request, 'succeeded', cliExtensionStatusResult);
          } else if (request.operation === 'eda.capabilities.get') {
            cliCapabilityRequests.push(request);
            await emitResponse(request, 'succeeded', cliCapabilityResult);
          } else if (request.operation === 'task.submit') {
            submittedTasks.push(request);
            await emitResponse(request, 'accepted', { task_id: request.task_id, status: 'accepted', request_sha256: 'a'.repeat(64) });
          } else if (request.operation === 'task.status') {
            taskStatusRequests.push(request);
            const taskType = submittedTasks.at(-1)?.payload?.task_type;
            const result = taskType === 'bom.cost.optimize'
              ? bomCostFixtureResult
              : taskType === 'design.autoplan' ? {
                status: 'candidate', layout_candidate_count: 2,
                chosen: { routing_status: 'routed', independent_verification_status: 'pass' },
                selected: { independent_verification: { status: 'pass' }, routing: { status: 'routed' } },
                design_writes: 0,
              }
              : taskType === 'model.validate' ? { valid: true, diagnostics: [] }
                : { relation: 'contains', reason: null, scope: 'geometry_only_not_drc' };
            const status = taskType === 'geometry.evaluate' && request.payload.after_sequence === 0
              ? 'running' : 'succeeded';
            const sequence = request.payload.after_sequence + 1;
            await emitResponse(request, 'succeeded', {
              task_id: request.task_id, status,
              events: [{ protocol: 'pcb-agent-ipc/1', kind: 'event', message_id: '00000000-0000-0000-0000-000000000201',
                task_id: request.task_id, sequence, event_type: status, occurred_at: '2026-12-09T00:00:00.000Z', payload: {} }],
              last_sequence: sequence,
              ...(status === 'succeeded' ? { result, result_sha256: await sha256Hex(canonicalJson(result)) } : {}),
            });
          }
        })().catch(error => receive({ data: JSON.stringify({ in_reply_to: request.message_id, error: error.message }) }));
      },
    },
  };

  globalThis.document = panelDocument(nodes);
  globalThis.eda = api;
  globalThis.location = { origin: 'https://extension.example' };
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: navigatorFixture });
  URL.createObjectURL = blob => {
    if (blob.type === 'text/csv;charset=utf-8') exportedBomCostCsv = blob.arrayBuffer();
    if (blob.type === 'application/json') {
      exportedGeometryJson = blob.text();
      exportedHostDiagnostics = exportedGeometryJson.then(text =>
        JSON.parse(text).schema_version === 'pcb-agent-host-diagnostics/2' ? text : null);
    }
    return 'blob:panel-test-export';
  };
  URL.revokeObjectURL = () => {};
  try {
    const panel = await import('./panel.js');
    importedPanel = panel;
    panelNodes = nodes;
    await waitFor(() => nodes.get('runtime-state').textContent === '等待读取');
    assert.match(nodes.get('isolated-copy-diagnostic-summary').textContent,
      /隔离导入：尚未开始.*运行时模块契约：resolved/);
    await nodes.get('refresh').click();
    await waitFor(() => ['已读取', '读取失败'].includes(nodes.get('runtime-state').textContent));
    assert.equal(nodes.get('runtime-state').textContent, '已读取', nodes.get('message').textContent);
    assert.match(deepText(nodes.get('net-inventory')), /显式 Net-class 成员：POWER.*规则尺寸未推断/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /Net 规则引用：1 个类、1 个独立 Net、1 条类成员；覆盖部分/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /Track：WideTracks/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /当前配置：Panel Rules/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /保守全局路由规则：线宽：未知.*自动路由门槛保持关闭/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /板边净空：未知/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /过孔钻孔：未知（制造规则未闭合）/);
    assert.match(deepText(nodes.get('net-rule-inventory')), /成员 Net · GND：.*Track Default Track/);
    assert.match(nodes.get('net-browser-count').textContent, /显式 Net-class 1 个 \/ 1 条成员关系/);
    await waitFor(() => nodes.get('isolated-copy-status').textContent.includes('模式为在线'));
    assert.equal(nodes.get('prepare-isolated-copy').disabled, true);
    assert.equal(nodes.get('apply-freerouting-candidate').disabled, true);
    assert.equal(nodes.get('apply-freerouting-candidate').listeners.has('click'), true);
    assert.match(nodes.get('isolated-copy-status').textContent, /离线模式.*不会切换全局模式/);
    projectUnavailable = true;
    await nodes.get('refresh').click();
    assert.equal(nodes.get('message').textContent, '请先在嘉立创 EDA 中打开工程，再点击“读取当前文档”重试。');
    assert.equal(nodes.get('runtime-state').textContent, '读取失败');
    projectUnavailable = false;
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    assert.equal(nodes.get('board-outline-preview').children.length, 1);
    assert.equal(nodes.get('board-outline-preview').children[0].getAttribute('d'),
      'M 10 20 L 40 20 L 40 60 L 10 60 Z');
    assert.match(nodes.get('board-outline-preview-status').textContent, /显示 1 \/ 2.*跳过 1/);
    assert.equal(nodes.get('kernel-origin').textContent, 'https://extension.example');
    await nodes.get('copy-kernel-origin').click();
    assert.equal(copiedOrigin, 'https://extension.example');
    assert.match(nodes.get('kernel-origin-copy-message').textContent, /已复制/);
    navigatorFixture.clipboard.writeText = async () => { throw new Error('clipboard_denied'); };
    await nodes.get('copy-kernel-origin').click();
    assert.match(nodes.get('kernel-origin-copy-message').textContent, /无法写入剪贴板.*手动复制/);
    assert.equal(nodes.get('kernel-origin').textContent, 'https://extension.example', 'The displayed Origin remains available for manual copying.');
    navigatorFixture.clipboard = undefined;
    await nodes.get('copy-kernel-origin').click();
    assert.match(nodes.get('kernel-origin-copy-message').textContent, /剪贴板 API 不可用.*手动复制/);
    assert.match(nodes.get('physical-stackup-note').textContent, /Beta API 原值 · 总厚度 1\.6 mm · 图层 1/);
    assert.match(nodes.get('physical-stackup-layers').children[0].textContent, /名称 Top.*厚度 0\.035.*介电常数 4\.2.*zIndex 0/);
    assert.match(nodes.get('physical-stackup-layers').children[0].textContent,
      /介电常数 4\.2（API 类型 string）.*损耗角正切 0\.02（API 类型 string）/);
    assert.equal(nodes.get('run-host-diagnostics').disabled, false,
      'Read-only host preflight is available before kernel authentication.');
    await nodes.get('run-host-diagnostics').click();
    const preflightDiagnostics = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.equal(preflightDiagnostics.status, 'partial');
    assert.equal(preflightDiagnostics.kernel.authenticated, false);
    assert.deepEqual(preflightDiagnostics.cli, { status: 'unknown', reason: 'kernel_not_authenticated' });
    assert.deepEqual(preflightDiagnostics.extension_registry,
      { status: 'unknown', reason: 'kernel_not_authenticated' });
    assert.equal(preflightDiagnostics.current_project_capture.status, 'observed');
    assert.equal(socketSendCount, 0, 'Preflight performs no kernel IPC requests.');
    await nodes.get('export-host-diagnostics').click();
    assert.deepEqual(JSON.parse(await exportedHostDiagnostics), preflightDiagnostics,
      'Unauthenticated preflight can be exported as the same sanitized receipt.');
    assert.equal(nodes.get('submit-ir').disabled, true);
    assert.equal(nodes.get('submit-bom-cost').disabled, true,
      'BOM cost optimizer is restricted to a focused schematic page.');
    assert.equal(nodes.get('query-cli-extension-status').disabled, true,
      'CLI extension diagnostics require an authenticated kernel connection.');
    assert.equal(nodes.get('query-cli-capabilities').disabled, true,
      'CLI capability documentation requires an authenticated kernel connection.');
    nodes.get('pairing-token').value = 'short';
    await nodes.get('connect-kernel').click();
    assert.match(nodes.get('kernel-message').textContent, /至少需要 32 个字符/);
    assert.equal(nodes.get('kernel-state').textContent, '未连接');
    assert.equal(nodes.get('pairing-token').value, 'short', 'Rejected short input remains available for correction.');
    assert.equal(socketRegisterCount, 0, 'Short pairing tokens must be rejected before WebSocket registration.');
    assert.equal(socketSendCount, 0, 'Short pairing tokens must not send kernel protocol messages.');
    const websocketApi = api.sys_WebSocket;
    api.sys_WebSocket = undefined;
    const completeToken = 'x'.repeat(32);
    nodes.get('pairing-token').value = completeToken;
    await nodes.get('connect-kernel').click();
    assert.equal(nodes.get('kernel-state').textContent, '未连接');
    assert.match(nodes.get('kernel-message').textContent, /未提供 WebSocket 扩展 API.*客户端版本和外部交互权限/);
    assert.equal(nodes.get('pairing-token').value, completeToken, 'A preflight failure preserves the pairing code.');
    assert.equal(socketRegisterCount, 0, 'A missing WebSocket API must fail before registration.');
    assert.equal(socketSendCount, 0, 'A missing WebSocket API must send no IPC messages.');
    api.sys_WebSocket = websocketApi;
    projectUnavailable = true;
    await nodes.get('refresh').click();
    nodes.get('pairing-token').value = token;
    const pairOnKey = nodes.get('pairing-token').listeners.get('keydown');
    const pairing = pairOnKey({ key: 'Enter', preventDefault() {} });
    assert.equal(nodes.get('kernel-state').textContent, '连接中');
    assert.equal(nodes.get('connect-kernel').disabled, true);
    assert.equal(nodes.get('pairing-token').disabled, true);
    await nodes.get('connect-kernel').click();
    await pairing;
    assert.equal(socketRegisterCount, 1);
    assert.equal(nodes.get('connect-kernel').disabled, true);
    assert.equal(nodes.get('disconnect-kernel').disabled, false);
    await nodes.get('connect-kernel').click();
    assert.equal(nodes.get('kernel-state').textContent, '已认证');
    assert.equal(nodes.get('pairing-token').value, '');
    assert.equal(nodes.get('submit-ir').disabled, true, 'Pairing without a project must not enable model tasks.');
    assert.equal(nodes.get('submit-geometry').disabled, true);
    assert.equal(nodes.get('submit-bom-cost').disabled, true);
    assert.equal(nodes.get('query-eda-cli-status').disabled, false);
    assert.equal(nodes.get('query-cli-extension-status').disabled, false);
    assert.equal(nodes.get('run-host-diagnostics').disabled, false);
    assert.equal(nodes.get('query-cli-capabilities').disabled, false);
    await nodes.get('run-host-diagnostics').click();
    const connectedWithoutCapture = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.equal(connectedWithoutCapture.host_transport.status, 'connected');
    assert.equal(connectedWithoutCapture.current_project_capture.status, 'unavailable');
    assert.match(nodes.get('host-diagnostics-message').textContent, /先在 EDA 打开并选中工程，再刷新当前文档只读捕获/);
    projectUnavailable = false;
    await nodes.get('refresh').click();
    nodes.get('routing-ir-grid-pitch').value = '0.25';
    nodes.get('routing-ir-rules').value = '{}';
    nodes.get('routing-ir-grid-pitch').listeners.get('input')?.();
    nodes.get('routing-ir-rules').listeners.get('input')?.();
    assert.equal(nodes.get('submit-ir').disabled, false);
    assert.equal(nodes.get('submit-geometry').disabled, false);
    assert.equal(nodes.get('submit-routing-ir').disabled, false);
    assert.equal(nodes.get('prepare-autodesign-input').disabled, false);
    for (const option of nodes.get('autodesign-allowed-layers').children) option.selected = true;
    nodes.get('autodesign-grid-pitch').value = '0.2';
    nodes.get('autodesign-via-budget').value = '0';
    await nodes.get('prepare-autodesign-input').click();
    const designDraft = JSON.parse(nodes.get('autodesign-input').value);
    assert.equal(designDraft.grid_pitch_mm, '0.2');
    assert.ok(Object.keys(designDraft.rules.allowed_layers_by_net).length > 0);
    assert.ok(Object.values(designDraft.rules.max_vias_by_net).every(value => value === 0));
    assert.match(nodes.get('autodesign-input-helper-status').textContent, /尚未提交/);
    assert.ok(nodes.get('autodesign-input-helper-status').textContent.includes('板边距 edge_clearance_mm 仍需用户提供带来源的硬规则'));
    const firstCapturedNet = Object.keys(designDraft.rules.max_vias_by_net)[0];
    designDraft.rules.max_vias_by_net[firstCapturedNet] = 3;
    for (const option of nodes.get('autodesign-allowed-layers').children) option.selected = false;
    nodes.get('autodesign-input').value = JSON.stringify(designDraft);
    await nodes.get('prepare-autodesign-input').click();
    const mergedDesignDraft = JSON.parse(nodes.get('autodesign-input').value);
    assert.equal(mergedDesignDraft.rules.max_vias_by_net[firstCapturedNet], 3,
      'Draft generation preserves explicit per-Net budgets.');
    assert.deepEqual(mergedDesignDraft.rules.allowed_layers_by_net[firstCapturedNet],
      designDraft.rules.allowed_layers_by_net[firstCapturedNet],
      'Complete per-Net layer policies do not require a redundant global layer selection.');
    assert.match(nodes.get('autodesign-input-helper-status').textContent, /未变化的手工规则保留/);
    const malformedDesignDraft = { ...mergedDesignDraft, rules: { ...mergedDesignDraft.rules, allowed_layers_by_net: null } };
    nodes.get('autodesign-input').value = JSON.stringify(malformedDesignDraft);
    await nodes.get('prepare-autodesign-input').click();
    assert.deepEqual(JSON.parse(nodes.get('autodesign-input').value), malformedDesignDraft,
      'Malformed existing policy JSON must not be silently replaced.');
    assert.match(nodes.get('autodesign-input-helper-status').textContent, /未覆盖草稿/);
    const previousSubmitInput = ModelValidationTasks.prototype.submitInput;
    const routingInputs = [];
    const autodesignInputs = [];
    try {
      differentialPairRows = [{ name: 'USB-A', positiveNet: 'USB_A_P', negativeNet: 'USB_A_N' }];
      await nodes.get('refresh').click();
      assert.ok(nodes.get('routing-ir-differential-pair-guide').textContent.includes(
        '中心距/容差是用户按已确认规则显式提供，Pair/Net 名称不用于推导'));
      nodes.get('routing-ir-differential-pair-rules').value = JSON.stringify({
        'differential-pair:0': { pair_spacing_mm: '0.20', pair_spacing_tolerance_mm: '0.02' },
      });
      nodes.get('routing-ir-differential-pair-rules').listeners.get('input')?.();
      differentialPairRows = [{ name: 'USB-A', positiveNet: 'USB_A_P', negativeNet: 'USB_A_N' }];
      await nodes.get('refresh').click();
      const submissionsBeforeStaleRules = submittedTasks.length;
      await nodes.get('submit-routing-ir').click();
      assert.equal(submittedTasks.length, submissionsBeforeStaleRules,
        'Rules entered for an earlier capture must not reach the kernel after refresh.');
      assert.match(nodes.get('routing-ir-result').textContent, /来自旧 PCB 捕获/);
      assert.match(nodes.get('routing-ir-differential-pair-guide').textContent, /来自旧捕获/);

      nodes.get('routing-ir-differential-pair-rules').value = JSON.stringify({
        'differential-pair:0': { pair_spacing_mm: '0.25', pair_spacing_tolerance_mm: '0.01' },
      });
      nodes.get('routing-ir-differential-pair-rules').listeners.get('input')?.();
      ModelValidationTasks.prototype.submitInput = async function (snapshot, taskType, buildInput) {
        assert.ok(['routing.ir.plan', 'design.autoplan'].includes(taskType));
        const fresh = await this.capture();
        this.onCapture(fresh);
        const { targetForSnapshot } = await import('./ipc.js');
        const built = await buildInput(fresh, await targetForSnapshot(fresh));
        if (taskType === 'routing.ir.plan') routingInputs.push(built);
        else autodesignInputs.push(built);
        return { taskId: 'panel-differential-pair-task', taskType, status: 'accepted' };
      };
      await nodes.get('submit-routing-ir').click();
      assert.ok(routingInputs[0], 'Expected a fresh routing request; ' + nodes.get('routing-ir-result').textContent);
      assert.deepEqual(routingInputs[0].differential_pair_rules, {
        'differential-pair:0': { pair_spacing_mm: '0.25', pair_spacing_tolerance_mm: '0.01' },
      }, 'Only the newly confirmed rules for the current captured pair inventory are submitted.');
      nodes.get('autodesign-input').value = JSON.stringify({ pcb_ir: {}, rules: {} });
      nodes.get('autodesign-input').listeners.get('input')?.();
      await nodes.get('submit-autodesign').click();
      assert.ok(autodesignInputs[0], 'Expected a fresh autoplan request; ' + nodes.get('autodesign-result').textContent);
      assert.deepEqual(autodesignInputs[0].rules.differential_pair_rules, {
        'differential-pair:0': { pair_spacing_mm: '0.25', pair_spacing_tolerance_mm: '0.01' },
      }, 'PCB-IR autodesign forwards the same current-capture-bound pair rules.');
      nodes.get('autodesign-input').value = '';
      nodes.get('autodesign-input').listeners.get('input')?.();
      nodes.get('routing-ir-differential-pair-rules').value = '{}';
      nodes.get('routing-ir-differential-pair-rules').listeners.get('input')?.();
      differentialPairRows = [];
      await nodes.get('refresh').click();
      const incrementalTaskCount = submittedTasks.length;
      nodes.get('routing-ir-retry-pitches').value = '0.125,0.25,0.5';
      await nodes.get('submit-incremental-route').click();
      assert.equal(submittedTasks.length, incrementalTaskCount,
        'An empty native ratline inventory must not submit an incremental design task.');
      assert.match(nodes.get('autodesign-result').textContent, /不能安全用于增量路由/);
    } finally {
      ModelValidationTasks.prototype.submitInput = previousSubmitInput;
    }
    const taskCountBeforeUnverifiedRatlines = submittedTasks.length;
    nodes.get('routing-ir-ratline-only').checked = true;
    nodes.get('routing-ir-rules').value = '{}';
    await nodes.get('submit-routing-ir').click();
    assert.equal(submittedTasks.length, taskCountBeforeUnverifiedRatlines,
      'No increment-only routing task is submitted until a complete same-target ratline capture exists.');
    assert.match(nodes.get('routing-ir-result').textContent, /需要先完整读取当前 PCB 原生飞线/);
    await nodes.get('submit-routing-ir-retry').click();
    assert.match(nodes.get('routing-ir-result').textContent, /增量路由重试需要先完整读取当前 PCB 原生飞线/);
    nodes.get('routing-ir-ratline-only').checked = false;
    assert.equal(nodes.get('submit-autodesign').disabled, true,
      'Automatic design remains unavailable until the caller supplies explicit geometry and routing facts.');
    assert.equal(nodes.get('refresh-task').disabled, true);
    assert.equal(nodes.get('query-cli-extension-status').disabled, false);
    assert.equal(nodes.get('query-cli-capabilities').disabled, false);

    await nodes.get('query-eda-cli-status').click();
    assert.equal(nodes.get('eda-cli-connected').textContent, '已连接');
    assert.equal(nodes.get('eda-cli-version-match').textContent, '匹配');
    assert.equal(nodes.get('eda-cli-client-version').textContent, '4.1.126.e878aa07');
    assert.equal(nodes.get('eda-cli-bridge-version').textContent, '4.1.126.e878aa07');
    assert.equal(nodes.get('eda-cli-mode').textContent, '在线');
    assert.match(nodes.get('eda-cli-status-message').textContent, /不证明当前 IFrame 与工程身份绑定/);
    assert.equal(cliStatusRequests[0].operation, 'eda.status.get');
    assert.deepEqual(cliStatusRequests[0].payload, {});
    assert.equal(cliStatusRequests[0].target, null);
    assert.equal(cliStatusRequests[0].task_id, null);
    cliStatusResult = { connected: false, version_match: false, client_version: null, bridge_version: null, mode: 'unknown' };
    await nodes.get('query-eda-cli-status').click();
    assert.equal(nodes.get('eda-cli-connected').textContent, '未连接');
    assert.equal(nodes.get('eda-cli-version-match').textContent, '不匹配');
    assert.equal(nodes.get('eda-cli-client-version').textContent, '未知');
    assert.equal(nodes.get('eda-cli-mode').textContent, '未知');
    cliStatusError = 'eda_cli_unavailable';
    await nodes.get('query-eda-cli-status').click();
    assert.match(nodes.get('eda-cli-status-message').textContent, /查询失败.*eda_cli_unavailable.*状态保持未知/);
    assert.equal(nodes.get('eda-cli-connected').textContent, '未知');
    assert.equal(nodes.get('eda-cli-bridge-version').textContent, '未知');

    const queryCliExtensionStatus = nodes.get('query-cli-extension-status');
    await queryCliExtensionStatus.click();
    assert.equal(nodes.get('cli-extension-recognition').textContent, 'CLI 发现 PCB-Agent 扩展注册项');
    assert.equal(nodes.get('cli-dashboard-callback').textContent, '已注册');
    assert.equal(nodes.get('cli-extension-next-step').textContent, '确认面板 → host-check');
    assert.match(nodes.get('cli-extension-status-message').textContent,
      /已检查 2 \/ 2 个 CLI 会话（总清单包括已关闭会话），检查完整/);
    assert.match(nodes.get('cli-extension-status-message').textContent,
      /回调注册不证明菜单可见或可点击，也不证明面板正在运行/);
    assert.match(nodes.get('cli-extension-status-message').textContent,
      /确认 EDA 菜单和面板实际显示，再运行 host-check/);
    assert.equal(cliExtensionStatusRequests[0].operation, 'eda.extension.status.get');
    assert.deepEqual(cliExtensionStatusRequests[0].payload, {});
    assert.equal(cliExtensionStatusRequests[0].target, null);
    assert.equal(cliExtensionStatusRequests[0].task_id, null);
    cliExtensionStatusResult = { recognized: false, dashboard_callback_registered: false,
      session_count: 2, inspected_sessions: 1, complete: true };
    await queryCliExtensionStatus.click();
    assert.equal(nodes.get('cli-extension-recognition').textContent, 'CLI 未发现 PCB-Agent 扩展注册项');
    assert.equal(nodes.get('cli-dashboard-callback').textContent, '未注册');
    assert.equal(nodes.get('cli-extension-next-step').textContent, '开发热推送/首次导入 → panel-check');
    assert.match(nodes.get('cli-extension-status-message').textContent,
      /开发期间先在仓库 extension 目录运行 npm run dev.*只有首次安装、入口\/权限变化或正式验收才在 EDA 扩展管理器导入 \.eext.*重跑 panel-check.*不要运行 open-panel/);
    assert.match(nodes.get('cli-extension-status-message').textContent,
      /已检查 1 \/ 2 个 CLI 会话（总清单包括已关闭会话），检查完整/);
    cliExtensionStatusResult = { recognized: false, dashboard_callback_registered: null,
      session_count: 2, inspected_sessions: 1, complete: true };
    await queryCliExtensionStatus.click();
    assert.equal(nodes.get('cli-dashboard-callback').textContent, '未知',
      'A null callback registration value stays unknown even after a complete scan.');
    assert.equal(nodes.get('cli-extension-next-step').textContent, '打开用户窗口 → panel-check');
    cliExtensionStatusResult = { recognized: false, dashboard_callback_registered: true,
      session_count: 2, inspected_sessions: 1, complete: false };
    await queryCliExtensionStatus.click();
    assert.equal(nodes.get('cli-extension-recognition').textContent, '未知',
      'An incomplete scan cannot claim the extension is not registered.');
    assert.equal(nodes.get('cli-dashboard-callback').textContent, '未知',
      'An incomplete scan cannot report Dashboard callback registration.');
    assert.match(nodes.get('cli-extension-status-message').textContent,
      /已检查 1 \/ 2 个 CLI 会话（总清单包括已关闭会话），检查不完整/);
    cliExtensionStatusResult = { recognized: false, dashboard_callback_registered: false,
      session_count: 2, inspected_sessions: 1,
      complete: false, private_path: 'C:/private/project.eprj3' };
    await queryCliExtensionStatus.click();
    assert.equal(nodes.get('cli-extension-recognition').textContent, '未知');
    assert.match(nodes.get('cli-extension-status-message').textContent, /cli_extension_status_response_invalid/);
    assert.doesNotMatch(nodes.get('cli-extension-status-message').textContent, /private|project\.eprj3/,
      'Unexpected private fields are rejected and never displayed.');

    cliStatusError = null;
    cliStatusResult = { connected: true, version_match: true, client_version: '4.1.126.e878aa07',
      bridge_version: '4.1.126.e878aa07', mode: 'online' };
    cliExtensionStatusResult = { recognized: true, dashboard_callback_registered: true,
      session_count: 2, inspected_sessions: 2, complete: true };
    await nodes.get('run-host-diagnostics').click();
    let hostDiagnostics = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.equal(hostDiagnostics.schema_version, 'pcb-agent-host-diagnostics/2');
    assert.equal(hostDiagnostics.status, 'complete', JSON.stringify(hostDiagnostics));
    assert.equal(hostDiagnostics.panel.active, true);
    assert.deepEqual(hostDiagnostics.run_mode, { status: 'observed', mode: 'online' });
    api.sys_Environment.isOnlineMode = () => false;
    api.sys_Environment.isHalfOfflineMode = () => true;
    await nodes.get('run-host-diagnostics').click();
    hostDiagnostics = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.deepEqual(hostDiagnostics.run_mode, { status: 'observed', mode: 'half_offline' });
    assert.match(nodes.get('host-diagnostics-message').textContent, /运行模式 半离线/);
    api.sys_Environment.isOnlineMode = () => true;
    api.sys_Environment.isHalfOfflineMode = () => false;
    assert.equal(hostDiagnostics.kernel.authenticated, true);
    assert.deepEqual(hostDiagnostics.host_transport, {
      status: 'connected', transport: 'SYS_WebSocket', evidence: 'authenticated_kernel_roundtrip',
    });
    assert.equal(hostDiagnostics.cli.connected, true);
    assert.equal(hostDiagnostics.extension_registry.recognized, true);
    assert.equal(hostDiagnostics.current_project_capture.status, 'observed');
    assert.equal(hostDiagnostics.current_project_capture.document_type, 'pcb');
    assert.equal(hostDiagnostics.current_project_capture.statistics.components.count, 1);
    assert.equal(hostDiagnostics.design_writes, 0);
    assert.equal(hostDiagnostics.identity_authenticated, false);
    assert.match(nodes.get('host-diagnostics-message').textContent, /核对当前文档只读摘要.*不认证工程身份，设计写入仍保持关闭/);
    assert.doesNotMatch(nodes.get('host-diagnostics-result').textContent, /panel-project|panel-pcb|Panel Fixture/,
      'The diagnostic report must omit project identifiers and names.');

    const authenticatedWebsocketApi = api.sys_WebSocket;
    api.sys_WebSocket = { send: authenticatedWebsocketApi.send, close: authenticatedWebsocketApi.close };
    await nodes.get('run-host-diagnostics').click();
    const unavailableTransport = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.equal(unavailableTransport.host_transport.status, 'unavailable');
    assert.equal(unavailableTransport.kernel.authenticated, true,
      'A missing host WebSocket registration method remains distinguishable from the authenticated kernel state.');

    globalThis.eda = new Proxy(api, {
      get(target, key, receiver) {
        if (key === 'sys_WebSocket') throw new Error('synthetic_transport_probe_failure');
        return Reflect.get(target, key, receiver);
      },
    });
    await nodes.get('run-host-diagnostics').click();
    const unknownTransport = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.equal(unknownTransport.host_transport.status, 'unknown');
    assert.doesNotMatch(JSON.stringify(unknownTransport), /synthetic_transport_probe_failure/,
      'Raw host exceptions are not copied into the diagnostic receipt.');

    globalThis.eda = api;
    api.sys_WebSocket = authenticatedWebsocketApi;
    await nodes.get('run-host-diagnostics').click();
    hostDiagnostics = JSON.parse(nodes.get('host-diagnostics-result').textContent);
    assert.equal(hostDiagnostics.host_transport.status, 'connected');
    await nodes.get('export-host-diagnostics').click();
    const exportedDiagnostics = JSON.parse(await exportedHostDiagnostics);
    assert.deepEqual(exportedDiagnostics, hostDiagnostics);
    const diagnosticDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-host-diagnostics.json');
    assert.ok(diagnosticDownload);
    assert.equal(diagnosticDownload.clickCount, 1);

    const queryCliCapabilities = nodes.get('query-cli-capabilities');
    await queryCliCapabilities.click();
    assert.equal(cliCapabilityRequests[0].operation, 'eda.capabilities.get');
    assert.deepEqual(cliCapabilityRequests[0].payload, {});
    assert.equal(cliCapabilityRequests[0].target, null);
    assert.equal(cliCapabilityRequests[0].task_id, null);
    assert.equal(nodes.get('cli-capabilities-list').children.length, 6);
    assert.match(nodes.get('cli-capabilities-list').children.find(item => item.textContent.includes('读取 PCB 物理叠层')).textContent,
      /读取 PCB 物理叠层 · Beta/);
    assert.match(nodes.get('cli-capabilities-list').children.find(item => item.textContent.includes('读取 PCB Net 长度')).textContent,
      /读取 PCB Net 长度 · 公开/);
    assert.match(nodes.get('cli-capabilities-list').children.find(item => item.textContent.includes('读取原理图 Source 器件')).textContent,
      /读取原理图 Source 器件 · 公开/);
    assert.match(nodes.get('cli-capabilities-status').textContent,
      /安装端 API 文档记录.*尚未在真实工程调用验证.*不证明当前 IFrame 工程身份或授权 EDA 写入/);
    assert.doesNotMatch(deepText(nodes.get('cli-capabilities-list')), /getStackup|SCH_ManufactureData|private|project\.eprj3/,
      'The panel exposes only fixed capability labels and visibility, not raw documentation or project identities.');
    cliCapabilityResult = { ...cliCapabilityResult, private_path: 'C:/private/project.eprj3' };
    await queryCliCapabilities.click();
    assert.equal(nodes.get('cli-capabilities-list').children.length, 0);
    assert.match(nodes.get('cli-capabilities-status').textContent, /cli_capabilities_response_invalid/);
    assert.doesNotMatch(nodes.get('cli-capabilities-status').textContent, /private|project\.eprj3/);
    cliCapabilityResult = {
      schema_version: 'jlc-eda-cli-capabilities/1',
      source: 'installed_cli_api_reference',
      capabilities: {
        pcb_stackup_read: { documented: true, visibility: 'beta' },
        schematic_bom_export: { documented: true, visibility: 'beta' },
        pcb_bom_export: { documented: true, visibility: 'beta' },
        pcb_net_length_read: { documented: true, visibility: 'public' },
        pcb_netlist_export: { documented: true, visibility: 'beta' },
        schematic_source_component_get: { documented: true, visibility: 'public' },
      },
    };

    geometryTracks = ['a', 'b'].map((suffix, index) => ({
      getState_PrimitiveId: () => `panel-track-${suffix}`,
      getState_Net: () => 'GND',
      getState_Layer: () => 1,
      getState_StartX: () => geometryTrackOrigin + index * 10 + 1,
      getState_StartY: () => 2,
      getState_EndX: () => geometryTrackOrigin + index * 10 + 3,
      getState_EndY: () => 4,
      getState_LineWidth: () => 0.2,
    }));
    geometryVias = [{
      getState_PrimitiveId: () => 'panel-via', getState_Net: () => 'GND',
      getState_X: () => geometryViaX, getState_Y: () => 2,
      getState_Diameter: () => 0.6, getState_HoleDiameter: () => 0.3,
    }];
    nodes.get('geometry-input').value = JSON.stringify({
      operation: 'relation', context: { board_id: 'sample', frame_id: 'board', unit: 'mm' },
      precision: { quantum: '0.001', tolerance: '0', uncertainty: '0' },
      a: { kind: 'capsule', start: ['2', '5'], end: ['8', '5'], radius: '1' },
      b: { kind: 'polygon', outer: [['0', '0'], ['10', '0'], ['10', '10'], ['0', '10']], holes: [] },
    });
    await nodes.get('preview-ir').click();
    nodes.get('geometry-track-a').value = 'panel-track-a';
    nodes.get('geometry-track-b').value = 'panel-via';
    nodes.get('geometry-track-a').listeners.get('change')();
    nodes.get('geometry-track-b').listeners.get('change')();
    await nodes.get('load-captured-tracks').click();
    assert.deepEqual(JSON.parse(nodes.get('geometry-input').value).b,
      { kind: 'circle', center: ['21', '2'], radius: '0.3' });
    geometryTrackOrigin = 100;
    geometryViaX = 200;
    await nodes.get('submit-geometry').click();
    assert.equal(submittedTasks.length, 1, nodes.get('geometry-result').textContent);
    assert.equal(submittedTasks[0].payload.task_type, 'geometry.evaluate');
    assert.equal(submittedTasks[0].payload.input.context.board_id, 'panel-project/panel-schematic/panel-pcb');
    assert.deepEqual(submittedTasks[0].payload.input.a.start, ['101', '2'],
      'Captured geometry is reread from the current PCB before the task is submitted.');
    assert.deepEqual(submittedTasks[0].payload.input.b,
      { kind: 'circle', center: ['200', '2'], radius: '0.3' },
      'The via is reread before submission; only its outer circle participates, without inferring hole or layers.');
    assert.deepEqual(JSON.parse(nodes.get('geometry-input').value), submittedTasks[0].payload.input,
      'The input and preview use the same fresh geometry that was submitted.');
    assert.equal(nodes.get('geometry-track-a').value, '', 'The fresh read clears the old captured-object selection.');
    assert.match(nodes.get('geometry-captured-tracks-status').textContent, /已载入的几何 JSON 不再绑定捕获对象/);
    assert.equal(nodes.get('export-geometry-result').disabled, true, 'An accepted task has no exportable geometry result yet.');
    assert.match(nodes.get('task-auto-refresh-status').textContent, /每秒自动读取/);
    await waitFor(() => nodes.get('task-conclusion').textContent === '几何关系：contains', 300);
    assert.equal(taskStatusRequests.length, 2, 'The panel polls through running to the final geometry result without manual refresh.');
    assert.deepEqual(taskStatusRequests.map(request => request.payload.after_sequence), [0, 1]);
    assert.match(nodes.get('task-auto-refresh-status').textContent, /任务已结束，自动刷新已停止/);
    assert.equal(nodes.get('task-conclusion').textContent, '几何关系：contains');
    assert.equal(JSON.parse(nodes.get('geometry-result').textContent).scope, 'geometry_only_not_drc');
    nodes.get('geometry-input').value = '{"edited_after_submission":true}';
    assert.equal(nodes.get('export-geometry-result').disabled, false);
    await nodes.get('export-geometry-result').click();
    const geometryReport = JSON.parse(await exportedGeometryJson);
    assert.deepEqual(geometryReport, {
      schema_version: 'pcb-agent-geometry-result/1',
      task_id: submittedTasks[0].task_id,
      status: 'succeeded',
      input: submittedTasks[0].payload.input,
      captured_at: geometryReport.captured_at,
      result: { relation: 'contains', reason: null, scope: 'geometry_only_not_drc' },
      error: null,
      scope: 'geometry_only_not_drc',
    }, 'The report preserves the exact submitted input even after the textarea is edited.');
    assert.match(geometryReport.captured_at, /^\d{4}-\d{2}-\d{2}T/);
    assert.ok(globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-geometry-result.json' && element.clickCount === 1));

    focusedDocumentType = 1;
    await nodes.get('refresh').click();
    assert.equal(nodes.get('board-outline-preview').children.length, 0,
      'Switching to a schematic clears the previous PCB outline.');
    const bomCostInput = nodes.get('bom-cost-input');
    const exportBomCostInputCsv = nodes.get('export-bom-cost-input-csv');
    assert.equal(exportBomCostInputCsv.disabled, true,
      'An empty initial draft cannot be exported.');
    bomCostInput.value = '{';
    bomCostInput.listeners.get('input')();
    assert.equal(exportBomCostInputCsv.disabled, true,
      'Invalid JSON cannot be exported.');
    bomCostInput.value = JSON.stringify({
      order_quantity: 2,
      currency: 'CNY',
      budget: { currency: 'CNY', amount: '15.00' },
      preferred_brands: ['NXP'],
      lines: [{
        reference: 'U1', original_part_number: 'MCU-1', quantity_per_board: 1, package: 'QFN',
        candidates: [
          { part_number: 'MCU-1', package: 'QFN', electrical_compatible: true, package_compatible: true,
            temperature_ok: true, power_ok: true, manufacturing_ok: true,
            price: { status: 'unknown', reason: 'no_quote' }, stock_quantity: null, lead_time_days: null },
          { part_number: 'MCU-2', package: 'QFN', electrical_compatible: true, package_compatible: true,
            temperature_ok: true, power_ok: true, manufacturing_ok: true,
            price: { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '6.25', source: 'user_quote', updated_at: '2026-12-11' },
            stock_quantity: 100, lead_time_days: 3, manufacturing_difficulty: 1 },
        ],
      }],
    });
    bomCostInput.listeners.get('input')();
    assert.equal(exportBomCostInputCsv.disabled, false,
      'A valid draft with at least one BOM row enables input CSV export.');
    nodes.get('bom-budget-currency').value = 'CNY';
    nodes.get('bom-budget-amount').value = '15.00';
    for (const [id, value] of Object.entries({
      'bom-price-reference': 'U1', 'bom-price-part-number': 'MCU-2', 'bom-price-status': 'observed',
      'bom-price-currency': 'CNY', 'bom-price-tier': '10', 'bom-price-unit': '6.25',
      'bom-price-source': 'user_quote', 'bom-price-updated': '2026-12-11',
      'bom-manufacturing-difficulty': '3',
    })) nodes.get(id).value = value;
    await nodes.get('apply-bom-price').click();
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates[1].manufacturing_difficulty, 3);
    assert.match(nodes.get('bom-price-message').textContent, /制造难度（用户评估）3/);
    let enteredTiers = JSON.parse(bomCostInput.value).lines[0].candidates[1].price_tiers;
    assert.deepEqual(enteredTiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [[10, '6.25']]);
    nodes.get('bom-price-tier').value = '100';
    nodes.get('bom-price-unit').value = '5.50';
    nodes.get('bom-price-source').value = 'user_quote_100';
    await nodes.get('apply-bom-price').click();
    enteredTiers = JSON.parse(bomCostInput.value).lines[0].candidates[1].price_tiers;
    assert.deepEqual(enteredTiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.25'], [100, '5.50'],
    ]);
    nodes.get('bom-price-tier').value = '10';
    nodes.get('bom-price-unit').value = '6.10';
    nodes.get('bom-price-source').value = 'user_quote_10_updated';
    await nodes.get('apply-bom-price').click();
    enteredTiers = JSON.parse(bomCostInput.value).lines[0].candidates[1].price_tiers;
    assert.deepEqual(enteredTiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.10'], [100, '5.50'],
    ], 'Adding the same quantity threshold updates that tier without dropping others.');
    assert.match(nodes.get('bom-price-tiers-status').textContent, /已记录 2 个价格阶梯.*10 件起 6\.10 CNY.*100 件起 5\.50 CNY/);
    const removeBomPriceTier = nodes.get('remove-bom-price-tier');
    nodes.get('bom-price-tier').value = '10';
    await removeBomPriceTier.click();
    let tierDeleteDraft = JSON.parse(bomCostInput.value).lines[0].candidates[1];
    assert.deepEqual(tierDeleteDraft.price_tiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [[100, '5.50']]);
    assert.equal(tierDeleteDraft.price.quantity, 100,
      'Removing the legacy price tier switches the legacy price to a remaining tier.');
    assert.equal(tierDeleteDraft.stock_quantity, 100);
    assert.equal(tierDeleteDraft.lead_time_days, 3);
    assert.equal(tierDeleteDraft.manufacturing_difficulty, 3);
    assert.equal(exportBomCostInputCsv.disabled, false,
      'Removing one tier refreshes CSV availability for the still-valid draft.');
    assert.match(nodes.get('bom-price-tiers-status').textContent, /已记录 1 个价格阶梯.*100 件起 5\.50 CNY/);
    assert.match(nodes.get('bom-price-message').textContent, /已删除 U1 · MCU-2 的 10 件起价格阶梯/);
    nodes.get('bom-price-tier').value = '100';
    await removeBomPriceTier.click();
    tierDeleteDraft = JSON.parse(bomCostInput.value).lines[0].candidates[1];
    assert.deepEqual(tierDeleteDraft.price, { status: 'unknown', reason: 'price_tier_removed' });
    assert.equal(Object.hasOwn(tierDeleteDraft, 'price_tiers'), false,
      'Removing the last tier cannot leave its quote available to the optimizer.');
    assert.equal(tierDeleteDraft.stock_quantity, 100);
    assert.equal(tierDeleteDraft.lead_time_days, 3);
    assert.equal(tierDeleteDraft.manufacturing_difficulty, 3);
    assert.equal(exportBomCostInputCsv.disabled, false,
      'Removing the last tier refreshes CSV availability for the still-valid draft.');
    assert.match(nodes.get('bom-price-tiers-status').textContent, /没有已记录的价格阶梯/);
    assert.match(nodes.get('bom-price-message').textContent, /已删除最后一条 100 件起价格阶梯.*unknown/);
    for (const [tier, unitPrice, source] of [
      ['100', '5.50', 'user_quote_100'], ['10', '6.10', 'user_quote_10_updated'],
    ]) {
      nodes.get('bom-price-tier').value = tier;
      nodes.get('bom-price-unit').value = unitPrice;
      nodes.get('bom-price-source').value = source;
      await nodes.get('apply-bom-price').click();
    }
    enteredTiers = JSON.parse(bomCostInput.value).lines[0].candidates[1].price_tiers;
    assert.deepEqual(enteredTiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.10'], [100, '5.50'],
    ], 'Re-entering intended tiers leaves the existing optimizer assertions unchanged.');
    for (const [id, value] of Object.entries({
      'bom-candidate-brand-reference': 'U1', 'bom-candidate-brand-part-number': 'MCU-2',
      'bom-candidate-brand': ' NXP ',
    })) nodes.get(id).value = value;
    await nodes.get('apply-bom-candidate-brand').click();
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates[1].brand, 'NXP');
    assert.match(nodes.get('bom-candidate-brand-message').textContent, /来自用户录入/);
    await exportBomCostInputCsv.click();
    const costInputCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-bom-cost-input.csv');
    assert.ok(costInputCsvDownload);
    assert.equal(costInputCsvDownload.clickCount, 1);
    const costInputCsv = new TextDecoder().decode(await exportedBomCostCsv).replace(/^\uFEFF/, '');
    assert.match(costInputCsv, /pcb-agent-bom-cost-input\/1,candidate,2,CNY,provided,CNY,15\.00/);
    assert.match(costInputCsv, /temperature_ok.*price_tiers_json/);
    assert.match(costInputCsv, /user_quote_10_updated/);
    assert.match(nodes.get('bom-cost-input-export-status').textContent, /已导出成本草稿 CSV.*unknown 保持为 unknown/);
    const importBomCostInputCsv = nodes.get('import-bom-cost-input-csv');
    const bomCostInputCsvFile = nodes.get('bom-cost-input-csv-file');
    bomCostInputCsvFile.files = [{ name: 'roundtrip.csv', text: async () => costInputCsv }];
    await importBomCostInputCsv.click();
    assert.equal(bomCostInputCsvFile.clickCount, 1,
      'The visible import action opens the CSV file picker.');
    await bomCostInputCsvFile.listeners.get('change')();
    const importedBomDraft = JSON.parse(bomCostInput.value);
    assert.equal(importedBomDraft.order_quantity, 2);
    assert.deepEqual(importedBomDraft.budget, { currency: 'CNY', amount: '15.00' });
    assert.deepEqual(importedBomDraft.preferred_brands, ['NXP']);
    assert.equal(importedBomDraft.lines[0].candidates[1].price.source, 'user_quote_10_updated');
    assert.deepEqual(importedBomDraft.lines[0].candidates[1].price_tiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.10'], [100, '5.50'],
    ]);
    assert.equal(nodes.get('bom-budget-amount').value, '15.00');
    assert.equal(nodes.get('bom-preferred-brands').value, 'NXP');
    assert.match(nodes.get('bom-cost-input-export-status').textContent, /已导入 roundtrip\.csv.*未修改原理图/);
    const validImportedDraft = bomCostInput.value;
    bomCostInputCsvFile.files = [{ name: 'invalid.csv', text: async () => 'incorrect,header\n1,2\n' }];
    await bomCostInputCsvFile.listeners.get('change')();
    assert.equal(bomCostInput.value, validImportedDraft, 'An invalid file cannot discard the existing draft.');
    assert.match(nodes.get('bom-cost-input-export-status').textContent, /无法导入.*草稿未修改/);
    const draftBeforeCandidateRemoval = JSON.parse(bomCostInput.value);
    nodes.get('bom-candidate-reference').value = 'U1';
    nodes.get('bom-candidate-remove-part-number').value = 'MCU-1';
    await nodes.get('remove-bom-candidate').click();
    assert.match(nodes.get('bom-candidate-remove-message').textContent, /不能移除原始料号/);
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates.length, 2,
      'The original candidate and alternatives remain after refusing to remove the original part number.');
    nodes.get('bom-candidate-remove-part-number').value = 'MCU-2';
    await nodes.get('remove-bom-candidate').click();
    const afterCandidateRemoval = JSON.parse(bomCostInput.value).lines[0];
    assert.deepEqual(afterCandidateRemoval.candidates.map(candidate => candidate.part_number), ['MCU-1']);
    assert.equal(afterCandidateRemoval.original_part_number, 'MCU-1');
    assert.equal(exportBomCostInputCsv.disabled, false,
      'Removing one alternative keeps the non-empty BOM draft exportable.');
    assert.match(nodes.get('bom-price-tiers-status').textContent, /没有唯一匹配的候选/);
    assert.match(nodes.get('bom-candidate-remove-message').textContent, /原始料号保留，原理图未修改/);
    nodes.get('bom-candidate-manual-part-number').value = 'VENDOR-MPN-123';
    await nodes.get('add-bom-manual-candidate').click();
    const manuallyExtendedLine = JSON.parse(bomCostInput.value).lines[0];
    assert.equal(manuallyExtendedLine.original_part_number, 'MCU-1');
    assert.deepEqual(manuallyExtendedLine.candidates.at(-1), {
      part_number: 'VENDOR-MPN-123', package: null,
      electrical_compatible: null, package_compatible: null, temperature_ok: null,
      power_ok: null, manufacturing_ok: null,
      price: { status: 'unknown', reason: 'price_not_provided' },
      stock_quantity: null, lead_time_days: null, manufacturing_difficulty: null,
    });
    assert.match(nodes.get('bom-candidate-manual-message').textContent,
      /手动料号.*封装、兼容性、价格和供货事实均为 unknown.*不代表嘉立创库器件，也未修改原理图/);
    await nodes.get('add-bom-manual-candidate').click();
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates.length, 2,
      'An exact duplicate manual part number cannot be added twice.');
    assert.match(nodes.get('bom-candidate-manual-message').textContent, /未重复添加/);
    nodes.get('bom-candidate-manual-part-number').value = 'X'.repeat(257);
    await nodes.get('add-bom-manual-candidate').click();
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates.length, 2,
      'An overlong manual part number leaves the draft unchanged.');
    assert.match(nodes.get('bom-candidate-manual-message').textContent, /不超过 256 字符.*未修改草稿/);
    bomCostInput.value = JSON.stringify(draftBeforeCandidateRemoval, null, 2);
    bomCostInput.listeners.get('input')();
    nodes.get('bom-preferred-brands').value = ' NXP, TI,,nxp ';
    const submitBomCost = nodes.get('submit-bom-cost');
    assert.equal(submitBomCost.disabled, false,
      'BOM cost submission requires a captured schematic, connected kernel, and ready persistent task storage.');
    await submitBomCost.click();
    const bomRequest = submittedTasks.at(-1);
    assert.equal(bomRequest.payload.task_type, 'bom.cost.optimize');
    assert.equal(bomRequest.payload.input.order_quantity, 2);
    assert.deepEqual(bomRequest.payload.input.budget, { currency: 'CNY', amount: '15.00' });
    assert.deepEqual(bomRequest.payload.input.preferred_brands, ['NXP', 'TI']);
    assert.equal(bomRequest.payload.input.lines[0].candidates[1].brand, 'NXP');
    assert.equal(bomRequest.payload.input.lines[0].candidates[1].price.source, 'user_quote_10_updated');
    assert.deepEqual(bomRequest.payload.input.lines[0].candidates[1].price_tiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.10'], [100, '5.50'],
    ], 'The authenticated IPC task retains all entered price tiers.');
    assert.equal(bomRequest.payload.input.lines[0].candidates[1].manufacturing_difficulty, 3);
    assert.match(nodes.get('bom-cost-message').textContent, /未修改原理图器件/);
    await waitFor(() => nodes.get('task-conclusion').textContent === 'BOM 成本方案已生成', 200);
    assert.equal(taskStatusRequests.length, 3, 'The completed geometry task is no longer polled.');
    assert.equal(nodes.get('task-conclusion').textContent, 'BOM 成本方案已生成');
    assert.match(nodes.get('bom-cost-result').textContent, /采购数量：2 块板/);
    assert.match(nodes.get('bom-cost-result').textContent, /经济方案：预算内/);
    assert.match(nodes.get('bom-cost-result').textContent, /原始方案：unknown（total_cost_unknown）/);
    assert.match(nodes.get('bom-cost-result').textContent, /原始方案：总计 UNKNOWN/);
    assert.match(nodes.get('bom-cost-result').textContent, /经济方案：总计 12\.50 CNY · observed/);
    assert.match(nodes.get('bom-cost-result').textContent, /单价 6\.25 CNY/);
    assert.match(nodes.get('bom-cost-result').textContent, /品牌（用户录入）NXP/);
    assert.match(nodes.get('bom-cost-result').textContent, /来源 user_quote · 更新 2026-12-11 · 阶梯 10/);
    assert.match(nodes.get('bom-cost-result').textContent, /库存 100 · 交期 3 天 · 制造难度 1/);
    assert.match(nodes.get('bom-cost-result').textContent, /库存 unknown · 交期 unknown · 制造难度 unknown/);
    assert.match(nodes.get('bom-cost-result').textContent, /理由：品牌偏好在同价候选中优先/);
    assert.match(nodes.get('bom-cost-result').textContent, /品牌（用户录入）TI/);
    assert.match(nodes.get('bom-cost-result').textContent, /理由：品牌偏好在库存与交期相同的候选中优先/);
    assert.match(nodes.get('bom-cost-result').textContent, /替换前需要用户确认/);
    assert.equal(nodes.get('task-diagnostics').children.length, 0,
      'BOM scenario results are shown as costs, not PCB-IR diagnostics.');
    const exportBomCostCsv = nodes.get('export-bom-cost-csv');
    assert.equal(exportBomCostCsv.disabled, false, 'A successful BOM result enables scenario CSV export.');
    await exportBomCostCsv.click();
    const costCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-bom-cost-scenarios.csv');
    assert.ok(costCsvDownload);
    assert.equal(costCsvDownload.clickCount, 1);
    const costCsv = new TextDecoder().decode(await exportedBomCostCsv).replace(/^\uFEFF/, '');
    assert.match(costCsv, /pcb-agent-bom-cost\/4,item,economic/);
    assert.match(costCsv, /MCU-2,NXP,QFN,2,100,3,1/);
    assert.match(costCsv, /observed,CNY,6\.25,user_quote,2026-12-11,10,12\.50/,
      'BOM CSV carries the selected price tier returned in the kernel result.');
    assert.match(nodes.get('bom-cost-export-message').textContent, /已导出 CSV/);
    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskType: 'bom.cost.optimize', status: 'succeeded', taskId: 'cost-delta', inputSha256: 'a'.repeat(64),
      resultSha256: 'b'.repeat(64), lastSequence: 0, events: [], target: null,
      result: {
        order_quantity: 1,
        original: { name: 'original', replacement_count: 0, requires_user_confirmation: false, items: [],
          total_cost: { status: 'observed', currency: 'CNY', total: '20.00' } },
        economic: { name: 'economic', replacement_count: 1, requires_user_confirmation: true, items: [],
          total_cost: { status: 'observed', currency: 'CNY', total: '12.50' } },
        stable_supply: { name: 'stable_supply', replacement_count: 0, requires_user_confirmation: false, items: [],
          total_cost: { status: 'observed', currency: 'CNY', total: '15' } },
      },
    } });
    assert.match(nodes.get('bom-cost-result').textContent, /经济方案较原始方案节省 7\.5 CNY/);
    assert.match(nodes.get('bom-cost-result').textContent, /稳定供应方案较原始方案节省 5 CNY/);
    nodes.get('bom-price-reference').value = 'U1';
    nodes.get('bom-price-part-number').value = 'MCU-2';
    nodes.get('bom-price-status').value = 'observed';
    nodes.get('bom-price-currency').value = 'CNY';
    nodes.get('bom-price-tier').value = '10';
    nodes.get('bom-price-unit').value = '6.25';
    nodes.get('bom-price-source').value = 'user_quote';
    nodes.get('bom-price-updated').value = '2026-12-11';
    nodes.get('bom-supply-stock').value = '100';
    nodes.get('bom-supply-lead-time').value = '3';
    await nodes.get('apply-bom-price').click();
    const pricedDraft = JSON.parse(bomCostInput.value);
    assert.deepEqual(pricedDraft.lines[0].candidates[1].price, {
      status: 'observed', currency: 'CNY', quantity: 10, unit_price: '6.25',
      source: 'user_quote', updated_at: '2026-12-11',
    });
    assert.deepEqual(pricedDraft.lines[0].candidates[1].price_tiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.25'], [100, '5.50'],
    ]);
    assert.equal(pricedDraft.lines[0].candidates[1].stock_quantity, 100);
    assert.equal(pricedDraft.lines[0].candidates[1].lead_time_days, 3);
    assert.match(nodes.get('bom-price-message').textContent, /系统未验证来源真实性，也未修改原理图/);
    nodes.get('bom-price-status').value = 'unknown';
    nodes.get('bom-price-unit').value = '';
    nodes.get('bom-price-source').value = '';
    nodes.get('bom-price-updated').value = '';
    nodes.get('bom-supply-stock').value = '80';
    nodes.get('bom-supply-lead-time').value = '5';
    nodes.get('bom-manufacturing-difficulty').value = '';
    await nodes.get('apply-bom-price').click();
    const supplyOnlyDraft = JSON.parse(bomCostInput.value);
    assert.deepEqual(supplyOnlyDraft.lines[0].candidates[1].price,
      { status: 'unknown', reason: 'price_not_provided' });
    assert.deepEqual(supplyOnlyDraft.lines[0].candidates[1].price_tiers.map(({ quantity, unit_price }) => [quantity, unit_price]), [
      [10, '6.25'], [100, '5.50'],
    ], 'Recording unknown price does not erase previously entered price tiers.');
    assert.equal(supplyOnlyDraft.lines[0].candidates[1].stock_quantity, 80);
    assert.equal(supplyOnlyDraft.lines[0].candidates[1].lead_time_days, 5);
    assert.equal(supplyOnlyDraft.lines[0].candidates[1].manufacturing_difficulty, null);
    const draftBeforeInvalidDifficulty = bomCostInput.value;
    nodes.get('bom-manufacturing-difficulty').value = '6';
    await nodes.get('apply-bom-price').click();
    assert.equal(bomCostInput.value, draftBeforeInvalidDifficulty);
    assert.match(nodes.get('bom-price-message').textContent, /1–5 或 unknown 的制造难度/);
    nodes.get('bom-compat-reference').value = 'U1';
    nodes.get('bom-compat-part-number').value = 'MCU-2';
    for (const id of ['bom-compat-electrical', 'bom-compat-package', 'bom-compat-temperature',
      'bom-compat-power', 'bom-compat-manufacturing']) nodes.get(id).value = 'true';
    await nodes.get('apply-bom-compatibility').click();
    const reviewedDraft = JSON.parse(bomCostInput.value);
    for (const key of ['electrical_compatible', 'package_compatible', 'temperature_ok', 'power_ok', 'manufacturing_ok']) {
      assert.equal(reviewedDraft.lines[0].candidates[1][key], true);
    }
    assert.match(nodes.get('bom-compat-message').textContent, /只有五项均为 true 时才可参与替换排序/);
    focusedDocumentType = 3;
    await nodes.get('refresh').click();

    const readProject = api.dmt_Project.getCurrentProjectInfo;
    api.dmt_Project.getCurrentProjectInfo = async () => { throw new Error('capture_failed'); };
    await nodes.get('refresh').click();
    assert.equal(nodes.get('project-id').textContent, '未知');
    assert.equal(nodes.get('components').textContent, '未知');
    assert.equal(nodes.get('poured-copper-count').textContent, '未知');
    assert.equal(nodes.get('poured-copper-regions').children.length, 0);
    assert.equal(nodes.get('constraint-region-count').textContent, '未知');
    assert.equal(nodes.get('constraint-regions').children.length, 0);
    assert.equal(nodes.get('nets').textContent, '未知');
    assert.equal(nodes.get('board-outline-preview').children.length, 0,
      'A failed capture must clear the previous board outline.');
    assert.equal(nodes.get('net-inventory').children.length, 0);
    assert.equal(nodes.get('submit-ir').disabled, true);
    assert.equal(nodes.get('export-component-rollup-csv').disabled, true);
    api.dmt_Project.getCurrentProjectInfo = readProject;
    await nodes.get('refresh').click();
    assert.equal(nodes.get('submit-ir').disabled, false);

    await nodes.get('submit-ir').click();
    await waitFor(() => nodes.get('task-conclusion').textContent === '结构/语义校验通过', 200);
    assert.equal(taskStatusRequests.length, 4, 'Model validation results also arrive without manual refresh.');
    const submittedModel = submittedTasks.at(-1).payload.input;
    assert.equal(submittedTasks.at(-1).payload.task_type, 'model.validate');
    assert.deepEqual(JSON.parse(nodes.get('ir-preview-json').textContent), submittedModel,
      'The accepted task immediately previews the exact PCB-IR object it submitted.');
    assert.equal(nodes.get('export-ir').disabled, false);
    assert.equal(nodes.get('export-analysis-report').disabled, false);
    assert.match(nodes.get('ir-preview-message').textContent, /预览、PCB-IR JSON 和工程分析报告均复用实际提交的模型/);
    await nodes.get('export-ir').click();
    assert.deepEqual(JSON.parse(await exportedGeometryJson), submittedModel,
      'The PCB-IR export uses the submitted model without rebuilding it.');
    await nodes.get('export-analysis-report').click();
    assert.deepEqual(JSON.parse(await exportedGeometryJson).pcb_ir, submittedModel,
      'The analysis report embeds the same model submitted to the kernel.');

    tamperTaskResponse = true;
    await nodes.get('submit-ir').click();
    await waitFor(() => nodes.get('kernel-state').textContent === '未连接');
    assert.equal(nodes.get('pairing-token').disabled, false);
    assert.equal(nodes.get('connect-kernel').disabled, false);
    assert.equal(nodes.get('disconnect-kernel').disabled, true);
    assert.equal(nodes.get('submit-ir').disabled, true);
    assert.equal(nodes.get('refresh-task').disabled, true);
    assert.doesNotMatch(nodes.get('task-auto-refresh-status').textContent, /每秒自动读取/);
    assert.equal(nodes.get('cancel-task').disabled, true);
    assert.match(nodes.get('kernel-message').textContent, /响应认证失败/);

  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    if (previousNavigator) Object.defineProperty(globalThis, 'navigator', previousNavigator);
    else delete globalThis.navigator;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test('host API mismatch clears candidate state and compatibility recovery performs one fresh capture', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousLocation = globalThis.location;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() {
      return { uuid: 'synthetic-project', friendlyName: 'Synthetic', name: 'Synthetic' };
    } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      return { uuid: 'synthetic-schematic-page', documentType: 1, parentProjectUuid: 'synthetic-project' };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Synthetic Board', parentProjectUuid: 'synthetic-project',
        schematic: { uuid: 'synthetic-schematic', page: [{ uuid: 'synthetic-schematic-page', name: 'Page' }] },
        pcb: { uuid: 'synthetic-pcb' } }];
    } },
    sch_PrimitiveComponent: { async getAll() { return []; } },
  };
  try {
    const { applyHostApiHandshake } = await import('./panel.js?host-api-recovery-vm');
    await applyHostApiHandshake({ status: 'compatible', reason: null });
    const attemptsBeforeMismatch = Number(nodes.get('refresh').getAttribute('data-read-attempt') || 0);
    await applyHostApiHandshake({ status: 'disconnected', reason: 'eda_cli_disconnected' });
    await applyHostApiHandshake({ status: 'incompatible', reason: 'eda_api_version_mismatch' });
    assert.equal(nodes.get('refresh').disabled, true);
    assert.match(nodes.get('autodesign-result').textContent, /版本不匹配.*候选及写回计划已清除/);
    assert.equal(Number(nodes.get('refresh').getAttribute('data-read-attempt') || 0), attemptsBeforeMismatch,
      'Disconnected and mismatched handshakes must not call document capture.');
    const attemptsAtRecovery = Number(nodes.get('refresh').getAttribute('data-read-attempt') || 0);
    const recovery = await applyHostApiHandshake({ status: 'compatible', reason: null });
    assert.equal(recovery.transition.recapture, true);
    assert.equal(recovery.recaptured, true);
    assert.equal(Number(nodes.get('refresh').getAttribute('data-read-attempt') || 0), attemptsAtRecovery + 1);
    assert.equal(nodes.get('refresh').disabled, false);
    assert.match(nodes.get('autodesign-result').textContent, /旧自动设计结果不能接受或导出/);
    assert.equal(nodes.get('apply-design-candidate').disabled, true);
    await new Promise(resolve => setTimeout(resolve, 50));
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
    if (previousLocation === undefined) delete globalThis.location;
    else globalThis.location = previousLocation;
  }
});

test('local PCB-IR preview uses a fresh read without connecting to the kernel', async () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  let exportedIrJson;
  URL.createObjectURL = blob => { exportedIrJson = blob.text(); return 'blob:ir-export'; };
  URL.revokeObjectURL = () => {};
  let projectReads = 0;
  globalThis.document = panelDocument(panelNodes);
  panelNodes.get('geometry-input').value = JSON.stringify({
    operation: 'relation', context: { board_id: 'preview', frame_id: 'board', unit: 'mm' },
    precision: { quantum: '0.001', tolerance: '0', uncertainty: '0' },
    a: { kind: 'capsule', start: ['2', '5'], end: ['8', '5'], radius: '1' },
    b: { kind: 'capsule', start: ['2', '5'], end: ['8', '5'], radius: '1' },
  });
  const nativePad = primitiveId => ({
    getState_PrimitiveId: () => primitiveId,
    getState_PadNumber: () => '1',
    getState_Net: () => 'GND',
    getState_Layer: () => 1,
    getState_X: () => 10,
    getState_Y: () => 20,
    getState_Rotation: () => 0,
    getState_Pad: () => ['RECT', 1, 2, 0],
    getState_Hole: () => null,
  });
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() {
      projectReads += 1;
      return { uuid: 'preview-project', name: 'preview-project', friendlyName: 'Preview Fixture' };
    } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      return { uuid: 'preview-pcb', documentType: 3, parentProjectUuid: 'preview-project' };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Preview Board', parentProjectUuid: 'preview-project', schematic: { uuid: 'preview-schematic', page: [] }, pcb: { uuid: 'preview-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return [{
      getState_PrimitiveId: () => 'preview-component',
      getState_Designator: () => 'U1',
      getState_Name: () => 'Preview component',
      getState_UniqueId: () => 'preview-component-unique',
      getState_X: () => 1,
      getState_Y: () => 2,
      getState_Rotation: () => 0,
      getState_Mirror: () => false,
      getState_Layer: () => 1,
      getState_PrimitiveLock: () => false,
      getState_ComponentType: () => 'IC',
      async getAllPins() { return [nativePad('preview-pad'), nativePad('other-pad')]; },
    }]; } },
    pcb_PrimitivePad: { async getAll() { return [{
      ...nativePad('preview-unassigned-pad'),
      getState_ParentComponentPrimitiveId: () => 'missing-owner',
    }]; } },
    pcb_Net: { async getAllNets() { return []; } },
    pcb_Layer: {
      async getAllLayers() { return []; },
      async getStackup() { return {
        totalThickness: 1.6, unit: 'mm', layers: [{ layerId: 1, layerName: 'Top', layerType: 'SIGNAL',
          kind: 'copper', material: 'Copper', thickness: 0.035, permittivity: 4.2,
          lossTangent: 0.02, isKeepIsland: false, zIndex: 0 }],
      }; },
    },
    pcb_PrimitiveLine: { async getAll() { return [
      {
        getState_PrimitiveId: () => 'preview-track-a', getState_Net: () => 'GND', getState_Layer: () => 1,
        getState_StartX: () => 1, getState_StartY: () => 2, getState_EndX: () => 3,
        getState_EndY: () => 4, getState_LineWidth: () => 0.2,
      },
      {
        getState_PrimitiveId: () => 'preview-track-b', getState_Net: () => 'GND', getState_Layer: () => 1,
        getState_StartX: () => 5, getState_StartY: () => 6, getState_EndX: () => 7,
        getState_EndY: () => 8, getState_LineWidth: () => 0.4,
      },
      {
        getState_PrimitiveId: () => 'preview-track-unknown', getState_Net: () => 'GND', getState_Layer: () => 1,
        getState_StartX: () => 9, getState_StartY: () => 10, getState_EndX: () => 11,
        getState_EndY: () => 12, getState_LineWidth: () => null,
      },
    ]; } },
    pcb_PrimitiveArc: { async getAll() { return [{
      getState_PrimitiveId: () => 'preview-arc', getState_Net: () => 'GND', getState_Layer: () => 1,
      getState_StartX: () => 1, getState_StartY: () => 1, getState_EndX: () => 2,
      getState_EndY: () => 2, getState_LineWidth: () => 0.2, getState_ArcAngle: () => 90,
    }]; } },
    pcb_PrimitiveVia: { async getAll() { return [
      {
        getState_PrimitiveId: () => 'preview-via', getState_Net: () => 'GND',
        getState_X: () => 9, getState_Y: () => 2, getState_Diameter: () => 0.6,
      },
      {
        getState_PrimitiveId: () => 'preview-via-unknown', getState_Net: () => 'GND',
        getState_X: () => 9, getState_Y: () => 2, getState_Diameter: () => null,
      },
      ...[1, 2].map(() => ({
        getState_PrimitiveId: () => 'preview-via-duplicate', getState_Net: () => 'GND',
        getState_X: () => 10, getState_Y: () => 2, getState_Diameter: () => 0.6,
      })),
    ]; } },
    pcb_PrimitivePolyline: { async getAll() { return []; } },
    pcb_PrimitivePour: { async getAll() { return []; } },
  };
  try {
    const button = panelNodes.get('preview-ir');
    const status = panelNodes.get('ir-preview-message');
    const details = panelNodes.get('ir-preview-details');
    await button.click();
    const model = JSON.parse(panelNodes.get('ir-preview-json').textContent);
    assert.equal(model.schema_id, 'pcb-agent-project-ir/1');
    assert.match(panelNodes.get('design-workflow-summary').textContent,
      /只读 PCB 捕获 已完成.*PCB-IR 已完成.*布局\/布线候选 待处理.*独立软件复核 待处理/);
    assert.equal(model.project.identity.native_id, 'preview-project');
    assert.equal(model.project.boards[0].identity.native_id, 'preview-project/preview-schematic/preview-pcb');
    assert.equal(model.project.boards[0].coverage.primitives.status, 'partial');
    assert.equal(model.project.boards[0].coverage.pads.status, 'partial');
    assert.equal(model.project.boards[0].unassigned_pads[0].pad.pad_id, 'preview-unassigned-pad');
    assert.equal(model.project.boards[0].unassigned_pads[0].owner_resolution.status, 'unknown');
    assert.deepEqual(model.project.boards[0].unassigned_pads[0].owner_resolution.limitation_codes,
      ['parent_component_not_present_in_component_inventory']);
    assert.equal(model.project.boards[0].physical_stackup.value.layers[0].raw_permittivity_type.value, 'number');
    const geometryTrackA = panelNodes.get('geometry-track-a');
    const geometryTrackB = panelNodes.get('geometry-track-b');
    const capturedTrackOptions = geometryTrackA.children.filter(option => option.value);
    assert.deepEqual(capturedTrackOptions.map(option => option.value), ['preview-track-a', 'preview-track-b', 'preview-via'],
      'Only unique tracks and vias with known geometry are selectable; arcs, unknown dimensions and duplicate IDs stay excluded.');
    geometryTrackA.value = 'preview-track-a';
    geometryTrackB.value = 'preview-track-b';
    geometryTrackA.listeners.get('change')();
    geometryTrackB.listeners.get('change')();
    assert.equal(panelNodes.get('load-captured-tracks').disabled, false);
    await panelNodes.get('load-captured-tracks').click();
    const capturedGeometryInput = JSON.parse(panelNodes.get('geometry-input').value);
    const boardFrame = model.project.boards[0].frames.find(frame => frame.kind === 'board');
    assert.ok(boardFrame, JSON.stringify(model.project.boards[0]));
    assert.equal(capturedGeometryInput.context.frame_id, boardFrame.frame_id);
    assert.equal(capturedGeometryInput.context.unit, 'mil');
    assert.deepEqual(capturedGeometryInput.a, {
      kind: 'capsule', start: ['1', '2'], end: ['3', '4'], radius: '0.1',
    });
    assert.deepEqual(capturedGeometryInput.b, {
      kind: 'capsule', start: ['5', '6'], end: ['7', '8'], radius: '0.2',
    });
    assert.match(panelNodes.get('geometry-captured-tracks-status').textContent,
      /preview-track-a.*preview-track-b.*仅为这些捕获几何的关系，不是 DRC/);
    assert.match(panelNodes.get('geometry-preview-status').textContent, /几何示意，仅用于试算预览，不代表 DRC 或工程坐标验证/);
    assert.match(deepText(panelNodes.get('ir-coverage-report')), /Beta API 物理叠层：complete/);
    const coverageReport = deepText(panelNodes.get('ir-coverage-report'));
    assert.match(coverageReport, /native_board_frame_origin_and_footprint_transform_unverified/);
    assert.match(coverageReport, /physical_stackup_not_read/);
    assert.match(coverageReport, /logical_pin_to_physical_pad_binding_not_provided_by_current_capture/);
    assert.match(coverageReport, /component_coordinate_units_frame_and_mirror_convention_not_verified/);
    assert.match(coverageReport, /未确认器件归属的物理 Pad（1）/);
    assert.match(coverageReport, /Pad preview-unassigned-pad · 器件归属 unknown · 原因：parent_component_not_present_in_component_inventory/);
    assert.match(panelNodes.get('ir-coverage-status').textContent, /捕获覆盖.*不代表/);
    assert.equal(details.open, true);
    assert.match(status.textContent, /没有连接内核或修改 EDA/);
    const exportButton = panelNodes.get('export-ir');
    assert.equal(exportButton.disabled, false);
    await exportButton.click();
    const downloadedIr = JSON.parse(await exportedIrJson);
    assert.deepEqual(downloadedIr.project.boards[0].physical_stackup,
      model.project.boards[0].physical_stackup);
    const source = model.project.evidence_refs[0];
    const expectedFilename = `pcb-agent-project-ir-v1-${source.native_document.document_type}-${source.native_document.native_id}-${source.artifact_sha256.slice(0, 12)}.json`;
    const download = globalThis.document.createdElements.find(element => element.download === expectedFilename);
    assert.ok(download);
    assert.match(download.href, /^blob:/);
    assert.equal(download.clickCount, 1);
    assert.equal(globalThis.document.body.children.length, 0);
    assert.match(status.textContent, /已触发 PCB-IR JSON 本地下载.*来源 pcb \/ preview-pcb · 捕获 SHA-256 [0-9a-f]{12}…/);
    assert.match(status.textContent, /有界 API 捕获，不是原生工程文件字节/);
    await panelNodes.get('export-analysis-report').click();
    const analysisReport = JSON.parse(await exportedIrJson);
    assert.equal(analysisReport.schema_version, 'pcb-agent-analysis-report/1');
    assert.equal(analysisReport.design_writes, 0);
    assert.equal(analysisReport.summary.board_count, 1);
    assert.equal(analysisReport.pcb_ir.schema_id, 'pcb-agent-project-ir/1');
    assert.equal(panelNodes.get('export-analysis-report').disabled, false);
    assert.equal(projectReads, 2);
    assert.match(readFileSync(new URL('./index.html', import.meta.url), 'utf8'), /id="submit-ir"[^>]*>提交校验任务/);
    assert.equal(button.disabled, false);

    let previewScrolls = 0;
    panelNodes.get('preview-card').scrollIntoView = () => { previewScrolls += 1; };
    const { captureCurrentScope } = await import('./capture.js');
    const { targetForSnapshot } = await import('./ipc.js');
    const previewSnapshot = await captureCurrentScope(globalThis.eda);
    const previewTarget = await targetForSnapshot(previewSnapshot);
    const diagnosticTask = (entityId, entityType = 'component', target = previewTarget) => ({
      taskId: 'diagnostic-locator', status: 'succeeded', taskType: 'model.validate', events: [],
      target,
      result: { valid: false, diagnostics: [{ level: 'error', code: 'reference_invalid',
        entity_type: entityType, entity_id: entityId, message: '对象检查失败' }] },
    });
    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
      active: diagnosticTask('preview-component'), error: null });
    await waitFor(() => panelNodes.get('task-message').textContent.includes('结果目标与当前工程捕获一致'));
    const diagnostic = panelNodes.get('task-diagnostics').children[0];
    const locate = diagnostic.children.find(child => child.textContent === '定位位置示意');
    assert.ok(locate);
    await locate.click();
    assert.match(panelNodes.get('pcb-preview-status').textContent, /已定位到对应器件中心位置示意/);
    assert.match(deepText(panelNodes.get('pcb-preview-details')), /U1/);
    assert.equal(previewScrolls, 1);

    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
      active: diagnosticTask('missing-component'), error: null });
    const unmatched = panelNodes.get('task-diagnostics').children[0].children.find(
      child => child.textContent === '定位位置示意');
    await unmatched.click();
    assert.match(panelNodes.get('pcb-preview-status').textContent, /未唯一匹配.*无法定位/);
    assert.equal(previewScrolls, 1, 'An unmatched diagnostic ID must not move the preview.');

    let componentScrolls = 0;
    const previewComponentRow = panelNodes.get('inventory').children.find(row => row.className === 'component-row');
    previewComponentRow.scrollIntoView = () => { componentScrolls += 1; };
    panelNodes.get('inventory-filter').value = '';
    panelNodes.get('inventory-filter').listeners.get('input')?.();
    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
      active: diagnosticTask('preview-pad', 'physical_pad'), error: null });
    const padNavigation = panelNodes.get('task-diagnostics').children[0].children.find(
      child => child.textContent === '查看 Pad 明细');
    assert.ok(padNavigation, 'A unique Pad in the matching PCB capture offers details navigation.');
    await padNavigation.click();
    const findDetails = element => element?.className === 'pad-raw-geometry' &&
      element.children?.[1]?.textContent === 'Primitive ID：preview-pad'
      ? element : (element?.children || []).map(findDetails).find(Boolean) || null;
    const previewPadDetails = findDetails(panelNodes.get('inventory'));
    assert.equal(previewPadDetails?.open, true, 'Navigation expands the exact Pad geometry details.');
    assert.equal(componentScrolls, 1, 'Pad navigation scrolls its owning component row into view.');

    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
      active: diagnosticTask('preview-track-a', 'primitive'), error: null });
    const primitiveNavigation = panelNodes.get('task-diagnostics').children[0].children.find(
      child => child.textContent === '筛选铜图元');
    assert.ok(primitiveNavigation, 'A unique copper primitive in the matching PCB capture offers filtering.');
    await primitiveNavigation.click();
    assert.equal(panelNodes.get('copper-primitives').children.length, 1);
    assert.match(deepText(panelNodes.get('copper-primitives').children[0]), /preview-track-a/);
    assert.match(panelNodes.get('copper-primitive-count').textContent, /对象 preview-track-a 铜图元匹配 1 \/ 1 条/);

    const wrongTarget = { ...previewTarget, documents: [{ kind: 'pcb', native_id: 'other-pcb' }] };
    for (const [entityId, entityType] of [['preview-component', 'component'], ['preview-pad', 'physical_pad'],
      ['preview-track-a', 'primitive'], ['net:GND', 'net']]) {
      importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
        active: diagnosticTask(entityId, entityType, wrongTarget), error: null });
      assert.equal(panelNodes.get('task-diagnostics').children[0].children.length, 0,
        `A ${entityType} diagnostic from another PCB must not navigate into the current capture.`);
    }
    const staleCaptureTarget = {
      ...previewTarget,
      documents: [{ ...previewTarget.documents[0], capture_sha256: 'e'.repeat(64) }],
      target_sha256: 'f'.repeat(64),
    };
    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
      active: diagnosticTask('preview-component', 'component', staleCaptureTarget), error: null });
    assert.match(panelNodes.get('task-message').textContent, /先前或不同的工程捕获/);
    assert.equal(panelNodes.get('task-diagnostics').children[0].children.length, 0,
      'Matching document IDs do not make diagnostics current when the captured data digest differs.');

    importedPanel.renderTaskState({ ready: true, storageAvailable: true, busy: false,
      active: { ...diagnosticTask(null), result: { valid: false, diagnostics: [
        { level: 'error', code: 'reference_invalid', entity_type: 'component', message: '无实体 ID' },
      ] } }, error: null });
    assert.equal(panelNodes.get('task-diagnostics').children[0].children.length, 0,
      'A component diagnostic without an entity ID must not offer navigation.');

    globalThis.eda.dmt_Project.getCurrentProjectInfo = async () => { throw new Error('capture_failed'); };
    await button.click();
    assert.equal(panelNodes.get('ir-preview-json').textContent, '预览生成失败。');
    assert.equal(details.open, false);
    assert.match(status.textContent, /scope_preflight_failed/);
    assert.equal(panelNodes.get('project-id').textContent, '未知');
    assert.equal(exportButton.disabled, true);
    assert.doesNotMatch(deepText(panelNodes.get('ir-coverage-report')), /coordinate_frames_not_read/);
    assert.equal(panelNodes.get('components').textContent, '未知');
    assert.equal(panelNodes.get('copper-primitives').children.length, 0);
    assert.equal(panelNodes.get('poured-copper-regions').children.length, 0);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
  }
});

test('panel keeps read-only capture available and disables task submission without storage', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' }; } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project', schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return [{
      getState_PrimitiveId() { return 'panel-component'; }, getState_Designator() { return 'U1'; },
    }]; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return []; } },
  };
  try {
    await import('./panel.js?storage-unavailable');
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    await waitFor(() => nodes.get('task-message').textContent.includes('任务存储不可用'));
    assert.equal(nodes.get('submit-ir').disabled, true);
    assert.equal(nodes.get('task-message').textContent.includes('只读读取工程'), true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel surfaces task history read errors and disables task submission', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'panel-project', name: 'panel-project', friendlyName: 'Panel Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return { uuid: 'panel-pcb', documentType: 3, parentProjectUuid: 'panel-project' }; } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project', schematic: { uuid: 'panel-schematic', page: [] }, pcb: { uuid: 'panel-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return [{
      getState_PrimitiveId() { return 'panel-component'; }, getState_Designator() { return 'U1'; },
    }]; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return []; } },
    sys_Storage: {
      async getExtensionUserConfig() { throw new Error('storage_read_denied'); },
      async setExtensionUserConfig() { return true; },
    },
  };
  try {
    await import('./panel.js?storage-read-failure');
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    await waitFor(() => nodes.get('task-message').textContent.includes('storage_read_denied'));
    assert.equal(nodes.get('submit-ir').disabled, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel exposes read-only capture and disables native writes without host attestation', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  nodes.get('schematic-bom-format').value = 'csv';
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  let exportedDrcJson;
  let exportedDrcCsv;
  let exportedFilteredDrcCsv;
  let exportedSchematicBom;
  let exportedRatlineJson;
  let exportedRatlineCsv;
  let exportedNetNameComparisonCsv;
  let exportedPadNetCsv;
  let exportedNetInventoryCsv;
  let exportedCopperPrimitivesCsv;
  let exportedComponentInventoryCsv;
  let exportedComponentRollupCsv;
  let exportedFootprintPadCsv;
  let exportedSchematicPinNetCsv;
  let exportedSchematicNcCsv;
  let exportedLayerInventoryCsv;
  let exportedBoardInventoryCsv;
  let exportedPhysicalStackupCsv;
  let exportedStackupLayerCrosswalkCsv;
  let exportedConstraintRegionsCsv;
  let exportedPinPadCandidateCsv;
  let exportedFootprintPadMatchCsv;
  let exportedBomCaptureCoverageCsv;
  let exportKind = 'drc';
  URL.createObjectURL = blob => {
    if (exportKind === 'drc') exportedDrcJson = blob.text();
    else if (exportKind === 'drc-csv') exportedDrcCsv = blob.arrayBuffer();
    else if (exportKind === 'filtered-drc-csv') exportedFilteredDrcCsv = blob.arrayBuffer();
    else if (exportKind === 'schematic-bom') exportedSchematicBom = blob.text();
    else if (exportKind === 'ratlines') exportedRatlineJson = blob.text();
    else if (exportKind === 'ratlines-csv') exportedRatlineCsv = blob.arrayBuffer();
    else if (exportKind === 'net-name-comparison-csv') exportedNetNameComparisonCsv = blob.arrayBuffer();
    else if (exportKind === 'pad-net') exportedPadNetCsv = blob.arrayBuffer();
    else if (exportKind === 'net-inventory-csv') exportedNetInventoryCsv = blob.arrayBuffer();
    else if (exportKind === 'copper-primitives-csv') exportedCopperPrimitivesCsv = blob.arrayBuffer();
    else if (exportKind === 'schematic-pin-net-csv') exportedSchematicPinNetCsv = blob.arrayBuffer();
    else if (exportKind === 'schematic-nc-csv') exportedSchematicNcCsv = blob.arrayBuffer();
    else if (exportKind === 'layer-inventory-csv') exportedLayerInventoryCsv = blob.arrayBuffer();
    else if (exportKind === 'board-inventory-csv') exportedBoardInventoryCsv = blob.arrayBuffer();
    else if (exportKind === 'physical-stackup-csv') exportedPhysicalStackupCsv = blob.arrayBuffer();
    else if (exportKind === 'stackup-layer-crosswalk-csv') exportedStackupLayerCrosswalkCsv = blob.arrayBuffer();
    else if (exportKind === 'constraint-regions-csv') exportedConstraintRegionsCsv = blob.arrayBuffer();
    else if (exportKind === 'component-rollup-csv') exportedComponentRollupCsv = blob.arrayBuffer();
    else if (exportKind === 'footprint-pad-csv') exportedFootprintPadCsv = blob.arrayBuffer();
    else if (exportKind === 'footprint-pad-match-csv') exportedFootprintPadMatchCsv = blob.arrayBuffer();
    else if (exportKind === 'pin-pad-candidates-csv') exportedPinPadCandidateCsv = blob.arrayBuffer();
    else if (exportKind === 'bom-capture-coverage-csv') exportedBomCaptureCoverageCsv = blob.arrayBuffer();
    else exportedComponentInventoryCsv = blob.arrayBuffer();
    return `blob:${exportKind}-export`;
  };
  URL.revokeObjectURL = () => {};
  let writeCount = 0;
  let drcCalls = 0;
  let ratlineReads = 0;
  let netReads = 0;
  const netLengthCalls = [];
  let netLengthResult = 0;
  let changeProjectDuringNetLength = false;
  let failNetLength = false;
  let footprintGeometryReads = 0;
  let layerReads = 0;
  let copperPrimitiveReads = 0;
  let constraintRegionReads = 0;
  let schematicNetReads = 0;
  const schematicBomCalls = [];
  const libraryBomCandidateCalls = [];
  const boardNavigationCalls = [];
  let boardInventoryReads = 0;
  const netHighlightCalls = [];
  const netSelectionCalls = [];
  const netUnselectionCalls = [];
  const schematicCrossProbeCalls = [];
  const schematicNetCrossProbeCalls = [];
  const schematicComponentSelectCalls = [];
  const padSelectionCalls = [];
  let activeProjectUuid = 'panel-project';
  let activeDocumentUuid = null;
  let selectedPrimitiveIds = ['pad-u1-gnd'];
  let selectedSchematicPrimitiveIds = [];
  let selectionReadbackFails = false;
  let selectionReadbackChangesProject = false;
  let overflowSelectionFixture = false;
  let drcDiffFixture = false;
  let focusedDocumentType = 3;
  let candidateMappingMode = false;
  const nativePad = {
    getState_PrimitiveId: () => 'pad-u1-gnd',
    getState_ParentComponentPrimitiveId: () => 'component-1',
    getState_PadNumber: () => candidateMappingMode ? '3' : '1,"A',
    getState_Net: () => candidateMappingMode ? 'SDA' : 'GND',
    getState_Layer: () => 1,
    getState_X: () => 6.25,
    getState_Y: () => -4.5,
    getState_Rotation: () => 90,
    getState_Pad: () => ({ shape: '圆, <script>alert(1)</script>', width: 1.25 }),
    getState_Hole: () => null,
    getState_PadType: () => 2,
    getState_HoleOffsetX: () => 1.25,
    getState_HoleOffsetY: () => -0.5,
    getState_HoleRotation: () => 45,
    getState_Metallization: () => true,
    getState_PrimitiveLock: () => true,
  };
  const component = {
    getState_PrimitiveId: () => 'component-1',
    getState_Designator: () => 'U1',
    getState_Name: () => 'Panel fixture',
    getState_Component: () => ({ libraryUuid: 'device-library', uuid: 'device-123', name: 'MCU device' }),
    getState_Footprint: () => ({ libraryUuid: 'footprint-library', uuid: 'fp-456', name: 'LQFP-48' }),
    getState_Manufacturer: () => 'Example Semi',
    getState_ManufacturerId: () => 'EX-123',
    getState_Supplier: () => 'JLC',
    getState_SupplierId: () => 'JLC-456',
    getState_OtherProperty: () => ({ Value: 'STM32', Voltage: '3.3V' }),
    getState_UniqueId: () => 'component-1-unique',
    getState_X: () => 12.5,
    getState_Y: () => 20.25,
    getState_Rotation: () => 0,
    getState_Mirror: () => false,
    getState_Layer: () => 1,
    getState_ComponentType: () => 'IC',
    getState_AddIntoBom: () => true,
    getState_PrimitiveLock: () => true,
    async getAllPins() { return [nativePad]; },
  };
  const schematicPin = {
    getState_PrimitiveId: () => 'schematic-pin-1',
    getState_PinNumber: () => '3',
    getState_PinName: () => 'SDA',
    getState_NoConnected: () => false,
  };
  const schematicOtherNetPin = {
    getState_PrimitiveId: () => 'schematic-pin-2',
    getState_PinNumber: () => '5',
    getState_PinName: () => 'SCL',
    getState_NoConnected: () => false,
  };
  const schematicUnknownNetPin = {
    getState_PrimitiveId: () => 'schematic-pin-3',
    getState_PinNumber: () => '4',
    getState_PinName: () => 'UNMAPPED',
    getState_NoConnected: () => false,
  };
  const schematicNullNetPin = {
    getState_PrimitiveId: () => 'schematic-pin-4',
    getState_PinNumber: () => '7',
    getState_PinName: () => 'NC_ONLY',
    getState_NoConnected: () => true,
  };
  const schematicComponent = {
    getState_PrimitiveId: () => 'schematic-component-1',
    getState_Designator: () => 'U1',
    getState_Name: () => 'Panel schematic fixture',
    getState_UniqueId: () => 'schematic-component-unique',
    getState_X: () => 1,
    getState_Y: () => 2,
    getState_Rotation: () => 0,
    getState_Mirror: () => false,
    getState_Layer: () => 1,
    getState_ComponentType: () => 'IC',
    getState_PrimitiveLock: () => false,
    getState_AddIntoBom: () => true,
    getState_Footprint: () => ({ libraryUuid: 'footprint-library', uuid: 'footprint-qfn', name: 'QFN-32' }),
    getState_OtherProperty: () => ({ 'Manufacturer Part Number': 'MCU-ORIGINAL', Value: 'MCU core' }),
    async getAllPins() { return [schematicPin, schematicOtherNetPin, schematicUnknownNetPin, schematicNullNetPin]; },
  };
  const schematicNetlist = new Blob([JSON.stringify({
    projectId: 'panel-project',
    components: {
      schematicComponent: {
        props: { 'Unique ID': 'schematic-component-unique' },
        pinInfoMap: {
          '3': { number: '3', net: 'SDA' },
          '5': { number: '5', net: 'SCL' },
          '7': { number: '7', net: null },
        },
      },
    },
  })], { type: 'application/json' });
  const unknownPad = {
    getState_PrimitiveId: () => 'pad-unknown-net',
    getState_X: () => 8.75,
    getState_Y: () => -11.25,
  };
  const formulaPad = {
    getState_PrimitiveId: () => 'pad-formula',
    getState_Net: () => '=1+1',
  };
  const ratlinePadWithoutOwner = {
    getState_PrimitiveId: () => 'pad-2',
    getState_Net: () => 'GND',
    getState_ParentComponentPrimitiveId: () => 'component-1',
  };
  const api = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: activeProjectUuid, name: 'panel-project', friendlyName: 'Panel Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      return { uuid: activeDocumentUuid ?? (focusedDocumentType === 3 ? 'panel-pcb' : 'panel-page'), documentType: focusedDocumentType, parentProjectUuid: 'panel-project' };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      boardInventoryReads += 1;
      return [{ name: 'Panel Board', parentProjectUuid: 'panel-project',
        schematic: { uuid: 'panel-schematic', page: [
          { uuid: 'panel-page', name: '主控制页' }, { uuid: 'panel-page-2', name: '接口页' },
        ] }, pcb: { uuid: 'panel-pcb' } },
      { name: 'Second Board', parentProjectUuid: 'panel-project',
        schematic: { uuid: 'panel-schematic-2', page: [{ uuid: 'page-2a', name: '接口页' }, { uuid: 'page-2b', name: '电源页' }] },
        pcb: { uuid: 'panel-pcb-2' } },
      { name: 'Other Project Board', parentProjectUuid: 'other-project',
        schematic: { uuid: 'other-schematic', page: [] } }];
    } },
    dmt_EditorControl: {
      async openDocument(uuid) {
        boardNavigationCalls.push(['openDocument', uuid]);
        activeDocumentUuid = uuid;
        focusedDocumentType = uuid.startsWith('panel-page') ? 1 : 3;
        return 'panel-pcb-tab';
      },
      async waitForDocumentReady(tabId) {
        boardNavigationCalls.push(['waitForDocumentReady', tabId]);
        return tabId === 'panel-pcb-tab';
      },
      async activateDocument(tabId) {
        boardNavigationCalls.push(['activateDocument', tabId]);
        return tabId === 'panel-pcb-tab';
      },
    },
    sch_Net: { async getCurrentProjectAllNets() {
      schematicNetReads += 1;
      return [{ schematicName: 'Panel schematic', schematicUuid: 'panel-schematic', boardName: 'Panel Board',
        nets: [{ net: 'GND', wires: focusedDocumentType === 1 ? [{ pageUuid: 'panel-page' }] : [] },
          { net: 'VCC', wires: focusedDocumentType === 1 ? [{ pageUuid: 'panel-page' }] : [] },
          { net: 'AUX', wires: [] },
          ...(focusedDocumentType === 1 ? [
            { net: 'SDA', wires: [{ pageUuid: 'panel-page' }] },
            { net: 'SCL', wires: [{ pageUuid: 'panel-page' }] },
          ] : [])] }];
    } },
    sch_SelectControl: {
      doCrossProbeSelect(...args) {
        if (Array.isArray(args[2])) schematicNetCrossProbeCalls.push(args);
        else schematicCrossProbeCalls.push(args);
        return true;
      },
      async doSelectPrimitives(ids) { schematicComponentSelectCalls.push(ids); return true; },
      async getAllSelectedPrimitives_PrimitiveId() { return selectedSchematicPrimitiveIds; },
    },
    sch_PrimitiveComponent: { async getAll() { return focusedDocumentType === 1 ? [schematicComponent] : []; } },
    sch_ManufactureData: {
      async getNetlistFile() { return schematicNetlist; },
      async getBomFile(...args) {
        schematicBomCalls.push(args);
        const file = new Blob(['Designator,Quantity\r\nR1,2\r\n'], { type: 'text/csv' });
        file.name = `${args[0]}.${args[1]}`;
        return file;
      },
    },
    lib_Device: { async getByLcscIds(...args) {
      libraryBomCandidateCalls.push(args);
      return { uuid: 'device-lcsc-1523', libraryUuid: 'system-library', name: 'Example regulator',
        footprint: { uuid: 'footprint-qfn-32', libraryUuid: 'system-library', name: 'QFN-32' } };
    }, async batchSearchDevices(...args) {
      libraryBomCandidateCalls.push(args);
      const query = args[0].queries[0];
      const firstPage = [
        { uuid: 'device-c9999', title: 'Regulator A', displayTitle: 'Regulator A 3.3V', description: '',
          attributes: { 'Supplier Part': 'C9999', Value: '3.3V' }, symbol: null,
          footprint: { uuid: 'footprint-candidate', libraryUuid: 'footprint-library', displayTitle: 'SOT-223' } },
        { uuid: 'device-no-part-number', title: 'Regulator B', displayTitle: 'Regulator B 3.3V', description: '',
          attributes: { Value: '3.3V' }, symbol: null, footprint: null },
      ];
      const nextPage = [
        firstPage[0],
        { uuid: 'device-c9999-alias', title: 'Regulator A alias', displayTitle: 'Regulator A alias', description: '',
          attributes: { 'Supplier Part': 'C9999', Value: '3.3V' }, symbol: null, footprint: null },
        { uuid: 'device-c7777', title: 'Regulator C', displayTitle: 'Regulator C 3.3V', description: '',
          attributes: { 'Supplier Part': 'C7777', Value: '3.3V' }, symbol: null, footprint: null },
      ];
      if (query.wd === '10 uF 0603') {
        return [{ wd: '10uF0603', total: 1, devices: [firstPage[0]] }];
      }
      if (query.offset >= 5) {
        return [{ wd: query.wd.replaceAll(' ', ''), total: 7, devices: [] }];
      }
      return [{ wd: query.wd.replaceAll(' ', ''), total: 7, devices: query.offset ? nextPage : firstPage }];
    } },
    pcb_PrimitiveComponent: {
      async getAll() { return [component]; },
      async modify() { writeCount += 1; throw new Error('write_must_not_run'); },
    },
    lib_Footprint: { async getGeometry(uuid, libraryUuid) {
      footprintGeometryReads += 1;
      if (uuid === 'footprint-qfn' || uuid === 'footprint-candidate') {
        assert.equal(libraryUuid, 'footprint-library');
        return { uuid, pads: [{ padId: `${uuid}-pad`, padNumber: '1', shape: 'RECT', type: 'NORMAL',
          plated: true, x: 0, y: 0, rotation: 0, width: 10, height: 20, layerIds: [1] }] };
      }
      assert.deepEqual([uuid, libraryUuid], ['fp-456', 'footprint-library']);
      return { uuid, pads: [{
        padId: 'library-pad-1', padNumber: candidateMappingMode ? '3' : '=1+1', shape: 'RECT', type: 'NORMAL', plated: true,
        x: 25, y: -50, rotation: 0, width: 40, height: 20, layerIds: [1],
      }] };
    } },
    pcb_PrimitivePad: { async getAll() { return [nativePad, unknownPad, formulaPad, ratlinePadWithoutOwner]; } },
    pcb_Net: { async getAllNets() {
      netReads += 1;
      return [
        { net: 'GND', length: 127 }, { net: 'VCC', length: '=1+1' }, { net: 'AUX' },
      ];
    }, async getNetLength(net) {
      netLengthCalls.push(net);
      if (changeProjectDuringNetLength) {
        changeProjectDuringNetLength = false;
        activeProjectUuid = 'changed-project';
      }
      if (failNetLength) throw new Error('net_length_read_failed');
      return netLengthResult;
    }, async highlightNet(net) { netHighlightCalls.push(['highlightNet', net]); return true; },
    async unhighlightNet(net) { netHighlightCalls.push(['unhighlightNet', net]); return true; },
    async selectNet(net) { netSelectionCalls.push(net); return true; },
    async unselectNet(net) { netUnselectionCalls.push(net); return true; } },
    pcb_SelectControl: {
      async doSelectPrimitives(ids) { padSelectionCalls.push(ids); return true; },
      async getAllSelectedPrimitives_PrimitiveId() {
        if (selectionReadbackChangesProject) {
          selectionReadbackChangesProject = false;
          activeProjectUuid = 'changed-project';
        }
        if (selectionReadbackFails) throw new Error('readback_failed');
        return selectedPrimitiveIds;
      },
    },
    pcb_Layer: { async getAllLayers() {
      layerReads += 1;
      return [
        { id: 1, name: 'Top', type: 'SIGNAL', layerStatus: 1 },
        { id: 3, name: 'Inner', type: 'PLANE', layerStatus: 1 },
        { name: 'Unused', type: 'SIGNAL', layerStatus: 0 },
        { id: '=1+1', name: 'Formula', type: 'CUSTOM', layerStatus: 2 },
      ];
    }, async getStackup() {
      return {
        totalThickness: 1.6, unit: 'mm', layers: [
          { layerId: 1, layerName: 'Top', layerType: 'SIGNAL', kind: 'copper', material: 'Copper', thickness: 0.035,
            permittivity: 4.2, lossTangent: 0.02, isKeepIsland: false, zIndex: 0 },
          { layerId: 3, layerName: 'Inner', layerType: 'PLANE', kind: 'copper', material: 'Copper', thickness: 0.035,
            permittivity: 4.2, lossTangent: 0.02, isKeepIsland: false, zIndex: 1 },
        ],
      };
    } },
    pcb_PrimitiveLine: { async getAll() {
      copperPrimitiveReads += 1;
      const line = {
        getState_PrimitiveId: () => '=trace-1', getState_Net: () => 'USB_D+', getState_Layer: () => 1,
        getState_StartX: () => 10, getState_StartY: () => 20, getState_EndX: () => 30, getState_EndY: () => 40,
        getState_LineWidth: () => 8, getState_PrimitiveLock: () => false,
      };
      const extraLines = overflowSelectionFixture ? Array.from({ length: 51 }, (_, index) => ({
        getState_PrimitiveId: () => `cap-line-${index}`, getState_Net: () => 'CAP', getState_Layer: () => 1,
        getState_StartX: () => 0, getState_StartY: () => index,
        getState_EndX: () => 10, getState_EndY: () => index, getState_LineWidth: () => 8,
      })) : [];
      return [line, ...extraLines];
    } },
    pcb_PrimitiveArc: { async getAll() {
      copperPrimitiveReads += 1;
      return [{
        getState_PrimitiveId: () => 'arc-1', getState_Net: () => 'GND', getState_Layer: () => 2,
        getState_StartX: () => 1, getState_StartY: () => 2, getState_EndX: () => 3, getState_EndY: () => 4,
        getState_LineWidth: () => 6, getState_ArcAngle: () => 90,
      }];
    } },
    pcb_PrimitiveVia: { async getAll() {
      copperPrimitiveReads += 1;
      return [{
        getState_PrimitiveId: () => 'via-1', getState_Net: () => 'GND', getState_X: () => 5, getState_Y: () => 6,
        getState_Diameter: () => 20, getState_ViaType: () => 'through',
      }];
    } },
    pcb_PrimitivePolyline: { async getAll(_net, layer) {
      copperPrimitiveReads += 1;
      return layer === 11 ? [
        { getState_PrimitiveId: () => 'outline-1', getState_Layer: () => 11, getState_LineWidth: () => 5,
          getState_Polygon: () => ({ getSource: () => [100, 200, 'L', 300, 400] }) },
        {},
      ] : [];
    } },
    pcb_PrimitivePour: { async getAll() {
      copperPrimitiveReads += 1;
      return [
        { getState_PrimitiveId: () => 'pour-1', getState_Net: () => 'GND', getState_Layer: () => 1,
          getState_LineWidth: () => 8, getState_PourFillMethod: () => 'solid', getState_PourName: () => '=ZONE',
          getState_ComplexPolygon: () => ({ getSource: () => [10, 20, 'L', 30, 40] }) },
        {}, {},
      ];
    } },
    pcb_PrimitiveRegion: { async getAll() {
      constraintRegionReads += 1;
      return [
        { getState_PrimitiveId: () => '=region-1', getState_Layer: () => 11, getState_RuleType: () => 2,
          getState_RegionName: () => '=KEEP_OUT', getState_LineWidth: () => 5, getState_PrimitiveLock: () => false,
          getState_ComplexPolygon: () => ({ getSource: () => [100, 200, 'L', 300, 400] }) },
        { getState_PrimitiveId: () => 'region-2', getState_Layer: () => 12, getState_RuleType: () => 5,
          getState_LineWidth: () => 8, getState_PrimitiveLock: () => true },
      ];
    } },
    pcb_Drc: { async checkDetailed(options) {
      drcCalls += 1;
      assert.deepEqual(options, { includeGroups: true });
      if (drcDiffFixture) {
        const violations = Array.from({ length: 50 }, (_, index) => ({
          ruleName: '批量上限', errorType: 'clearance', explanation: 'cap case', globalIndex: `cap-${index}`,
          layerIds: [1], position: { x: index, y: index }, obj1: `cap-line-${index}`, obj1Type: 'line',
        }));
        return { state: 'failed', totalCount: violations.length, failedItems: 0, checkedAt: 2345,
          groups: [{ name: '批量上限', count: violations.length }], violations };
      }
      if (overflowSelectionFixture) {
        const violations = Array.from({ length: 51 }, (_, index) => ({
          ruleName: '批量上限', errorType: 'clearance', explanation: 'cap case', globalIndex: `cap-${index}`,
          layerIds: [1], position: { x: index, y: index }, obj1: `cap-line-${index}`, obj1Type: 'line',
        }));
        return { state: 'failed', totalCount: violations.length, failedItems: 0, checkedAt: 1234,
          groups: [{ name: '批量上限', count: violations.length }], violations };
      }
      return {
        state: 'failed', totalCount: 3, failedItems: 0, checkedAt: 1234,
        groups: [{ name: '间距', count: 2 }, { name: '间距扩展', count: 1 }],
        violations: [{
          ruleName: '间距', errorType: 'clearance', explanation: '<script>raw</script>', globalIndex: 'v1',
          layerIds: [1], position: { x: 10, y: 20 }, obj1: 'pad-u1-gnd', obj1Type: 'pad',
          obj2: 'arc-1', obj2Type: 'future_type',
        }, {
          ruleName: '间距扩展', errorType: '=1+1', explanation: 'second captured violation', globalIndex: 'v2',
          layerIds: [1], position: { x: 30, y: 40 }, obj1: '=trace-1', obj1Type: 'line',
          obj2: 'component-1', obj2Type: 'component',
        }],
      };
    } },
    pcb_Document: { async getRatlines(options) {
      ratlineReads += 1;
      assert.deepEqual(options, { limit: 200 });
      return { items: [
        { primitiveId: 'ratline-1', net: 'GND', startId: 'pad-u1-gnd', endId: 'pad-2',
          start: { x: 10, y: 20 }, end: { x: 30, y: 40 }, length: 28.28, locked: false },
        { primitiveId: 'ratline-2', net: 'GND', startId: 'pad-3', endId: '=1+1',
          start: { x: 1, y: 2 }, end: { x: 3, y: 4 }, length: 2.82, locked: false },
        { primitiveId: 'ratline-3', net: 'VCC', startId: 'pad-vcc', endId: 'pad-5',
          start: { x: 5, y: 6 }, end: { x: 7, y: 8 }, length: 2.82, locked: true },
      ], hasMore: false, total: 3 };
    } },
    sys_Storage: {
      async getExtensionUserConfig() { return undefined; },
      async setExtensionUserConfig() { throw new Error('write_must_not_run'); },
    },
  };
  globalThis.document = panelDocument(nodes);
  globalThis.eda = api;
  try {
    const panelModule = await import('./panel.js?readonly-panel');
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    assert.equal(nodes.get('export-bom-capture-coverage').disabled, true,
      'BOM capture coverage export is unavailable while the focused document is a PCB.');
    const boardRows = nodes.get('board-inventory-list').children.map(row => row.textContent);
    assert.equal(boardRows.length, 3, 'The panel shows all API-returned Board relationship rows.');
    assert.match(boardRows[0], /Panel Board.*页面数 2.*PCB panel-pcb.*当前焦点关联/);
    assert.match(boardRows[1], /Second Board.*页面数 2.*PCB panel-pcb-2.*非当前焦点关联/);
    assert.match(boardRows[2], /Other Project Board.*原理图 other-schematic.*PCB 未知.*其他工程记录/);
    const boardFilter = nodes.get('board-inventory-filter');
    boardFilter.value = '电源页';
    boardFilter.listeners.get('input')();
    assert.equal(nodes.get('board-inventory-list').children.length, 1,
      'Board search matches an observed schematic page name without another EDA read.');
    assert.match(nodes.get('board-inventory-list').children[0].textContent, /Second Board/);
    assert.match(nodes.get('board-inventory-filter-status').textContent, /显示 1 \/ 3 条；不重新读取 EDA/);
    boardFilter.value = 'panel-pcb-2';
    boardFilter.listeners.get('input')();
    assert.equal(nodes.get('board-inventory-list').children.length, 1,
      'Board search also matches a captured PCB document UUID.');
    assert.match(nodes.get('board-inventory-list').children[0].textContent, /Second Board/);
    boardFilter.value = '';
    boardFilter.listeners.get('input')();
    assert.equal(nodes.get('board-inventory-list').children.length, 3);
    assert.equal(nodes.get('board-inventory-list').children[2].children.some(
      child => child.textContent === '打开此 Board 的 PCB'), false,
    'A relation from another project never gets an open action.');
    assert.match(nodes.get('board-inventory-note').textContent,
      /其他 Board 的对象数据未读取/);
    assert.match(nodes.get('board-inventory-counts').textContent,
      /当前焦点关联 1.*同工程其他 Board 1.*其他工程记录 1.*关联未知 0/);
    const boardExport = nodes.get('export-board-inventory-csv');
    assert.equal(boardExport.disabled, false, 'A captured Board relationship inventory can be exported.');
    exportKind = 'board-inventory-csv';
    await boardExport.click();
    const boardCsv = new TextDecoder().decode(await exportedBoardInventoryCsv).replace(/^\uFEFF/, '');
    assert.match(boardCsv, /pcb-agent-board-inventory\/2,board,panel-project,panel-pcb,3,/);
    assert.match(boardCsv, /Panel Board/);
    assert.match(boardCsv, /Second Board/);
    assert.match(boardCsv, /Other Project Board/);
    assert.match(boardCsv, /主控制页/);
    assert.match(boardCsv, /board_relationship_metadata_only;other_board_objects_not_captured/);
    assert.match(nodes.get('board-inventory-export-message').textContent, /其他 Board 的器件、Pin、Pad、Net、图层和铜对象未读取/);
    assert.match(deepText(nodes.get('inventory')),
      /器件类型（API 原值）.*IC.*计入 BOM.*是.*器件库名称.*MCU device.*封装库名称.*LQFP-48.*制造商.*Example Semi.*制造商编号.*EX-123.*供应商.*JLC.*其它器件属性（API 原值）.*STM32/);
    const capturedRollup = nodes.get('component-rollup');
    assert.match(deepText(capturedRollup), /API 报告 1，已捕获明细 1，可归并器件库\+封装身份组 1；数量与明细行相符/);
    assert.equal(capturedRollup.children.find(child => child.className === 'component-rollup-table').children[1]
      .children[0].children[2].textContent, '1');
    assert.equal(nodes.get('pcb-preview').children.length, 1);
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /U1/);
    const gndRow = nodes.get('net-inventory').children.find(row => row.children[0]?.textContent === 'GND');
    assert.ok(gndRow, 'The captured GND Net row should be rendered.');
    const gndLengthButton = gndRow.children.find(child => child.textContent === '重新读取长度');
    const gndLengthStatus = gndRow.children.find(child => child.className.includes('net-length-refresh-status'));
    assert.ok(gndLengthButton, 'A unique captured PCB Net offers user-triggered native length refresh.');
    assert.equal(netLengthCalls.length, 0, 'Native length is not reread automatically during panel capture.');
    netLengthResult = 127;
    await gndLengthButton.click();
    assert.deepEqual(netLengthCalls, ['GND']);
    assert.match(gndLengthStatus.textContent, /JSON.*单位和含义未知.*：127。.*不表示连通性或布线完成/);
    const vccRow = nodes.get('net-inventory').children.find(row => row.children[0]?.textContent === 'VCC');
    const vccLengthButton = vccRow.children.find(child => child.textContent === '重新读取长度');
    const vccLengthStatus = vccRow.children.find(child => child.className.includes('net-length-refresh-status'));
    netLengthResult = '127';
    await vccLengthButton.click();
    assert.deepEqual(netLengthCalls, ['GND', 'VCC']);
    assert.match(vccLengthStatus.textContent, /JSON.*："127"/,
      'A string result remains a JSON string instead of being coerced to a number.');
    const auxRow = nodes.get('net-inventory').children.find(row => row.children[0]?.textContent === 'AUX');
    const auxLengthButton = auxRow.children.find(child => child.textContent === '重新读取长度');
    const auxLengthStatus = auxRow.children.find(child => child.className.includes('net-length-refresh-status'));
    netLengthResult = undefined;
    await auxLengthButton.click();
    assert.match(auxLengthStatus.textContent, /返回 undefined；长度未知/);
    netLengthResult = 12;
    changeProjectDuringNetLength = true;
    await auxLengthButton.click();
    assert.match(auxLengthStatus.textContent, /读取期间工程.*变化；长度结果作废/,
      'A target change during the async native read discards its result.');
    activeProjectUuid = 'panel-project';
    failNetLength = true;
    await gndLengthButton.click();
    assert.match(gndLengthStatus.textContent, /重新读取失败；长度未知/);
    failNetLength = false;
    const gndHighlight = gndRow.children.find(child => child.textContent === '高亮该 Net（Beta）');
    const gndUnhighlight = gndRow.children.find(child => child.textContent === '取消该 Net 高亮');
    assert.ok(gndHighlight, 'A uniquely observed PCB Net row offers direct canvas highlighting.');
    assert.ok(gndUnhighlight);
    await gndHighlight.click();
    await gndUnhighlight.click();
    assert.deepEqual(netHighlightCalls, [['highlightNet', 'GND'], ['unhighlightNet', 'GND']]);
    activeDocumentUuid = 'other-pcb';
    await gndHighlight.click();
    assert.equal(netHighlightCalls.length, 2, 'Net highlighting is blocked when the active PCB target changes.');
    assert.match(gndRow.children.find(child => child.className.includes('net-highlight-status')).textContent,
      /当前工程、PCB 文档或 Net 捕获已变化/);
    activeDocumentUuid = null;
    netHighlightCalls.length = 0;
    const gndSelectNet = gndRow.children.find(child => child.textContent === '在 EDA 中选择该 Net（Beta）');
    assert.ok(gndSelectNet, 'A uniquely observed PCB Net row offers native selection.');
    assert.match(gndRow.children.find(child => child.className.includes('net-selection-note')).textContent,
      /可能替换或影响当前选择.*捕获可能不完整/);
    selectedPrimitiveIds = ['pad-u1-gnd'];
    await gndSelectNet.click();
    assert.deepEqual(netSelectionCalls, ['GND']);
    assert.match(gndRow.children.find(child => child.className.includes('net-selection-status')).textContent,
      /已读回确认至少一个已捕获 Net “GND”图元处于选中状态/);
    selectedPrimitiveIds = [];
    await gndSelectNet.click();
    assert.deepEqual(netSelectionCalls, ['GND', 'GND']);
    assert.match(gndRow.children.find(child => child.className.includes('net-selection-status')).textContent,
      /读回未确认任何已捕获图元/);
    selectionReadbackFails = true;
    await gndSelectNet.click();
    assert.deepEqual(netSelectionCalls, ['GND', 'GND', 'GND']);
    assert.match(gndRow.children.find(child => child.className.includes('net-selection-status')).textContent,
      /选择请求，但选中 ID 读回失败/);
    selectionReadbackFails = false;
    activeDocumentUuid = 'other-pcb';
    await gndSelectNet.click();
    assert.deepEqual(netSelectionCalls, ['GND', 'GND', 'GND'], 'Net selection is blocked when the active PCB target changes.');
    activeDocumentUuid = null;
    selectedPrimitiveIds = ['pad-u1-gnd'];
    const gndUnselectNet = gndRow.children.find(child => child.textContent === '取消选择该 Net（Beta）');
    assert.ok(gndUnselectNet, 'A uniquely observed PCB Net row offers native deselection.');
    assert.match(gndRow.children.find(child => child.className.includes('net-unselection-note')).textContent,
      /只核对本次捕获图元，捕获可能不完整/);
    selectedPrimitiveIds = [];
    await gndUnselectNet.click();
    assert.deepEqual(netUnselectionCalls, ['GND']);
    assert.match(gndRow.children.find(child => child.className.includes('net-unselection-status')).textContent,
      /已读回确认所有本次捕获的 Net “GND”图元均不在选中集中.*不能证明整个 Net 均已取消选择/);
    selectedPrimitiveIds = ['pad-u1-gnd'];
    await gndUnselectNet.click();
    assert.deepEqual(netUnselectionCalls, ['GND', 'GND']);
    assert.match(gndRow.children.find(child => child.className.includes('net-unselection-status')).textContent,
      /读回仍包含已捕获图元.*未确认/);
    activeDocumentUuid = 'other-pcb';
    await gndUnselectNet.click();
    assert.deepEqual(netUnselectionCalls, ['GND', 'GND'], 'Net deselection is blocked when the active PCB target changes.');
    activeDocumentUuid = null;
    selectedPrimitiveIds = ['pad-u1-gnd'];
    const gndPads = gndRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'));
    assert.ok(gndPads, 'The GND row should list its observed physical Pad.');
    const gndPadRow = gndPads.children.find(child => child.className === 'pad-net-rows').children[0];
    const nativePadFacts = gndPadRow.children.find(child => child.className === 'pad-net-facts');
    assert.match(nativePadFacts.textContent,
      /原始 API：X 6\.25 · Y -4\.5 · 旋转 90 · Layer 1 · Pad 类型 标识点（原值 2） · 金属化 true · 孔偏移 X 1\.25 Y -0\.5 · 孔角 45/);
    assert.match(nativePadFacts.textContent, /坐标、孔偏移单位与参考框架未验证/);
    const rawPadDetails = gndPadRow.children.find(child => child.className === 'pad-raw-geometry');
    assert.ok(rawPadDetails);
    assert.equal(rawPadDetails.children[1].textContent, 'Primitive ID：pad-u1-gnd');
    assert.match(rawPadDetails.children[2].textContent, /shape：\{"shape":"圆, <script>alert\(1\)<\/script>","width":1\.25\}/);
    assert.equal(rawPadDetails.children[3].textContent, 'hole：null');
    assert.equal(rawPadDetails.children[2].children.length, 0, 'Raw geometry is inserted as text, never parsed as HTML.');
    const selectPadButton = rawPadDetails.children.find(child => child.textContent === '在 EDA 中选择此 Pad（Beta）');
    assert.ok(selectPadButton, 'A unique Pad ID from the current PCB capture exposes native selection.');
    assert.match(rawPadDetails.children.find(child => child.className.includes('pad-selection-note')).textContent,
      /可能替换或影响当前选择.*真实插件宿主行为尚未验证/);
    await selectPadButton.click();
    assert.deepEqual(padSelectionCalls, [['pad-u1-gnd']]);
    const selectionStatus = rawPadDetails.children.find(child => child.className.includes('pad-selection-status'));
    assert.match(selectionStatus.textContent, /已接受请求，并已读回确认此 Pad 处于选中状态/);
    selectedPrimitiveIds = [];
    await selectPadButton.click();
    assert.deepEqual(padSelectionCalls, [['pad-u1-gnd'], ['pad-u1-gnd']]);
    assert.match(selectionStatus.textContent, /已接受请求，但选中 ID 读回未包含此 Pad/);
    selectionReadbackFails = true;
    await selectPadButton.click();
    assert.match(selectionStatus.textContent, /已接受请求，但选中 ID 读回失败/);
    selectionReadbackFails = false;
    const selectApi = api.pcb_SelectControl;
    const readSelectedIds = selectApi.getAllSelectedPrimitives_PrimitiveId;
    selectApi.getAllSelectedPrimitives_PrimitiveId = undefined;
    await selectPadButton.click();
    assert.match(selectionStatus.textContent, /已接受选择请求.*没有可用的选中 ID 读回/);
    selectApi.getAllSelectedPrimitives_PrimitiveId = readSelectedIds;
    activeDocumentUuid = 'other-pcb';
    await selectPadButton.click();
    assert.equal(padSelectionCalls.length, 4, 'Selection is blocked after the active PCB target changes.');
    assert.match(selectionStatus.textContent, /PCB 文档或 Pad 捕获已变化/);
    activeDocumentUuid = null;
    activeProjectUuid = 'other-project';
    await selectPadButton.click();
    assert.equal(padSelectionCalls.length, 4, 'Selection is blocked when the active project no longer matches the capture.');
    activeProjectUuid = 'panel-project';
    const selectCapturedNetPads = gndRow.children.find(child =>
      child.textContent === '选择本次已捕获的该 Net Pad（Beta）');
    assert.ok(selectCapturedNetPads, 'A unique PCB Net row offers selection of its captured physical Pads.');
    assert.match(gndRow.children.find(child => child.className.includes('net-pad-selection-note')).textContent,
      /最多 50 个.*捕获可能不完整.*不表示电气连通.*真实宿主行为尚未验证/);
    selectedPrimitiveIds = ['pad-u1-gnd', 'pad-2'];
    await selectCapturedNetPads.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd', 'pad-2']);
    assert.match(gndRow.children.find(child => child.className.includes('net-pad-selection-status')).textContent,
      /已读回确认 2 个本次捕获的 Net “GND” Pad 均处于选中状态/);
    const netPadCallsBeforeTargetMismatch = padSelectionCalls.length;
    activeDocumentUuid = 'other-pcb';
    await selectCapturedNetPads.click();
    assert.equal(padSelectionCalls.length, netPadCallsBeforeTargetMismatch,
      'Net Pad selection is blocked after the active PCB target changes.');
    assert.match(gndRow.children.find(child => child.className.includes('net-pad-selection-status')).textContent,
      /工程、PCB 焦点或 Net\/Pad 捕获已变化/);
    activeDocumentUuid = null;
    const highlightNetButton = rawPadDetails.children.find(child => child.textContent === '高亮该 Net（Beta）');
    const unhighlightNetButton = rawPadDetails.children.find(child => child.textContent === '取消该 Net 高亮');
    assert.ok(highlightNetButton, 'A uniquely observed Pad Net exposes the official canvas highlight action.');
    assert.ok(unhighlightNetButton);
    await highlightNetButton.click();
    await unhighlightNetButton.click();
    assert.deepEqual(netHighlightCalls, [['highlightNet', 'GND'], ['unhighlightNet', 'GND']]);
    assert.match(rawPadDetails.children.at(-1).textContent, /不表示铜连通或 DRC 通过/);
    const exportPadNetCsv = nodes.get('export-pad-net-csv');
    assert.equal(exportPadNetCsv.disabled, false);
    const netFilter = nodes.get('net-filter');
    netFilter.value = 'VCC';
    netFilter.listeners.get('input')();
    assert.equal(nodes.get('net-inventory').children.some(row => row.children[0]?.textContent === 'GND'), false,
      'The active Net search hides GND before exporting.');
    exportKind = 'pad-net';
    await exportPadNetCsv.click();
    const csvBytes = new Uint8Array(await exportedPadNetCsv);
    assert.deepEqual([...csvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV includes a UTF-8 BOM for spreadsheet apps.');
    const downloadedPadNetCsv = new TextDecoder().decode(csvBytes);
    assert.match(downloadedPadNetCsv, /^schema_id,row_type,/);
    assert.deepEqual(downloadedPadNetCsv.split('\r\n')[0].split(',').slice(-3),
      ['shape_json', 'hole_json', 'primitive_lock']);
    assert.ok(downloadedPadNetCsv.includes(",6.25,'-4.5,90,2,1.25,'-0.5,45,true,\"{"),
      'CSV includes the captured native pad type, formula-safe raw hole placement, and metallization values.');
    assert.ok(downloadedPadNetCsv.includes(',"{""shape"":""圆, <script>alert(1)</script>"",""width"":1.25}",null'),
      'CSV preserves the raw Pad shape JSON and a null hole value.');
    assert.ok(downloadedPadNetCsv.includes(',UNKNOWN:api_missing:getState_Pad,UNKNOWN:api_missing:getState_Hole,UNKNOWN:api_missing:getState_PrimitiveLock\r\n'),
      'Missing shape, hole, and lock getters remain explicit unknown values.');
    assert.ok(downloadedPadNetCsv.includes(',true\r\n'), 'Captured Pad lock state is exported.');
    assert.ok(downloadedPadNetCsv.includes(',UNKNOWN:api_missing:getState_PrimitiveLock\r\n'),
      'An unavailable Pad lock getter remains explicit unknown.');
    assert.match(downloadedPadNetCsv, /"1,""A"/);
    assert.match(downloadedPadNetCsv, /,GND,/,
      'Export retains the captured GND pad even when the UI filter hides its Net.');
    assert.match(downloadedPadNetCsv, /,'=1\+1,/,
      'CSV prefixes formula-like EDA text so spreadsheet apps treat it as text.');
    assert.match(downloadedPadNetCsv, /UNKNOWN:api_missing:getState_Net/);
    assert.match(downloadedPadNetCsv,
      /UNKNOWN:component_owner_unresolved,component-1,unknown,parent_component_not_present_in_component_inventory/);
    assert.match(downloadedPadNetCsv, /pcb-agent-pad-net-capture\/3/);
    assert.equal(downloadedPadNetCsv.match(/\r\n/g)?.length, 5, 'CSV contains all captured Pad rows plus a header.');
    assert.match(nodes.get('pad-net-export-message').textContent, /不受搜索筛选影响/);
    const netInventoryExport = nodes.get('export-net-inventory-csv');
    assert.equal(netInventoryExport.disabled, false);
    const capturedNetReadCount = netReads;
    exportKind = 'net-inventory-csv';
    await netInventoryExport.click();
    const netInventoryCsv = new TextDecoder().decode(await exportedNetInventoryCsv).replace(/^\uFEFF/, '');
    assert.match(netInventoryCsv, /schema_id,row_type,project_uuid.*net_name,net_length_json,net_length_unit/);
    assert.match(netInventoryCsv, /pcb-agent-net-inventory-capture\/2,net,panel-project/);
    assert.ok(netInventoryCsv.includes('GND,127,UNKNOWN:unit_not_verified'),
      'A numeric API length remains a JSON number.');
    assert.ok(netInventoryCsv.includes('VCC,"""=1+1""",UNKNOWN:unit_not_verified'),
      'A formula-like string remains a JSON string and cannot become a spreadsheet formula.');
    assert.ok(netInventoryCsv.includes('AUX,UNKNOWN:property_missing:length,UNKNOWN:unit_not_verified'),
      'Unobserved API length remains explicitly unknown.');
    assert.equal(netInventoryCsv.split('\r\n').filter(Boolean).length, 4,
      'Net export contains all captured rows regardless of the active search filter.');
    assert.equal(netReads, capturedNetReadCount, 'Net CSV export reuses the snapshot without rereading EDA.');
    assert.match(nodes.get('net-inventory-export-message').textContent, /API 原值、单位未知.*不表示物理连通/);
    const csvDownload = globalThis.document.createdElements.find(element => element.download === 'pcb-agent-pad-net-capture.csv');
    assert.ok(csvDownload);
    assert.equal(csvDownload.clickCount, 1);
    const componentExportButton = nodes.get('export-component-inventory-csv');
    assert.equal(componentExportButton.disabled, false);
    assert.equal(nodes.get('export-schematic-pin-net-csv').disabled, true,
      'Logical Pin-Net export is only available for a schematic page.');
    assert.equal(nodes.get('export-schematic-nc-csv').disabled, true,
      'Explicit NC export is only available for a schematic page.');
    const componentRowBeforeFilter = nodes.get('inventory').children.find(row => row.className === 'component-row');
    const componentFilter = nodes.get('inventory-filter');
    componentFilter.value = 'absent-search-term';
    componentFilter.listeners.get('input')();
    assert.equal(componentRowBeforeFilter.hidden, true, 'The active inventory search hides the captured component row.');
    exportKind = 'component-inventory-csv';
    await componentExportButton.click();
    const componentCsvBytes = new Uint8Array(await exportedComponentInventoryCsv);
    assert.deepEqual([...componentCsvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const componentCsv = new TextDecoder().decode(componentCsvBytes);
    assert.match(componentCsv, /pcb-agent-component-inventory\/3/);
    assert.match(componentCsv, /component-1,U1,Panel fixture/);
    assert.match(componentCsv, /component-1-unique/);
    assert.match(nodes.get('component-inventory-export-message').textContent, /不受搜索筛选影响/);
    const componentCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-component-inventory.csv');
    assert.ok(componentCsvDownload);
    assert.equal(componentCsvDownload.clickCount, 1);
    const footprintPadExportButton = nodes.get('export-footprint-pad-csv');
    assert.equal(footprintPadExportButton.disabled, false);
    const capturedFootprintGeometryReads = footprintGeometryReads;
    exportKind = 'footprint-pad-csv';
    await footprintPadExportButton.click();
    const footprintPadCsvBytes = new Uint8Array(await exportedFootprintPadCsv);
    assert.deepEqual([...footprintPadCsvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const footprintPadCsv = new TextDecoder().decode(footprintPadCsvBytes);
    assert.match(footprintPadCsv, /pcb-agent-footprint-pad-library\/2/);
    assert.match(footprintPadCsv, /footprint-library,fp-456/);
    assert.match(footprintPadCsv, /library-pad-1/);
    assert.match(footprintPadCsv, /,'=1\+1,/,
      'Formula-like library pad numbers are exported as text.');
    assert.match(footprintPadCsv, /25,-50,0,40,20/);
    assert.match(nodes.get('footprint-pad-export-message').textContent, /封装局部 mil.*不表示 PCB 实例坐标或电气绑定/);
    assert.equal(footprintGeometryReads, capturedFootprintGeometryReads,
      'CSV export reuses captured footprint geometry without rereading EDA.');
    const footprintPadCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-footprint-pad-geometry.csv');
    assert.ok(footprintPadCsvDownload);
    assert.equal(footprintPadCsvDownload.clickCount, 1);
    const componentRollupExportButton = nodes.get('export-component-rollup-csv');
    assert.equal(componentRollupExportButton.disabled, false);
    exportKind = 'component-rollup-csv';
    await componentRollupExportButton.click();
    const componentRollupCsv = new TextDecoder().decode(new Uint8Array(await exportedComponentRollupCsv));
    assert.match(componentRollupCsv, /pcb-agent-component-rollup\/1/);
    assert.match(componentRollupCsv, /device_footprint_group/);
    assert.match(componentRollupCsv, /not_connected,not_connected,not_evaluated/);
    assert.match(nodes.get('component-rollup-export-message').textContent,
      /当前捕获器件的数量汇总.*不含实时价格、库存或兼容性/);
    const componentRollupCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-component-rollup.csv');
    assert.ok(componentRollupCsvDownload);
    assert.equal(componentRollupCsvDownload.clickCount, 1);
    componentFilter.value = '';
    componentFilter.listeners.get('input')();
    netFilter.value = '';
    netFilter.listeners.get('input')();
    const locateU1 = gndPadRow.children.find(child => child.textContent === '定位器件中心');
    assert.ok(locateU1, 'A uniquely owned Pad should provide device-centre navigation.');
    const previewSearch = nodes.get('pcb-preview-search');
    previewSearch.value = 'missing';
    previewSearch.listeners.get('input')();
    assert.match(nodes.get('pcb-preview-status').textContent, /未找到匹配位号/);
    await locateU1.click();
    assert.equal(previewSearch.value, '', 'Pad navigation clears the preview search.');
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /U1/);
    assert.match(nodes.get('pcb-preview').children[0].getAttribute('class'), /selected/);
    assert.match(nodes.get('pcb-preview-status').textContent, /选择该器件中心；此示意不表示 Pad 坐标/);
    const locatePadPosition = gndPadRow.children.find(child => child.textContent === '查看 Pad 原始 X/Y');
    assert.ok(locatePadPosition, 'A uniquely identified Pad with finite coordinates should expose raw field navigation.');
    await locatePadPosition.click();
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /物理 Pad 1,"A · ID pad-u1-gnd/);
    assert.match(nodes.get('pcb-preview-status').textContent, /坐标框架和锚点未验证，未叠加到器件位置图/);
    assert.equal(nodes.get('pcb-preview').children.filter(child => child.getAttribute('data-preview-pad-index') !== null).length, 0,
      'Pad raw coordinates are not overlaid on the component position plot.');
    let previewScrolls = 0;
    nodes.get('preview-card').scrollIntoView = () => { previewScrolls += 1; };
    const componentRow = nodes.get('inventory').children.find(row => row.className === 'component-row');
    const locateComponent = componentRow.children.find(child => child.textContent === '定位位置示意');
    assert.ok(locateComponent, 'A uniquely identified PCB component should expose location preview.');
    previewSearch.value = 'missing';
    previewSearch.listeners.get('input')();
    await locateComponent.click();
    assert.equal(previewSearch.value, '', 'Component navigation clears the preview search.');
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /U1/);
    assert.match(nodes.get('pcb-preview').children[0].getAttribute('class'), /selected/);
    assert.match(nodes.get('pcb-preview-status').textContent, /器件中心位置示意/);
    assert.equal(previewScrolls, 1);
    assert.match(html, /可从 Net\/Pad 或 DRC 项查看.*不叠加到器件位置图/);
    const componentFacts = nodes.get('inventory').children[0].children.find(child => child.className === 'inventory-grid');
    assert.equal(factValue(componentFacts, '镜像（API 原值）').textContent, 'false');
    assert.equal(factValue(componentFacts, '锁定状态').textContent, '已锁定');
    assert.match(html, /id="edit-state"[^>]*>已禁用</);
    assert.match(html, /官方 API 未提供可验证的宿主 session 与工程路径绑定/);
    assert.ok(nodes.has('edit-message'));
    assert.match(nodes.get('inventory').children[0].children[0].textContent, /U1/);
    assert.equal(nodes.get('copper-layers').textContent, '2');
    assert.equal(nodes.get('differential-pairs').textContent, '未知');
    assert.equal(nodes.get('track-primitives').textContent, '2');
    assert.equal(nodes.get('vias').textContent, '1');
    assert.equal(nodes.get('board-outlines').textContent, '2');
    assert.equal(nodes.get('copper-pours').textContent, '3');
    assert.match(nodes.get('pcb-layers').children.map(row => row.textContent).join('\n'), /Top · SIGNAL · 显示/);
    assert.match(nodes.get('pcb-layers').children.map(row => row.textContent).join('\n'), /ID 1 · Top · SIGNAL/);
    assert.match(nodes.get('pcb-layers').children.map(row => row.textContent).join('\n'), /Unused · SIGNAL · 未使用/);
    assert.match(nodes.get('pcb-layers').children.map(row => row.textContent).join('\n'), /ID 未知（property_missing:id） · Unused/);
    const topLayerRow = nodes.get('pcb-layers').children.find(row => row.textContent.includes('ID 1 · Top'));
    const filterTopLayerCopper = topLayerRow.children.find(child => child.className.includes('layer-copper-filter'));
    assert.ok(filterTopLayerCopper, 'A unique observed PCB layer offers exact filtering over captured copper primitives.');
    await filterTopLayerCopper.click();
    assert.equal(nodes.get('copper-primitives').children.length, 2,
      'The exact Layer ID filter includes only captured copper primitives observed on Layer 1.');
    assert.match(nodes.get('copper-primitive-count').textContent, /API Layer ID 1.*未知 Layer ID 已排除.*不代表该层完整覆盖/);
    const layerExport = nodes.get('export-layer-inventory-csv');
    assert.equal(layerExport.disabled, false);
    exportKind = 'layer-inventory-csv';
    await layerExport.click();
    const layerCsv = new TextDecoder().decode(await exportedLayerInventoryCsv).replace(/^\uFEFF/, '');
    const layerLines = layerCsv.trimEnd().split('\r\n');
    assert.deepEqual(layerLines[0].split(',').slice(-4), [
      'layer_id', 'layer_name', 'layer_type', 'layer_status_raw',
    ]);
    assert.equal(layerLines.length, 5, 'CSV contains a header and every captured layer.');
    const layerHeader = layerLines[0].split(',');
    const layerIdIndex = layerHeader.indexOf('layer_id');
    const layerNameIndex = layerHeader.indexOf('layer_name');
    const csvLayerRows = layerLines.slice(1).map(line => line.split(','));
    assert.ok(csvLayerRows.some(row => row[layerIdIndex] === '1' && row[layerNameIndex] === 'Top'));
    assert.ok(csvLayerRows.some(row => row[layerIdIndex] === 'UNKNOWN:property_missing:id' && row[layerNameIndex] === 'Unused'));
    assert.ok(csvLayerRows.some(row => row[layerIdIndex] === "'=1+1" && row[layerNameIndex] === 'Formula'),
      'Formula-like captured layer values are escaped in CSV.');
    assert.match(layerLines[1], /pcb-agent-layer-inventory-capture\/1,layer,panel-project,panel-project\/panel-schematic\/panel-pcb,panel-schematic,panel-pcb,/);
    assert.equal(layerReads, 1, 'Layer CSV export reuses the snapshot without rereading EDA.');
    const physicalStackupExport = nodes.get('export-physical-stackup-csv');
    assert.equal(physicalStackupExport.disabled, false,
      'A captured PCB can export physical stackup state, including unknown results.');
    exportKind = 'physical-stackup-csv';
    await physicalStackupExport.click();
    const stackupCsv = new TextDecoder().decode(await exportedPhysicalStackupCsv).replace(/^\uFEFF/, '');
    const stackupLines = stackupCsv.trimEnd().split('\r\n');
    assert.equal(stackupLines.length, 3, 'Both observed physical layer rows are exported beside the CSV header.');
    assert.match(stackupLines[0], /physical_stackup_status,physical_stackup_reason,stackup_status,stackup_reason/);
    assert.match(stackupLines[1], /pcb-agent-physical-stackup-capture\/1,layer,panel-project/);
    assert.ok(stackupCsv.includes('string,Top'));
    assert.ok(stackupCsv.includes('string,Inner'));
    assert.match(nodes.get('stackup-layer-crosswalk-summary').textContent,
      /按原始 ID 值精确相等形成候选：候选 2 · 未映射 0 · 歧义 0 · 未知 0/);
    assert.match(deepText(nodes.get('stackup-layer-crosswalk-list')),
      /叠层行 1 · ID 1 · Top · SIGNAL · ID 对照 候选 ID 相等.*编辑器图层 ID 1 · Top · SIGNAL.*名称 一致.*类型 一致/);
    const stackupTopRow = nodes.get('stackup-layer-crosswalk-list').children[0];
    const stackupCopperFilter = stackupTopRow.children.find(child =>
      child.textContent === '按候选 Layer ID 筛选已捕获铜图元');
    assert.ok(stackupCopperFilter,
      'A candidate exact-value crosswalk with a unique editor Layer ID offers captured copper filtering.');
    let copperScrolls = 0;
    nodes.get('copper-primitives').scrollIntoView = () => { copperScrolls += 1; };
    await stackupCopperFilter.click();
    assert.equal(nodes.get('copper-primitives').children.length, 2,
      'The crosswalk action filters only captured primitives on the candidate editor Layer ID.');
    assert.match(nodes.get('copper-primitive-count').textContent, /API Layer ID 1.*未知 Layer ID 已排除/);
    assert.equal(copperScrolls, 1, 'Filtering from a crosswalk row scrolls to the copper inventory.');
    assert.equal(layerReads, 1, 'Stackup CSV export reuses the captured snapshot without rereading EDA.');
    assert.match(nodes.get('physical-stackup-export-message').textContent, /不证明板厂叠层、阻抗或制造合规/);
    const stackupCrosswalkExport = nodes.get('export-stackup-layer-crosswalk-csv');
    assert.equal(stackupCrosswalkExport.disabled, false,
      'The captured PCB crosswalk, including unknown/missing states, can be exported.');
    exportKind = 'stackup-layer-crosswalk-csv';
    await stackupCrosswalkExport.click();
    const stackupCrosswalkDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-stackup-layer-crosswalk.csv');
    assert.ok(stackupCrosswalkDownload);
    assert.equal(stackupCrosswalkDownload.clickCount, 1);
    const stackupCrosswalkCsv = new TextDecoder().decode(await exportedStackupLayerCrosswalkCsv).replace(/^\uFEFF/, '');
    assert.match(stackupCrosswalkCsv, /pcb-agent-stackup-layer-crosswalk\/2,summary/);
    assert.match(stackupCrosswalkCsv, /native_id_equality_is_candidate_only;semantic_mapping_unconfirmed/);
    assert.equal(stackupCrosswalkCsv.split('\r\n').filter(Boolean).length, 4,
      'Crosswalk CSV includes a summary row and both observed layer mappings.');
    assert.match(stackupCrosswalkCsv, /,0,number,1,candidate,/);
    assert.match(nodes.get('stackup-layer-crosswalk-export-status').textContent, /已导出 2 条物理叠层对照记录/);
    const copperExport = nodes.get('export-copper-primitives-csv');
    assert.equal(copperExport.disabled, false);
    const copperFilter = nodes.get('copper-primitive-filter');
    copperFilter.value = 'GND';
    copperFilter.listeners.get('input')();
    const selectFilteredCopper = nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-action'));
    assert.ok(selectFilteredCopper && !selectFilteredCopper.disabled,
      'The current copper filter offers a bounded action for uniquely captured primitives.');
    assert.match(nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-note')).textContent, /可能替换或影响当前选集.*真实宿主行为尚未验证/);
    selectedPrimitiveIds = ['arc-1', 'via-1', 'pour-1'];
    await selectFilteredCopper.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['arc-1', 'via-1', 'pour-1'],
      'Bulk copper selection follows the active text filter and captured order.');
    assert.match(nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-status')).textContent,
    /已读回确认 3 个筛选铜图元均处于选中状态/);

    copperFilter.value = '';
    copperFilter.listeners.get('input')();
    const selectAllCopper = nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-action'));
    selectedPrimitiveIds = ['=trace-1', 'arc-1', 'via-1', 'outline-1', 'pour-1'];
    await selectAllCopper.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['=trace-1', 'arc-1', 'via-1', 'outline-1', 'pour-1'],
      'Missing primitive IDs are excluded while every unique captured copper ID remains selectable.');
    assert.match(nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-status')).textContent,
    /排除缺失或歧义 ID 3 条/);

    copperFilter.value = 'USB_D+';
    copperFilter.listeners.get('input')();
    assert.equal(nodes.get('copper-primitives').children.length, 1,
      'The active filter shows only the matching trace before export.');
    const traceRow = nodes.get('copper-primitives').children[0];
    const selectTrace = traceRow.children.find(child => child.textContent === '在 EDA 中选择此直线走线（Beta）');
    assert.ok(selectTrace, 'A uniquely captured copper primitive exposes native selection.');
    selectedPrimitiveIds = ['=trace-1'];
    await selectTrace.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['=trace-1']);
    assert.match(traceRow.children.find(child => child.className.includes('copper-selection-status')).textContent,
      /已读回确认此直线走线处于选中状态/);
    const copperSelectionCalls = padSelectionCalls.length;
    activeDocumentUuid = 'other-pcb';
    await selectTrace.click();
    assert.equal(padSelectionCalls.length, copperSelectionCalls,
      'Copper selection is blocked after the active PCB target changes.');
    assert.match(traceRow.children.find(child => child.className.includes('copper-selection-status')).textContent,
      /PCB 文档或 直线走线 捕获已变化/);
    activeDocumentUuid = null;
    const capturedPrimitiveReadCount = copperPrimitiveReads;
    exportKind = 'copper-primitives-csv';
    await copperExport.click();
    const copperCsv = new TextDecoder().decode(await exportedCopperPrimitivesCsv).replace(/^\uFEFF/, '');
    const copperLines = copperCsv.trimEnd().split('\r\n');
    assert.equal(copperLines.length, 9, 'CSV contains the header and all eight captured copper primitives.');
    assert.match(copperLines[0], /primitive_rows_captured,track_inventory_status,track_inventory_reason,track_count_reported/);
    assert.match(copperLines[0], /coordinate_unit,width_unit,primitive_kind,primitive_id/);
    assert.equal(copperLines[0].split(',').at(-1), 'primitive_lock_raw');
    assert.match(copperLines[1], /pcb-agent-copper-primitive-capture\/2,primitive,panel-project/);
    assert.ok(copperLines[1].endsWith(',false'), 'Observed false lock state is exported without coercion.');
    assert.ok(copperLines[2].endsWith(',UNKNOWN:api_missing:getState_PrimitiveLock'),
      'A missing lock getter remains explicitly unknown in the CSV.');
    assert.ok(copperCsv.includes('UNKNOWN:coordinate_unit_not_verified,UNKNOWN:width_unit_not_verified'));
    assert.ok(copperCsv.includes(",line,'=trace-1,USB_D+,1,10,20,30,40,,,8,"),
      'Formula-like IDs are escaped while raw line coordinates and width are retained.');
    assert.ok(copperCsv.includes('arc,arc-1,GND,2,1,2,3,4,,,6,90,'),
      'Arc fields are retained in their matching columns.');
    assert.ok(copperCsv.includes('via,via-1,GND,UNKNOWN:layer_not_exposed_by_current_api'));
    assert.ok(copperCsv.includes('UNKNOWN:api_missing:getState_HoleDiameter,20,through,'),
      'Unknown Via fields remain explicit while observed Via fields are retained.');
    assert.ok(copperCsv.includes('"[100,200,""L"",300,400]"'),
      'Board outline source is serialized as raw JSON with CSV quoting.');
    assert.ok(copperCsv.includes("'=ZONE"), 'Formula-like copper pour names are escaped.');
    assert.equal(copperPrimitiveReads, capturedPrimitiveReadCount,
      'Copper primitive CSV export reuses the current snapshot without rereading EDA.');
    assert.match(nodes.get('copper-primitive-export-message').textContent, /不受筛选或显示上限影响/);
    const constraintRegionExport = nodes.get('export-constraint-regions-csv');
    assert.equal(constraintRegionExport.disabled, false);
    const constraintRegionFilter = nodes.get('constraint-region-filter');
    constraintRegionFilter.value = 'keep_out';
    constraintRegionFilter.listeners.get('input')();
    assert.equal(nodes.get('constraint-regions').children.length, 1,
      'Searching a raw region name filters the visible captured region rows.');
    assert.match(nodes.get('constraint-region-filter-status').textContent, /匹配 1 \/ 2 条/);
    constraintRegionFilter.value = 'no-such-region';
    constraintRegionFilter.listeners.get('input')();
    assert.equal(nodes.get('constraint-regions').children[0].className, 'empty');
    assert.match(nodes.get('constraint-region-filter-status').textContent, /匹配 0 \/ 2 条/);
    const capturedRegionReadCount = constraintRegionReads;
    exportKind = 'constraint-regions-csv';
    await constraintRegionExport.click();
    const constraintRegionCsv = new TextDecoder().decode(new Uint8Array(await exportedConstraintRegionsCsv)).replace(/^\uFEFF/, '');
    const constraintRegionLines = constraintRegionCsv.trimEnd().split('\r\n');
    assert.equal(constraintRegionLines.length, 3,
      'CSV includes every captured region row even when the active filter matches none.');
    assert.match(constraintRegionLines[0], /region_inventory_status,region_inventory_reason,region_count_reported,region_rows_captured/);
    assert.match(constraintRegionLines[1], /pcb-agent-constraint-region-capture\/1,region,panel-project/);
    assert.ok(constraintRegionCsv.includes("'=region-1"), 'Formula-like captured region IDs are escaped.');
    assert.ok(constraintRegionCsv.includes("'=KEEP_OUT"), 'Formula-like observed region names are escaped.');
    assert.ok(constraintRegionCsv.includes('UNKNOWN:api_missing:getState_RegionName'),
      'Missing captured region names remain explicit unknowns in CSV.');
    assert.ok(constraintRegionCsv.includes('"[100,200,""L"",300,400]"'),
      'The CSV retains the captured raw polygon source as JSON without geometric interpretation.');
    assert.equal(constraintRegionReads, capturedRegionReadCount,
      'CSV export reuses the captured snapshot without rereading EDA.');
    assert.match(nodes.get('constraint-region-export-message').textContent, /不受筛选或显示上限影响.*不表示 DRC 或制造合规/);
    assert.equal(nodes.get('run-pcb-drc').disabled, false);
    assert.equal(nodes.get('read-pcb-ratlines').disabled, false);
    assert.equal(nodes.get('export-drc').disabled, true);
    assert.equal(nodes.get('compare-net-names').disabled, false);
    await nodes.get('compare-net-names').click();
    assert.match(nodes.get('net-name-comparison-status').textContent, /Net 名称集合一致/);
    assert.match(deepText(nodes.get('net-name-comparison')), /不证明 Pin→Pad 映射.*真实宿主验证/);
    const netNameComparisonExport = nodes.get('export-net-name-comparison-csv');
    assert.equal(netNameComparisonExport.disabled, false, 'A completed observed comparison can be exported.');
    exportKind = 'net-name-comparison-csv';
    await netNameComparisonExport.click();
    const netNameComparisonBytes = new Uint8Array(await exportedNetNameComparisonCsv);
    assert.deepEqual([...netNameComparisonBytes.slice(0, 3)], [0xef, 0xbb, 0xbf]);
    const netNameComparisonCsv = new TextDecoder().decode(netNameComparisonBytes);
    assert.match(netNameComparisonCsv, /pcb-agent-net-name-comparison\/1,summary,observed/);
    assert.ok(netNameComparisonCsv.includes(',common_name,'), 'The CSV includes shared names.');
    assert.match(netNameComparisonCsv, /panel-project,panel-pcb,/);
    assert.match(nodes.get('net-name-comparison-export-message').textContent, /名称相同不证明电气连通或 Pin—Pad 映射/);
    const netNameComparisonDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-net-name-comparison.csv');
    assert.ok(netNameComparisonDownload);
    assert.equal(netNameComparisonDownload.clickCount, 1);
    exportKind = 'drc';
    assert.equal(schematicNetReads, 1);
    await nodes.get('run-pcb-drc').click();
    assert.equal(nodes.get('drc-result-state').textContent, '存在违规');
    assert.equal(nodes.get('drc-total-count').textContent, '3');
    assert.equal(nodes.get('export-drc').disabled, false);
    const selectFilteredDrcObjects = nodes.get('select-filtered-drc-objects');
    assert.equal(selectFilteredDrcObjects.disabled, false);
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /当前筛选明细 2 项；可选的唯一匹配图元 3 个；排除对象引用 1 个；排除非铜对象引用 0 个；无可选对象的违规行 0 项.*DRC 总数 3 项/);
    selectedPrimitiveIds = ['pad-u1-gnd', '=trace-1', 'component-1'];
    await selectFilteredDrcObjects.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd', '=trace-1', 'component-1'],
      'Bulk selection uses only unique captured object IDs and deduplicates in visible row order.');
    assert.match(nodes.get('drc-bulk-selection-status').textContent, /已读回确认 3 个筛选对象均处于选中状态.*排除对象引用 1 个/);
    const drcCopperOnly = nodes.get('drc-copper-only');
    assert.equal(drcCopperOnly.disabled, false, 'Copper-only filtering is enabled for the current DRC target.');
    drcCopperOnly.checked = true;
    drcCopperOnly.listeners.get('change')();
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /当前筛选明细 2 项；可选的唯一匹配图元 1 个；排除对象引用 0 个；排除非铜对象引用 3 个.*已启用铜类筛选，仅包含走线、圆弧和过孔/);
    selectedPrimitiveIds = ['=trace-1'];
    await selectFilteredDrcObjects.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['=trace-1'],
      'Copper-only bulk selection excludes pads, components, and unknown DRC object types.');
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /已读回确认 1 个筛选对象均处于选中状态；排除对象引用 0 个；排除非铜对象引用 3 个/);
    drcCopperOnly.checked = false;
    drcCopperOnly.listeners.get('change')();
    const bulkCallsBeforePostSelectionDrift = padSelectionCalls.length;
    selectionReadbackChangesProject = true;
    await selectFilteredDrcObjects.click();
    assert.equal(padSelectionCalls.length, bulkCallsBeforePostSelectionDrift + 1,
      'The API request is sent before a project change discovered in the post-call readback.');
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /API 已接受选择请求，但无法确认读回后的工程.*请求未确认/);
    activeProjectUuid = 'panel-project';
    const bulkSelectionCallsBeforeMismatch = padSelectionCalls.length;
    activeProjectUuid = 'changed-project';
    await selectFilteredDrcObjects.click();
    assert.equal(padSelectionCalls.length, bulkSelectionCallsBeforeMismatch,
      'Bulk selection is blocked when the current project no longer matches the exact DRC capture.');
    assert.match(nodes.get('drc-bulk-selection-status').textContent, /当前工程、PCB 焦点、DRC 结果或对象捕获已变化/);
    activeProjectUuid = 'panel-project';
    assert.equal(nodes.get('drc-violations').children[0].children[2].textContent, '<script>raw</script>');
    const drcFilter = nodes.get('drc-filter');
    const filterDrcRows = () => nodes.get('drc-violations').children.filter(row => row.className === 'component-row');
    assert.equal(filterDrcRows().length, 2);
    assert.equal(drcCalls, 1);
    drcFilter.value = 'v1';
    drcFilter.listeners.get('input')();
    assert.equal(filterDrcRows().length, 1);
    assert.match(deepText(filterDrcRows()[0]), /v1/);
    assert.doesNotMatch(deepText(filterDrcRows()[0]), /v2/);
    assert.equal(nodes.get('drc-total-count').textContent, '3', 'Filtering details must preserve the native DRC total.');
    assert.match(nodes.get('drc-filter-status').textContent, /匹配 1\/2 项；DRC 总数 3 项/);
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /当前筛选明细 1 项；可选的唯一匹配图元 1 个；排除对象引用 1 个；排除非铜对象引用 0 个；无可选对象的违规行 0 项/);
    assert.equal(selectFilteredDrcObjects.disabled, false);
    selectedPrimitiveIds = ['pad-u1-gnd'];
    await selectFilteredDrcObjects.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd'],
      'The bulk action is recalculated from the current text filter.');
    const drcRuleButton = ruleName => nodes.get('drc-groups').children
      .map(item => item.children[0])
      .find(button => button?.textContent.startsWith(ruleName));
    const spacingExtension = drcRuleButton('间距扩展');
    assert.ok(spacingExtension, 'Captured native rule groups should be interactive.');
    assert.equal(spacingExtension.getAttribute('aria-pressed'), 'false');
    await spacingExtension.click();
    assert.equal(filterDrcRows().length, 0, 'The exact rule filter combines with the current text filter.');
    assert.equal(selectFilteredDrcObjects.disabled, true,
      'The bulk action is disabled when the combined filters contain no captured DRC rows.');
    assert.equal(nodes.get('drc-total-count').textContent, '3', 'Selecting a group does not change native totals.');
    assert.equal(nodes.get('drc-failed-items').textContent, '0', 'Selecting a group does not change failed rule count.');
    assert.match(nodes.get('drc-filter-status').textContent, /规则筛选：间距扩展.*文本筛选：“v1”/);
    drcFilter.value = 'second';
    drcFilter.listeners.get('input')();
    assert.equal(filterDrcRows().length, 1, 'Text search narrows the selected rule group.');
    assert.match(deepText(filterDrcRows()[0]), /v2/);
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /当前筛选明细 1 项；可选的唯一匹配图元 2 个；排除对象引用 0 个/);
    selectedPrimitiveIds = ['=trace-1', 'component-1'];
    await selectFilteredDrcObjects.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['=trace-1', 'component-1'],
      'Bulk selection follows the active rule and text filters.');
    selectedPrimitiveIds = ['component-1'];
    await selectFilteredDrcObjects.click();
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /读回未包含全部请求 ID；结果未确认/);
    drcFilter.value = '';
    drcFilter.listeners.get('input')();
    assert.equal(filterDrcRows().length, 1, 'Clearing text search retains the selected rule group.');
    assert.equal(drcRuleButton('间距扩展').getAttribute('aria-pressed'), 'true');
    await drcRuleButton('间距扩展').click();
    assert.equal(filterDrcRows().length, 2, 'Clicking the selected group again clears its filter.');
    assert.equal(drcRuleButton('间距扩展').getAttribute('aria-pressed'), 'false');
    assert.equal(drcCalls, 1, 'Rule-group filtering does not rerun native DRC.');
    const componentViolation = filterDrcRows().find(row => deepText(row).includes('second captured violation'));
    const componentSelect = componentViolation.children.find(child =>
      child.textContent === '在 EDA 中选择 obj2 器件（Beta）');
    assert.ok(componentSelect, 'A uniquely captured DRC component offers native selection.');
    selectedPrimitiveIds = ['component-1'];
    await componentSelect.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['component-1']);
    assert.match(componentViolation.children.find(child => child.className.includes('component-selection-status')).textContent,
      /已读回确认此器件处于选中状态/);
    const pairSelection = componentViolation.children.find(child =>
      child.textContent === '在 EDA 中选择这两个对象（Beta）');
    assert.ok(pairSelection, 'Two uniquely captured DRC object IDs offer one native pair-selection action.');
    selectedPrimitiveIds = ['=trace-1', 'component-1'];
    await pairSelection.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['=trace-1', 'component-1']);
    const pairSelectionStatus = componentViolation.children.find(child =>
      child.className.includes('drc-pair-selection-status'));
    assert.match(pairSelectionStatus.textContent, /已读回确认这两个 DRC 对象均处于选中状态/);
    selectedPrimitiveIds = ['=trace-1'];
    await pairSelection.click();
    assert.match(pairSelectionStatus.textContent, /读回未同时包含两个对象 ID.*未确认/);
    selectionReadbackFails = true;
    await pairSelection.click();
    assert.match(pairSelectionStatus.textContent, /读回失败；两个对象均未确认/);
    selectionReadbackFails = false;
    const pairCallsBeforeMismatch = padSelectionCalls.length;
    activeProjectUuid = 'changed-project';
    await pairSelection.click();
    assert.equal(padSelectionCalls.length, pairCallsBeforeMismatch,
      'A changed project identity blocks pair selection before the native API call.');
    assert.match(pairSelectionStatus.textContent, /当前工程、PCB 焦点、DRC 结果或对象捕获已变化/);
    activeProjectUuid = 'panel-project';
    const componentNavigation = componentViolation.children.find(child => child.textContent === '定位 obj2 对应器件中心');
    assert.ok(componentNavigation, 'A unique DRC component ID offers component preview navigation.');
    await componentNavigation.click();
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /U1/);
    assert.match(nodes.get('pcb-preview-status').textContent, /DRC 器件对象已定位到器件中心示意.*不是 DRC 自动修复/);
    exportKind = 'drc';
    await nodes.get('export-drc').click();
    const exportedDrc = JSON.parse(await exportedDrcJson);
    assert.equal(exportedDrc.totalCount, 3);
    assert.equal(exportedDrc.violations.length, 2, 'Export contains all captured details, regardless of the active search filter.');
    assert.equal(exportedDrc.violationsTruncated, true);
    assert.match(nodes.get('drc-export-message').textContent, /若有截断.*不含全部违规明细/);
    exportKind = 'drc-csv';
    await nodes.get('export-drc-csv').click();
    const drcCsvBytes = new Uint8Array(await exportedDrcCsv);
    assert.deepEqual([...drcCsvBytes.slice(0, 3)], [0xef, 0xbb, 0xbf], 'CSV includes a UTF-8 BOM for spreadsheet apps.');
    const downloadedDrcCsv = new TextDecoder().decode(drcCsvBytes);
    assert.match(downloadedDrcCsv, /^schema_id,row_type,project_uuid,board_identity,pcb_uuid,/);
    assert.match(downloadedDrcCsv, /pcb-agent-drc-capture\/1,summary,panel-project,panel-project\/panel-schematic\/panel-pcb,panel-pcb,partial,failed,3,0,1970-01-01T00:00:01\.234Z,mil/);
    assert.match(downloadedDrcCsv, /pcb-agent-drc-capture\/1,violation/);
    assert.match(downloadedDrcCsv, /,'=1\+1,/,
      'CSV neutralizes formula-like DRC text with the same protection as Pad-Net export.');
    assert.match(downloadedDrcCsv, /UNKNOWN:not_returned/,
      'Omitted optional DRC values are explicit in the export.');
    assert.equal(downloadedDrcCsv.match(/\r\n/g)?.length, 6,
      'CSV contains a summary, both rule groups and both captured violations, regardless of the active filter.');
    assert.match(nodes.get('drc-export-message').textContent, /3.*不受搜索筛选影响/);
    const drcCsvDownload = globalThis.document.createdElements.find(element => element.download === 'pcb-agent-captured-drc.csv');
    assert.ok(drcCsvDownload);
    assert.equal(drcCsvDownload.clickCount, 1);
    drcFilter.value = 'v1';
    drcFilter.listeners.get('input')();
    assert.equal(nodes.get('export-filtered-drc-csv').disabled, false);
    exportKind = 'filtered-drc-csv';
    await nodes.get('export-filtered-drc-csv').click();
    const filteredDrcCsv = new TextDecoder().decode(new Uint8Array(await exportedFilteredDrcCsv));
    assert.match(filteredDrcCsv, /^schema_id,row_type,export_scope,/);
    assert.match(filteredDrcCsv, /pcb-agent-drc-filtered-capture\/1,summary,filtered,panel-project/);
    assert.match(filteredDrcCsv, /pcb-agent-drc-filtered-capture\/1,violation,filtered/);
    assert.match(filteredDrcCsv, /v1/);
    assert.doesNotMatch(filteredDrcCsv, /second captured violation/,
      'Filtered DRC CSV contains only rows matching the active search; the existing full CSV remains unchanged.');
    assert.equal(filteredDrcCsv.match(/\r\n/g)?.length, 3, 'Filtered DRC CSV contains a header, summary, and one matching row.');
    assert.match(nodes.get('drc-export-message').textContent, /导出筛选后的 1\/2 条.*原生总数 3/);
    const filteredDrcDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-filtered-drc.csv');
    assert.ok(filteredDrcDownload);
    assert.equal(filteredDrcDownload.clickCount, 1);
    drcFilter.value = '';
    drcFilter.listeners.get('input')();
    assert.equal(filterDrcRows().length, 2, 'Clearing the filter restores all captured violations.');
    assert.equal(drcCalls, 1, 'Typing and clearing the filter must not rerun native DRC.');
    const traceViolation = filterDrcRows().find(row => deepText(row).includes('second captured violation'));
    const selectTracePrimitive = traceViolation.children.find(child =>
      child.textContent === '在 EDA 中选择 obj1 铜图元（Beta）');
    assert.ok(selectTracePrimitive, 'A uniquely matched DRC copper primitive offers native selection.');
    assert.equal(traceViolation.children.some(child =>
      child.textContent === '在 EDA 中选择 obj2 铜图元（Beta）'), false,
    'An obj2 that is not uniquely matched to captured copper has no selection action.');
    selectedPrimitiveIds = ['=trace-1'];
    await selectTracePrimitive.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['=trace-1']);
    assert.match(traceViolation.children.find(child => child.className.includes('copper-selection-status')).textContent,
      /已读回确认此铜图元处于选中状态/);
    const traceNavigation = traceViolation.children.find(child => child.textContent === '筛选 obj1 捕获铜图元');
    assert.ok(traceNavigation, 'A DRC object with a unique captured copper primitive ID offers navigation.');
    await traceNavigation.click();
    assert.equal(nodes.get('copper-primitives').children.length, 1);
    assert.match(deepText(nodes.get('copper-primitives').children[0]), /=trace-1/);
    assert.match(nodes.get('copper-primitive-count').textContent, /对象 =trace-1 铜图元匹配 1 \/ 1 条/);
    const drcViolation = nodes.get('drc-violations').children.find(row => row.className === 'component-row');
    assert.ok(drcViolation, 'The native DRC violation row should be rendered.');
    assert.equal(drcViolation.children.some(child => child.className.includes('drc-pair-selection-action')), false,
      'A DRC violation whose second object is not uniquely captured offers no pair-selection action.');
    const locateButtons = drcViolation.children.filter(child => child.className.includes('secondary'));
    const padNetButton = locateButtons.find(button => button.textContent === '查看该 Pad 所属 Net');
    const componentLocateButton = locateButtons.find(button => /定位.*器件中心/.test(button.textContent));
    const padPositionButton = locateButtons.find(button => button.textContent === '查看 obj1 Pad 原始 X/Y');
    const highlightDrcPadNet = locateButtons.find(button => button.textContent === '高亮 obj1 Pad 所属 Net（Beta）');
    const unhighlightDrcPadNet = locateButtons.find(button => button.textContent === '取消 obj1 Pad 所属 Net 高亮');
    const selectDrcPadButton = locateButtons.find(button => button.textContent === '在 EDA 中选择 obj1 Pad（Beta）');
    assert.ok(padNetButton, 'A uniquely matched DRC Pad with a unique observed Net offers Net details.');
    assert.ok(componentLocateButton, 'Only the uniquely mapped Pad provides component preview navigation.');
    assert.ok(padPositionButton, 'A uniquely captured DRC Pad with finite X/Y offers raw position preview.');
    assert.ok(highlightDrcPadNet, 'A uniquely captured DRC Pad with a unique Net offers direct canvas highlighting.');
    assert.ok(unhighlightDrcPadNet);
    assert.ok(selectDrcPadButton, 'A uniquely matched DRC Pad offers native selection through the shared Pad control.');
    assert.equal(locateButtons.some(button => button.textContent === '在 EDA 中选择 obj2 Pad（Beta）'), false,
      'A DRC Pad ID absent from the capture does not expose a selection action.');
    selectedPrimitiveIds = ['pad-u1-gnd'];
    await selectDrcPadButton.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd']);
    assert.match(drcViolation.children.find(child => child.className.includes('pad-selection-status')).textContent,
      /已读回确认此 Pad 处于选中状态/);
    await highlightDrcPadNet.click();
    assert.deepEqual(netHighlightCalls.at(-1), ['highlightNet', 'GND']);
    await unhighlightDrcPadNet.click();
    assert.deepEqual(netHighlightCalls.at(-1), ['unhighlightNet', 'GND']);
    padNetButton.click();
    assert.equal(nodes.get('net-inventory').children.length, 1,
      'The DRC Pad shortcut uses exact Net matching rather than a substring search.');
    assert.equal(nodes.get('net-inventory').children[0].children[0].textContent, 'GND');
    assert.match(deepText(nodes.get('net-inventory').children[0]), /pad-u1-gnd/);
    nodes.get('net-filter').value = '';
    nodes.get('net-filter').listeners.get('input')();
    await componentLocateButton.click();
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /U1/);
    assert.match(nodes.get('pcb-preview').children[0].getAttribute('class'), /selected/);
    assert.match(nodes.get('pcb-preview-status').textContent, /不表示 Pad 几何.*不是 DRC 自动修复/);
    await padPositionButton.click();
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /物理 Pad 1,"A · ID pad-u1-gnd/);
    assert.match(nodes.get('pcb-preview-status').textContent, /坐标框架和锚点未验证.*未叠加到器件位置图.*不是 DRC 自动修复/);
    const gndPcbNet = nodes.get('net-inventory').children.find(row => row.children[0]?.textContent === 'GND');
    const gndNetActions = gndPcbNet.children.find(child => child.className === 'task-controls');
    const readGndRatlines = gndNetActions.children.find(button => button.textContent === '读取并筛选此 Net 飞线');
    assert.ok(readGndRatlines, 'A unique observed PCB Net offers direct ratline inspection.');
    await readGndRatlines.click();
    assert.equal(nodes.get('ratline-total').textContent, '3');
    assert.equal(nodes.get('export-ratlines').disabled, false);
    assert.match(nodes.get('ratline-status').textContent, /完整读取当前 PCB，共 3 条飞线/);
    assert.match(nodes.get('ratline-rows').children[0].children[0].textContent, /网络 GND · 飞线 ratline-1/);
    assert.match(nodes.get('ratline-rows').children[0].children[1].textContent,
      /API 原始值（坐标与长度单位未验证）：起点 pad-u1-gnd \(10, 20\).*终点 pad-2 \(30, 40\).*长度 28\.28/);
    assert.match(nodes.get('ratline-summary-note').textContent, /坐标与长度均为 API 原始值，单位未验证/);
    assert.equal(nodes.get('ratline-rows').children.length, 2, 'The Net shortcut immediately filters the fresh board capture.');
    assert.match(nodes.get('ratline-filter-status').textContent, /显示 2 \/ 3 条.*Net GND/);
    const netGroups = nodes.get('ratline-net-groups').children
      .filter(button => button.className.includes('ratline-net-filter'));
    assert.equal(netGroups.length, 2);
    const netDetailButtons = nodes.get('ratline-net-groups').children
      .filter(button => button.className.includes('ratline-net-details'));
    assert.equal(netDetailButtons.length, 2, 'Unique captured PCB Net names link to Net/Pad details.');
    let gndGroup = netGroups.find(button => button.textContent === 'GND · 已捕获 2 条');
    const vccGroup = netGroups.find(button => button.textContent === 'VCC · 已捕获 1 条');
    assert.ok(gndGroup);
    assert.ok(vccGroup);
    assert.equal(nodes.get('ratline-summary-scope').textContent, '完整捕获');
    assert.equal(gndGroup.getAttribute('aria-pressed'), 'true');
    const gndNetDetails = netDetailButtons.find(button => button.getAttribute('aria-label') === '查看 GND Net/Pad 明细');
    assert.ok(gndNetDetails);
    await gndNetDetails.click();
    assert.equal(nodes.get('net-inventory').children.length, 1,
      'A ratline Net detail link filters the Net list by exact name.');
    assert.equal(nodes.get('net-inventory').children[0].children[0].textContent, 'GND');
    assert.match(deepText(nodes.get('net-inventory').children[0]), /pad-u1-gnd/);
    nodes.get('net-filter').value = '';
    nodes.get('net-filter').listeners.get('input')();
    await gndGroup.click();
    assert.equal(nodes.get('ratline-rows').children.length, 3, 'Toggling the selected Net restores all captured ratlines.');
    const ratlineFilter = nodes.get('ratline-filter');
    await vccGroup.click();
    assert.equal(nodes.get('ratline-rows').children.length, 1);
    assert.match(nodes.get('ratline-rows').children[0].children[0].textContent, /VCC/);
    gndGroup = nodes.get('ratline-net-groups').children.find(button => button.textContent.startsWith('GND'));
    await gndGroup.click();
    ratlineFilter.value = 'pad-3';
    ratlineFilter.listeners.get('input')();
    assert.equal(nodes.get('ratline-rows').children.length, 1);
    assert.match(nodes.get('ratline-rows').children[0].children[0].textContent, /ratline-2/);
    assert.equal(nodes.get('ratline-rows').children[0].children.filter(button =>
      button.textContent.includes('Pad 明细')).length, 0,
    'Unmatched endpoint Pad IDs do not expose captured Pad details navigation.');
    ratlineFilter.value = 'pad-vcc';
    ratlineFilter.listeners.get('input')();
    assert.match(nodes.get('ratline-rows').children[0].textContent, /没有匹配/);
    await nodes.get('clear-ratline-filter').click();
    assert.equal(nodes.get('ratline-rows').children.length, 3);
    assert.equal(ratlineReads, 1, 'Net grouping and text filtering reuse the captured result without rereading EDA.');
    const ratlineRow = nodes.get('ratline-rows').children[0];
    const endpointButtons = ratlineRow.children.filter(child => child.className.includes('secondary'));
    const startNetButton = endpointButtons.find(button => button.textContent === '查看起点 Pad 所属 Net');
    const endNetButton = endpointButtons.find(button => button.textContent === '查看终点 Pad 所属 Net');
    const highlightStartPadNet = endpointButtons.find(button => button.textContent === '高亮起点 Pad 所属 Net（Beta）');
    const unhighlightStartPadNet = endpointButtons.find(button => button.textContent === '取消起点 Pad 所属 Net 高亮');
    const startPadDetailsButton = endpointButtons.find(button => button.textContent === '查看起点 Pad 明细');
    const selectStartPadButton = endpointButtons.find(button => button.textContent === '在 EDA 中选择起点 Pad（Beta）');
    const selectRatlinePairButton = endpointButtons.find(button =>
      button.textContent === '在 EDA 中选择此飞线的两个端点（Beta）');
    const startPadPositionButton = endpointButtons.find(button => button.textContent === '查看起点 Pad 原始 X/Y');
    const startComponentButton = endpointButtons.find(button => button.textContent === '定位起点器件中心');
    assert.ok(startNetButton, 'A uniquely matched start Pad with a unique Net offers Net details.');
    assert.ok(endNetButton, 'Net navigation works for a uniquely matched Pad without a component owner.');
    assert.ok(highlightStartPadNet, 'A uniquely matched ratline endpoint Net offers direct canvas highlighting.');
    assert.ok(unhighlightStartPadNet);
    assert.ok(startPadDetailsButton, 'A uniquely matched start Pad offers read-only captured geometry details.');
    assert.ok(selectStartPadButton, 'A uniquely matched ratline endpoint Pad offers native selection.');
    assert.ok(selectRatlinePairButton, 'A ratline with two unique captured endpoint Pads offers paired selection.');
    assert.match(ratlineRow.children.find(child => child.className.includes('ratline-pair-selection-note')).textContent,
      /仅选择此行已捕获飞线的起止 Pad.*不代表飞线清单完整.*真实宿主行为尚未验证/);
    assert.ok(startPadPositionButton, 'A uniquely matched start Pad with finite X/Y offers raw position fields.');
    assert.ok(startComponentButton, 'Component-center navigation remains available for a uniquely mapped owner.');
    await highlightStartPadNet.click();
    assert.deepEqual(netHighlightCalls.at(-1), ['highlightNet', 'GND']);
    await unhighlightStartPadNet.click();
    assert.deepEqual(netHighlightCalls.at(-1), ['unhighlightNet', 'GND']);
    await selectStartPadButton.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd']);
    assert.match(ratlineRow.children.find(child => child.className.includes('pad-selection-status')).textContent,
      /已读回确认此 Pad 处于选中状态/);
    selectedPrimitiveIds = ['pad-u1-gnd', 'pad-2'];
    await selectRatlinePairButton.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd', 'pad-2']);
    const ratlinePairStatus = ratlineRow.children.find(child =>
      child.className.includes('ratline-pair-selection-status'));
    assert.match(ratlinePairStatus.textContent, /已读回确认此飞线的两个端点 Pad 均处于选中状态/);
    const unmatchedRatlineRow = nodes.get('ratline-rows').children.find(row =>
      deepText(row).includes('飞线 ratline-2'));
    assert.equal(unmatchedRatlineRow.children.some(child =>
      child.className.includes('ratline-pair-selection-action')), false,
    'A ratline without two unique captured endpoint Pads has no paired-selection action.');
    assert.match(unmatchedRatlineRow.children.find(child =>
      child.className.includes('ratline-pair-selection-note')).textContent,
    /至少一个端点 Pad 未唯一出现在当前捕获中/);
    selectedPrimitiveIds = ['pad-u1-gnd'];
    await selectRatlinePairButton.click();
    assert.match(ratlinePairStatus.textContent, /读回未包含两个端点 ID；结果未确认/);
    const callsBeforeRatlinePairTargetMismatch = padSelectionCalls.length;
    activeProjectUuid = 'changed-project';
    await selectRatlinePairButton.click();
    assert.equal(padSelectionCalls.length, callsBeforeRatlinePairTargetMismatch,
      'A stale project target blocks ratline pair selection before the API call.');
    assert.match(ratlinePairStatus.textContent, /当前工程、PCB 焦点、飞线结果或端点 Pad 捕获已变化/);
    activeProjectUuid = 'panel-project';
    selectedPrimitiveIds = ['pad-u1-gnd', 'pad-2'];
    selectionReadbackChangesProject = true;
    await selectRatlinePairButton.click();
    assert.match(ratlinePairStatus.textContent, /读回期间变化；结果未确认/,
      'A project change during selection readback cannot be reported as confirmed.');
    activeProjectUuid = 'panel-project';
    await startPadDetailsButton.click();
    assert.equal(nodes.get('inventory-filter').value, 'pad-u1-gnd');
    const findRatlinePadDetails = element => element?.className === 'pad-raw-geometry' &&
      element.children?.[1]?.textContent === 'Primitive ID：pad-u1-gnd'
      ? element : (element?.children || []).map(findRatlinePadDetails).find(Boolean) || null;
    assert.equal(findRatlinePadDetails(nodes.get('inventory'))?.open, true,
      'Ratline navigation expands the exact captured start Pad geometry payload.');
    await startPadPositionButton.click();
    const startPadPositionFacts = ratlineRow.children.find(child => child.className === 'ratline-pad-position-facts');
    assert.equal(startPadPositionFacts.hidden, false);
    assert.match(startPadPositionFacts.textContent, /API 原始 X 6\.25 \/ Y -4\.5 mil.*不叠加到空间图或用于几何判定/);
    nodes.get('inventory-filter').value = '';
    nodes.get('inventory-filter').listeners.get('input')();
    endNetButton.click();
    assert.equal(nodes.get('net-inventory').children.length, 1);
    assert.equal(nodes.get('net-inventory').children[0].children[0].textContent, 'GND');
    assert.match(deepText(nodes.get('net-inventory').children[0]), /pad-2/);
    assert.match(deepText(nodes.get('net-inventory').children[0]), /器件归属未知/,
      'The Pad owner remains unknown even though the Net row is accessible.');
    nodes.get('net-filter').value = '';
    nodes.get('net-filter').listeners.get('input')();
    await startComponentButton.click();
    assert.match(nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' '), /U1/);
    assert.match(nodes.get('pcb-preview').children[0].getAttribute('class'), /selected/);
    assert.match(nodes.get('pcb-preview-status').textContent, /仅定位到器件中心.*不是端点\/Pad 几何、导线创建或修复/);
    await nodes.get('ratline-net-groups').children.find(button => button.textContent.startsWith('GND')).click();
    ratlineFilter.value = 'ratline-2';
    ratlineFilter.listeners.get('input')();
    exportKind = 'ratlines';
    await nodes.get('export-ratlines').click();
    const exportedRatlines = JSON.parse(await exportedRatlineJson);
    assert.equal(exportedRatlines.schema_id, 'pcb-agent-ratline-capture/1');
    assert.equal(exportedRatlines.target.project_uuid, 'panel-project');
    assert.equal(exportedRatlines.target.pcb_uuid, 'panel-pcb');
    assert.equal(exportedRatlines.result.complete, true);
    assert.equal(exportedRatlines.result.truncated, false);
    assert.equal(exportedRatlines.result.rows.length, 3, 'JSON export preserves every captured row despite active filters.');
    assert.equal(exportedRatlines.result.rows[0].primitiveId, 'ratline-1');
    assert.match(nodes.get('ratline-export-message').textContent, /完整读取/);

    assert.equal(nodes.get('export-ratlines-csv').disabled, false);
    exportKind = 'ratlines-csv';
    await nodes.get('export-ratlines-csv').click();
    const ratlineCsv = new TextDecoder().decode(await exportedRatlineCsv);
    assert.deepEqual(ratlineCsv.split('\r\n')[0].replace(/^\uFEFF/, '').split(',').slice(-10), [
      'net', 'ratline_id', 'start_id', 'start_x_raw', 'start_y_raw', 'end_id',
      'end_x_raw', 'end_y_raw', 'length_raw', 'locked',
    ]);
    assert.match(ratlineCsv, /,summary,.*complete,true,false,,3,3,3,UNKNOWN:coordinate_unit_not_verified,/);
    assert.ok(ratlineCsv.includes(',GND,ratline-1,pad-u1-gnd,10,20,pad-2,30,40,28.28,false'));
    assert.ok(ratlineCsv.includes(",'=1+1"), 'CSV export formula-escapes captured IDs.');
    assert.equal(ratlineCsv.split('\r\n').filter(Boolean).length, 5,
      'CSV contains a header, one summary and every captured ratline even while UI filters are active.');
    assert.equal(ratlineReads, 1, 'CSV export reuses the current capture without rereading EDA.');
    assert.match(nodes.get('ratline-export-message').textContent, /API 原始坐标（单位未知）.*不受筛选影响/);

    const successfulRatlineReader = api.pcb_Document.getRatlines;
    api.pcb_Document.getRatlines = async () => { throw new Error('private ratline failure'); };
    await nodes.get('read-pcb-ratlines').click();
    assert.equal(nodes.get('ratline-total').textContent, '未知');
    assert.equal(nodes.get('export-ratlines').disabled, true);
    assert.equal(nodes.get('ratline-rows').children.length, 1);
    assert.match(nodes.get('ratline-status').textContent, /ratline_read_failed/);
    assert.equal(nodes.get('ratline-net-groups').children.length, 0, 'Read failure clears stale Net summaries.');
    assert.equal(nodes.get('ratline-filter').value, '');
    assert.equal(nodes.get('clear-ratline-filter').disabled, true);
    assert.equal(nodes.has('edit-host-session'), false);
    assert.equal(nodes.has('edit-native-index'), false);
    assert.equal(nodes.has('edit-check'), false);
    assert.equal(nodes.has('edit-confirm'), false);
    assert.equal(nodes.has('edit-apply'), false);
    assert.doesNotMatch(html, /native-copy\.get/);
    assert.equal(writeCount, 0);
    assert.equal(nodes.get('run-native-routing').disabled, true);
    assert.equal(nodes.get('cancel-native-routing').disabled, true);

    api.pcb_Document.getRatlines = successfulRatlineReader;
    nodes.get('ratline-filter').value = 'stale-query';
    nodes.get('ratline-filter').listeners.get('input')();
    let partialPage = 0;
    api.pcb_Document.getRatlines = async options => {
      partialPage += 1;
      assert.equal(options.limit, 200);
      return {
        items: [{ primitiveId: `partial-${partialPage}`, net: 'SLOW', startId: `start-${partialPage}`,
          endId: `end-${partialPage}`, start: { x: 0, y: 0 }, end: { x: 1, y: 1 }, length: 1.41, locked: false }],
        hasMore: true,
        nextCursor: `cursor-${partialPage}`,
      };
    };
    await nodes.get('read-pcb-ratlines').click();
    assert.equal(partialPage, 5);
    assert.equal(nodes.get('ratline-filter').value, '', 'A fresh capture resets the previous filter.');
    assert.equal(nodes.get('ratline-summary-scope').textContent, '部分捕获');
    assert.match(nodes.get('ratline-summary-note').textContent, /已捕获飞线数.*不代表.*完整未连接数量/);
    assert.equal(nodes.get('ratline-net-groups').children[0].textContent, 'SLOW · 已捕获 5 条');
    assert.match(nodes.get('ratline-status').textContent, /读取不完整/);
    ratlineFilter.value = 'partial-5';
    ratlineFilter.listeners.get('input')();
    assert.equal(nodes.get('ratline-rows').children.length, 1);
    exportKind = 'ratlines-csv';
    await nodes.get('export-ratlines-csv').click();
    const partialRatlineCsv = new TextDecoder().decode(await exportedRatlineCsv);
    assert.match(partialRatlineCsv, /,summary,.*partial,false,true,ratline_page_limit_reached,5,UNKNOWN:not_reported,5,UNKNOWN:coordinate_unit_not_verified,/);
    assert.equal(partialRatlineCsv.split('\r\n').filter(Boolean).length, 7,
      'Partial CSV retains the reported completeness metadata and all five captured rows despite the active filter.');
    assert.ok(partialRatlineCsv.includes(',SLOW,partial-1,'));
    assert.ok(partialRatlineCsv.includes(',SLOW,partial-5,'));
    assert.match(nodes.get('ratline-export-message').textContent, /部分捕获.*不能据此判断零飞线/);
    exportKind = 'ratlines';
    await nodes.get('export-ratlines').click();
    const exportedPartialRatlines = JSON.parse(await exportedRatlineJson);
    assert.equal(exportedPartialRatlines.result.complete, false);
    assert.equal(exportedPartialRatlines.result.truncated, true);
    assert.equal(exportedPartialRatlines.result.rows.length, 5);

    api.pcb_Document.getRatlines = successfulRatlineReader;
    focusedDocumentType = 1;
    await nodes.get('refresh').click();
    assert.equal(netNameComparisonExport.disabled, true,
      'Reading a new document invalidates the previous comparison export.');
    const stageSchematic = nodes.get('stage-schematic-pin-pad');
    const comparePinPads = nodes.get('build-pin-pad-candidates');
    assert.equal(stageSchematic.disabled, false, 'The current schematic page can be staged for candidate comparison.');
    assert.equal(comparePinPads.disabled, true, 'Candidate comparison waits for a staged schematic and a PCB focus.');
    await stageSchematic.click();
    assert.match(nodes.get('pin-pad-candidate-source').textContent, /暂存原理图页 panel-page（4 条捕获 Pin/);
    assert.match(nodes.get('pin-pad-candidate-source').textContent, /SHA-256 [0-9a-f]{12}…/);
    await nodes.get('refresh').click();
    assert.equal(comparePinPads.disabled, true, 'A refreshed schematic invalidates its previous staged capture.');
    assert.match(nodes.get('pin-pad-candidate-status').textContent, /旧暂存和候选报告已作废/);
    assert.match(nodes.get('pin-pad-candidate-source').textContent, /尚未暂存/);
    await stageSchematic.click();
    assert.match(nodes.get('pin-pad-candidate-source').textContent, /SHA-256 [0-9a-f]{12}…/);
    assert.equal(comparePinPads.disabled, true);
    assert.equal(nodes.get('run-pcb-drc').disabled, true);
    assert.equal(nodes.get('read-pcb-ratlines').disabled, true);
    assert.equal(nodes.get('export-ratlines').disabled, true);
    assert.equal(nodes.get('ratline-net-groups').children.length, 0);
    assert.equal(nodes.get('export-drc').disabled, true);
    assert.equal(nodes.get('export-drc-csv').disabled, true);
    assert.equal(nodes.get('compare-net-names').disabled, true);
    assert.equal(nodes.get('export-pad-net-csv').disabled, true);
    assert.equal(nodes.get('export-constraint-regions-csv').disabled, true,
      'Constraint-region CSV is disabled when the current snapshot is not a PCB.');
    assert.equal(nodes.get('export-component-inventory-csv').disabled, false,
      'A captured schematic component inventory remains exportable.');
    const bomCoverageExport = nodes.get('export-bom-capture-coverage');
    assert.equal(bomCoverageExport.disabled, false,
      'A captured schematic page enables BOM inclusion coverage export.');
    assert.match(nodes.get('bom-capture-coverage-summary').textContent,
      /仅当前原理图页：器件覆盖 observed · API 报告数 1 · 捕获数 1 · AddIntoBom true 1 \/ false 0 \/ unknown 0/);
    exportKind = 'bom-capture-coverage-csv';
    await bomCoverageExport.click();
    const coverageDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-bom-capture-coverage.csv');
    assert.ok(coverageDownload);
    assert.equal(coverageDownload.clickCount, 1);
    const coverageCsv = new TextDecoder().decode(await exportedBomCaptureCoverageCsv).replace(/^\uFEFF/, '');
    assert.match(coverageCsv, /pcb-agent-bom-capture-coverage\/1,component/);
    assert.match(coverageCsv, /U1,Panel schematic fixture,schematic-component-unique/);
    assert.match(coverageCsv, /,QFN-32,true,observed,true,/,
      'The component row retains the captured AddIntoBom boolean and observation state.');
    assert.match(nodes.get('bom-capture-coverage-status').textContent, /已导出当前原理图页 1 条器件捕获记录/);
    const schematicPinNetExport = nodes.get('export-schematic-pin-net-csv');
    assert.equal(schematicPinNetExport.disabled, false);
    exportKind = 'schematic-pin-net-csv';
    await schematicPinNetExport.click();
    const pinNetCsv = new TextDecoder().decode(new Uint8Array(await exportedSchematicPinNetCsv));
    assert.match(pinNetCsv, /pcb-agent-schematic-pin-net\/1/);
    assert.match(pinNetCsv, /schematic-pin-1/);
    assert.match(pinNetCsv, /,3,SDA,SDA,false\r\n/);
    assert.match(pinNetCsv, /,5,SCL,SCL,false\r\n/);
    assert.match(pinNetCsv, /,4,UNMAPPED,UNKNOWN:netlist_pin_number_missing,false\r\n/);
    assert.match(pinNetCsv, /,7,NC_ONLY,,true\r\n/);
    assert.match(nodes.get('schematic-pin-net-export-message').textContent, /Pin—Pad 映射未知/);
    const schematicNcExport = nodes.get('export-schematic-nc-csv');
    assert.equal(schematicNcExport.disabled, false);
    exportKind = 'schematic-nc-csv';
    await schematicNcExport.click();
    const ncCsv = new TextDecoder().decode(new Uint8Array(await exportedSchematicNcCsv));
    assert.match(ncCsv, /pcb-agent-schematic-explicit-nc\/1,explicit_nc_pin,current_schematic_page,panel-project,panel-page,1/);
    assert.match(ncCsv, /schematic-pin-4,7,NC_ONLY,/);
    assert.doesNotMatch(ncCsv, /schematic-pin-1|schematic-pin-2|schematic-pin-3/);
    assert.match(nodes.get('schematic-nc-export-message').textContent, /1 条 API 明确 NC Pin；unknown 和 false 未列为 NC/);
    const schematicComponentCard = nodes.get('inventory').children.find(row =>
      row.className === 'component-row' && deepText(row).includes('Panel schematic fixture'));
    const selectSchematicComponent = schematicComponentCard?.children.find(child =>
      child.className.includes('schematic-component-selection-action'));
    assert.ok(selectSchematicComponent, 'A uniquely captured schematic component offers native selection.');
    selectedSchematicPrimitiveIds = ['schematic-component-1'];
    await selectSchematicComponent.click();
    assert.deepEqual(schematicComponentSelectCalls.at(-1), ['schematic-component-1']);
    assert.match(schematicComponentCard.children.find(child =>
      child.className.includes('schematic-component-selection-status')).textContent,
    /已读回确认此原理图器件处于选中状态/);
    const pinCoverage = nodes.get('schematic-pin-net-coverage').textContent;
    assert.match(pinCoverage, /明细行 4；API Pin 数 4/);
    assert.match(pinCoverage, /Net 非空 2、空\/无连接 1、未知 1/);
    assert.match(pinCoverage, /显式 NC 1（API 数 1），NC 未知 0/);
    const schematicNetRows = nodes.get('net-inventory').children;
    const sdaNetRow = schematicNetRows.find(row => row.className === 'component-row' && row.children[0]?.textContent === 'SDA');
    const sclNetRow = schematicNetRows.find(row => row.className === 'component-row' && row.children[0]?.textContent === 'SCL');
    const gndNetRow = schematicNetRows.find(row => row.className === 'component-row' && row.children[0]?.textContent === 'GND');
    const vccNetRow = schematicNetRows.find(row => row.className === 'component-row' && row.children[0]?.textContent === 'VCC');
    assert.ok(sdaNetRow);
    assert.ok(sclNetRow);
    assert.ok(gndNetRow);
    assert.ok(vccNetRow);
    assert.match(deepText(sdaNetRow), /U1.*Pin 3 SDA.*schematic-pin-1/);
    assert.doesNotMatch(deepText(sdaNetRow), /schematic-pin-2|schematic-pin-3/,
      'A different observed Net and an unknown Net are not grouped under SDA.');
    const sdaPinList = sdaNetRow.children.flatMap(child => child.children)
      .find(child => child.className === 'schematic-pin-net-rows');
    const sdaPinRow = sdaPinList.children[0];
    const pinCrossProbe = sdaPinRow.children.find(child => child.className.includes('schematic-pin-cross-probe-action'));
    assert.ok(pinCrossProbe, 'A uniquely identified logical Pin offers native cross-probe navigation.');
    selectedSchematicPrimitiveIds = ['schematic-pin-1'];
    await pinCrossProbe.click();
    assert.deepEqual(schematicCrossProbeCalls.at(-1), [undefined, ['U1_3'], undefined, true, true],
      'Cross-probe uses the documented designator_pin-number key for the exact captured logical Pin.');
    assert.match(sdaPinRow.children.find(child => child.className.includes('schematic-pin-cross-probe-status')).textContent,
      /交叉探针.*读回确认此 Pin 处于选中状态/);
    const crossProbeCallsBeforePageDrift = schematicCrossProbeCalls.length;
    activeDocumentUuid = 'changed-schematic-page';
    await pinCrossProbe.click();
    assert.equal(schematicCrossProbeCalls.length, crossProbeCallsBeforePageDrift,
      'Cross-probe is blocked if the active schematic page changed after capture.');
    assert.match(sdaPinRow.children.find(child => child.className.includes('schematic-pin-cross-probe-status')).textContent,
      /原理图页.*已变化/);
    activeDocumentUuid = null;
    const sdaNetCrossProbe = sdaNetRow.children.find(child =>
      child.className.includes('schematic-net-cross-probe-action'));
    assert.ok(sdaNetCrossProbe, 'A unique schematic Net row offers native cross-probe navigation.');
    await sdaNetCrossProbe.click();
    assert.deepEqual(schematicNetCrossProbeCalls.at(-1), [undefined, undefined, ['SDA'], true, true],
      'Net cross-probe requests selection and highlight for the exact captured Net name.');
    assert.match(sdaNetRow.children.find(child =>
      child.className.includes('schematic-net-cross-probe-status')).textContent,
    /已接受对 Net “SDA”.*实际画布定位效果尚未通过真实宿主验证/);
    const netCrossProbeCallsBeforePageDrift = schematicNetCrossProbeCalls.length;
    activeDocumentUuid = 'changed-schematic-page';
    await sdaNetCrossProbe.click();
    assert.equal(schematicNetCrossProbeCalls.length, netCrossProbeCallsBeforePageDrift,
      'Net cross-probe is blocked after the focused schematic page changes.');
    assert.match(sdaNetRow.children.find(child =>
      child.className.includes('schematic-net-cross-probe-status')).textContent,
    /原理图页.*已变化/);
    activeDocumentUuid = null;
    assert.match(deepText(sclNetRow), /U1.*Pin 5 SCL.*schematic-pin-2/);
    assert.doesNotMatch(deepText(gndNetRow), /schematic-pin-/);
    assert.doesNotMatch(deepText(vccNetRow), /schematic-pin-/);
    assert.ok(schematicNetRows.every(row => !deepText(row).includes('schematic-pin-3')),
      'A Pin with an unknown Net is not grouped under any Net row.');
    candidateMappingMode = true;
    focusedDocumentType = 3;
    await nodes.get('refresh').click();
    const padMatchExportButton = nodes.get('export-footprint-pad-matches-csv');
    assert.equal(padMatchExportButton.disabled, false);
    exportKind = 'footprint-pad-match-csv';
    await padMatchExportButton.click();
    const padMatchCsv = new TextDecoder().decode(new Uint8Array(await exportedFootprintPadMatchCsv));
    assert.match(padMatchCsv, /pcb-agent-footprint-pad-match\/4,pad_number_match,.*panel-project,panel-pcb,U1,component-1,fp-456,footprint-library,3,unique/);
    assert.match(padMatchCsv, /pad-u1-gnd.*library-pad-1/);
    assert.doesNotMatch(padMatchCsv, /,GND,|pin_to_pad|binding_confirmed/);
    assert.match(nodes.get('footprint-pad-match-export-message').textContent, /编号相同不证明 Pin→Pad 电气绑定/);
    const instancePadMatchCard = nodes.get('inventory').children.find(row => row.className === 'component-row' &&
      deepText(row).includes('U1'));
    const instancePadMatches = instancePadMatchCard.children.find(row => row.className.includes('footprint-pad-match-details'));
    const uniqueInstancePadMatch = instancePadMatches.children.find(row => row.className === 'footprint-pad-match-rows')
      .children.find(row => deepText(row).includes('PCB Pad：pad-u1-gnd'));
    const inspectMatchedInstancePad = uniqueInstancePadMatch.children.find(child =>
      child.className.includes('footprint-pad-instance-focus'));
    assert.ok(inspectMatchedInstancePad,
      'A unique instance-to-library Pad match should offer a route to that captured PCB Pad details.');
    await inspectMatchedInstancePad.click();
    assert.equal(nodes.get('inventory-filter').value, 'pad-u1-gnd');
    const findMatchedInstancePadDetails = element => element?.className === 'pad-raw-geometry' &&
      element.children?.[1]?.textContent === 'Primitive ID：pad-u1-gnd'
      ? element : (element?.children || []).map(findMatchedInstancePadDetails).find(Boolean) || null;
    assert.equal(findMatchedInstancePadDetails(nodes.get('inventory'))?.open, true,
      'The shortcut expands the raw geometry for the exact matched PCB Pad ID.');
    const padMatchCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-footprint-pad-number-matches.csv');
    assert.ok(padMatchCsvDownload);
    assert.equal(padMatchCsvDownload.clickCount, 1);
    assert.equal(stageSchematic.disabled, true);
    assert.equal(comparePinPads.disabled, false, 'The staged schematic can be compared with the current PCB capture.');
    await comparePinPads.click();
    assert.match(nodes.get('pin-pad-candidate-status').textContent, /候选 0.*歧义 1.*冲突 0.*未确认绑定/);
    const candidateReport = nodes.get('pin-pad-candidate-report');
    assert.match(deepText(candidateReport), /只读捕获来源：原理图 panel-page · SHA-256 [0-9a-f]{12}… · .*；PCB panel-pcb · SHA-256 [0-9a-f]{12}… · /);
    assert.match(deepText(candidateReport), /摘要标识各自捕获内容，不认证当前 EDA 会话或工程路径/);
    assert.match(deepText(candidateReport), /PCB Pad 反向引用检查/);
    assert.match(deepText(candidateReport), /不表示 Pad 电气未连接或设计错误/);
    assert.match(deepText(candidateReport), /pad-u1-gnd/);
    assert.match(deepText(candidateReport), /候选 Pad API 原始 X 6\.25 \/ Y -4\.5.*候选关系不表示 Pin→Pad 绑定/);
    const reversePadRow = candidateReport.children.find(row => row.className === 'object-list pin-pad-reverse-coverage')
      ?.children.find(row => row.className === 'component-row' && deepText(row).includes('pad-unknown-net'));
    const inspectReversePad = reversePadRow?.children.find(child => child.className.includes('pin-pad-reverse-pad-focus'));
    assert.ok(inspectReversePad, 'A unique reverse-reference Pad links to its captured inventory details.');
    await inspectReversePad.click();
    assert.equal(nodes.get('inventory-filter').value, 'pad-unknown-net');
    const findReversePadDetails = element => element?.className === 'pad-raw-geometry' &&
      element.children?.[1]?.textContent === 'Primitive ID：pad-unknown-net'
      ? element : (element?.children || []).map(findReversePadDetails).find(Boolean) || null;
    assert.equal(findReversePadDetails(nodes.get('inventory'))?.open, true);
    assert.match(deepText(candidateReport), /U1 · Pin 3 ↔ Pad 3 · 歧义候选/);
    assert.match(deepText(candidateReport), /Pin Net SDA · Pad ID pad-u1-gnd · Pad Net SDA · Net 对照 名称一致/);
    assert.match(deepText(candidateReport), /候选均未确认绑定|候选/);
    assert.match(deepText(candidateReport), /覆盖不完整时，缺行不表示不存在/);
    const mappedPadRow = candidateReport.children.find(row => row.className === 'component-row' &&
      deepText(row).includes('pad-u1-gnd'));
    const inspectPad = mappedPadRow?.children.find(child => child.textContent === '查看捕获的 Pad 明细');
    assert.ok(inspectPad, 'A candidate from the current PCB capture with a unique observed Pad ID offers details navigation.');
    const selectCandidatePad = mappedPadRow.children.find(child =>
      child.className.includes('pin-pad-candidate-pad-selection-action'));
    assert.ok(selectCandidatePad, 'A current candidate with a unique captured Pad ID offers native Pad selection.');
    assert.match(mappedPadRow.children.find(child =>
      child.className.includes('pin-pad-candidate-pad-selection-note')).textContent,
    /仅选择此候选 Pad，不确认 Pin→Pad 绑定.*可能影响当前选集.*真实宿主行为尚未验证/);
    selectedPrimitiveIds = ['pad-u1-gnd'];
    await selectCandidatePad.click();
    assert.deepEqual(padSelectionCalls.at(-1), ['pad-u1-gnd'],
      'Selecting a Pin→Pad candidate sends only its exact unique PCB Pad ID.');
    const candidatePadSelectionStatus = mappedPadRow.children.find(child =>
      child.className.includes('pin-pad-candidate-pad-selection-status'));
    assert.match(candidatePadSelectionStatus.textContent,
      /已读回确认此候选 Pad 处于选中状态；Pin→Pad 关系仍未确认/);
    const candidatePadCallsBeforeStaleTarget = padSelectionCalls.length;
    activeProjectUuid = 'changed-project';
    await selectCandidatePad.click();
    assert.equal(padSelectionCalls.length, candidatePadCallsBeforeStaleTarget,
      'A stale project target blocks candidate Pad selection before the API call.');
    assert.match(candidatePadSelectionStatus.textContent, /工程或 PCB 焦点不可确认/);
    activeProjectUuid = 'panel-project';
    nodes.get('pin-pad-candidate-filter').listeners.get('input')();
    const refreshedCandidateRow = candidateReport.children.find(row => row.className === 'component-row' &&
      deepText(row).includes('pad-u1-gnd'));
    const refreshedCandidatePadSelection = refreshedCandidateRow.children.find(child =>
      child.className.includes('pin-pad-candidate-pad-selection-action'));
    const refreshedCandidatePadSelectionStatus = refreshedCandidateRow.children.find(child =>
      child.className.includes('pin-pad-candidate-pad-selection-status'));
    selectedPrimitiveIds = ['pad-u1-gnd'];
    selectionReadbackChangesProject = true;
    await refreshedCandidatePadSelection.click();
    assert.equal(padSelectionCalls.length, candidatePadCallsBeforeStaleTarget + 1,
      'The API request may be accepted before post-readback target drift is detected.');
    assert.match(refreshedCandidatePadSelectionStatus.textContent,
      /API 已接受选择请求，但候选报告、Pad 捕获或工程目标在读回期间变化；结果未确认/);
    activeProjectUuid = 'panel-project';
    await inspectPad.click();
    assert.equal(nodes.get('inventory-filter').value, 'pad-u1-gnd');
    const findPadDetails = element => element?.className === 'pad-raw-geometry' &&
      element.children?.[1]?.textContent === 'Primitive ID：pad-u1-gnd'
      ? element : (element?.children || []).map(findPadDetails).find(Boolean) || null;
    const candidatePadDetails = findPadDetails(nodes.get('inventory'));
    assert.equal(candidatePadDetails?.open, true, 'The candidate shortcut expands the exact captured Pad payload.');
    const candidateFilter = nodes.get('pin-pad-candidate-filter');
    const candidateStatusFilter = nodes.get('pin-pad-candidate-status-filter');
    assert.equal(candidateFilter.disabled, false);
    assert.equal(candidateStatusFilter.disabled, false);
    candidateStatusFilter.value = 'ambiguous';
    candidateStatusFilter.listeners.get('change')();
    assert.match(nodes.get('pin-pad-candidate-filter-status').textContent, /筛选“歧义”：显示 1 \/ 1 条；原报告共 4 条/);
    assert.match(deepText(candidateReport), /U1 · Pin 3 ↔ Pad 3 · 歧义候选/);
    candidateFilter.value = 'pad-u1-gnd';
    candidateFilter.listeners.get('input')();
    assert.match(nodes.get('pin-pad-candidate-filter-status').textContent, /搜索“pad-u1-gnd”：显示 1 \/ 1 条/);
    candidateFilter.value = '6.25';
    candidateFilter.listeners.get('input')();
    assert.match(nodes.get('pin-pad-candidate-filter-status').textContent, /搜索“6\.25”：显示 1 \/ 1 条/,
      'Observed candidate Pad X/Y values participate in candidate search.');
    candidateFilter.value = 'not-a-captured-id';
    candidateFilter.listeners.get('input')();
    assert.match(deepText(candidateReport), /当前状态与搜索条件没有匹配行/);
    candidateStatusFilter.value = 'unknown';
    candidateFilter.value = '-11.25';
    candidateStatusFilter.listeners.get('change')();
    const filteredReverseRows = candidateReport.children.find(row => row.className === 'object-list pin-pad-reverse-coverage')
      .children.filter(row => row.className === 'component-row');
    assert.equal(filteredReverseRows.length, 1);
    assert.match(deepText(filteredReverseRows[0]), /pad-unknown-net/);
    assert.match(nodes.get('pin-pad-candidate-filter-status').textContent, /搜索“-11\.25”/,
      'Observed reverse-reference Pad X/Y values participate in the shared search.');
    assert.match(nodes.get('pin-pad-candidate-filter-status').textContent, /反向 Pad 显示 1 \/ 1 项/);
    const candidateCsvButton = nodes.get('export-pin-pad-candidates-csv');
    assert.equal(candidateCsvButton.disabled, false);
    exportKind = 'pin-pad-candidates-csv';
    await candidateCsvButton.click();
    const candidateCsv = new TextDecoder().decode(new Uint8Array(await exportedPinPadCandidateCsv));
    assert.match(candidateCsv, /pcb-agent-pin-pad-candidates\/2,candidate,available,,unconfirmed_candidate_only/);
    assert.match(candidateCsv, /schematic_capture_sha256,schematic_captured_at,pcb_capture_sha256,pcb_captured_at/);
    assert.match(candidateCsv, /panel-page,panel-pcb.*[0-9a-f]{64},2026-.*[0-9a-f]{64},2026-/);
    assert.match(candidateCsv, /U1,schematic-pin-1.*pad-u1-gnd/);
    assert.match(candidateCsv, /ambiguous,match,/);
    assert.match(candidateCsv, /unconfirmed_candidate_only/);
    assert.equal(candidateCsv.split('\r\n').filter(Boolean).length, 8,
      'CSV includes all four schematic Pin rows and three reverse Pad-reference rows.');
    assert.match(nodes.get('pin-pad-candidate-export-message').textContent, /4 条候选对照记录及 3 条 PCB Pad 反向引用状态.*不受面板显示上限影响.*未确认绑定/);
    const candidateCsvDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-pin-pad-candidates.csv');
    assert.ok(candidateCsvDownload);
    assert.equal(candidateCsvDownload.clickCount, 1);
    candidateMappingMode = false;
    focusedDocumentType = 1;
    await nodes.get('refresh').click();
    const observed = value => ({ status: 'observed', value });
    panelModule.renderNetInventory(observed({ count: 1 }), [
      { name: observed('N1'), wireCount: observed(1) },
    ], observed({ documentType: 1 }), [], [], [
      { net: observed('N1'), noConnect: observed(false), designator: observed('U1'), number: observed('1'), name: observed('A'), primitiveId: observed('p1') },
      { net: observed(null), noConnect: observed(true), designator: observed('U1'), number: observed('2'), name: observed('B'), primitiveId: observed('p2') },
      { net: { status: 'unknown', reason: 'net_unavailable' }, noConnect: { status: 'unknown', reason: 'nc_unavailable' } },
    ], observed({ count: 99 }), observed({ count: 7 }));
    const mismatchCoverage = nodes.get('schematic-pin-net-coverage').textContent;
    assert.match(mismatchCoverage, /明细行 3；API Pin 数 99/);
    assert.match(mismatchCoverage, /Net 非空 1、空\/无连接 1、未知 1/);
    assert.match(mismatchCoverage, /显式 NC 1（API 数 7），NC 未知 1/);
    assert.equal(nodes.get('ratline-total').textContent, '未知');
    assert.equal(nodes.get('ratline-rows').children.length, 1);
    assert.match(nodes.get('ratline-rows').children[0].textContent, /尚无飞线数据/);
    assert.equal(nodes.get('drc-total-count').textContent, '未知');
    assert.equal(nodes.get('copper-layers').textContent, '未知');
    assert.equal(nodes.get('board-outlines').textContent, '未知');
    assert.equal(nodes.get('copper-pours').textContent, '未知');
    assert.match(nodes.get('pcb-layer-note').textContent, /not_applicable|unknown|未知/);
    assert.match(nodes.get('pcb-preview-status').textContent, /当前焦点不是 PCB/);
    assert.equal(nodes.get('pcb-preview').children.length, 0);
    const clearedDetails = nodes.get('pcb-preview-details').children.map(child => child.textContent).join(' ');
    assert.match(clearedDetails, /没有可选择/);
    assert.doesNotMatch(clearedDetails, /U1/);
    const unknownFact = { status: 'unknown', value: null, reason: 'not_observed' };
    const rollupComponent = (reference, primitiveId, known = true) => ({
      primitiveId: observed(primitiveId), designator: observed(reference), name: observed('MCU'),
      libraryComponentLibraryUuid: known ? observed('device-lib') : { ...unknownFact, reason: 'device_library_missing' },
      libraryComponentUuid: observed('device-1'), libraryComponentName: observed('MCU'),
      footprintLibraryUuid: observed('footprint-lib'), footprintUuid: observed('footprint-1'),
      footprintName: observed('QFN-32'), x: unknownFact, y: unknownFact, rotation: unknownFact,
      mirror: unknownFact, layer: unknownFact, primitiveLock: unknownFact,
      manufacturer: unknownFact, manufacturerId: unknownFact, supplier: unknownFact,
      supplierId: unknownFact, otherProperty: unknownFact,
    });
    panelModule.renderInventory({
      currentDocument: observed({ uuid: 'rollup-pcb', documentType: 3 }),
      statistics: {
        components: observed({ count: 3, scope: 'current_pcb_document' }), nets: observed({ count: 0 }),
        logicalPins: unknownFact, physicalPads: unknownFact, copperLayers: unknownFact,
        trackPrimitives: unknownFact, vias: unknownFact, boardOutlines: unknownFact,
        copperPours: unknownFact, pouredCopperRegions: unknownFact, constraintRegions: unknownFact,
        physicalStackup: unknownFact, explicitNoConnects: unknownFact,
      },
      details: {
        components: [rollupComponent('U1', 'rollup-1'), rollupComponent('U2', 'rollup-2'),
          rollupComponent('U3', 'rollup-3', false)],
        pins: [], pads: [], nets: [], layers: [], copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [],
      },
    });
    const rollup = nodes.get('component-rollup');
    assert.match(deepText(rollup), /API 报告 3，已捕获明细 3，可归并器件库\+封装身份组 1；数量与明细行相符/);
    const rollupRows = rollup.children.find(child => child.className === 'component-rollup-table').children[1].children;
    assert.equal(rollupRows.length, 1);
    assert.equal(rollupRows[0].children[2].textContent, '2');
    assert.equal(rollupRows[0].children[3].textContent, 'U1、U2');
    assert.match(deepText(rollup), /1 个已捕获器件因身份不完整而未归并/);
    assert.match(deepText(rollup), /U3：device_library_uuid_device_library_missing/);
    assert.match(deepText(rollup), /真实价格、库存和兼容性尚未接入/);
    let boardRow = nodes.get('board-inventory-list').children[0];
    const currentPageButton = boardRow.children.find(child => child.textContent === '当前页：主控制页（原理图页 1）');
    assert.ok(currentPageButton?.disabled, 'The Board list marks the active schematic page.');
    assert.equal(currentPageButton.getAttribute('aria-current'), 'page');
    const openSchematicPage = boardRow.children.find(child => child.textContent === '打开 接口页（原理图页 2）');
    assert.ok(openSchematicPage && !openSchematicPage.disabled,
      'A sibling schematic page offers document navigation by its observed name.');
    const readsBeforeNavigation = boardInventoryReads;
    await openSchematicPage.click();
    await waitFor(() => boardNavigationCalls.some(([method, uuid]) => method === 'openDocument' && uuid === 'panel-page-2') &&
      boardInventoryReads > readsBeforeNavigation);
    const activePageButton = nodes.get('board-inventory-list').children[0].children.find(child =>
      child.textContent === '当前页：接口页（原理图页 2）');
    assert.ok(activePageButton?.disabled, 'The Board list marks the focused schematic page and prevents redundant opening.');
    assert.equal(activePageButton.getAttribute('aria-current'), 'page');
    const schematicBomButton = nodes.get('export-schematic-bom');
    assert.equal(schematicBomButton.disabled, false,
      'The native BOM export is available after the plugin captures the focused schematic page.');
    exportKind = 'schematic-bom';
    await schematicBomButton.click();
    assert.deepEqual(schematicBomCalls, [[
      'pcb-agent-schematic-page-panel-page-2', 'csv', undefined, [{ property: 'Add into BOM', includeValue: 'yes' }],
    ]]);
    assert.equal(await exportedSchematicBom, 'Designator,Quantity\r\nR1,2\r\n');
    assert.equal(nodes.get('schematic-bom-export-message').textContent,
      '已下载当前原理图页的 EDA BOM（27 字节）。不代表多页工程完整 BOM，且不提供已验证的价格或库存。');
    const bomDownload = globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-schematic-page-panel-page-2.csv');
    assert.ok(bomDownload);
    assert.equal(bomDownload.clickCount, 1, 'The native BOM file downloads only after explicit user action.');
    const bomFormat = nodes.get('schematic-bom-format');
    bomFormat.value = 'xlsx';
    await schematicBomButton.click();
    assert.equal(schematicBomCalls[1][1], 'xlsx', 'The selected format is passed to the documented EDA exporter.');
    assert.ok(globalThis.document.createdElements.some(element =>
      element.download === 'pcb-agent-schematic-page-panel-page-2.xlsx'));
    assert.equal(nodes.get('schematic-bom-export-message').textContent,
      '已下载当前原理图页的 EDA BOM（27 字节）。不代表多页工程完整 BOM，且不提供已验证的价格或库存。');
    const bomCostInput = nodes.get('bom-cost-input');
    bomCostInput.value = JSON.stringify({ order_quantity: 4, preferred_brands: ['NXP', 'TI'], lines: [] });
    await nodes.get('capture-bom-cost-input').click();
    const capturedBomDraft = JSON.parse(bomCostInput.value);
    assert.deepEqual(capturedBomDraft.preferred_brands, ['NXP', 'TI'],
      'Capturing a fresh BOM draft keeps the existing brand preference.');
    assert.equal(capturedBomDraft.order_quantity, 4);
    assert.equal(capturedBomDraft.lines.length, 1,
      'The cost draft uses only the current-page component explicitly marked Add into BOM.');
    assert.deepEqual(capturedBomDraft.lines[0], {
      reference: 'U1', original_part_number: 'MCU-ORIGINAL', quantity_per_board: 1, package: 'QFN-32',
      candidates: [{ part_number: 'MCU-ORIGINAL', package: 'QFN-32', electrical_compatible: null,
        package_compatible: null, temperature_ok: null, power_ok: null, manufacturing_ok: null,
        price: { status: 'unknown', reason: 'price_not_provided' } }],
    });
    assert.match(nodes.get('bom-cost-input-message').textContent,
      /当前原理图页：器件覆盖 observed，API 报告数 1，捕获明细 1 行.*成本只按已捕获.*已捕获 1 个明确加入 BOM.*排除 0 个明确不计入、0 个计入状态未知.*0 个缺少明确 MPN\/料号/);
    nodes.get('bom-candidate-reference').value = 'U1';
    nodes.get('bom-candidate-lcsc-id').value = 'c1523';
    assert.equal(nodes.get('search-bom-candidate').disabled, false);
    await nodes.get('search-bom-candidate').click();
    assert.deepEqual(libraryBomCandidateCalls, [['C1523']],
      'The native library lookup receives the normalized exact LCSC C identifier.');
    const libraryCandidateDraft = JSON.parse(bomCostInput.value);
    assert.deepEqual(libraryCandidateDraft.lines[0].candidates[1], {
      part_number: 'C1523', package: 'QFN-32', electrical_compatible: null, package_compatible: null,
      temperature_ok: null, power_ok: null, manufacturing_ok: null,
      price: { status: 'unknown', reason: 'price_not_provided' },
    });
    assert.match(nodes.get('bom-candidate-message').textContent, /兼容性与价格\/库存\/交期仍为 unknown/);
    nodes.get('bom-candidate-lcsc-id').value = 'LM1117 3.3V SOT-223';
    await nodes.get('search-bom-candidate').click();
    assert.deepEqual(libraryBomCandidateCalls[1], [{ queries: [{ wd: 'LM1117 3.3V SOT-223', limit: 5, offset: 0 }] }]);
    const batchCandidateRows = nodes.get('bom-candidate-results').children;
    assert.equal(batchCandidateRows.length, 2,
      'Keyword search exposes multiple library choices instead of treating the top hit as compatible.');
    const loadMoreCandidates = nodes.get('load-more-bom-candidates');
    assert.equal(loadMoreCandidates.disabled, false);
    assert.match(loadMoreCandidates.textContent, /2\/7/);
    await loadMoreCandidates.click();
    assert.deepEqual(libraryBomCandidateCalls[2], [{ queries: [{ wd: 'LM1117 3.3V SOT-223', limit: 5, offset: 2 }] }]);
    assert.equal(batchCandidateRows.length, 3, 'Duplicate UUIDs and supplier part numbers are not rendered twice.');
    assert.match(loadMoreCandidates.textContent, /5\/7/);
    await loadMoreCandidates.click();
    assert.deepEqual(libraryBomCandidateCalls[3], [{ queries: [{ wd: 'LM1117 3.3V SOT-223', limit: 5, offset: 5 }] }]);
    assert.equal(batchCandidateRows.length, 3, 'An empty page does not add a phantom candidate row.');
    assert.equal(loadMoreCandidates.disabled, true,
      'An empty library page marks the search exhausted and disables pagination.');
    assert.match(batchCandidateRows[0].children[0].textContent, /Value: 3\.3V/,
      'Candidate library attributes remain visible for user review without being treated as compatibility.');
    await batchCandidateRows[0].children[2].click();
    assert.match(batchCandidateRows[0].children[3].textContent, /Pad 定义 MATCH：1 个唯一编号的 Pad 字段一致/);
    assert.match(batchCandidateRows[0].children[3].textContent, /不证明完整封装、电气/);
    await batchCandidateRows[0].children[1].click();
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates[2].part_number, 'C9999');
    assert.equal(JSON.parse(bomCostInput.value).lines[0].candidates[2].package, 'SOT-223');
    await batchCandidateRows[1].children[1].click();
    const unresolvedLibraryCandidate = JSON.parse(bomCostInput.value).lines[0].candidates[3];
    assert.match(unresolvedLibraryCandidate.part_number, /^LIBRARY:device-no-part-number$/);
    assert.match(nodes.get('bom-candidate-message').textContent, /没有采购料号/);
    assert.equal(unresolvedLibraryCandidate.electrical_compatible, null);
    nodes.get('bom-candidate-lcsc-id').value = '10 uF 0603';
    await nodes.get('search-bom-candidate').click();
    assert.deepEqual(libraryBomCandidateCalls[4], [{ queries: [{ wd: '10 uF 0603', limit: 5, offset: 0 }] }]);
    assert.equal(nodes.get('bom-candidate-results').children.length, 1,
      'A normalized API search group remains usable when its wd differs from the input query.');
    assert.match(nodes.get('load-more-bom-candidates').textContent, /1\/1/);
    assert.deepEqual(libraryBomCandidateCalls, [
      ['C1523'],
      [{ queries: [{ wd: 'LM1117 3.3V SOT-223', limit: 5, offset: 0 }] }],
      [{ queries: [{ wd: 'LM1117 3.3V SOT-223', limit: 5, offset: 2 }] }],
      [{ queries: [{ wd: 'LM1117 3.3V SOT-223', limit: 5, offset: 5 }] }],
      [{ queries: [{ wd: '10 uF 0603', limit: 5, offset: 0 }] }],
    ]);
    bomCostInput.value = JSON.stringify({
      order_quantity: 2,
      currency: 'CNY',
      lines: [{
        reference: 'U1', original_part_number: 'MCU-1', quantity_per_board: 1, package: 'QFN',
        candidates: [
          { part_number: 'MCU-1', package: 'QFN', electrical_compatible: true, package_compatible: true,
            temperature_ok: true, power_ok: true, manufacturing_ok: true,
            price: { status: 'unknown', reason: 'no_quote' }, stock_quantity: null, lead_time_days: null },
          { part_number: 'MCU-2', package: 'QFN', electrical_compatible: true, package_compatible: true,
            temperature_ok: true, power_ok: true, manufacturing_ok: true,
            price: { status: 'observed', currency: 'CNY', quantity: 10, unit_price: '6.25', source: 'user_quote', updated_at: '2026-12-11' },
            stock_quantity: 100, lead_time_days: 3, manufacturing_difficulty: 1 },
        ],
      }],
    });
    const submitBomCost = nodes.get('submit-bom-cost');
    assert.equal(submitBomCost.disabled, true,
      'BOM optimization remains disabled without a connected kernel and ready persistent task storage.');
    focusedDocumentType = 3;
    await nodes.get('refresh').click();
    assert.equal(submitBomCost.disabled, true, 'BOM optimization is disabled outside a focused schematic page.');
    assert.equal(nodes.get('bom-candidate-results').children.length, 0,
      'Refreshing a new capture clears candidates from the previous schematic page.');
    assert.equal(loadMoreCandidates.disabled, true,
      'Refreshing a new capture disables pagination until a new search is run.');
    assert.match(nodes.get('bom-candidate-message').textContent, /候选搜索已清除.*重新检索/);
    assert.equal(JSON.parse(bomCostInput.value).lines[0].original_part_number, 'MCU-1',
      'Refreshing a capture keeps the editable BOM cost draft.');
    focusedDocumentType = 1;
    await nodes.get('refresh').click();
    assert.equal(submitBomCost.disabled, true, 'BOM optimization needs kernel connectivity and task storage in addition to a schematic.');
    focusedDocumentType = 3;
    await nodes.get('refresh').click();
    assert.equal(schematicBomButton.disabled, true, 'The BOM export is disabled outside a focused schematic page.');
    assert.equal(submitBomCost.disabled, true, 'BOM optimizer is disabled outside a focused schematic page.');
    assert.deepEqual(boardNavigationCalls.slice(0, 3), [
      ['openDocument', 'panel-page-2'], ['waitForDocumentReady', 'panel-pcb-tab'],
      ['activateDocument', 'panel-pcb-tab'],
    ]);
    boardRow = nodes.get('board-inventory-list').children[0];
    const openBoard = boardRow.children.find(child => child.textContent === '打开此 Board 的 PCB');
    assert.ok(openBoard && !openBoard.disabled, 'A confirmed current-project PCB relationship offers document navigation.');
    const readsBeforePcbNavigation = boardInventoryReads;
    await openBoard.click();
    await waitFor(() => boardNavigationCalls.some(([method]) => method === 'activateDocument') &&
      boardInventoryReads > readsBeforePcbNavigation && activeDocumentUuid === 'panel-pcb');
    assert.deepEqual(boardNavigationCalls.slice(3), [
      ['openDocument', 'panel-pcb'], ['waitForDocumentReady', 'panel-pcb-tab'],
      ['activateDocument', 'panel-pcb-tab'],
    ]);
    assert.match(nodes.get('runtime-state').textContent, /已读取/);
    assert.equal(writeCount, 0, 'Opening and refreshing another document does not invoke EDA design writes.');
    overflowSelectionFixture = true;
    await nodes.get('refresh').click();
    await nodes.get('run-pcb-drc').click();
    copperFilter.value = '';
    copperFilter.listeners.get('input')();
    assert.match(nodes.get('drc-bulk-selection-status').textContent,
      /可选的唯一匹配图元 51 个.*超过批量选择上限 50 个，请缩小筛选范围/);
    assert.equal(selectFilteredDrcObjects.disabled, true,
      'An oversized candidate set is disabled instead of silently truncated.');
    const copperBulkSelection = nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-action'));
    assert.equal(copperBulkSelection.disabled, true,
      'Oversized copper selection is disabled instead of silently truncated.');
    assert.match(nodes.get('copper-primitive-count').children.find(child =>
      child.className.includes('copper-bulk-selection-status')).textContent, /超过上限 50 个/);
    const callsBeforeOverLimitClick = padSelectionCalls.length;
    await selectFilteredDrcObjects.click();
    assert.equal(padSelectionCalls.length, callsBeforeOverLimitClick,
      'The click handler also rejects oversized candidates if invoked despite the disabled UI.');
    overflowSelectionFixture = false;
    drcDiffFixture = true;
    await nodes.get('run-pcb-drc').click();
    assert.match(nodes.get('drc-status').textContent,
      /相对上次同板完整检查：新增 0，仍存在 50，已消除 1/);
    activeProjectUuid = 'changed-project';
    await nodes.get('refresh').click();
    await stackupCopperFilter.click();
    assert.match(nodes.get('copper-primitive-count').textContent,
      /当前捕获、目标或候选图层身份已变化；请重新读取后筛选/,
    'A previously rendered crosswalk action is rejected after the current project target changes.');
  } finally {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel renders ambiguous pins and Pads outside component rows', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(panelNodes);
  globalThis.eda = undefined;
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = { status: 'unknown', value: null, reason: 'not_observed' };
    const unknownFact = reason => ({ status: 'unknown', value: null, reason });
    const components = ['A', 'B'].map(designator => ({
      primitiveId: unknown, designator: observed(designator), name: unknown,
      x: unknown, y: unknown, rotation: unknown, mirror: observed(false), layer: unknown,
      primitiveLock: { status: 'unknown', reason: 'lock_api_missing' },
    })).concat([{
      primitiveId: observed('component-1'), designator: observed('C1'), name: unknown,
      x: unknown, y: unknown, rotation: unknown, mirror: observed(true), layer: unknown,
      primitiveLock: observed(false),
    }, ...['D1', 'D2'].map(designator => ({
      primitiveId: observed('duplicate-id'), designator: observed(designator), name: unknown,
      x: unknown, y: unknown, rotation: unknown, mirror: unknown, layer: unknown,
      primitiveLock: unknown,
    }))]);
    const pins = [
      { componentPrimitiveId: unknown, number: observed('1'), name: observed('VCC'), noConnect: unknown,
        net: { status: 'unknown', value: null, reason: 'pin_net_unavailable' } },
      { componentPrimitiveId: observed('component-1'), number: observed('2'), name: observed('GND'), noConnect: observed(false),
        net: observed('VCC <script>alert(1)</script>'), differentialPairClass: observed('USB_FS') },
      { componentPrimitiveId: observed('duplicate-id'), number: observed('3'), name: observed('DUP'), noConnect: observed(false),
        net: observed(null) },
    ];
    const pad = (primitiveId, componentId, parentId) => ({
      primitiveId: observed(primitiveId),
      componentPrimitiveId: componentId,
      parentComponentPrimitiveId: parentId,
      number: observed(primitiveId),
      net: unknown,
      layer: unknown,
      x: unknownFact('pad_x_missing'),
      y: unknownFact('pad_y_missing'),
      shape: unknown,
      hole: unknown,
    });
    const pads = [
      { ...pad('pad-empty-parent', unknown, observed('')), x: observed(12.5) },
      pad('pad-orphan', unknown, observed('missing-component')),
      pad('pad-duplicate-parent', unknown, observed('duplicate-id')),
      pad('pad-conflicting-parent', observed('component-1'), observed('duplicate-id')),
      pad('pad-capture-conflict', { status: 'unknown', value: null, reason: 'pad_parent_component_conflict' },
        observed('component-1')),
      pad('pad-unknown-owner', unknown, unknown),
      pad('pad-known-owner', observed('component-1'), unknown),
      { ...pad('pad-large-shape', unknown, unknown), shape: observed('x'.repeat(9000)) },
      (() => {
        const cyclic = {};
        cyclic.self = cyclic;
        return { ...pad('pad-cyclic-shape', unknown, unknown), shape: observed(cyclic) };
      })(),
    ];
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 1 }),
      details: { components, pins, pads, nets: [] },
    });
    const inventoryRows = panelNodes.get('inventory').children;
    const unknownComponents = inventoryRows.filter(row => row.className === 'component-row'
      && row.children[1]?.textContent === '未知');
    assert.equal(unknownComponents.length, 2);
    const unknownLock = factValue(unknownComponents[0].children.find(child => child.className === 'inventory-grid'), '锁定状态');
    assert.equal(unknownLock.textContent, '未知');
    assert.equal(unknownLock.title, 'lock_api_missing');
    assert.ok(unknownComponents.every(row => row.children.every(child =>
      !(child.className === 'object-list' && child.textContent.startsWith('逻辑 Pin：')))));
    assert.ok(unknownComponents.every(row => row.children.every(child =>
      !(child.className === 'object-list' && child.textContent.startsWith('物理 Pad：')))));
    assert.ok(inventoryRows.some(row => row.className === 'object-list'
      && row.textContent === '未关联或归属未知 Pin：1 VCC · NC 未知 · Net 未知（pin_net_unavailable）；3 DUP · 未连接（网表）'));
    const unassociatedPads = inventoryRows.find(row => row.className === 'object-list'
      && deepText(row).includes('未关联或归属未知物理 Pad：'));
    assert.ok(unassociatedPads);
    const unknownOwnerRawGeometry = unassociatedPads.children.filter(child => child.className === 'pad-raw-geometry');
    assert.equal(unknownOwnerRawGeometry.length, 8);
    assert.match(deepText(unknownOwnerRawGeometry.find(row => row.children[1]?.textContent === 'Primitive ID：pad-empty-parent')),
      /API 原始 X 12\.5 \/ Y UNKNOWN:pad_y_missing.*坐标框架与锚点未验证/);
    assert.ok(unknownOwnerRawGeometry.slice(0, 5).every(details => /UNKNOWN:not_observed/.test(deepText(details))));
    assert.match(deepText(unknownOwnerRawGeometry.find(details => /pad-large-shape/.test(deepText(details)))), /TRUNCATED/);
    assert.match(deepText(unknownOwnerRawGeometry.find(details => /pad-cyclic-shape/.test(deepText(details)))), /UNKNOWN:serialization_failed/);
    assert.match(deepText(unassociatedPads), /pad-empty-parent.*组件 ID 为空或无效/);
    assert.match(deepText(unassociatedPads), /pad-orphan.*引用器件不存在/);
    assert.match(deepText(unassociatedPads), /pad-duplicate-parent.*器件 ID 不唯一/);
    assert.match(deepText(unassociatedPads), /pad-conflicting-parent.*组件归属证据冲突/);
    assert.match(deepText(unassociatedPads), /pad-capture-conflict.*组件归属证据冲突/);
    assert.match(deepText(unassociatedPads), /pad-unknown-owner.*组件归属未确认/);
    const knownComponent = inventoryRows.find(row => row.className === 'component-row'
      && row.children[1]?.textContent === 'component-1');
    assert.ok(knownComponent?.children.some(child => child.className === 'object-list'
      && child.textContent === '逻辑 Pin：2 GND · Net VCC <script>alert(1)</script> · 差分对类 USB_FS'));
    assert.ok(knownComponent?.children.some(child => child.className === 'object-list'
      && child.textContent === '物理 Pad：Pad pad-known-owner / pad-known-owner / Net 未知 / Layer 未知'));
    const duplicateComponents = inventoryRows.filter(row => row.className === 'component-row'
      && ['D1', 'D2'].includes(row.children[0]?.textContent));
    assert.equal(duplicateComponents.length, 2);
    assert.ok(duplicateComponents.every(row => row.children.every(child =>
      !(child.className === 'object-list' && child.textContent.startsWith('物理 Pad：')))));
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel labels documented Pad shape enum while leaving dimensions and coordinate units raw', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = { status: 'unknown', value: null, reason: 'not_observed' };
    importedPanel.renderNetInventory(observed({ count: 1 }), [{ name: observed('N1') }],
      observed({ documentType: 3 }), [
        { primitiveId: observed('pad-shape-1'), number: observed('1'), net: observed('N1'),
          shape: observed(['RECT', 1.2, 0.8, 0.1]), hole: unknown, primitiveLock: observed(true) },
        { primitiveId: observed('pad-lock-2'), number: observed('2'), net: observed('N1'),
          shape: unknown, hole: unknown, primitiveLock: observed(false) },
        { primitiveId: observed('pad-lock-3'), number: observed('3'), net: observed('N1'),
          shape: unknown, hole: unknown, primitiveLock: { status: 'unknown', reason: 'lock_api_missing' } },
      ]);
    const find = (node, className) => node?.className === className ? node
      : (node?.children || []).map(child => find(child, className)).find(Boolean);
    const findAll = (node, className) => [
      ...(node?.className === className ? [node] : []),
      ...(node?.children || []).flatMap(child => findAll(child, className)),
    ];
    const rawGeometry = find(panelNodes.get('net-inventory'), 'pad-raw-geometry');
    assert.ok(rawGeometry);
    assert.match(deepText(rawGeometry), /官方 API 枚举：矩形（原值 RECT）/);
    assert.match(deepText(rawGeometry), /尺寸与轮廓保留为原始 payload，单位和坐标参考未验证/);
    assert.match(deepText(rawGeometry), /shape：\["RECT",1\.2,0\.8,0\.1\]/);
    assert.deepEqual(findAll(panelNodes.get('net-inventory'), 'message pad-lock-status').map(item => item.textContent), [
      '锁定状态：已锁定', '锁定状态：未锁定', '锁定状态：UNKNOWN:lock_api_missing',
    ]);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('component location preview requires a PCB and a unique observed ID', async () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(panelNodes);
  globalThis.eda = undefined;
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = { status: 'unknown', value: null, reason: 'not_observed' };
    const component = (designator, primitiveId, x = unknown, y = unknown, rotation = unknown) => ({
      primitiveId, designator: observed(designator), name: unknown, x, y, rotation,
      mirror: unknown, layer: unknown, primitiveLock: unknown,
    });
    const components = [
      component('U1', observed('duplicate-id')),
      component('U2', observed('duplicate-id')),
      component('U3', observed('no-position')),
    ];
    const render = documentType => importedPanel.renderInventory({
      currentDocument: observed({ documentType }),
      details: { components, pins: [], pads: [], nets: [] },
    });

    render(3);
    const pcbRows = panelNodes.get('inventory').children.filter(row => row.className === 'component-row');
    assert.equal(pcbRows.length, 3);
    assert.ok(pcbRows.every(row => row.children.some(child => child.textContent === '定位位置示意')
      === (row.children[0].textContent === 'U3')));
    await pcbRows.find(row => row.children[0].textContent === 'U3').children
      .find(child => child.textContent === '定位位置示意').click();
    assert.match(panelNodes.get('pcb-preview-status').textContent, /没有可观测位置示意/);

    render(1);
    assert.ok(panelNodes.get('inventory').children.filter(row => row.className === 'component-row')
      .every(row => !row.children.some(child => child.textContent === '定位位置示意')));
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('panel shows footprint-local library pad definitions without claiming PCB instance bindings', async () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(panelNodes);
  const renderRequests = [];
  globalThis.eda = { lib_Footprint: { async getRenderImage(source) {
    renderRequests.push(source);
    return new Blob(['png'], { type: 'image/png' });
  } } };
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = reason => ({ status: 'unknown', value: null, reason });
    const component = {
      primitiveId: observed('component-u1'), designator: observed('U1'), name: observed('MCU'),
      footprintName: observed('QFN-32'), footprintLibraryUuid: observed('footprint-library'),
      footprintUuid: observed('footprint-qfn32'), x: unknown('not_captured'), y: unknown('not_captured'),
      rotation: unknown('not_captured'), mirror: unknown('not_captured'), layer: unknown('not_captured'),
      primitiveLock: unknown('not_captured'),
    };
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 3 }),
      statistics: { components: observed({ count: 1, scope: 'current_pcb_document' }), nets: observed({ count: 0 }) },
      details: {
        components: [component], pins: [], pads: [{
          primitiveId: observed('instance-pad-a1'), componentPrimitiveId: observed('component-u1'),
          number: observed('A1'), net: observed('GND'), metallization: observed(true), hole: observed(['ROUND', 8]),
          shape: observed(['RECT', 40, 40, 0]),
        }, {
          primitiveId: observed('instance-pad-b1'), componentPrimitiveId: observed('component-u1'),
          number: observed('B1'), net: observed('VCC'), metallization: observed(false), hole: observed(['SLOT', 4, 8]),
          shape: observed(['RECT', 15, 30, 0]),
        }], nets: [], layers: [], copperPrimitives: [],
        footprints: [{
          libraryUuid: observed('footprint-library'), uuid: observed('footprint-qfn32'),
          geometry: observed({ pads: observed([{
            padId: observed('pad-a1'), padNumber: observed('A1'), x: observed(25), y: unknown('pad_y_missing'),
            shape: observed('RECT'), width: observed(40), height: unknown('pad_height_missing'), plated: observed(true),
            holeType: observed('ROUND'), holeDiameter: observed(8), bbox: unknown('pad_bbox_unavailable'),
          }, {
            padId: observed('pad-b1'), padNumber: observed('B1'), x: observed(40), y: observed(20),
            shape: observed('RECT'), width: observed(15), height: observed(30), rotation: observed(90), plated: observed(true),
            holeType: observed('SLOT'), slotSize: observed({ width: 4, length: 9 }),
            bbox: observed({ minX: 32.5, minY: 5, maxX: 47.5, maxY: 35 }),
          }]) }),
        }],
      },
    });

    const card = panelNodes.get('inventory').children.find(row => row.className === 'component-row');
    const details = card.children.find(child => child.className.includes('footprint-library-pad-details'));
    assert.ok(details);
    assert.match(deepText(details), /封装库焊盘定义（封装局部）/);
    assert.match(deepText(details), /不代表 PCB 实例焊盘坐标、网络归属或 Pin→Pad 绑定/);
    assert.match(deepText(details), /库 UUID footprint-library · 封装 UUID footprint-qfn32/);
    assert.match(deepText(details), /Pad A1 · ID pad-a1 · 局部 X 25 mil · Y 未知（pad_y_missing） · 形状 RECT · 尺寸 40 mil × 未知（pad_height_missing）/);
    assert.match(deepText(details), /API BBox 原值 未知（pad_bbox_unavailable）（文档声明 mil \/ PCB 坐标系；不与封装局部 X\/Y 合并）/);
    assert.match(deepText(details), /API BBox 原值 {"minX":32.5,"minY":5,"maxX":47.5,"maxY":35}（文档声明 mil \/ PCB 坐标系；不与封装局部 X\/Y 合并）/);

    const footprintPadFilter = details.children.find(child => child.className.includes('footprint-pad-filter-control'))
      .children.find(child => child.className === 'footprint-pad-filter');
    const footprintPadFilterStatus = details.children.find(child => child.className === 'message footprint-pad-filter-status');
    const footprintPadRows = details.children.find(child => child.className === 'footprint-library-pad-rows');
    const noFootprintPadMatches = details.children.find(child => child.className === 'empty footprint-pad-filter-empty');
    assert.ok(footprintPadFilter && footprintPadFilterStatus && footprintPadRows && noFootprintPadMatches);
    footprintPadFilter.value = '32.5';
    footprintPadFilter.listeners.get('input')();
    assert.deepEqual(footprintPadRows.children.map(row => row.hidden), [true, false]);
    assert.match(footprintPadFilterStatus.textContent, /显示 1 \/ 2 个封装 Pad/);
    footprintPadFilter.value = 'no-matching-pad';
    footprintPadFilter.listeners.get('input')();
    assert.ok(footprintPadRows.children.every(row => row.hidden));
    assert.equal(noFootprintPadMatches.hidden, false);
    footprintPadFilter.value = 'A1';
    footprintPadFilter.listeners.get('input')();
    assert.deepEqual(footprintPadRows.children.map(row => row.hidden), [false, true]);

    const previewToggle = details.children.find(child => child.className === 'secondary footprint-preview-toggle');
    const preview = details.children.find(child => child.className === 'footprint-preview');
    assert.equal(preview.hidden, true);
    assert.equal(preview.children[0].children[0].children.length, 0, 'The local Pad preview is rendered only when requested.');
    await previewToggle.click();
    assert.equal(preview.hidden, false);
    assert.equal(previewToggle.getAttribute('aria-expanded'), 'true');
    assert.equal(preview.children[0].children[0].children.length, 1);
    assert.match(deepText(preview), /显示 1 \/ 2 个 Pad；跳过 1/);
    assert.match(deepText(preview), /Pad B1 · ID pad-b1/);
    await previewToggle.click();
    assert.equal(preview.hidden, true);

    const officialRender = card.children.find(child => child.className.includes('official-footprint-render'));
    assert.ok(officialRender, deepText(card));
    const renderButton = officialRender.children.find(child => child.className === 'secondary');
    const officialImage = officialRender.children.find(child => child.className === 'footprint-render-image');
    assert.equal(officialImage.hidden, true);
    assert.equal(renderRequests.length, 0, 'The Beta API is not called until the user requests the image.');
    await renderButton.click();
    assert.deepEqual(renderRequests, [{ footprintUuid: 'footprint-qfn32', libraryUuid: 'footprint-library' }]);
    assert.equal(officialImage.hidden, false);
    assert.match(officialRender.children[1].textContent, /官方渲染图.*image\/png.*不提供独立几何检查/);
    await renderButton.click();
    assert.equal(officialImage.hidden, true);
    await renderButton.click();
    assert.equal(officialImage.hidden, false);
    assert.equal(renderRequests.length, 1, 'Showing an already loaded image does not query the API again.');

    const padMatches = card.children.find(child => child.className.includes('footprint-pad-match-details'));
    assert.ok(padMatches);
    assert.match(deepText(padMatches), /唯一匹配 2 · 缺失一侧 0 · 多重候选 0 · 未知 0/);
    assert.match(deepText(padMatches), /Pad A1 · 唯一编号匹配 · PCB Pad：instance-pad-a1 · 封装库 Pad：pad-a1 · 金属化：一致（PCB true · 封装库 true）/);
    assert.match(deepText(padMatches), /Pad B1 · 唯一编号匹配 · PCB Pad：instance-pad-b1 · 封装库 Pad：pad-b1 · 金属化：不一致（PCB false · 封装库 true）/);
    assert.match(deepText(padMatches), /孔类别：一致（实例 ROUND · 封装库 ROUND） · 孔尺寸：相同（实例 直径 8 mil · 封装库 直径 8 mil）/);
    assert.match(deepText(padMatches), /孔类别：一致（实例 SLOT · 封装库 SLOT） · 孔尺寸：不同（实例 宽 4 mil × 长 8 mil · 封装库 宽 4 mil × 长 9 mil） · 孔对照原因：hole_dimensions_mismatch/);
    const padMatchText = deepText(padMatches);
    assert.ok(padMatchText.includes('外形类别：一致（实例 RECT · 封装库 RECT） · 外形参数：未知（实例 {"width":40,"height":40,"cornerRatio":0} · 封装库 未知） · 外形对照原因：pad_height_missing'));
    assert.ok(padMatchText.includes('外形参数：相同（实例 {"width":15,"height":30,"cornerRatio":0} · 封装库 {"width":15,"height":30}）'));
    assert.match(deepText(padMatches), /孔位置和方向不比较.*参数相同不证明坐标或完整几何一致，也不代表 Pin→Pad 电气绑定/);
    assert.match(deepText(padMatches), /参数相同不证明坐标或完整几何一致，也不代表 Pin→Pad 电气绑定/);
    const matchFilter = padMatches.children.find(child => child.className.includes('footprint-pad-match-filter-control'));
    const matchSearch = matchFilter.children.find(child => child.className === 'footprint-pad-match-search');
    const matchStatus = matchFilter.children.find(child => child.className === 'footprint-pad-match-status-filter');
    const matchRows = padMatches.children.find(child => child.className === 'footprint-pad-match-rows');
    const matchFilterStatus = padMatches.children.find(child => child.className === 'message footprint-pad-match-filter-status');
    assert.ok(matchSearch && matchStatus && matchRows && matchFilterStatus);
    matchStatus.value = 'unique';
    matchStatus.listeners.get('change')();
    assert.deepEqual(matchRows.children.slice(0, 2).map(row => row.hidden), [false, false]);
    assert.match(matchFilterStatus.textContent, /显示 2 \/ 2 条 Pad 对照/);
    matchStatus.value = 'mismatch';
    matchStatus.listeners.get('change')();
    assert.deepEqual(matchRows.children.slice(0, 2).map(row => row.hidden), [true, false]);
    assert.match(matchFilterStatus.textContent, /显示 1 \/ 2 条 Pad 对照/);
    matchStatus.value = 'unknown';
    matchStatus.listeners.get('change')();
    assert.deepEqual(matchRows.children.slice(0, 2).map(row => row.hidden), [false, true]);
    matchSearch.value = 'pad b1';
    matchSearch.listeners.get('input')();
    assert.deepEqual(matchRows.children.slice(0, 2).map(row => row.hidden), [true, true]);
    matchStatus.value = 'all';
    matchSearch.value = 'B1';
    matchStatus.listeners.get('change')();
    assert.deepEqual(matchRows.children.slice(0, 2).map(row => row.hidden), [true, false]);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('unique Pad match locates its footprint preview and reports a skipped Pad', async () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(panelNodes);
  globalThis.eda = undefined;
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = reason => ({ status: 'unknown', value: null, reason });
    const component = {
      primitiveId: observed('component-focus'), designator: observed('U1'), name: observed('MCU'),
      footprintName: observed('QFN'), footprintLibraryUuid: observed('footprint-library'),
      footprintUuid: observed('footprint-qfn'), x: unknown('not_captured'), y: unknown('not_captured'),
      rotation: unknown('not_captured'), mirror: unknown('not_captured'), layer: unknown('not_captured'),
      primitiveLock: unknown('not_captured'),
    };
    const numbers = ['A1', 'B1', 'C1'];
    const instancePads = numbers.map((number, index) => ({
      primitiveId: observed(`instance-${number}`), componentPrimitiveId: observed('component-focus'),
      number: observed(number), net: observed('GND'), metallization: observed(true),
      shape: observed(['RECT', 10, 10, 0]), x: observed(index * 15),
      y: number === 'A1' ? unknown('pad_y_missing') : observed(0),
    }));
    const libraryPads = numbers.map((number, index) => ({
      padId: observed(`library-${number}`), padNumber: observed(number),
      x: observed(index * 20), y: number === 'A1' ? unknown('pad_y_missing') : observed(20),
      shape: observed('RECT'), width: observed(10), height: observed(10), rotation: observed(0),
      plated: observed(true), holeType: observed(null), layerIds: observed([1]),
    }));

    panelNodes.get('inventory-filter').value = '';
    panelNodes.get('inventory-filter').listeners.get('input')?.();
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 3 }),
      statistics: { physicalPads: observed({ count: instancePads.length, scope: 'current_pcb_document' }) },
      details: {
        components: [component], pins: [], pads: instancePads, nets: [],
        footprints: [{ libraryUuid: observed('footprint-library'), uuid: observed('footprint-qfn'),
          geometry: observed({ pads: observed(libraryPads) }) }],
      },
    });

    const card = panelNodes.get('inventory').children.find(row => row.className === 'component-row');
    const matchSection = card.children.find(child => child.className === 'object-list footprint-pad-match-details');
    const matchRows = matchSection.children.find(child => child.className === 'footprint-pad-match-rows');
    const locate = number => {
      const row = matchRows.children.find(item => deepText(item).includes(`PCB Pad：instance-${number}`));
      assert.ok(row, deepText(matchSection));
      const button = row.children.find(child => child.className.includes('footprint-pad-match-focus'));
      assert.ok(button, deepText(row));
      return button;
    };
    const locatePadRawPosition = number => {
      const row = matchRows.children.find(item => deepText(item).includes(`PCB Pad：instance-${number}`));
      return row?.children.find(child => child.className.includes('footprint-pad-instance-position'));
    };
    assert.ok(locatePadRawPosition('C1'));
    assert.equal(locatePadRawPosition('A1'), undefined);
    const librarySearch = card.children.find(child => child.className.includes('footprint-library-pad-details'))
      .children.find(child => child.className.includes('footprint-pad-filter-control'))
      .children.find(child => child.className === 'footprint-pad-filter');
    const librarySearchStatus = card.children.find(child => child.className.includes('footprint-library-pad-details'))
      .children.find(child => child.className === 'message footprint-pad-filter-status');
    librarySearch.value = 'no-match';
    librarySearch.listeners.get('input')();
    assert.match(librarySearchStatus.textContent, /显示 0 \/ 3 个封装 Pad/);

    await locate('C1').click();
    assert.equal(locate('C1').textContent, '已在封装预览中定位');
    assert.equal(librarySearch.value, '', 'Locating a Pad clears the footprint-list filter.');
    assert.match(librarySearchStatus.textContent, /显示 3 \/ 3 个封装 Pad/);
    const preview = card.children.find(child => child.className.includes('footprint-library-pad-details'))
      .children.find(child => child.className === 'footprint-preview');
    assert.match(deepText(preview.children[2]), /Pad C1 · ID library-C1/);

    await locatePadRawPosition('C1').click();
    const positionDetails = matchRows.children
      .find(item => deepText(item).includes('PCB Pad：instance-C1'))
      .children.find(child => child.className === 'footprint-pad-instance-position-facts');
    assert.equal(positionDetails.hidden, false);
    assert.match(positionDetails.textContent, /API 原始 X 30 \/ Y 0 mil.*不叠加到空间图或用于几何判定/);

    await locate('A1').click();
    assert.equal(locate('A1').textContent, '无法在封装预览中定位',
      'A captured library row whose geometry was skipped must not claim the preview selected it.');
    assert.match(deepText(preview.children[2]), /Pad C1 · ID library-C1/,
      'A failed preview selection leaves the previously selected Pad details intact.');
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('PCB Net rows list only exact-name observed physical Pads and preserve duplicate numbers and unknown owners', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(panelNodes);
  globalThis.eda = undefined;
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = { status: 'unknown', value: null, reason: 'pad_owner_not_observed' };
    importedPanel.renderNetInventory(
      observed({ count: 2, scope: 'current_pcb_document' }),
      [
        { name: observed('DATA'), length: observed(10) },
        { name: observed('DATA_EXT'), length: observed(4) },
      ],
      observed({ documentType: 3 }),
      [
        { primitiveId: observed('pad-a'), number: observed('1'), net: observed('DATA'), componentPrimitiveId: observed('component-a'), shape: observed({ primitiveId: 'shape-a', html: '<img src=x>' }), hole: unknown },
        { primitiveId: observed('pad-b'), number: observed('1'), net: observed('DATA'), componentPrimitiveId: unknown, shape: unknown, hole: observed(null) },
        { primitiveId: observed('pad-other-net'), number: observed('2'), net: observed('DATA_EXT'), componentPrimitiveId: observed('component-a'), shape: observed({ primitiveId: 'shape-other' }), hole: observed({ diameter: 0.3 }) },
      ],
      [{ primitiveId: observed('component-a'), designator: observed('U1') }],
      [], null, null,
      [
        { kind: 'line', primitiveId: observed('trace-data'), net: observed('DATA'), layer: observed(1) },
        { kind: 'via', primitiveId: observed('via-data'), net: observed('DATA'), layer: observed(1) },
        { kind: 'arc', primitiveId: observed('trace-data-ext'), net: observed('DATA_EXT'), layer: observed(1) },
        { kind: 'line', primitiveId: observed('trace-data-bus'), net: observed('DATA_BUS'), layer: observed(1) },
      ],
    );

    const rows = panelNodes.get('net-inventory').children;
    const dataRow = rows.find(row => row.className === 'component-row' && row.children[0]?.textContent === 'DATA');
    assert.ok(dataRow, 'The DATA network row should be rendered.');
    const dataText = deepText(dataRow);
    assert.match(dataText, /pad-a/);
    assert.match(dataText, /pad-b/);
    assert.equal((dataText.match(/Pad 1/g) || []).length, 2, 'Duplicate Pad numbers remain separate physical entries.');
    assert.match(dataText, /U1/);
    assert.match(dataText, /器件归属未知/);
    assert.match(dataText, /UNKNOWN:pad_owner_not_observed/);
    const geometryPadRows = dataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    const rawGeometry = geometryPadRows.map(row => row.children.find(child => child.className === 'pad-raw-geometry'));
    assert.match(deepText(rawGeometry[0]), /shape：\{"primitiveId":"shape-a","html":"<img src=x>"\}/);
    assert.match(deepText(rawGeometry[0]), /hole：UNKNOWN:pad_owner_not_observed/);
    assert.match(deepText(rawGeometry[1]), /shape：UNKNOWN:pad_owner_not_observed/);
    assert.match(deepText(rawGeometry[1]), /hole：null/);
    assert.doesNotMatch(deepText(rawGeometry[0]), /shape-other|diameter/);
    assert.doesNotMatch(deepText(rawGeometry[1]), /shape-a/);
    assert.doesNotMatch(dataText, /pad-other-net/, 'A different but prefix-matching net must not leak into DATA.');
    const padRows = dataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    assert.ok(padRows[0].children.some(child => child.textContent === '定位器件中心'));
    assert.ok(!padRows[1].children.some(child => child.textContent === '定位器件中心'),
      'A Pad with unknown owner must not offer navigation.');
    assert.match(padRows[1].children.find(child => child.className === 'pad-net-facts').textContent,
      /器件归属状态：unknown · 原因：pad_owner_not_observed/);
    assert.match(padRows[0].children.find(child => child.className === 'pad-net-facts').textContent,
      /X 未知.*Y 未知.*旋转 未知.*Layer 未知.*Pad 类型 未知.*金属化 未知.*孔偏移 X 未知 Y 未知/);

    const netCopperFilter = dataRow.children.flatMap(child => child.children || [])
      .find(child => child.textContent === '在铜图元明细中筛选此 Net');
    assert.ok(netCopperFilter, 'A unique observed PCB Net offers a shortcut to its captured copper objects.');
    netCopperFilter.listeners.get('click')();
    const copperRows = panelNodes.get('copper-primitives').children;
    assert.equal(copperRows.length, 2, 'Exact Net filtering excludes prefix-sharing Net names.');
    assert.match(deepText(copperRows[0]), /trace-data/);
    assert.match(deepText(copperRows[1]), /via-data/);
    assert.match(panelNodes.get('copper-primitive-count').textContent, /Net DATA 铜图元匹配 2 \/ 2 条/);

    const filter = panelNodes.get('net-filter');
    filter.value = 'pad-b';
    filter.listeners.get('input')();
    const filteredDataRow = panelNodes.get('net-inventory').children.find(row =>
      row.className === 'component-row' && row.children[0]?.textContent === 'DATA');
    assert.ok(filteredDataRow, 'A Net should remain visible when one of its Pads matches.');
    const filteredPadRows = filteredDataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    assert.equal(filteredPadRows.length, 1);
    assert.match(deepText(filteredPadRows[0]), /pad-b/);
    assert.doesNotMatch(deepText(filteredPadRows[0]), /pad-a/);
    assert.match(panelNodes.get('net-browser-count').textContent, /显示 1 \/ 2 个网络/);

    filter.value = 'pad_owner_not_observed';
    filter.listeners.get('input')();
    const reasonFilteredDataRow = panelNodes.get('net-inventory').children.find(row =>
      row.className === 'component-row' && row.children[0]?.textContent === 'DATA');
    assert.ok(reasonFilteredDataRow, 'Searching by an owner diagnostic code retains its Net row.');
    const reasonFilteredPadRows = reasonFilteredDataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    assert.equal(reasonFilteredPadRows.length, 1);
    assert.match(deepText(reasonFilteredPadRows[0]), /pad-b/);

    filter.value = '';
    filter.listeners.get('input')();
    const resetDataRow = panelNodes.get('net-inventory').children.find(row =>
      row.className === 'component-row' && row.children[0]?.textContent === 'DATA');
    const resetPadRows = resetDataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    assert.equal(resetPadRows.length, 2, 'Clearing a diagnostic search restores all captured Pads.');

    filter.value = 'data';
    filter.listeners.get('input')();
    const namedDataRow = panelNodes.get('net-inventory').children.find(row =>
      row.className === 'component-row' && row.children[0]?.textContent === 'DATA');
    const namedDataPads = namedDataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    assert.equal(namedDataPads.length, 2, 'Searching by Net name should retain all its captured Pads.');

    const note = panelNodes.get('net-browser-note').textContent;
    assert.match(note, /已捕获物理 Pad/);
    assert.match(note, /捕获可能不完整/);
    assert.match(note, /不表示.*连通.*DRC/);
    assert.match(note, /Pin→Pad/);

    filter.value = '';
    filter.listeners.get('input')();
    const clearedDataRow = panelNodes.get('net-inventory').children.find(row =>
      row.className === 'component-row' && row.children[0]?.textContent === 'DATA');
    const clearedPadRows = clearedDataRow.children.find(child => child.className === 'object-list'
      && child.children.some(grandchild => grandchild.className === 'pad-net-rows'))
      .children.find(child => child.className === 'pad-net-rows').children;
    assert.equal(clearedPadRows.length, 2, 'Clearing the search should restore both captured Pads.');

    const completeNets = [
      { name: observed('N1'), length: observed(1) },
      { name: observed('N2'), length: observed(1) },
      { name: observed('N3'), length: observed(0) },
    ];
    const completePads = [
      { primitiveId: observed('n1-pad'), number: observed('1'), net: observed('N1') },
      { primitiveId: observed('n2-pad'), number: observed('2'), net: observed('N2') },
      { primitiveId: observed('nc-pad'), number: observed('3'), net: observed(null) },
    ];
    importedPanel.renderNetInventory(observed({ count: 3 }), completeNets,
      observed({ documentType: 3 }), completePads, [], [], null, null, null, observed({ count: 3 }));
    const padCaptureFilter = panelNodes.get('net-pad-filter');
    assert.equal(padCaptureFilter.disabled, false);
    padCaptureFilter.value = 'no-captured-pad';
    padCaptureFilter.listeners.get('change')();
    assert.deepEqual(panelNodes.get('net-inventory').children.map(row => row.children[0].textContent), ['N3']);
    assert.match(panelNodes.get('net-browser-note').textContent, /不表示.*连通/);

    const incompletePads = [completePads[0], completePads[1], {
      primitiveId: observed('unknown-net-pad'), number: observed('4'),
      net: { status: 'unknown', value: null, reason: 'pad_net_unresolved' },
    }];
    importedPanel.renderNetInventory(observed({ count: 3 }), completeNets,
      observed({ documentType: 3 }), incompletePads, [], [], null, null, null, observed({ count: 3 }));
    padCaptureFilter.value = 'no-captured-pad';
    padCaptureFilter.listeners.get('change')();
    assert.equal(panelNodes.get('net-inventory').children.length, 1);
    assert.match(deepText(panelNodes.get('net-inventory').children[0]), /捕获不足以判断/);
    assert.match(panelNodes.get('net-browser-count').textContent, /无同名 Pad 筛选不可判定/);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('copper primitive links filter to one exact observed PCB Net and hide ambiguous or unknown links', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value });
    const unknown = { status: 'unknown', value: null, reason: 'net_not_observed' };
    const nets = [
      { name: observed('DATA'), length: observed(10) },
      { name: observed('DATA_EXT'), length: observed(4) },
      { name: observed('DUP'), length: observed(2) },
      { name: observed('DUP'), length: observed(3) },
      { name: unknown, length: unknown },
    ];
    const primitives = [
      { kind: 'line', primitiveId: observed('trace-data'), net: observed('DATA'), layer: observed(1) },
      { kind: 'via', primitiveId: observed('via-data-ext'), net: observed('DATA_EXT'), layer: observed(1) },
      { kind: 'line', primitiveId: observed('trace-duplicate'), net: observed('DUP'), layer: observed(1) },
      { kind: 'line', primitiveId: observed('trace-unknown'), net: unknown, layer: observed(1) },
    ];
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 3 }),
      statistics: { nets: observed({ count: nets.length }) },
      details: {
        components: [], pins: [],
        pads: [
          { primitiveId: observed('pad-data'), number: observed('1'), net: observed('DATA') },
          { primitiveId: observed('pad-data-ext'), number: observed('2'), net: observed('DATA_EXT') },
        ],
        nets, copperPrimitives: primitives,
      },
    });

    const copperRows = panelNodes.get('copper-primitives').children;
    const linkFor = id => {
      const row = copperRows.find(item => deepText(item).includes(id));
      return row?.children.find(child => child.textContent === '查看同名 Net 与 Pad');
    };
    const dataLink = linkFor('trace-data');
    assert.ok(dataLink, 'A uniquely named observed Net offers a reverse link.');
    assert.ok(linkFor('via-data-ext'), 'A prefix-sharing but distinct unique Net has its own link.');
    assert.equal(linkFor('trace-duplicate'), undefined, 'Duplicate Net names do not offer an ambiguous link.');
    assert.equal(linkFor('trace-unknown'), undefined, 'Unknown Net names do not offer a guessed link.');

    dataLink.listeners.get('click')();
    const netRows = panelNodes.get('net-inventory').children;
    assert.equal(netRows.length, 1, 'The reverse link filters the Net table by exact name.');
    assert.equal(netRows[0].children[0].textContent, 'DATA');
    assert.match(deepText(netRows[0]), /pad-data/);
    assert.doesNotMatch(deepText(netRows[0]), /DATA_EXT|pad-data-ext/);
    assert.equal(panelNodes.get('net-filter').value, 'DATA');

    panelNodes.get('net-filter').value = 'DATA';
    panelNodes.get('net-filter').listeners.get('input')();
    assert.equal(panelNodes.get('net-inventory').children.length, 2,
      'Editing the search input returns to ordinary substring search.');
    panelNodes.get('net-filter').value = '';
    panelNodes.get('net-filter').listeners.get('input')();
  } finally {
    globalThis.document = previousDocument;
  }
});

test('Net browser filters raw names and shows page wires without implying pin mapping', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value, reason: null });
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 1 }),
      statistics: { nets: observed({ count: 2, scope: 'current_schematic_page' }) },
      details: {
        components: [], pins: [], pads: [], copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [],
        nets: [
          { name: observed('SCL'), wireCount: observed(2) },
          { name: observed('SDA <html>'), wireCount: observed(0) },
        ],
      },
    });
    const list = panelNodes.get('net-inventory');
    assert.equal(list.children.length, 3);
    assert.equal(list.children[2].className, 'component-row schematic-nc-pin-details');
    assert.match(panelNodes.get('net-browser-note').textContent, /当前原理图页/);
    assert.match(panelNodes.get('net-browser-note').textContent, /名称完全相同的逻辑 Pin/);
    assert.match(panelNodes.get('net-browser-note').textContent, /不表示 Pin→Pad 映射/);
    assert.match(list.children[0].children[1].textContent, /当前页 Wire 数：2/);
    assert.equal(list.children[1].children[0].textContent, 'SDA <html>');

    const filter = panelNodes.get('net-filter');
    filter.value = 'scl';
    filter.listeners.get('input')();
    assert.equal(list.children.length, 2);
    assert.equal(list.children[0].children[0].textContent, 'SCL');
    assert.match(panelNodes.get('net-browser-count').textContent, /显示 1 \/ 2 个网络/);

    filter.value = '';
    importedPanel.renderInventory({
      currentDocument: observed({ documentType: 3 }),
      statistics: { nets: observed({ count: 3, scope: 'current_pcb_document' }) },
      details: { components: [], pins: [], pads: [], nets: [
        { name: observed('GND'), length: observed(127) },
        { name: observed('RAW_STRING'), length: observed('12.75') },
        { name: observed('UNKNOWN_LENGTH'), length: { status: 'unknown', value: null, reason: 'api_length_not_read' } },
      ],
        copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [] },
    });
    assert.match(list.children[0].children[1].textContent,
      /PCB API 原始长度（JSON；单位和含义未知）：127/);
    assert.match(list.children[1].children[1].textContent,
      /PCB API 原始长度（JSON；单位和含义未知）："12\.75"/,
      'A string remains distinguishable from a numeric API length.');
    assert.match(list.children[2].children[1].textContent,
      /PCB API 原始长度（JSON；单位和含义未知）：未知/,
      'Unavailable values remain explicitly unknown.');
    assert.match(panelNodes.get('net-browser-note').textContent, /单位和计算含义未知/);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('schematic Net area lists only captured explicit NC Pins even without Net rows', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value, reason: null });
    const unknown = { status: 'unknown', value: null, reason: 'nc_flag_unavailable' };
    importedPanel.renderNetInventory(
      unknown,
      undefined,
      observed({ documentType: 1 }),
      [],
      [],
      [
        { primitiveId: observed('pin-nc-u2-3'), designator: observed('U2'), number: observed('3'),
          name: observed('NC_IN'), net: observed(null), noConnect: observed(true) },
        { primitiveId: observed('pin-nc-u3-4'), designator: observed('U3'), number: observed('4'),
          name: observed('RESET_NC'), net: unknown, noConnect: observed(true) },
        { primitiveId: observed('pin-not-nc'), designator: observed('U4'), number: observed('1'),
          name: observed('GPIO'), net: observed('GPIO'), noConnect: observed(false) },
        { primitiveId: observed('pin-nc-unknown'), designator: observed('U5'), number: observed('2'),
          name: observed('MAYBE_NC'), net: unknown, noConnect: unknown },
      ],
      observed({ count: 4 }),
      observed({ count: 2 }),
    );

    const findNcDetails = () => panelNodes.get('net-inventory').children
      .find(row => row.className === 'component-row schematic-nc-pin-details');
    let details = findNcDetails();
    assert.ok(details, 'Explicit NC Pins remain available when the Net inventory was not captured.');
    assert.match(deepText(details), /当前原理图页.*捕获可能不完整.*unknown 和 false 不推断为 NC/);
    assert.match(deepText(details), /API NC 数 2/);
    let rows = details.children.find(child => child.className === 'schematic-nc-pin-rows').children;
    assert.equal(rows.length, 2);
    assert.match(rows[0].textContent, /位号 U2 · Pin 3 · Name NC_IN · Net 原值 null · Primitive ID pin-nc-u2-3/);
    assert.match(rows[1].textContent, /位号 U3 · Pin 4 · Name RESET_NC · Net 原值 未知 · Primitive ID pin-nc-u3-4/);
    assert.doesNotMatch(deepText(details), /pin-not-nc|pin-nc-unknown|GPIO/);

    const filter = panelNodes.get('net-filter');
    filter.value = 'U3';
    filter.listeners.get('input')();
    details = findNcDetails();
    rows = details.children.find(child => child.className === 'schematic-nc-pin-rows').children;
    assert.equal(rows.length, 1, 'The existing Net search filters NC details by visible Pin fields.');
    assert.match(rows[0].textContent, /pin-nc-u3-4/);
    filter.value = '';
    filter.listeners.get('input')();

    importedPanel.renderNetInventory(
      unknown,
      undefined,
      observed({ documentType: 3 }),
      [],
      [],
      [{ primitiveId: observed('pcb-pin-nc'), noConnect: observed(true) }],
      unknown,
      observed({ count: 1 }),
    );
    assert.equal(findNcDetails(), undefined, 'PCB documents do not show schematic-only NC Pin details.');
  } finally {
    globalThis.document = previousDocument;
  }
});

test('PCB primitive inventory filters facts and caps visible rows without hiding unknowns', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const contents = node => [node.textContent, ...node.children.map(contents)].join(' ');
    const findClass = (node, className) => node.className === className ? node
      : node.children.map(child => findClass(child, className)).find(Boolean);
    const observed = value => ({ status: 'observed', value, reason: null });
    const unknown = reason => ({ status: 'unknown', value: null, reason });
    const rows = [
      { kind: 'line', primitiveId: observed('trace-1'), net: observed('USB_D+'), layer: observed(1),
        startX: observed(10), startY: unknown('start_y_getter_missing'), endX: observed(30), endY: observed(40), lineWidth: observed(10) },
      { kind: 'arc', primitiveId: observed('arc-2'), net: observed('GND'), layer: observed(2),
        startX: observed(1), startY: observed(2), endX: observed(3), endY: observed(4), lineWidth: observed(8), arcAngle: observed(90) },
      { kind: 'via', primitiveId: observed('via-3'), net: observed('GND'), layer: unknown('via_spans_multiple_layers'),
        x: observed(5), y: observed(6), holeDiameter: unknown('hole_getter_missing'), diameter: observed(20) },
      { kind: 'board_outline', primitiveId: observed('outline-1'), net: unknown('not_applicable'), layer: observed(11), lineWidth: observed(5),
        polygonSource: observed([100, 200, 'L', 300, 400]) },
      { kind: 'copper_pour', primitiveId: observed('pour-1'), net: observed('GND'), layer: observed(1),
        lineWidth: unknown('pour_line_width_missing'), pourFillMethod: observed('solid'), pourName: unknown('pour_name_missing'),
        complexPolygonSource: unknown('polygon_source_read_failed') },
    ];
    importedPanel.renderInventory({
      currentDocument: { status: 'observed', value: { documentType: 3 } },
      details: { components: [], pins: [], pads: [], nets: [], copperPrimitives: rows },
    });
    const list = panelNodes.get('copper-primitives');
    const filter = panelNodes.get('copper-primitive-filter');
    const count = panelNodes.get('copper-primitive-count');
    assert.equal(list.children.length, 5);
    assert.match(contents(list.children[0]), /直线走线/);
    assert.match(contents(list.children[0]), /未知 · start_y_getter_missing/);
    assert.match(contents(list.children[2]), /未知 · via_spans_multiple_layers/);
    assert.match(contents(list.children[2]), /未知 · hole_getter_missing/);
    const outlineSource = findClass(list.children[3], 'raw-source-details');
    assert.ok(outlineSource);
    assert.ok(!outlineSource.open);
    assert.match(contents(outlineSource), /展开后加载原始 API 值/);
    outlineSource.open = true;
    outlineSource.listeners.get('toggle')();
    assert.match(contents(outlineSource), /\[\s+100,\s+200,\s+"L",\s+300,\s+400\s+\]/);
    assert.match(contents(list.children[4]), /Complex polygon source · API 原值/);
    assert.match(contents(list.children[4]), /未知 · polygon_source_read_failed/);

    filter.value = 'USB_D+';
    filter.listeners.get('input')();
    assert.equal(list.children.length, 1);
    assert.match(contents(list.children[0]), /trace-1/);
    assert.ok(count.textContent.startsWith('本次捕获明细匹配 1 / 5 条'));

    filter.value = '圆弧走线';
    filter.listeners.get('input')();
    assert.equal(list.children.length, 1);
    assert.match(contents(list.children[0]), /arc-2/);

    filter.value = 'outline-1';
    filter.listeners.get('input')();
    assert.equal(list.children.length, 1);
    assert.match(contents(list.children[0]), /板框折线/);

    filter.value = '2';
    filter.listeners.get('input')();
    assert.equal(list.children.length, 1);
    assert.match(contents(list.children[0]), /arc-2/);

    filter.value = '';
    const manyRows = Array.from({ length: 205 }, (_, index) => ({
      kind: 'line', primitiveId: observed(`trace-${index}`), net: observed('N'), layer: observed(1),
    }));
    importedPanel.renderInventory({
      currentDocument: { status: 'observed', value: { documentType: 3 } },
      details: { components: [], pins: [], pads: [], nets: [], copperPrimitives: manyRows },
    });
    assert.equal(list.children.length, 200);
    assert.ok(count.textContent.startsWith('本次捕获明细匹配 205 / 205 条；显示前 200 条'));

    importedPanel.renderInventory({
      currentDocument: { status: 'observed', value: { documentType: 1 } },
      details: { components: [], pins: [], pads: [], nets: [], copperPrimitives: rows },
    });
    assert.equal(list.children.length, 0);
    assert.match(count.textContent, /不是 PCB/);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('generated copper fill stays separate from its border and shows observed region counts', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value, reason: null });
    const contents = node => [node.textContent, ...node.children.map(contents)].join(' ');
    const allByClass = (node, className) => [
      ...(node.className === className ? [node] : []),
      ...node.children.flatMap(child => allByClass(child, className)),
    ];
    importedPanel.renderInventory({
      currentDocument: { status: 'observed', value: { documentType: 3 } },
      statistics: { pouredCopperRegions: observed({ count: 1, fillCount: 2, scope: 'current_pcb_document' }) },
      details: {
        components: [], pins: [], pads: [], nets: [], copperPrimitives: [],
        pouredCopperRegions: [{
          primitiveId: observed('poured-1'), pourPrimitiveId: observed('pour-border-1'), layer: observed(1),
          fills: observed([
            { id: observed('fill-a'), lineWidth: observed(8), fill: observed(true), pathSource: observed(['R', 100, 200, 300, 400, 0, 0]) },
            { id: observed('fill-b'), lineWidth: observed(8), fill: observed(true), pathSource: observed(['L', 400, 400, 500, 500]) },
          ]),
        }],
      },
    });

    assert.equal(panelNodes.get('poured-copper-count').textContent, '1 / 2');
    assert.match(panelNodes.get('poured-copper-scope').textContent, /填充图元 \/ 子区域/);
    const list = panelNodes.get('poured-copper-regions');
    assert.equal(list.children.length, 1);
    assert.match(contents(list), /关联覆铜边框 ID/);
    assert.match(contents(list), /pour-border-1/);
    assert.match(contents(list), /子区域 2/);
    const source = allByClass(list, 'raw-source-details').find(node =>
      node.children[0]?.textContent.includes('Polygon source'));
    assert.ok(source);
    assert.match(contents(source), /展开后加载原始 API 值/);
    source.open = true;
    source.listeners.get('toggle')();
    assert.match(contents(source), /"R"/);
    assert.match(panelNodes.get('poured-copper-note').textContent, /不推断几何、DRC 或连通/);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('constraint region inventory keeps API rule values raw and clears for non-PCB focus', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value, reason: null });
    const unknown = reason => ({ status: 'unknown', value: null, reason });
    const contents = node => [node.textContent, ...node.children.map(contents)].join(' ');
    importedPanel.renderInventory({
      currentDocument: { status: 'observed', value: { documentType: 3 } },
      statistics: { constraintRegions: observed({ count: 1, scope: 'current_pcb_document' }) },
      details: {
        components: [], pins: [], pads: [], nets: [], copperPrimitives: [], pouredCopperRegions: [],
        constraintRegions: [{
          primitiveId: observed('region-1'), layer: observed(1), ruleType: observed([2, 5]),
          regionName: unknown('api_value_undefined:getState_RegionName'), lineWidth: observed(10),
          primitiveLock: observed(false), polygonSource: observed(['R', 100, 200, 300, 400, 0, 0]),
        }],
      },
    });
    assert.equal(panelNodes.get('constraint-region-count').textContent, '1');
    const list = panelNodes.get('constraint-regions');
    assert.equal(list.children.length, 1);
    assert.match(contents(list), /RuleType · API 原值：\[2,5\]/);
    assert.match(contents(list), /RegionName · API 原值：未知 · api_value_undefined:getState_RegionName/);
    const source = list.children[0].children.find(child => child.className === 'raw-source-details');
    assert.ok(source);
    assert.match(contents(source), /展开后加载原始 API 值/);
    source.open = true;
    source.listeners.get('toggle')();
    assert.match(contents(source), /"R"/);
    assert.match(panelNodes.get('constraint-region-note').textContent, /不推断区域几何、约束效果、DRC 或制造合规/);
    assert.match(contents(panelNodes.get('inventory')), /主对象列表为空/);

    importedPanel.renderInventory({
      currentDocument: { status: 'observed', value: { documentType: 1 } },
      statistics: { constraintRegions: unknown('not_applicable_without_pcb_document') },
      details: { components: [], pins: [], pads: [], nets: [], copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [] },
    });
    assert.equal(panelNodes.get('constraint-region-count').textContent, '不适用');
    assert.equal(list.children.length, 0);
    assert.match(panelNodes.get('constraint-region-note').textContent, /只适用于当前 PCB/);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('panel reports complete per-net widths and clearances without claiming global values', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const observed = value => ({ status: 'observed', value, reason: null });
    const numeric = value => ({ status: 'observed', value: { value, unit: 'mm' } });
    importedPanel.renderNetRuleInventory({ status: 'observed', value: {
      count: 1, classCount: 0, netCount: 1, memberCount: 0, coverage: 'partial',
      configurationName: observed('Panel Rules'),
    } }, [{ type: 'net', name: 'GND', fields: {} }], { status: 'observed', value: {
      trace_width_mm: { status: 'unknown', reason: 'net_rule_numeric_track_conflict' },
      clearance_mm: { status: 'unknown', reason: 'net_rule_numeric_safe_spacing_conflict' },
      via_diameter_mm: { status: 'unknown', reason: 'net_rule_numeric_via_conflict' },
      via_clearance_mm: { status: 'unknown', reason: 'net_rule_numeric_via_spacing_conflict' },
      per_net: { GND: { trace_width_mm: numeric('0.18'), clearance_mm: numeric('0.22'),
        via_diameter_mm: numeric('0.6'), via_clearance_mm: numeric('0.3'), via_drill_mm: numeric('0.25') } },
    } });
    assert.ok(panelNodes.get('net-rule-inventory').children[0].textContent.includes(
      '线宽、Track 间距与 Via 外径/净空已从全局或完整逐 Net 规则捕获'));
    assert.match(deepText(panelNodes.get('net-rule-inventory')), /GND 0.18 mm/);
    assert.match(deepText(panelNodes.get('net-rule-inventory')), /GND 0.22 mm/);
    assert.ok(deepText(panelNodes.get('net-rule-inventory')).includes('GND OD 0.6 / 净空 0.3 / ID 0.25'));
  } finally {
    globalThis.document = previousDocument;
  }
});

test('panel explains when layer-specific trace widths cannot be safely unified', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    importedPanel.renderNetRuleInventory({ status: 'observed', value: {
      count: 1, classCount: 0, netCount: 1, memberCount: 0, coverage: 'partial',
      configurationName: { status: 'observed', value: 'Panel Rules', reason: null },
    } }, [{ type: 'net', name: 'GND', fields: {} }], { status: 'observed', value: {
      trace_width_mm: { status: 'unknown', reason: 'net_rule_numeric_track_layer_bounds_incomplete' },
      clearance_mm: { status: 'unknown', reason: 'unknown' },
      via_diameter_mm: { status: 'unknown', reason: 'unknown' },
      via_clearance_mm: { status: 'unknown', reason: 'unknown' },
      per_net: {},
    } });
    assert.match(deepText(panelNodes.get('net-rule-inventory')),
      /线宽：未知（层默认线宽不同，且缺少完整 min\/max 范围）/);
  } finally {
    globalThis.document = previousDocument;
  }
});

test('panel surfaces a fixed, path-free source-format recovery summary', () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  globalThis.document = panelDocument(panelNodes);
  try {
    const refusal = Object.freeze({
      schema: 'pcb-agent/isolated-copy/error/1', code: 'isolated_copy_source_type_invalid',
      source_format: 'eagle', source_reason: 'eagle_conversion_required',
      read_performed: false, upload_performed: false, source_modified: false, retry_allowed: true,
    });
    const summary = importedPanel.isolatedCopyErrorMessage(refusal);
    assert.match(summary, /Eagle 源格式暂不支持/);
    assert.match(summary, /读取=未执行，上传=未执行，源文件修改=未执行/);
    const rejected = transitionImportRecovery(transitionImportRecovery(null, { type: 'begin' }), {
      type: 'source_rejected', error: refusal,
    });
    importedPanel.renderIsolatedCopyRecoveryState(rejected);
    assert.equal(panelNodes.get('isolated-copy-status').getAttribute('data-recovery-schema'),
      'pcb-agent/isolated-copy/recovery/3');
    assert.equal(panelNodes.get('isolated-copy-status').getAttribute('data-recovery-state'), 'rejected');
    assert.equal(panelNodes.get('isolated-copy-status').getAttribute('data-source-format'), 'eagle');
    assert.equal(summary.includes('C:/'), false);
    assert.equal(summary.includes('source/board'), false);
    const forged = importedPanel.isolatedCopyErrorMessage({ ...refusal, read_performed: true });
    assert.match(forged, /拒绝回执无法验证/);
    const untrustedFailure = importedPanel.isolatedCopyErrorMessage({
      code: 'C:/private_board/project.kicad_pcb', retry_allowed: true,
    });
    assert.equal(untrustedFailure.includes('C:/'), false);
    assert.equal(untrustedFailure.includes('project.kicad_pcb'), false);
    const pathBearingRefusal = importedPanel.isolatedCopyErrorMessage({
      ...refusal, source_format: 'C:/private_board.kicad_pcb', source_reason: 'source_extension_unsupported',
    });
    assert.match(pathBearingRefusal, /拒绝回执无法验证/);
    assert.equal(pathBearingRefusal.includes('private_board'), false);
    const ambiguousFailure = importedPanel.isolatedCopyErrorMessage({
      code: 'isolated_copy_import_outcome_unknown', retry_allowed: false,
      destination_name: 'private-board-name',
    });
    assert.equal(ambiguousFailure.includes('private-board-name'), false);
    const unverified = transitionImportRecovery(transitionImportRecovery(null, { type: 'begin' }), {
      type: 'failed', code: 'source_refusal_receipt_invalid',
    });
    importedPanel.renderIsolatedCopyRecoveryState(unverified);
    assert.equal(panelNodes.get('isolated-copy-status').getAttribute('data-recovery-state'), 'unverified');
  } finally {
    globalThis.document = previousDocument;
  }
});

test('panel recovery attributes track checking, accepted, rejected, and unverified states', async () => {
  assert.ok(importedPanel && panelNodes, 'The panel integration fixture must run first.');
  const previousDocument = globalThis.document;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  const fixtureDocument = panelDocument(panelNodes);
  globalThis.document = fixtureDocument;
  let exportedReceiptBlob = null;
  URL.createObjectURL = blob => { exportedReceiptBlob = blob; return 'blob:isolated-copy-diagnostic-test'; };
  URL.revokeObjectURL = () => {};
  try {
    const status = panelNodes.get('isolated-copy-status');
    const exportButton = panelNodes.get('export-isolated-copy-diagnostic');
    const exportReceipt = async () => {
      const previousElementCount = fixtureDocument.createdElements.length;
      exportedReceiptBlob = null;
      await exportButton.click();
      const link = fixtureDocument.createdElements[previousElementCount];
      const envelope = JSON.parse(await exportedReceiptBlob.text());
      return { envelope, receipt: envelope.receipt, compatibility_audit: envelope.compatibility_audit,
        file_name: link?.download };
    };
    assert.equal(exportButton.listeners.has('click'), true);
    const initialExport = await exportReceipt();
    assert.equal(initialExport.envelope.schema, 'pcb-agent/isolated-copy/diagnostic-export/1');
    assert.equal(initialExport.receipt.schema, 'pcb-agent/isolated-copy/diagnostic-receipt/3');
    assert.equal(initialExport.receipt.status, status.getAttribute('data-recovery-state') || 'not_started');
    assert.equal(initialExport.compatibility_audit.compatibility_status, 'current');
    assert.equal(initialExport.receipt.source_identifiers_included, false);
    assert.equal(initialExport.file_name, 'pcb-agent-isolated-copy-diagnostic.json');
    assert.match(panelNodes.get('isolated-copy-diagnostic-export-status').textContent,
      /不含源文件名、路径、工程 ID/);
    const checking = transitionImportRecovery(null, { type: 'begin' });
    importedPanel.renderIsolatedCopyRecoveryState(checking);
    assert.equal(status.getAttribute('data-recovery-state'), 'checking');
    assert.equal(status.getAttribute('data-recovery-state'), buildImportRecoveryDiagnosticReceipt(checking).status);
    assert.equal(status.getAttribute('data-source-read'), 'false');
    const checkingSummary = importedPanel.buildIsolatedCopyDiagnosticSummary(checking);
    assert.match(checkingSummary, /隔离导入：检查中/);
    assert.match(checkingSummary, /尚未开始→检查中（开始检查）/);
    assert.match(checkingSummary, /运行时模块契约：resolved/);
    assert.match(checkingSummary, /兼容审计：当前版本，当前状态只读保留/);
    const accepted = transitionImportRecovery(checking, { type: 'accepted', copy: {
      status: 'local_copy_ready', project_uuid: 'local-project', board_count: 1,
      source_archive_sha256: 'b'.repeat(64),
    } });
    importedPanel.renderIsolatedCopyRecoveryState(accepted);
    assert.equal(status.getAttribute('data-recovery-state'), 'accepted');
    assert.equal(status.getAttribute('data-recovery-state'), buildImportRecoveryDiagnosticReceipt(accepted).status);
    assert.equal(status.getAttribute('data-source-format'), 'epro2');
    assert.equal(status.getAttribute('data-source-read'), 'true');
    assert.equal(status.getAttribute('data-source-upload'), 'false');
    assert.equal(status.getAttribute('data-source-modified'), 'false');
    assert.match(importedPanel.buildIsolatedCopyDiagnosticSummary(accepted), /隔离导入：已接受/);
    const rejectedChecking = transitionImportRecovery(accepted, { type: 'begin' });
    importedPanel.renderIsolatedCopyRecoveryState(rejectedChecking);
    const rejected = transitionImportRecovery(rejectedChecking, { type: 'source_rejected', error: {
      schema: 'pcb-agent/isolated-copy/error/1', code: 'isolated_copy_source_type_invalid',
      source_format: 'kicad', source_reason: 'kicad_conversion_required', read_performed: false,
      upload_performed: false, source_modified: false, retry_allowed: true,
    } });
    importedPanel.renderIsolatedCopyRecoveryState(rejected);
    assert.equal(status.getAttribute('data-recovery-state'), 'rejected');
    assert.equal(status.getAttribute('data-recovery-state'), buildImportRecoveryDiagnosticReceipt(rejected).status);
    assert.equal(status.getAttribute('data-source-format'), 'kicad');
    assert.equal(status.getAttribute('data-recovery-reason'), 'kicad_conversion_required');
    assert.equal(status.getAttribute('data-source-read'), 'false');
    const rejectedSummary = importedPanel.buildIsolatedCopyDiagnosticSummary(rejected);
    assert.match(rejectedSummary, /隔离导入：已拒绝/);
    assert.match(rejectedSummary, /读取：未执行/);
    const rejectedExport = await exportReceipt();
    assert.equal(rejectedExport.receipt.status, 'rejected');
    assert.equal(rejectedExport.compatibility_audit.receipt_status, 'rejected');
    assert.equal(rejectedExport.compatibility_audit.current_state_status, 'rejected');
    assert.equal(rejectedExport.receipt.reason, 'kicad_conversion_required');
    assert.equal(rejectedExport.receipt.read_performed, false);
    assert.equal(rejectedExport.file_name, 'pcb-agent-isolated-copy-diagnostic.json');
    assert.deepEqual(rejectedExport.receipt.transition_audit.at(-1), {
      from_status: 'checking', to_status: 'rejected', event_code: 'source_rejected',
    });
    const nextChecking = transitionImportRecovery(rejected, { type: 'begin' });
    importedPanel.renderIsolatedCopyRecoveryState(nextChecking);
    assert.equal(status.getAttribute('data-recovery-state'), 'checking');
    assert.equal(status.getAttribute('data-recovery-reason'), 'unknown');
    assert.equal(importedPanel.buildIsolatedCopyDiagnosticSummary(nextChecking).includes('KiCad'), false);
    const nextCheckingExport = await exportReceipt();
    assert.equal(nextCheckingExport.receipt.status, 'checking');
    assert.equal(nextCheckingExport.compatibility_audit.current_state_status, 'checking');
    assert.equal(nextCheckingExport.receipt.reason, null);
    assert.deepEqual(nextCheckingExport.receipt.transition_audit.at(-1), {
      from_status: 'rejected', to_status: 'checking', event_code: 'check_started',
    });
    assert.match(panelNodes.get('isolated-copy-diagnostic-summary').textContent,
      /已拒绝→检查中（开始检查）/);
    const unverified = transitionImportRecovery(nextChecking, { type: 'failed', code: 'unknown' });
    const unverifiedWithUnknownFields = { ...unverified, file_name: 'private-board.kicad_pcb',
      source_path: 'C:/private/board.kicad_pcb', project_uuid: 'private-project' };
    importedPanel.renderIsolatedCopyRecoveryState(unverifiedWithUnknownFields);
    assert.equal(status.getAttribute('data-recovery-state'), 'unverified');
    assert.equal(status.getAttribute('data-recovery-state'), buildImportRecoveryDiagnosticReceipt(unverified).status);
    assert.equal(status.getAttribute('data-source-format'), 'unknown');
    assert.equal(status.getAttribute('data-recovery-reason'), 'import_outcome_unverified');
    assert.equal(status.getAttribute('data-source-read'), 'unknown');
    const unverifiedSummary = importedPanel.buildIsolatedCopyDiagnosticSummary(unverified);
    assert.match(unverifiedSummary, /隔离导入：未验证/);
    assert.doesNotMatch(unverifiedSummary, /已拒绝/);
    assert.equal(panelNodes.get('isolated-copy-diagnostic-summary').textContent.includes('private-board'), false);
    const untrusted = transitionImportRecovery(checking, { type: 'failed',
      code: 'C:/Users/private_board/project.kicad_pcb' });
    const untrustedSummary = importedPanel.buildIsolatedCopyDiagnosticSummary(untrusted);
    assert.equal(untrustedSummary.includes('C:/'), false);
    assert.equal(untrustedSummary.includes('private_board'), false);
    assert.equal(untrustedSummary.includes('project.kicad_pcb'), false);
    const unverifiedExport = await exportReceipt();
    assert.equal(unverifiedExport.receipt.status, 'unverified');
    assert.equal(unverifiedExport.compatibility_audit.current_state_status, 'unverified');
    assert.equal(unverifiedExport.receipt.reason, 'import_outcome_unverified');
    assert.equal(unverifiedExport.receipt.read_performed, null);
    assert.equal(unverifiedExport.file_name, 'pcb-agent-isolated-copy-diagnostic.json');
    assert.equal(JSON.stringify(unverifiedExport.receipt).includes('private'), false);
    assert.deepEqual(unverifiedExport.receipt.transition_audit.at(-1), {
      from_status: 'checking', to_status: 'unverified', event_code: 'outcome_unverified',
    });
    const visibleUnverifiedSummary = panelNodes.get('isolated-copy-diagnostic-summary').textContent;
    const staleRejectedReceipt = {
      schema: 'pcb-agent/isolated-copy/diagnostic-receipt/1',
      recovery_schema: 'pcb-agent/isolated-copy/recovery/2',
      status: 'rejected', source_format: 'kicad', reason: 'kicad_conversion_required',
      read_performed: false, upload_performed: false, source_modified: false,
      runtime_module_contract: 'resolved', source_identifiers_included: false,
      source_path: 'C:/private/old-design.kicad_pcb',
    };
    const staleRejectedAudit = importedPanel.inspectIsolatedCopyDiagnosticCompatibility(staleRejectedReceipt);
    assert.equal(staleRejectedAudit.compatibility_status, 'legacy_read_only');
    assert.equal(staleRejectedAudit.receipt_status, 'rejected');
    assert.equal(staleRejectedAudit.current_state_status, 'unverified');
    assert.equal(staleRejectedAudit.state_update_applied, false);
    assert.equal(panelNodes.get('isolated-copy-diagnostic-summary').textContent, visibleUnverifiedSummary);
    const currentAfterLegacyAudit = await exportReceipt();
    assert.equal(currentAfterLegacyAudit.receipt.status, 'unverified');
    assert.equal(currentAfterLegacyAudit.compatibility_audit.current_state_status, 'unverified');
    const inspectButton = panelNodes.get('inspect-isolated-copy-diagnostic');
    const receiptFileInput = panelNodes.get('inspect-isolated-copy-diagnostic-file');
    assert.equal(inspectButton.listeners.has('click'), true);
    const inputClickCount = receiptFileInput.clickCount;
    await inspectButton.click();
    assert.equal(receiptFileInput.clickCount, inputClickCount + 1);
    const inspectSelectedReceipt = async receiptValue => {
      const text = JSON.stringify(receiptValue);
      receiptFileInput.files = [{ size: new TextEncoder().encode(text).length, text: async () => text }];
      return receiptFileInput.listeners.get('change')({ target: receiptFileInput });
    };
    const importedLegacyAudit = await inspectSelectedReceipt(staleRejectedReceipt);
    assert.equal(importedLegacyAudit.compatibility_status, 'legacy_read_only');
    assert.equal(importedLegacyAudit.receipt_status, 'rejected');
    assert.equal(importedLegacyAudit.current_state_status, 'unverified');
    assert.equal(importedLegacyAudit.state_update_applied, false);
    assert.match(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent,
      /旧版本只读.*输入回执：已拒绝.*当前面板：未验证/);
    assert.equal(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent.includes('old-design'), false);
    assert.equal(receiptFileInput.value, '');
    const currentAfterFileAudit = await exportReceipt();
    assert.equal(currentAfterFileAudit.receipt.status, 'unverified');
    const unknownEventEnvelope = { ...unverifiedExport.envelope,
      receipt: { ...unverifiedExport.receipt,
        transition_audit: [...unverifiedExport.receipt.transition_audit,
          { from_status: 'checking', to_status: 'unverified', event_code: 'C:/private/old-design.kicad_pcb' }],
      },
      source_path: 'C:/private/old-design.kicad_pcb',
    };
    const unknownEventImportAudit = await inspectSelectedReceipt(unknownEventEnvelope);
    assert.equal(unknownEventImportAudit.compatibility_status, 'degraded_unverified');
    assert.equal(unknownEventImportAudit.reason_code, 'unknown_transition_event');
    assert.equal(unknownEventImportAudit.current_state_status, 'unverified');
    assert.equal(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent.includes('old-design'), false);
    assert.equal((await exportReceipt()).receipt.status, 'unverified');
    const errorReceiptAudit = await inspectSelectedReceipt({
      schema: 'pcb-agent/isolated-copy/error/1', code: 'isolated_copy_source_type_invalid',
      source_format: 'kicad', source_reason: 'kicad_conversion_required',
      file_name: 'private-board.kicad_pcb', path: 'C:/private/private-board.kicad_pcb',
    });
    assert.equal(errorReceiptAudit.compatibility_status, 'unsupported');
    assert.equal(errorReceiptAudit.reason_code, 'export_schema_unsupported');
    assert.equal(errorReceiptAudit.current_state_status, 'unverified');
    assert.match(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent, /版本不支持/);
    assert.equal(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent.includes('private-board'), false);
    const tamperedCompatibilityAudit = { ...unverifiedExport.envelope,
      compatibility_audit: { ...unverifiedExport.compatibility_audit,
        state_update_applied: true, file_path: 'C:/private/private-board.kicad_pcb',
        transition_audit: [{ from_status: 'checking', to_status: 'unverified',
          event_code: 'C:/private/private-board.kicad_pcb', file_name: 'private-board.kicad_pcb' }],
      },
      private_file_name: 'private-board.kicad_pcb',
    };
    const tamperedAudit = await inspectSelectedReceipt(tamperedCompatibilityAudit);
    assert.equal(tamperedAudit.compatibility_status, 'degraded_unverified');
    assert.equal(tamperedAudit.reason_code, 'unknown_transition_event');
    assert.equal(tamperedAudit.current_state_status, 'unverified');
    assert.equal(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent.includes('private-board'), false);
    assert.equal((await exportReceipt()).receipt.status, 'unverified');
    receiptFileInput.files = [{ size: 65537, text: async () => '{}' }];
    assert.equal(await receiptFileInput.listeners.get('change')({ target: receiptFileInput }), null);
    assert.match(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent, /不超过 64 KiB/);
    receiptFileInput.files = [{ size: 1, text: async () => 'x'.repeat(65537) }];
    assert.equal(await receiptFileInput.listeners.get('change')({ target: receiptFileInput }), null);
    assert.match(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent, /JSON 无法解析或回执无效/);
    receiptFileInput.files = [{ size: 6, text: async () => '{bad:}' }];
    assert.equal(await receiptFileInput.listeners.get('change')({ target: receiptFileInput }), null);
    assert.match(panelNodes.get('inspect-isolated-copy-diagnostic-status').textContent, /JSON 无法解析/);
    assert.equal((await exportReceipt()).receipt.status, 'unverified');
    const unknownStatusAudit = importedPanel.inspectIsolatedCopyDiagnosticCompatibility({
      ...unverifiedExport.receipt, status: 'C:/private/old-design.kicad_pcb',
      private_file_name: 'old-design.kicad_pcb',
    });
    assert.equal(unknownStatusAudit.compatibility_status, 'degraded_unverified');
    assert.equal(unknownStatusAudit.reason_code, 'receipt_state_invalid');
    assert.equal(unknownStatusAudit.current_state_status, 'unverified');
    assert.equal(JSON.stringify(unknownStatusAudit).includes('old-design'), false);
    assert.equal(panelNodes.get('isolated-copy-diagnostic-summary').textContent, visibleUnverifiedSummary);
    const postAuditChecking = transitionImportRecovery(unverified, { type: 'begin' });
    importedPanel.renderIsolatedCopyRecoveryState(postAuditChecking);
    const postAuditCheckingExport = await exportReceipt();
    assert.equal(postAuditCheckingExport.receipt.status, 'checking');
    assert.equal(postAuditCheckingExport.compatibility_audit.current_state_status, 'checking');
    assert.deepEqual(postAuditCheckingExport.receipt.transition_audit.at(-1), {
      from_status: 'unverified', to_status: 'checking', event_code: 'check_started',
    });
    const postAuditRejected = transitionImportRecovery(postAuditChecking, { type: 'source_rejected', error: {
      schema: 'pcb-agent/isolated-copy/error/1', code: 'isolated_copy_source_type_invalid',
      source_format: 'kicad', source_reason: 'kicad_conversion_required', read_performed: false,
      upload_performed: false, source_modified: false, retry_allowed: true,
    } });
    importedPanel.renderIsolatedCopyRecoveryState(postAuditRejected);
    const postAuditRejectedExport = await exportReceipt();
    assert.equal(postAuditRejectedExport.receipt.status, 'rejected');
    assert.equal(postAuditRejectedExport.compatibility_audit.current_state_status, 'rejected');
    assert.deepEqual(postAuditRejectedExport.receipt.transition_audit.at(-1), {
      from_status: 'checking', to_status: 'rejected', event_code: 'source_rejected',
    });
    const finalChecking = transitionImportRecovery(postAuditRejected, { type: 'begin' });
    importedPanel.renderIsolatedCopyRecoveryState(finalChecking);
    const finalCheckingExport = await exportReceipt();
    assert.equal(finalCheckingExport.receipt.status, 'checking');
    assert.equal(finalCheckingExport.compatibility_audit.current_state_status, 'checking');
    assert.deepEqual(finalCheckingExport.receipt.transition_audit.at(-1), {
      from_status: 'rejected', to_status: 'checking', event_code: 'check_started',
    });
    importedPanel.renderIsolatedCopyRecoveryState({
      schema: 'pcb-agent/isolated-copy/recovery/3', status: 'unverified',
      source_format: 'C:/private_board.kicad_pcb', reason: 'private_board.kicad_pcb',
      read_performed: null, upload_performed: null, source_modified: null,
    });
    assert.equal(status.getAttribute('data-source-format'), 'unknown');
    assert.equal(status.getAttribute('data-recovery-reason'), 'invalid_state_transition');
    assert.equal(status.textContent.includes('private_board'), false);
    const invalidStateExport = await exportReceipt();
    assert.equal(invalidStateExport.receipt.status, 'unverified');
    assert.equal(invalidStateExport.receipt.reason, 'invalid_state_transition');
    assert.equal(JSON.stringify(invalidStateExport.receipt).includes('private_board'), false);
  } finally {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    globalThis.document = previousDocument;
  }
});

test('geometry panel submits fresh point-distance endpoints alongside area requests', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousSubmitInput = ModelValidationTasks.prototype.submitInput;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  const submitted = [];
  let capturedOutlinePhase = false;
  let capturedPointPhase = false;
  let outlineWidth = 30;
  let pointCoordinate = 0;
  let taskResult = { area: '96', area_unit: 'mm^2', algorithm: 'decimal-basic-geometry/1', scope: 'geometry_only_not_drc' };
  let exportedGeometryJson;
  URL.createObjectURL = blob => { exportedGeometryJson = blob.text(); return 'blob:geometry-area-export'; };
  URL.revokeObjectURL = () => {};
  globalThis.document = panelDocument(nodes);
  globalThis.eda = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'area-project', name: 'area-project', friendlyName: 'Area Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return { uuid: 'area-pcb', documentType: 3, parentProjectUuid: 'area-project' }; } },
    dmt_Board: { async getAllBoardsInfo() { return [{ name: 'Area Board', parentProjectUuid: 'area-project',
      schematic: { uuid: 'area-sch', page: [] }, pcb: { uuid: 'area-pcb' } }]; } },
    pcb_PrimitiveLine: { async getAll() { return ['a', 'b'].map((suffix, index) => ({
      getState_PrimitiveId: () => `area-track-${suffix}`, getState_Net: () => 'GND', getState_Layer: () => 1,
      getState_StartX: () => pointCoordinate + index * 10, getState_StartY: () => 0,
      getState_EndX: () => pointCoordinate + index * 10 + 5, getState_EndY: () => 5, getState_LineWidth: () => 0.2,
    })); } },
    pcb_PrimitiveArc: { async getAll() { return []; } },
    pcb_PrimitivePolyline: { async getAll() { return [{
      getState_PrimitiveId: () => 'area-outline', getState_Layer: () => 11,
      getState_Polygon: () => ({ getSource: () => ['R', 10, 20, outlineWidth, 40, 0, 0] }),
    }]; } },
    sys_Storage: { async getExtensionUserConfig() {}, async setExtensionUserConfig() { return true; } },
  };
  ModelValidationTasks.prototype.submitInput = async function (snapshot, taskType, buildInput) {
    // Isolate the panel request builder from the independently tested IPC/authentication transport.
    const fresh = capturedOutlinePhase || capturedPointPhase
      ? await (await import('./capture.js')).captureCurrentScope(globalThis.eda) : snapshot;
    if (capturedPointPhase) this.onCapture(fresh);
    const target = capturedPointPhase
      ? await (await import('./ipc.js')).targetForSnapshot(fresh)
      : { board: { native_id: capturedOutlinePhase ? fresh.board.value.identity.value : 'current-area-board' } };
    const input = await buildInput(fresh, target);
    submitted.push(input);
    this.active = { taskId: `area-task-${submitted.length}`, taskType, target, status: 'succeeded', result: taskResult,
      lastSequence: 1, events: [], error: null };
    return this.active;
  };
  try {
    const { renderTaskState } = await import('./panel.js?geometry-area');
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取' &&
      nodes.get('refresh').getAttribute('aria-busy') === null);
    assert.match(nodes.get('geometry-result').textContent, /operation:"area".*无需 precision 或 A\/B/);
    nodes.get('geometry-input').value = JSON.stringify({ operation: 'relation', context: { board_id: 'example', frame_id: 'board', unit: 'mm' } });
    await nodes.get('preview-ir').click();
    nodes.get('geometry-track-a').value = 'area-track-a';
    nodes.get('geometry-track-b').value = 'area-track-b';
    await nodes.get('load-captured-tracks').click();
    assert.match(nodes.get('geometry-captured-tracks-status').textContent, /已将当前 PCB-IR/);

    const input = { operation: 'area', context: { board_id: 'example', frame_id: 'manual-frame', unit: 'mm' },
      polygon: { kind: 'polygon', outer: [['0', '0'], ['10', '0'], ['10', '10'], ['0', '10']],
        holes: [[['4', '4'], ['6', '4'], ['6', '6'], ['4', '6']]] } };
    nodes.get('geometry-input').value = JSON.stringify(input);
    await nodes.get('submit-geometry').click();
    assert.deepEqual(submitted[0], { ...input, context: { ...input.context, board_id: 'current-area-board' } },
      'Area uses the polygon and declared frame/unit, ignoring the previously captured A/B selection.');
    assert.match(nodes.get('geometry-preview-status').textContent, /多边形面积示意.*已绘制用户输入的图形/);
    assert.equal(nodes.get('task-conclusion').textContent, '区域几何面积：96 mm^2');
    assert.deepEqual(JSON.parse(nodes.get('geometry-result').textContent), taskResult);
    assert.match(nodes.get('task-conclusion-note').textContent, /单个 polygon 外环扣除洞区.*不是可制造板面积或多个轮廓的并集面积/);

    nodes.get('geometry-input').listeners.get('input')();
    await nodes.get('submit-geometry').click();
    assert.deepEqual(submitted[1], submitted[0], 'Area also submits normally without a captured selection.');
    renderTaskState({ busy: false, active: { taskId: 'area-zero', taskType: 'geometry.evaluate', status: 'succeeded',
      result: { ...taskResult, area: '0' }, lastSequence: 1, events: [] }, error: null });
    assert.equal(nodes.get('task-conclusion').textContent, '区域几何面积：0 mm^2');

    assert.equal(nodes.get('load-outline-area').disabled, true, 'No unit is inferred for native Polygon coordinates.');
    nodes.get('outline-area-unit').value = 'mil';
    nodes.get('outline-area-unit').listeners.get('change')();
    assert.equal(nodes.get('outline-area-source').children.length, 2);
    nodes.get('outline-area-source').value = 'area-outline';
    nodes.get('outline-area-source').listeners.get('change')();
    await nodes.get('load-outline-area').click();
    const loaded = JSON.parse(nodes.get('geometry-input').value);
    assert.equal(loaded.operation, 'area');
    assert.equal(loaded.context.unit, 'mil');
    assert.deepEqual(loaded.polygon.outer, [['10', '20'], ['40', '20'], ['40', '60'], ['10', '60']]);
    assert.match(nodes.get('outline-area-status').textContent, /用户指定.*未经 EDA 验证/);
    capturedOutlinePhase = true;
    outlineWidth = 60;
    await nodes.get('submit-geometry').click();
    assert.deepEqual(submitted.at(-1).polygon.outer, [['10', '20'], ['70', '20'], ['70', '60'], ['10', '60']],
      'The area request refreshes the selected native outline before submission.');
    assert.equal(submitted.at(-1).context.unit, 'mil');
    assert.match(nodes.get('task-conclusion-note').textContent, /单位 mil 由用户指定，未经 EDA 验证/);
    assert.match(nodes.get('task-conclusion-note').textContent, /未合并其他轮廓或推断洞区/);

    nodes.get('geometry-mode').value = 'point_distance';
    nodes.get('geometry-mode').listeners.get('change')();
    nodes.get('geometry-track-a').value = 'area-track-a';
    nodes.get('geometry-track-b').value = 'area-track-b';
    nodes.get('geometry-point-a').value = 'end';
    nodes.get('geometry-point-b').value = 'start';
    await nodes.get('load-captured-tracks').click();
    const loadedPointInput = JSON.parse(nodes.get('geometry-input').value);
    assert.deepEqual(Object.keys(loadedPointInput).sort(), ['context', 'operation', 'points', 'precision']);
    assert.deepEqual(Object.keys(loadedPointInput.context).sort(), ['board_id', 'frame_id', 'unit']);
    assert.equal(loadedPointInput.context.board_id, 'area-project/area-sch/area-pcb');
    assert.equal(loadedPointInput.context.unit, 'mil', 'The measured unit comes from captured IR coordinates.');
    assert.ok(loadedPointInput.context.board_id && loadedPointInput.context.frame_id);
    assert.deepEqual(loadedPointInput.precision, { quantum: '0.001', tolerance: '0', uncertainty: '0' });
    assert.deepEqual(loadedPointInput.points, [['5', '5'], ['10', '0']]);
    assert.equal(loadedPointInput.operation, 'point_distance');

    nodes.get('geometry-point-a').value = 'start';
    nodes.get('geometry-point-a').listeners.get('change')();
    await nodes.get('submit-geometry').click();
    assert.match(nodes.get('geometry-result').textContent, /选择已变化.*载入/);
    assert.equal(submitted.length, 3, 'A changed endpoint cannot submit its stale captured input.');
    nodes.get('geometry-point-a').value = 'end';
    nodes.get('geometry-point-a').listeners.get('change')();
    await nodes.get('load-captured-tracks').click();

    pointCoordinate = 100;
    capturedPointPhase = true;
    taskResult = { distance: '5', distance_unit: 'mil', algorithm: 'decimal-basic-geometry/1',
      scope: 'geometry_measurement_not_drc' };
    await nodes.get('submit-geometry').click();
    const pointRequest = submitted.at(-1);
    assert.deepEqual(Object.keys(pointRequest).sort(), ['context', 'operation', 'points', 'precision']);
    assert.deepEqual(Object.keys(pointRequest.context).sort(), ['board_id', 'frame_id', 'unit']);
    assert.deepEqual(pointRequest.points, [['105', '5'], ['110', '0']],
      'Fresh capture coordinates replace displayed endpoints immediately before submission.');
    assert.equal(pointRequest.context.board_id, 'area-project/area-sch/area-pcb');
    assert.equal(nodes.get('task-conclusion').textContent, '两点几何距离：5 mil');
    assert.match(nodes.get('task-conclusion-note').textContent, /不是 Pad 边缘间距、DRC/);
    await nodes.get('export-geometry-result').click();
    const pointReport = JSON.parse(await exportedGeometryJson);
    assert.deepEqual(pointReport.input, pointRequest);
    assert.deepEqual(pointReport.input_origin.points, [
      { primitive_id: 'area-track-a', endpoint: 'end' },
      { primitive_id: 'area-track-b', endpoint: 'start' },
    ]);

    globalThis.eda.dmt_Project.getCurrentProjectInfo = async () => { throw new Error('capture_failed'); };
    await nodes.get('refresh').click();
    assert.equal(nodes.get('load-outline-area').disabled, true);
    assert.equal(nodes.get('outline-area-source').children.length, 1);
  } finally {
    ModelValidationTasks.prototype.submitInput = previousSubmitInput;
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('task execution status is separate from PCB-IR result and clears stale diagnostics', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  let exportedTaskJson;
  URL.createObjectURL = blob => { exportedTaskJson = blob.text(); return 'blob:task-result-export'; };
  URL.revokeObjectURL = () => {};
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?task-result-display');
    const target = {
      editor_version: 'unknown', run_mode: 'unknown',
      project: { native_id: 'project-1', identity_sha256: 'a'.repeat(64) },
      board: { native_id: 'board-1', identity_sha256: 'b'.repeat(64) },
      documents: [{ kind: 'pcb', native_id: 'pcb-1', source_sha256: null, capture_sha256: 'c'.repeat(64) }],
      target_sha256: 'd'.repeat(64),
    };
    const task = (taskId, status, result) => ({
      taskId, taskType: 'model.validate', status, result, target,
      inputSha256: 'e'.repeat(64), resultSha256: 'f'.repeat(64),
      lastSequence: 2, events: [], error: null,
    });
    const render = active => renderTaskState({ ready: true, storageAvailable: true, busy: false, active, error: null });

    render(task('task-1', 'succeeded', { valid: false,
      input_target_claims_matched: true,
      identity_sha256_revalidated: false,
      identity_caveat: 'current declaration is scoped to the observed API capture',
      diagnostics: [
      { level: 'error', code: 'duplicate_component_reference', entity_type: 'component', entity_id: 'component:U1', message: '模型诊断原文' },
      { level: 'warning', code: 'unknown_metadata', entity_type: 'project' },
    ] }));
    assert.equal(nodes.get('task-state').textContent, '任务执行完成');
    assert.equal(nodes.get('task-state').className, 'pill neutral');
    assert.equal(nodes.get('task-conclusion').textContent, '存在结构/语义错误');
    assert.equal(nodes.get('task-conclusion').className, 'pill bad');
    assert.equal(nodes.get('task-diagnostic-counts').textContent, '错误 1 · 警告 1');
    const diagnostics = nodes.get('task-diagnostics').children.map(item => item.textContent).join('\n');
    assert.match(diagnostics, /级别 error · 代码 duplicate_component_reference · 实体类型 component · 实体 ID component:U1/);
    assert.match(diagnostics, /级别 warning · 代码 unknown_metadata · 实体类型 project · 实体 ID 未提供/);
    const failedModelJson = JSON.parse(nodes.get('task-result').textContent);
    assert.equal(failedModelJson.schema, 'pcb-agent-task-receipt/1');
    assert.equal(failedModelJson.task_id, 'task-1');
    assert.equal(failedModelJson.task_type, 'model.validate');
    assert.equal(failedModelJson.status, 'succeeded');
    assert.equal(failedModelJson.input_sha256, 'e'.repeat(64));
    assert.equal(failedModelJson.target_sha256, 'd'.repeat(64));
    assert.equal(failedModelJson.result_sha256, 'f'.repeat(64));
    assert.deepEqual(failedModelJson.events, []);
    assert.equal(failedModelJson.result.valid, false);
    assert.equal(failedModelJson.result.input_target_claims_matched, true);
    assert.equal(failedModelJson.result.identity_sha256_revalidated, false);
    assert.equal(failedModelJson.result.identity_caveat, 'current declaration is scoped to the observed API capture');
    const exportButton = nodes.get('export-task-result');
    assert.equal(exportButton.disabled, false);
    await exportButton.click();
    const downloadedModelResult = JSON.parse(await exportedTaskJson);
    assert.deepEqual(downloadedModelResult, failedModelJson, 'Download matches the sanitized receipt shown in the task details.');
    assert.doesNotMatch(JSON.stringify(downloadedModelResult), /project-1|board-1|pcb-1/);
    const modelDownload = globalThis.document.createdElements.find(element => element.download === 'pcb-agent-task-result.json');
    assert.ok(modelDownload);
    assert.equal(modelDownload.clickCount, 1);
    assert.match(nodes.get('task-result-export-message').textContent, /事件 payload 和工程身份未包含/);

    const progressTask = {
      ...task('task-2', 'running', null),
      events: [
        { sequence: 1, event_type: 'accepted', occurred_at: '2026-12-10T01:00:00.000Z', payload: { sensitive: 'hidden-data' } },
        { sequence: 2, event_type: 'running', occurred_at: '2026-12-10T01:00:01.000Z', payload: { detail: 'hidden-progress-data' } },
        { sequence: 3, event_type: 'future_event', occurred_at: 'invalid-time', payload: { detail: 'hidden-future-data' } },
      ],
    };
    render(progressTask);
    const timeline = nodes.get('task-event-timeline');
    const progress = timeline.children.map(item => item.textContent);
    assert.equal(progress.length, 3);
    assert.match(progress[0], /事件 1 · 内核已接受/);
    assert.match(progress[1], /事件 2 · 内核开始计算/);
    assert.match(progress[2], /事件 3 · 未知事件（future_event） · 时间未知/);
    assert.deepEqual(progress.map(row => Number(row.match(/事件 (\d+)/)?.[1])), [1, 2, 3],
      'Timeline preserves authenticated event sequence order.');
    assert.doesNotMatch(progress.join('\n'), /hidden-data|hidden-progress-data|hidden-future-data/);
    assert.doesNotMatch(nodes.get('task-result').textContent, /hidden-data|hidden-progress-data|hidden-future-data/);
    await exportButton.click();
    const downloadedProgress = JSON.parse(await exportedTaskJson);
    assert.deepEqual(downloadedProgress, {
      schema: 'pcb-agent-task-receipt/1', task_id: 'task-2', task_type: 'model.validate', status: 'running',
      input_sha256: 'e'.repeat(64), target_sha256: 'd'.repeat(64), result_sha256: null,
      events: [
        { sequence: 1, event_type: 'accepted', occurred_at: '2026-12-10T01:00:00.000Z' },
        { sequence: 2, event_type: 'running', occurred_at: '2026-12-10T01:00:01.000Z' },
        { sequence: 3, event_type: 'future_event', occurred_at: null },
      ],
    });
    assert.doesNotMatch(JSON.stringify(downloadedProgress), /hidden-data|hidden-progress-data|hidden-future-data/);
    assert.equal(nodes.get('task-conclusion').textContent, '尚无可判定结果');
    assert.equal(nodes.get('task-diagnostics').children.length, 0);
    assert.doesNotMatch(nodes.get('task-result').textContent, /duplicate_component_reference/);

    render(task('task-3', 'running', null));
    assert.equal(timeline.children.length, 1);
    assert.equal(timeline.children[0].textContent, '该任务暂无已记录事件。');
    assert.doesNotMatch(timeline.children.map(item => item.textContent).join('\n'), /内核已接受|future_event/);
    assert.equal(exportButton.disabled, true, 'No receipt disables task export.');

    render(task('task-3', 'succeeded', { valid: true, diagnostics: [] }));
    assert.equal(nodes.get('task-state').className, 'pill neutral');
    assert.equal(nodes.get('task-conclusion').textContent, '结构/语义校验通过');
    assert.equal(nodes.get('task-conclusion').className, 'pill good');
    assert.match(nodes.get('task-conclusion-note').textContent, /不代表 SCH\/PCB 连接一致、DRC、制造或功能通过/);
    assert.match(nodes.get('task-conclusion-note').textContent, /不认证当前 EDA 会话、焦点文档或工程路径/);
    assert.equal(JSON.parse(nodes.get('task-result').textContent).result.valid, true);

    render(null);
    assert.equal(nodes.get('task-event-timeline').children.length, 0, 'Clearing the active task clears its event timeline.');
    assert.equal(exportButton.disabled, true);

    render({ ...task('task-geometry', 'succeeded', {
      relation: 'contains', reason: null, scope: 'geometry_only_not_drc',
    }), taskType: 'geometry.evaluate' });
    assert.equal(nodes.get('task-conclusion').textContent, '几何关系：contains');
    assert.match(nodes.get('task-conclusion-note').textContent, /不表示形状来自当前工程/);
    assert.deepEqual(JSON.parse(nodes.get('geometry-result').textContent), {
      relation: 'contains', reason: null, scope: 'geometry_only_not_drc',
    });
    assert.equal(nodes.get('task-diagnostics').children.length, 0);

    const missingResultTask = { ...task('task-4', 'succeeded', null), events: [{ sequence: 3, status: 'succeeded', payload: { secret: 'hidden' } }] };
    render(missingResultTask);
    assert.equal(nodes.get('task-conclusion').textContent, '尚无可判定结果');
    assert.equal(nodes.get('task-diagnostic-counts').textContent, '错误/警告数量尚不可判定。');
    const missingResultReceipt = JSON.parse(nodes.get('task-result').textContent);
    assert.equal(missingResultReceipt.status, 'succeeded');
    assert.deepEqual(missingResultReceipt.events, [{ sequence: 3, event_type: null, occurred_at: null }]);
    assert.equal('result' in missingResultReceipt, false);
    assert.doesNotMatch(nodes.get('task-result').textContent, /secret|hidden/);

    render({ ...task('task-5', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_primitive_inventory_api_unavailable' } });
    assert.match(nodes.get('task-message').textContent,
      /当前 EDA API 未提供完整 PCB 图元目录查询/);
    assert.match(nodes.get('task-message').textContent, /更新至支持该只读目录接口的版本、重读 PCB 后重试/);
    await exportButton.click();
    const failedReceipt = JSON.parse(await exportedTaskJson);
    assert.equal(failedReceipt.status, 'failed');
    assert.equal(failedReceipt.task_type, 'design.autoplan');
    assert.deepEqual(failedReceipt.error, {
      code: 'autodesign_ir_primitive_inventory_api_unavailable', retryable: false,
      recovery: nodes.get('task-message').textContent,
    });
    assert.deepEqual(failedReceipt.events, []);
    assert.equal('result' in failedReceipt, false);
    render({ ...task('task-5b', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_global_rules_incomplete' } });
    assert.ok(nodes.get('task-message').textContent.includes('没有完整数值'));
    assert.ok(nodes.get('task-message').textContent.includes('补齐请求中的明确硬规则'));
    assert.ok(nodes.get('task-message').textContent.includes('求解器搜索选项不是制造/电气规则'));
    render({ ...task('task-5c', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_captured_rule_override' } });
    assert.match(nodes.get('task-message').textContent, /手填规则与当前 PCB 捕获的同板规则冲突/);
    render({ ...task('task-5c2', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_captured_rules_override_rejected' } });
    assert.match(nodes.get('task-message').textContent, /规则输入与 PCB-IR 中完整捕获的约束值/);
    render({ ...task('task-5c3', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_global_rule_evidence_target_mismatch' } });
    assert.match(nodes.get('task-message').textContent, /规则的来源证据不属于当前 PCB/);
    render({ ...task('task-5c4', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_components_coverage_incomplete' } });
    assert.match(nodes.get('task-message').textContent, /器件清单或器件相关几何覆盖不完整/);
    render({ ...task('task-5c5', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_incremental_ratline_capture_binding_mismatch' } });
    assert.match(nodes.get('task-message').textContent, /增量飞线路由未生成候选/);
    render({ ...task('task-5d', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_component_envelope_unknown' } });
    assert.match(nodes.get('task-message').textContent, /封装没有可用的整体布局包络/);
    render({ ...task('task-5e', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_net_routing_policy_unknown' } });
    assert.match(nodes.get('task-message').textContent, /allowed_layers_by_net 或 max_vias_by_net/);
    render({ ...task('task-5f', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_global_rule_invalid' } });
    assert.ok(nodes.get('task-message').textContent.includes('线宽、间距、过孔尺寸或板边距数值/单位无效'));
    render({ ...task('task-5g', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_component_envelope_invalid' } });
    assert.ok(nodes.get('task-message').textContent.includes('封装整体包络的宽/高不是有效正数'));
    render({ ...task('task-5h', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_allowed_rotations_unknown' } });
    assert.match(nodes.get('task-message').textContent, /器件旋转策略未能确定/);
    render({ ...task('task-5i', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_net_topology_unsupported' } });
    assert.match(nodes.get('task-message').textContent, /至少两个可路由 Pad/);
    render({ ...task('task-5j', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_pad_shape_unsupported' } });
    assert.match(nodes.get('task-message').textContent, /Pad 形状不在当前保守几何支持范围/);
    render({ ...task('task-5k', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_board_frame_unsupported' } });
    assert.match(nodes.get('task-message').textContent, /Board 身份、坐标框或坐标方向/);
    render({ ...task('task-5k2', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_frame_cycle' } });
    assert.match(nodes.get('task-message').textContent, /坐标变换链无效、循环或单位不一致/);
    render({ ...task('task-5l', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_via_drill_evidence_target_mismatch' } });
    assert.match(nodes.get('task-message').textContent, /过孔钻孔值无效或来源未绑定当前 PCB/);
    render({ ...task('task-5m', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_polygon_obstacle_invalid' } });
    assert.ok(nodes.get('task-message').textContent.includes('Polygon 障碍几何/层无效'));
    render({ ...task('task-6', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_primitive_fill_unsupported' } });
    assert.match(nodes.get('task-message').textContent, /尚无保守障碍模型的图元类型 fill/);
    assert.match(nodes.get('task-message').textContent, /补齐该类型模型后重试/);
    render({ ...task('task-7', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_tht_pad_layer_span_unknown' } });
    assert.match(nodes.get('task-message').textContent, /通孔 Pad 的完整铜层跨度/);
    assert.match(nodes.get('task-message').textContent, /不会按默认叠层猜测/);
    render({ ...task('task-7b', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_pad_kind_conflict' } });
    assert.match(nodes.get('task-message').textContent, /Pad-kind 事实本身存在冲突/);
    assert.match(nodes.get('task-message').textContent, /重读当前 PCB 并核实 Pad 类型来源/);
    render({ ...task('task-8', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_pad_hole_offset_unsupported' } });
    assert.match(nodes.get('task-message').textContent, /不支持偏心通孔/);
    assert.match(nodes.get('task-message').textContent, /未生成候选/);
    render({ ...task('task-9', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_pad_plating_hole_conflict' } });
    assert.match(nodes.get('task-message').textContent, /非镀层但原生孔数据不为空/);
    render({ ...task('task-10', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_unassigned_pad_net_unknown' } });
    assert.match(nodes.get('task-message').textContent, /未确认器件归属的 Pad/);
    assert.match(nodes.get('task-message').textContent, /不会忽略该 Pad 继续布线/);
    render({ ...task('task-11', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_ir_unassigned_pad_net_unsupported' } });
    assert.match(nodes.get('task-message').textContent, /仍绑定网络/);
    assert.match(nodes.get('task-message').textContent, /没有生成候选/);
    render({ ...task('task-12', 'failed', null), taskType: 'design.autoplan',
      error: { code: 'autodesign_empty_copper_required' } });
    assert.match(nodes.get('task-message').textContent, /已有铜/);
    assert.match(nodes.get('task-message').textContent, /不证明旧铜或新铜连通/);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
  }
});

test('model validation inventory reflects the submitted model and clears stale rows', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?task-inventory-display');
    const inventory = {
      boards: { observed: 2, expected: 2, status: 'complete' },
      components: { observed: 14, expected: 14, status: 'complete' },
      logical_pins: { observed: 84, expected: null, status: 'unknown' },
      physical_pads: { observed: 96, expected: 96, status: 'partial' },
      nets: { observed: 19, expected: 19, status: 'complete' },
      explicit_nc: { observed: 8, expected: 8, status: 'complete' },
    };
    const task = (taskType, status, result) => ({
      taskId: 'inventory-task', taskType, status, result,
      inputSha256: 'a'.repeat(64), resultSha256: 'b'.repeat(64),
      lastSequence: 1, events: [], error: null,
      target: { target_sha256: 'c'.repeat(64) },
    });
    const render = (active, overrides = {}) => renderTaskState({
      ready: true, storageAvailable: true, busy: false, active, error: null, ...overrides,
    });
    const inventoryRows = () => nodes.get('task-inventory').children.map(item => item.textContent);

    render(task('model.validate', 'succeeded', { valid: true, diagnostics: [], inventory }));
    assert.equal(inventoryRows().length, 6);
    assert.equal(nodes.get('export-task-inventory-csv').disabled, false);
    assert.match(inventoryRows()[0], /Board：已保留 2 \/ 预期 2 · coverage 完整 \(complete\)/);
    assert.match(inventoryRows()[2], /逻辑 Pin：已保留 84 \/ 预期 未知 · coverage 未知 \(unknown\)/,
      'Unknown expected coverage retains the observed count rather than replacing it with zero.');
    assert.match(nodes.get('task-inventory-status').textContent, /该任务实际提交的 PCB-IR 模型/);
    assert.match(nodes.get('task-inventory-status').textContent, /不是 DRC/);

    render(task('model.validate', 'succeeded', { valid: true, diagnostics: [] }));
    assert.equal(inventoryRows().length, 0);
    assert.equal(nodes.get('export-task-inventory-csv').disabled, true);
    assert.match(nodes.get('task-inventory-status').textContent, /未提供提交模型清单/);

    render(task('model.validate', 'submitting', { inventory }), { busy: true });
    assert.equal(inventoryRows().length, 0);
    assert.match(nodes.get('task-inventory-status').textContent, /旧清单已清除/);

    render(task('geometry.evaluate', 'succeeded', { relation: 'contains' }));
    assert.equal(inventoryRows().length, 0);
    assert.match(nodes.get('task-inventory-status').textContent, /不是 PCB-IR model.validate/);

    render(task('model.validate', 'succeeded', null));
    assert.equal(inventoryRows().length, 0);
    assert.match(nodes.get('task-inventory-status').textContent, /清单暂不可用/);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('manufacturing cost comparison keeps unknown quotes and caller provenance visible', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?manufacturing-cost-display');
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'manufacturing-cost-task', taskType: 'manufacturing.cost.compare', status: 'succeeded',
      inputSha256: 'a'.repeat(64), resultSha256: 'b'.repeat(64), lastSequence: 1, events: [],
      target: { target_sha256: 'c'.repeat(64) }, result: {
        order_quantity: 10, as_of: '2026-12-14T12:00:00Z',
        scenarios: [
          { name: 'baseline', total: '100.00', per_board: '10.00', currency: 'CNY', status: 'observed' },
          { name: 'compact', total: null, per_board: null, currency: null, status: 'unknown', reason: 'quote_expired' },
        ],
        differences_vs_baseline: { compact: { amount: null, currency: null, status: 'unknown', reason: 'scenario_cost_unknown' } },
      },
    } });
    assert.match(nodes.get('manufacturing-cost-message').textContent, /已比较 2 个方案/);
    assert.match(nodes.get('manufacturing-cost-message').textContent, /baseline：100\.00 CNY · 已观测报价/);
    assert.match(nodes.get('manufacturing-cost-message').textContent, /compact：UNKNOWN（quote_expired）/);
    assert.match(nodes.get('manufacturing-cost-message').textContent, /负数表示较基准节省/);
    assert.match(nodes.get('manufacturing-cost-message').textContent, /未认证供应商.*没有读取 EDA 尺寸.*没有修改候选或写入 EDA/);
    assert.equal(JSON.parse(nodes.get('task-result').textContent).task_type, 'manufacturing.cost.compare');
    assert.equal(nodes.get('task-conclusion').textContent, '制造报价方案已比较');
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('autodesign receipt import previews millimeter geometry without an EDA session', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  let exportedAutodesignJson;
  URL.createObjectURL = blob => { exportedAutodesignJson = blob.text(); return 'blob:autodesign-result'; };
  URL.revokeObjectURL = () => {};
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?autodesign-receipt-preview');
    const selectedCandidate = {
      placement_candidate_id: 'candidate-a', eligible: true,
      placement: { placements: [{ reference: 'U1', center: { x: '2', y: '3', unit: 'mm' },
        envelope: { width: '1', height: '2', unit: 'mm' } }] },
      pads: [{ id: 'p1', x_mm: '2', y_mm: '3', diameter_mm: '0.4', layer: 'F.Cu' }],
      operations: [{ type: 'track.create', start_mm: { x: '2', y: '3' },
        end_mm: { x: '4', y: '3' }, width_mm: '0.2', layer: 'F.Cu' }],
      routing: { routes: [{ status: 'routed' }],
        independent_verification: { status: 'pass' },
        summary: { length_mm_estimate: '1.25', via_count: 1, bend_count: 2 } },
    };
    const alternateCandidate = {
      ...selectedCandidate, placement_candidate_id: 'candidate-b', eligible: false,
      placement: { placements: [{ reference: 'U1', center: { x: '5', y: '6', unit: 'mm' },
        envelope: { width: '1', height: '2', unit: 'mm' } }] },
      routing: { ...selectedCandidate.routing, independent_verification: { status: 'fail' },
        summary: { length_mm_estimate: '8.5', via_count: 3, bend_count: 7 } },
    };
    const result = {
      schema: 'pcb-agent-autodesign/1', status: 'candidate', design_writes: 0,
      chosen: { routing_status: 'routed', independent_verification_status: 'pass' },
      selected: selectedCandidate, candidates: [selectedCandidate, alternateCandidate],
      repair_feedback: {
        schema: 'pcb-agent-autodesign-repair-feedback/1', status: 'candidate',
        attempted_repair_count: 1,
        problem_classification: { categories: ['pad_contact'], affected_net_ids: ['private-net-id'] },
        repairs: [{ accepted: true, repair_id: 'private-repair-id' }],
        provenance: { source: 'repair', repair_id: 'private-repair-id' },
      },
    };
    const exportButton = nodes.get('export-autodesign-result');
    const reviewButton = nodes.get('export-autodesign-review');
    const reportButton = nodes.get('export-design-report');
    assert.equal(exportButton.disabled, true);
    assert.equal(reviewButton.disabled, true);
    assert.equal(reportButton.disabled, true);
    const file = nodes.get('autodesign-result-file');
    file.files = [{ size: 1024, text: async () => JSON.stringify({
      schema_version: 'pcb-agent-autodesign-receipt/1', task_id: 'private-task',
      target_sha256: 'private-engineering-target', result,
    }) }];
    await file.listeners.get('change')();
    assert.equal(exportButton.disabled, false);
    assert.equal(reviewButton.disabled, false);
    assert.equal(reportButton.disabled, false);
    assert.match(nodes.get('autodesign-preview-source').textContent, /本地导入文件（未经认证）.*1 个器件包络、1 条已布分支/);
    assert.match(nodes.get('autodesign-preview-source').textContent, /未提交任务、未读取或修改当前工程/);
    assert.match(nodes.get('autodesign-preview-candidate-summary').textContent,
      /算法默认候选 candidate-a.*资格 通过.*独立网格复核 通过.*估算线长 1.25 mm.*过孔 1.*不替换算法选择或写回目标/);
    const repairPackageButton = nodes.get('export-repair-candidate-package');
    assert.equal(repairPackageButton.disabled, true, 'Imported results cannot export a trusted repair package.');
    file.files = [{ size: 128, text: async () => JSON.stringify({
      schema: 'pcb-agent-repair-candidate-review/1', status: 'offline_review_only',
    }) }];
    await file.listeners.get('change')();
    assert.equal(exportButton.disabled, false, 'An invalid review package cannot clear the current preview.');
    assert.match(nodes.get('repair-candidate-package-status').textContent, /审核包拒绝只读检查/);
    assert.match(deepText(nodes.get('autodesign-preview')), /U1/);
    const reviewHash = 'a'.repeat(64);
    const reviewCandidate = { placement_candidate_id: 'repair-candidate', eligible: true,
      routing: { summary: { routed_nets: 2, total_nets: 2, via_count: 1, length_mm_estimate: '12.4' },
        independent_verification: { status: 'pass' } } };
    const reviewActive = { taskId: 'repair-task', taskType: 'design.autoplan', status: 'succeeded',
      inputSha256: reviewHash, resultSha256: 'b'.repeat(64),
      target: { target_sha256: 'c'.repeat(64), documents: [{ capture_sha256: 'd'.repeat(64) }] } };
    const reviewPackage = await buildRepairCandidateReviewPackage({
      active: reviewActive, currentTarget: { target_sha256: reviewActive.target.target_sha256 },
      review: { schema: 'pcb-agent/candidate-reselection-review/1', status: 'accepted', verified: true,
        source_task_id: 'source-task', result_task_id: reviewActive.taskId,
        target_sha256: reviewActive.target.target_sha256,
        requested_candidate_id: reviewCandidate.placement_candidate_id,
        previous_candidate_id: 'before-candidate', selected_candidate_id: reviewCandidate.placement_candidate_id,
        independent_grid_verification: 'pass',
        metrics_before: { route_length_mm: '14.1', via_count: 2, route_bend_count: 8 },
        metrics_after: { route_length_mm: '12.4', via_count: 1, route_bend_count: 5 },
        deltas: { route_length_mm: '-1.7', via_count: -1, route_bend_count: -3 },
        repair_recompute: { schema: 'pcb-agent-repair-recompute/1', repair_id: 'repair-1',
          source_task_id: 'source-task', result_task_id: reviewActive.taskId,
          target_sha256: reviewActive.target.target_sha256, source_input_sha256: 'e'.repeat(64),
          result_input_sha256: reviewActive.inputSha256, patch_sha256: 'f'.repeat(64),
          requested_candidate_id: reviewCandidate.placement_candidate_id,
          previous_candidate_id: 'before-candidate', hard_constraints_preserved: true,
          before_independent_grid_verification: 'fail', changed_fields: ['placement.objectives'] } },
      result: { schema: 'pcb-agent-autodesign/1', candidate_only: true, eda_written: false,
        selected: reviewCandidate, candidate_reselection: {
          status: 'recomputed_verified_candidate_selected',
          requested_candidate_id: reviewCandidate.placement_candidate_id,
          selected_candidate_id: reviewCandidate.placement_candidate_id,
          independent_verification: 'pass', eda_written: false } },
    });
    const reviewPackageText = JSON.stringify(reviewPackage);
    file.files = [{ size: reviewPackageText.length, text: async () => reviewPackageText }];
    await file.listeners.get('change')();
    assert.match(nodes.get('repair-candidate-package-status').textContent,
      /过期或无当前绑定.*线长 14.1→12.4 mm.*过孔 2→1.*网格复核 fail→pass.*placement.objectives/);
    assert.match(deepText(nodes.get('autodesign-preview')), /U1/,
      'A valid review package is preview-only and cannot replace the active result.');
    const previewButtons = [];
    const collectButtons = node => {
      if (node?.listeners?.has('click') && typeof node.textContent === 'string') previewButtons.push(node);
      for (const child of node?.children || []) collectButtons(child);
    };
    collectButtons(nodes.get('autodesign-preview'));
    const alternatePreviewButton = previewButtons.find(button => button.textContent === '仅预览此候选');
    assert.ok(alternatePreviewButton);
    await alternatePreviewButton.click();
    assert.match(nodes.get('autodesign-preview-candidate-summary').textContent,
      /备选只读预览 candidate-b.*资格 未通过.*独立网格复核 失败.*估算线长 8.5 mm.*过孔 3.*不替换算法选择或写回目标/);
    assert.equal(nodes.get('submit-autodesign').disabled, true);
    assert.equal(nodes.get('recompute-autodesign-preview-candidate').disabled, true,
      'Untrusted imported results cannot request a kernel candidate reselection.');
    await exportButton.click();
    const exportedText = await exportedAutodesignJson;
    const downloadedResult = JSON.parse(exportedText);
    assert.deepEqual(downloadedResult, result, 'Save exports the original result body in the same shape this importer accepts.');
    assert.doesNotMatch(JSON.stringify(downloadedResult), /private-task|private-engineering-target/);
    assert.equal(globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-autodesign-result.json').clickCount, 1);
    await reviewButton.click();
    const exportedReview = JSON.parse(await exportedAutodesignJson);
    assert.equal(exportedReview.schema, 'pcb-agent-autodesign-review/1');
    assert.equal(exportedReview.source, 'imported_result');
    assert.equal(exportedReview.gate.design_writes, 0);
    assert.equal(exportedReview.repair_summary.status, 'repair_selected');
    assert.equal(exportedReview.repair_summary.selected_from_repair, true);
    assert.doesNotMatch(JSON.stringify(exportedReview),
      /private-task|private-engineering-target|task_id|target_sha256|private-net-id|private-repair-id/);
    assert.equal(globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-autodesign-review.json').clickCount, 1);
    await reportButton.click();
    const designReport = JSON.parse(await exportedAutodesignJson);
    assert.equal(designReport.schema, 'pcb-agent-design-report/1');
    assert.equal(designReport.evidence.eda_access, false);
    assert.equal(designReport.evidence.design_writes, 0);
    assert.equal(designReport.evidence.native_drc, 'not_performed');
    assert.equal(designReport.candidate_result.schema, 'pcb-agent-autodesign/1');
    assert.equal(globalThis.document.createdElements.find(element =>
      element.download === 'pcb-agent-design-report.json').clickCount, 1);
    file.files = [{ size: exportedText.length, text: async () => exportedText }];
    await file.listeners.get('change')();
    assert.equal(exportButton.disabled, false);
    assert.equal(reviewButton.disabled, false);
    assert.equal(reportButton.disabled, false);
    assert.match(deepText(nodes.get('autodesign-preview')), /U1/);

    file.files = [{ size: 8, text: async () => '{invalid' }];
    await file.listeners.get('change')();
    assert.equal(exportButton.disabled, true);
    assert.equal(reviewButton.disabled, true);
    assert.equal(reportButton.disabled, true);
    assert.match(nodes.get('autodesign-preview-source').textContent, /JSON 格式错误，旧预览已清除/);
    assert.doesNotMatch(deepText(nodes.get('autodesign-preview')), /U1/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'preview-task', taskType: 'design.autoplan', status: 'succeeded', result,
      events: [], lastSequence: 1,
    } });
    assert.equal(exportButton.disabled, false);
    assert.equal(reviewButton.disabled, false);
    assert.match(nodes.get('autodesign-preview-source').textContent, /本次内核任务/);
    assert.match(deepText(nodes.get('autodesign-preview')), /U1/);
    renderTaskState({ ready: true, storageAvailable: true, busy: true, error: null, active: {
      taskId: 'preview-task-next', taskType: 'design.autoplan', status: 'running',
      events: [], lastSequence: 1,
    } });
    assert.equal(exportButton.disabled, true);
    assert.equal(reviewButton.disabled, true);
    assert.doesNotMatch(deepText(nodes.get('autodesign-preview')), /U1/);
    assert.match(nodes.get('autodesign-preview-candidate-summary').textContent, /当前没有可检查的候选/);
  } finally {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('autodesign task displays routed candidate and keeps native DRC separate', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?autodesign-display');
    const active = {
      taskId: 'autodesign-task', taskType: 'design.autoplan', status: 'succeeded',
      result: {
        schema: 'pcb-agent-autodesign/1',
        status: 'candidate', layout_candidate_count: 2, eligible_candidate_count: 2,
        pareto_candidate_ids: ['candidate-a', 'candidate-b'],
        chosen: { routing_status: 'routed', independent_verification_status: 'pass' },
        selected: {
          eligible: true,
          routing: { independent_verification: { status: 'pass' },
            differential_pair_verification: [{ pair_id: 'pair-usb', status: 'pass',
              software_grid_estimate: { pair_id: 'pair-usb', status: 'observed',
                scope: 'software_grid_estimate_only', length_skew_mm_estimate: '0.125',
                via_count_per_leg: 1, bend_count_per_leg: 3 } }],
            differential_pair_routing_order_trials: [
              { order: 'stable_pair_id', selected: false, eligible: false, status: 'partial' },
              { order: 'constraint_first', selected: true, eligible: true, status: 'pass' },
            ],
            selected_differential_pair_routing_order: 'constraint_first',
            summary: { length_mm_estimate: '1.25', via_count: 0, bend_count: 2,
              negotiated_congestion_penalty: 40 } },
          placement_objectives: {
            hpwl: '1.25', functional_group_spread: '0', movement_from_current: '4.75', placement_spread: '1.25',
          },
        },
        repair_feedback: {
          problem_classification: { categories: ['pad_contact'], affected_net_ids: ['bias'] },
          repairs: [{ repair_id: 'repair-1', accepted: true, result_promoted: true }],
          selected_repair_id: 'repair-1',
          provenance: { source: 'repair' },
        },
        design_writes: 0,
      }, target: { target_sha256: 'a'.repeat(64) }, events: [], lastSequence: 1,
    };
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active });
    assert.equal(nodes.get('task-conclusion').textContent, '设计候选已通过独立网格复核');
    assert.match(nodes.get('autodesign-result').textContent,
      /软件候选估算：布局候选 2 个 · 可行 2 个 · Pareto 前沿 2 个 · 布线状态 routed · 预计走线 1\.25 mm · 过孔 0 个 · 转弯 2 次 · 拥塞搜索代价 40 · HPWL 1\.25 mm/);
    assert.match(nodes.get('autodesign-result').textContent, /独立网格复核 pass/);
    assert.match(nodes.get('autodesign-result').textContent, /差分对网格复核 pass \(1\)/);
    assert.match(nodes.get('autodesign-result').textContent,
      /差分对估算状态：可用 1\/1 对、未知 0 对、未布通 0 对 · 已观测对中两腿偏斜估算最大≈0\.125 mm · 已观测对每腿过孔数总和 1 · 每腿最多转弯 3 · 非阻抗或原生差分 DRC 结果/);
    assert.match(nodes.get('autodesign-result').textContent,
      /Pair 顺序 constraint_first · 试验 2 次 · 不通过 1 次/);
    const noSelectedPairCandidate = {
      ...active,
      result: {
        ...active.result,
        selected: null,
        candidates: [{ routing: { differential_pair_routing_order_trials: [
          { eligible: false, status: 'fail' },
          { eligible: true, status: 'pass' },
        ] } }],
      },
    };
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null,
      active: noSelectedPairCandidate });
    assert.match(nodes.get('autodesign-result').textContent,
      /Pair 顺序试验 2 次 · 联合复核通过 1 次 · 不通过 1 次/);
    assert.match(nodes.get('design-repair-status').textContent,
      /重新计算可行且独立复核通过 1 个(?!；用户已明确采纳)/,
      'a passing repair remains a proposal until the user previews and accepts it');
    assert.ok(nodes.get('design-repair-status').textContent.includes(
      '问题分类：Pad 端点接触/焊盘连接；关联网络 1 个'));
    assert.match(nodes.get('autodesign-result').textContent, /没有写入 EDA，未执行原生 DRC 或制造验证/);
    assert.match(nodes.get('task-conclusion-note').textContent, /不替代嘉立创 EDA DRC/);
    assert.equal(JSON.parse(nodes.get('autodesign-result-json').textContent).design_writes, 0);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      ...active, result: { ...active.result, pareto_candidate_ids: undefined,
        eligible_candidate_count: undefined, selected: { routing: { status: 'routed' } } },
    } });
    assert.match(nodes.get('autodesign-result').textContent,
      /可行 未知 个 · Pareto 前沿 未知 个 · 布线状态 routed · 预计走线 未知 mm · 过孔 未知 个 · 转弯 未知 次 · 拥塞搜索代价 未知 · HPWL 未知 mm/);
    const verifiedBaseline = {
      ...active,
      result: {
        ...active.result,
        selected: { eligible: true, routing: { independent_verification: { status: 'pass' } } },
        repair_feedback: { repairs: [], provenance: { source: 'baseline' } },
      },
    };
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: verifiedBaseline });
    assert.match(nodes.get('design-repair-status').textContent,
      /基线候选已通过独立网格复核；无需要修复的问题.*未验证原生 DRC/);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('PCB-IR route task displays partial software results without implying DRC', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  assert.equal([...html.matchAll(/\bid="routing-ir-ratline-only"/g)].length, 1,
    'The ratline-only selector has a single DOM identity.');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const previousCreateObjectURL = URL.createObjectURL;
  const previousRevokeObjectURL = URL.revokeObjectURL;
  let exportedRoutingReview;
  URL.createObjectURL = blob => { exportedRoutingReview = blob.text(); return 'blob:routing-review'; };
  URL.revokeObjectURL = () => {};
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?routing-ir-display');
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-task', taskType: 'routing.ir.plan', status: 'succeeded',
      result: {
        status: 'partial_candidate', candidate_only: true, drc_verified: false, eda_written: false,
        independent_grid_verification: 'partial',
        via_geometry: { status: 'unknown', candidate_count: 1, unknown_drill_count: 1 },
        board: { width_cells: 8, height_cells: 6, grid_pitch_mm: '0.25', layers: ['F.Cu'] },
        routes: [
          { status: 'routed', path: [{ x: 1, y: 1, layer: 'F.Cu' }, { x: 2, y: 2, layer: 'F.Cu' }] },
          { status: 'unrouted' },
        ],
        omitted_nets: [{ id: 'logical-net', reason: 'multi_terminal_net_unsupported' }],
        differential_pair_verification: { status: 'pass', pair_count: 3,
          scope: 'software_grid_centerline_spacing_only',
          pairs: [{ pair_id: 'pair-usb', status: 'observed',
            scope: 'software_grid_estimate_only', length_skew_mm_estimate: '0.000',
            via_count_per_leg: 2, bend_count_per_leg: 5 },
            { pair_id: 'pair-unknown', status: 'unknown', scope: 'software_grid_estimate_only',
              length_skew_mm_estimate: null, via_count_per_leg: null, bend_count_per_leg: null },
            { pair_id: 'pair-unrouted', status: 'not_routed', scope: 'software_grid_estimate_only',
              length_skew_mm_estimate: null, via_count_per_leg: null, bend_count_per_leg: null }] },
      },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /部分或失败.*已布 1\/2 条两端网络/);
    assert.match(nodes.get('routing-ir-result').textContent, /过孔几何不完整：缺钻孔值 1 个/);
    assert.match(nodes.get('routing-ir-result').textContent, /没有|未写入 EDA/);
    assert.match(nodes.get('task-conclusion-note').textContent, /不是原生 DRC/);
    assert.match(nodes.get('routing-ir-preview-note').textContent, /2 个网格点/);
    assert.match(nodes.get('routing-ir-result').textContent,
      /差分对估算状态：可用 1\/3 对、未知 1 对、未布通 1 对 · 已观测对中两腿偏斜估算最大≈0\.000 mm · 已观测对每腿过孔数总和 2 · 每腿最多转弯 5 · 非阻抗或原生差分 DRC 结果/);
    assert.equal(nodes.get('routing-ir-preview').children.length, 1);
    const receipt = JSON.parse(nodes.get('task-result').textContent);
    assert.equal(receipt.task_type, 'routing.ir.plan');
    assert.equal(receipt.result.eda_written, false);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-differential-metrics-unknown', taskType: 'routing.ir.plan', status: 'succeeded',
      result: { status: 'partial_candidate', candidate_only: true, drc_verified: false, eda_written: false,
        independent_grid_verification: 'pass', routes: [], omitted_nets: [], candidate_operations: [],
        differential_pair_verification: { status: 'pass', pair_count: 1,
          scope: 'software_grid_centerline_spacing_only',
          pairs: [{ pair_id: 'pair-usb', status: 'unknown', scope: 'software_grid_estimate_only',
            length_skew_mm_estimate: null, via_count_per_leg: null, bend_count_per_leg: null }] } },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /差分对估算状态：可用 0\/1 对、未知 1 对、未布通 0 对 · 无可用软件网格估算/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-differential-metrics-not-routed', taskType: 'routing.ir.plan', status: 'succeeded',
      result: { status: 'partial_candidate', candidate_only: true, drc_verified: false, eda_written: false,
        independent_grid_verification: 'pass', routes: [], omitted_nets: [], candidate_operations: [],
        differential_pair_verification: { status: 'pass', pair_count: 1,
          scope: 'software_grid_centerline_spacing_only',
          pairs: [{ pair_id: 'pair-usb', status: 'not_routed', scope: 'software_grid_estimate_only',
            length_skew_mm_estimate: null, via_count_per_leg: null, bend_count_per_leg: null }] } },
      target: { target_sha256: 'c'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /差分对估算状态：可用 0\/1 对、未知 0 对、未布通 1 对 · 无可用软件网格估算/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-retry-task', taskType: 'routing.ir.retry', status: 'succeeded',
      result: {
        schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
        drc_verified: false, eda_written: false, independent_grid_verification: 'pass',
        routes: [{ status: 'routed', path: [{ x: 1, y: 1, layer: 'F.Cu' }, { x: 2, y: 1, layer: 'F.Cu' }] }],
        omitted_nets: [], candidate_operations: [],
        grid_retry: { candidate_grid_pitch_mm: ['0.125', '0.25'], selected_trial_index: 1,
          selected_grid_pitch_mm: '0.25', selection_status: 'verified_candidate_selected',
          trials: [
            { trial_index: 0, eligible: false, independent_grid_verification: 'fail' },
            { trial_index: 1, eligible: true, independent_grid_verification: 'pass',
              result: { routes: [{ status: 'routed', cost: { via_count: 0,
                length_mm_estimate: '1', bend_count: 0 } }] } },
          ] },
      },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /重试 2 个网格 · 选择 无通过候选/);
    assert.match(nodes.get('routing-ir-result').textContent, /未写入 EDA，未运行原生 DRC/);
    const retryReceipt = JSON.parse(nodes.get('task-result').textContent);
    assert.equal(retryReceipt.task_type, 'routing.ir.retry');

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-hole-conflict', taskType: 'routing.ir.plan', status: 'failed',
      error: { code: 'routing_ir_pad_hole_facts_conflict' },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /孔径事实冲突.*routing_ir_pad_hole_facts_conflict/);
    assert.match(nodes.get('routing-ir-result').textContent, /未生成候选，也未写入 EDA/);
    assert.equal(nodes.get('routing-ir-preview').children.length, 0);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-trace-hint-invalid', taskType: 'routing.ir.plan', status: 'failed',
      error: { code: 'routing_ir_trace_hint_pad_net_mismatch' },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /tscircuit 路由提示包.*port→Pad crosswalk.*routing_ir_trace_hint_pad_net_mismatch/);
    assert.match(nodes.get('routing-ir-result').textContent, /未生成候选，也未写入 EDA/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-rule-invalid', taskType: 'routing.ir.plan', status: 'failed',
      error: { code: 'routing_ir_rules_invalid' },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /规则 Fact JSON 结构或单位无效/);
    for (const [code, hint] of [
      ['routing_ir_annular_pad_terminal_option_invalid', /端点选项不是有效布尔值/],
      ['routing_ir_captured_rules_override_rejected', /硬规则与 PCB-IR 同板规则事实/],
      ['routing_ir_duplicate_frame', /坐标框 ID 重复/],
      ['routing_ir_npth_pad_net_unsupported', /NPTH Pad 仍绑定了网络/],
    ]) {
      renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
        taskId: code, taskType: 'routing.ir.plan', status: 'failed', error: { code },
        target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
      } });
      assert.match(nodes.get('routing-ir-result').textContent, hint);
    }

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-frame-cycle', taskType: 'routing.ir.plan', status: 'failed',
      error: { code: 'routing_ir_frame_cycle' },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /坐标框父链存在循环/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-differential-spacing', taskType: 'routing.ir.plan', status: 'failed',
      error: { code: 'routing_ir_differential_pair_spacing_violation' },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /未通过差分对网格复核/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-primitive-unsupported', taskType: 'routing.ir.plan', status: 'failed',
      error: { code: 'routing_ir_primitive_fill_unsupported' },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /图元类型 fill 尚无受支持的保守障碍模型/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-ratline-pair-task', taskType: 'routing.ir.plan', status: 'succeeded',
      result: {
        schema: 'pcb-agent-routing-ir/1', status: 'partial_candidate', candidate_only: true,
        drc_verified: false, eda_written: false, independent_grid_verification: 'pass',
        routing_scope: 'native_ratline_pairs', ratline_pair_count: 2,
        board: { width_cells: 8, height_cells: 6, grid_pitch_mm: '0.25', layers: ['F.Cu'] },
        routes: [{ status: 'routed', path: [{ x: 1, y: 1, layer: 'F.Cu' }, { x: 2, y: 1, layer: 'F.Cu' }] }],
        omitted_nets: [], candidate_operations: [],
      },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('task-conclusion').textContent, /候选部分完成或未通过复核/);
    assert.match(nodes.get('routing-ir-result').textContent, /部分或失败.*选定飞线对铜接触复核 unknown.*整网连通未证明.*仅覆盖原生飞线 2 对/);
    assert.match(nodes.get('routing-ir-result').textContent, /已布 1\/2 条捕获飞线对 · 整板网络未统计/);
    assert.doesNotMatch(nodes.get('routing-ir-result').textContent, /未处理网络 0/);
    assert.doesNotMatch(nodes.get('task-conclusion').textContent, /已通过独立网格复核/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true,
      'Scoped pair routing is not treated as a complete board candidate for write-plan generation.');

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-ratline-retry-task', taskType: 'routing.ir.retry', status: 'succeeded',
      result: {
        schema: 'pcb-agent-routing-ir/1', status: 'partial_candidate', candidate_only: true,
        drc_verified: false, eda_written: false, independent_grid_verification: 'pass',
        routing_scope: 'native_ratline_pairs', ratline_pair_count: 2,
        routes: [
          { status: 'routed', path: [{ x: 1, y: 1, layer: 'F.Cu' }, { x: 2, y: 1, layer: 'F.Cu' }] },
          { status: 'routed', path: [{ x: 2, y: 1, layer: 'F.Cu' }, { x: 3, y: 1, layer: 'F.Cu' }] },
        ],
        omitted_nets: [], candidate_operations: [],
        grid_retry: { candidate_grid_pitch_mm: ['0.25', '0.5'], selected_trial_index: 1,
          selected_grid_pitch_mm: '0.5', selection_status: 'verified_ratline_pair_candidate_selected',
          trials: [
            { trial_index: 0, eligible: false, independent_grid_verification: 'fail' },
            { trial_index: 1, eligible: true, independent_grid_verification: 'pass',
              result: { routes: [{ status: 'routed', cost: { via_count: 0,
                length_mm_estimate: '1', bend_count: 0 } }] } },
          ] },
      },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /重试 2 个网格 · 选择 无通过候选/);
    assert.match(nodes.get('routing-ir-result').textContent, /整板网络未统计/);
    assert.match(nodes.get('task-conclusion').textContent, /候选部分完成或未通过复核/);
    assert.equal(nodes.get('export-routing-ir-report').disabled, false);
    await nodes.get('export-routing-ir-report').click();
    const report = JSON.parse(await exportedRoutingReview);
    assert.equal(report.schema, 'pcb-agent-routing-review/1');
    assert.equal(report.source, 'routing.ir.retry');
    assert.equal(report.task.task_id, 'routing-ratline-retry-task');
    assert.equal(report.evidence.design_writes, 0);
    assert.equal(report.evidence.native_drc, 'not_performed');
    assert.match(report.limitations.join(' '), /整网铜导通/);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'routing-ratline-retry-none', taskType: 'routing.ir.retry', status: 'succeeded',
      result: {
        schema: 'pcb-agent-routing-ir/1', status: 'partial_candidate', candidate_only: true,
        drc_verified: false, eda_written: false, independent_grid_verification: 'pass',
        routing_scope: 'native_ratline_pairs', ratline_pair_count: 1,
        routes: [{ status: 'routed', path: [{ x: 1, y: 1, layer: 'F.Cu' }, { x: 2, y: 1, layer: 'F.Cu' }] }],
        omitted_nets: [], candidate_operations: [],
        grid_retry: { candidate_grid_pitch_mm: ['0.25'], selected_grid_pitch_mm: null, trials: [{}] },
      },
      target: { target_sha256: 'b'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /选择 无通过候选/);
    assert.match(nodes.get('task-conclusion').textContent, /部分完成或未通过复核/);
    assert.doesNotMatch(nodes.get('task-conclusion').textContent, /候选已通过/);
  } finally {
    URL.createObjectURL = previousCreateObjectURL;
    URL.revokeObjectURL = previousRevokeObjectURL;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('routing plan reports tscircuit hint use and still requires complete copper coverage', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  const storage = new Map();
  const project = { uuid: 'routing-copper-project', name: 'routing-copper-project', friendlyName: 'Routing Fixture' };
  const previousSubmitInput = ModelValidationTasks.prototype.submitInput;
  let netRows = [{ net: 'GND', length: 0 }, { net: 'VCC', length: 0 }];
  let routeSubmissionCount = 0;
  let taskManager;
  const api = {
    dmt_Project: { async getCurrentProjectInfo() { return project; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() {
      return { uuid: 'routing-copper-pcb', documentType: 3, parentProjectUuid: project.uuid };
    } },
    dmt_Board: { async getAllBoardsInfo() {
      return [{ name: 'Routing Board', parentProjectUuid: project.uuid,
        schematic: { uuid: 'routing-copper-sch', page: [] }, pcb: { uuid: 'routing-copper-pcb' } }];
    } },
    pcb_PrimitiveComponent: { async getAll() { return [{
      getState_PrimitiveId() { return 'routing-copper-component'; },
    }]; } },
    pcb_Net: { async getAllNets() { return netRows; } },
    pcb_Drc: {
      async getAllDifferentialPairs() { return []; },
      async checkDetailed() { return { state: 'passed', totalCount: 0, failedItems: 0, violations: [], groups: [] }; },
    },
    sys_Storage: {
      async getExtensionUserConfig(key) { return storage.get(key); },
      async setExtensionUserConfig(key, value) { storage.set(key, value); return true; },
    },
  };
  globalThis.document = panelDocument(nodes);
  globalThis.eda = api;
  try {
    await import('./panel.js?routing-copper-write-plan-gate');
    await nodes.get('refresh').click();
    nodes.get('routing-ir-grid-pitch').value = '0.25';
    nodes.get('routing-ir-rules').value = '{}';
    const traceHintUsage = {
      schema: 'pcb-agent-tscircuit-trace-hints/1', status: 'applied',
      hint_count: 1, applied_count: 1, fallback_count: 0,
    };
    const makeResult = (verification, hintUsage = null, candidateOperations = [{ type: 'track.create',
      net_id: 'net:GND', layer: 'F.Cu', start_mm: { x: '1', y: '1' },
      end_mm: { x: '2', y: '1' }, width_mm: '0.25' }]) => ({
      schema: 'pcb-agent-routing-ir/1', status: 'candidate', candidate_only: true,
      independent_grid_verification: 'pass', eda_written: false, drc_verified: false,
      routing_objective: { profile: 'balanced', planar_cost: 1 },
      constraint_coverage: { status: 'complete', expected: 4, observed: 4, omitted_reason: null },
      copper_connectivity_verification: verification,
      routes: hintUsage ? [{ net_id: 'net:GND', status: 'routed', trace_width_requested_mm: '0.20',
        minimum_trace_width_mm: '0.25', trace_width_mm: '0.25', trace_width_selection: 'minimum_rule',
        trace_hint: { id: 'hint-1', status: 'applied' } }] : [],
      ...(hintUsage ? { trace_hint_usage: hintUsage } : {}), candidate_operations: candidateOperations, omitted_nets: [],
    });
    const fullyVerified = makeResult({
      schema: 'pcb-agent-board-copper-verification/1', scope: 'all_captured_board_nets',
      status: 'pass', checked_net_count: 2, expected_net_count: 2,
      per_net: [{ net_id: 'net:GND', status: 'pass' }, { net_id: 'net:VCC', status: 'pass' }],
      eda_access: false, design_writes: 0, native_drc: 'not_performed',
    }, traceHintUsage);
    ModelValidationTasks.prototype.submitInput = async function (_snapshot, taskType) {
      assert.equal(taskType, 'routing.ir.plan');
      routeSubmissionCount += 1;
      const fresh = await this.capture();
      if (routeSubmissionCount > 1) {
        assert.notEqual(fresh.statistics?.routingRuleFacts?.status, 'observed',
          'The second attempt uses the new capture with incomplete rule facts.');
      }
      this.onCapture(fresh);
      const { targetForSnapshot } = await import('./ipc.js');
      const target = await targetForSnapshot(fresh);
      taskManager = this;
      const incompleteRules = routeSubmissionCount > 1;
      this.active = { taskId: 'routing-copper-task-' + routeSubmissionCount, taskType,
        status: incompleteRules ? 'failed' : 'succeeded', result: incompleteRules ? null : fullyVerified,
        error: incompleteRules ? { code: 'routing_ir_global_rule_unknown' } : null,
        target, events: [], lastSequence: 1 };
      this.busy = false;
      this.error = null;
      this.onUpdate({ ready: true, storageAvailable: true, busy: false, error: null, active: this.active });
      return this.active;
    };
    nodes.get('routing-ir-objective-profile').value = 'balanced';
    await nodes.get('submit-routing-ir').click();
    assert.ok(taskManager, 'The current routed task and captured target are supplied by the task harness: ' +
      nodes.get('routing-ir-result').textContent + ' · ' + nodes.get('task-message').textContent);
    await waitFor(() => nodes.get('design-apply-candidate-audit').textContent.includes('候选审核通过'));
    assert.match(nodes.get('design-apply-candidate-audit').textContent,
      /来源捕获 [0-9a-f]{12}… · 策略 平衡 · 约束 complete 4\/4 · 独立网格复核 pass/);
    assert.ok(nodes.get('design-apply-trace-widths').textContent.includes(
      'Net 1：请求 0.2 / 最小 0.25 → 采用 0.25 mm（按最小规则抬升）'));
    await nodes.get('run-pcb-drc').click();
    await waitFor(() => nodes.get('drc-result-state').textContent === '通过');
    const renderVerification = (verification, candidateOperations = fullyVerified.candidate_operations) => {
      taskManager.active = { ...taskManager.active,
        result: makeResult(verification, fullyVerified.trace_hint_usage, candidateOperations) };
      taskManager.onUpdate({ ready: true, storageAvailable: true, busy: false, error: null, active: taskManager.active });
    };
    renderVerification(fullyVerified.copper_connectivity_verification,
      [fullyVerified.candidate_operations[0],
        { ...fullyVerified.candidate_operations[0], end_mm: { x: '4', y: '4' }, width_mm: '0.10' }]);
    assert.match(nodes.get('design-apply-candidate-audit').textContent,
      /Track 操作宽度与合并后的逐网规则不一致/);
    assert.match(nodes.get('design-apply-trace-widths').textContent, /规则与采用值不一致，候选拒绝/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);
    assert.equal(nodes.get('apply-design-candidate').disabled, true);
    try {
      await waitFor(() => {
        renderVerification(fullyVerified.copper_connectivity_verification);
        return nodes.get('build-design-apply-plan').disabled === false;
      });
    } catch (error) {
      throw new Error(`${error.message} routing=${nodes.get('routing-ir-result').textContent} task=${nodes.get('task-message').textContent} apply=${nodes.get('design-apply-status').textContent}`);
    }
    assert.match(nodes.get('routing-ir-result').textContent, /全板铜接触复核 pass 2\/2/);
    assert.match(nodes.get('routing-ir-result').textContent, /tscircuit 软提示应用 1\/1/);
    assert.match(nodes.get('task-message').textContent, /结果目标与当前工程捕获一致/);

    renderVerification({
      ...fullyVerified.copper_connectivity_verification, status: 'unknown', checked_net_count: 0,
      per_net: [],
    });
    assert.ok(nodes.get('design-apply-status').textContent.includes('写回计划关闭：当前候选铜接触复核 unknown 0/2'));
    assert.match(nodes.get('routing-ir-result').textContent, /全板铜接触复核 unknown 0\/2/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);

    renderVerification({
      ...fullyVerified.copper_connectivity_verification, checked_net_count: 1,
      per_net: [{ net_id: 'net:GND', status: 'pass' }],
    });
    assert.ok(nodes.get('design-apply-status').textContent.includes('写回计划关闭：当前候选铜接触复核 incomplete 1/2'));
    assert.match(nodes.get('routing-ir-result').textContent, /全板铜接触复核 incomplete 1\/2/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);
    renderVerification(fullyVerified.copper_connectivity_verification,
      [{ type: 'via.candidate', drill_mm: null }]);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);
    assert.ok(nodes.get('design-apply-status').textContent.includes('没有同一 PCB 的已观测钻孔尺寸'));

    nodes.get('routing-ir-objective-profile').value = 'shorter_planar_path';
    await nodes.get('routing-ir-objective-profile').listeners.get('change')();
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);
    assert.equal(nodes.get('export-routing-ir-report').disabled, true);
    assert.match(nodes.get('routing-ir-result').textContent, /上一次任务结果不再是当前候选/);

    netRows = [...netRows, { net: 'SENSE', length: 0 }];
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('routing-ir-result').textContent.includes('旧路由候选和写回计划已清除') ||
      nodes.get('routing-ir-result').textContent.includes('绑定旧 PCB/规则捕获'));
    assert.equal(nodes.get('export-routing-ir-report').disabled, true);
    assert.match(nodes.get('routing-ir-result').textContent, /重新评估/);

    nodes.get('routing-ir-objective-profile').value = 'shorter_planar_path';
    await nodes.get('submit-routing-ir').click();
    assert.equal(routeSubmissionCount, 2, 'The current capture can submit a fresh routing plan after stale results are invalidated.');
    taskManager.onUpdate({ ready: true, storageAvailable: true, busy: false, error: null, active: taskManager.active });
    await waitFor(() => nodes.get('task-message').textContent.includes('结果目标与当前工程捕获一致'));
    assert.match(nodes.get('routing-ir-result').textContent, /全局硬路由规则仍未知/);
    assert.doesNotMatch(nodes.get('routing-ir-result').textContent, /软件候选：/);
  } finally {
    ModelValidationTasks.prototype.submitInput = previousSubmitInput;
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('incremental autoplan result is presented as a ratline-only route candidate', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  globalThis.document = panelDocument(nodes);
  globalThis.eda = undefined;
  try {
    const { renderTaskState } = await import('./panel.js?incremental-autoplan-display');
    const pairOne = { ratline_id: 'pair-1', net_id: 'net:GND', start_pad_id: 'pad-1', end_pad_id: 'pad-2' };
    const pairTwo = { ratline_id: 'pair-2', net_id: 'net:GND', start_pad_id: 'pad-3', end_pad_id: 'pad-4' };
    const pairVerification = pair => ({ ...pair, status: 'pass', scope: 'selected_ratline_pair',
      endpoint_connected: true, candidate_route_used: true });
    const result = {
      schema: 'pcb-agent-routing-ir/1', status: 'partial_candidate', candidate_only: true,
      routing_scope: 'native_ratline_pairs', ratline_pair_count: 2,
      ratline_capture_provenance: { pcb_capture_sha256: 'a'.repeat(64), pair_set_sha256: 'b'.repeat(64) },
      ratline_pair_provenance: [pairOne, pairTwo],
      copper_connectivity_verification: { schema: 'pcb-agent-selected-pair-copper-verification/1',
        status: 'pass', scope: 'selected_ratline_endpoint_pairs_only', checked_pair_count: 2,
        expected_pair_count: 2, pairs: [pairVerification(pairOne), pairVerification(pairTwo)],
        native_drc: 'not_performed', whole_net_connectivity: 'not_proven', eda_access: false, design_writes: 0 },
      incremental_mode: 'locked_native_ratline_routing', locked_component_count: 4,
      existing_geometry_policy: 'preserve_and_block',
      independent_grid_verification: 'pass', eda_written: false, drc_verified: false,
      board: { width_cells: 20, height_cells: 12, grid_pitch_mm: '0.25', layers: ['F.Cu'] },
      grid_transform: { pitch_mm: '0.25', coordinate_status: 'observed' },
      routes: [{ status: 'routed', ratline_id: 'pair-1',
        cost: { via_count: 1, length_mm_estimate: '4.125', bend_count: 2 },
        path: [{ x: 2, y: 6, layer: 'F.Cu' }, { x: 3, y: 6, layer: 'F.Cu' }] }],
      candidate_operations: [{ type: 'track.create' }],
      omitted_nets: [], selected_grid_pitch_mm: '0.25',
      selected_trial_index: 1, grid_pitch_mm_candidates: ['0.125', '0.25', '0.5'],
      grid_retry: { candidate_grid_pitch_mm: ['0.125', '0.25', '0.5'],
        selected_grid_pitch_mm: '0.25', selected_trial_index: 1,
        selection_status: 'verified_ratline_pair_candidate_selected',
        trials: [
          { trial_index: 0, eligible: false, fresh_problem: true, fresh_router_state: true,
            status: 'partial_candidate', complete: false, independent_grid_verification: 'fail' },
          { trial_index: 1, eligible: true, grid_pitch_mm: '0.25', fresh_problem: true, fresh_router_state: true,
            status: 'partial_candidate', complete: false, independent_grid_verification: 'pass',
            result: { status: 'partial_candidate', candidate_only: true, eda_written: false,
              drc_verified: false, independent_grid_verification: 'pass',
              board: { grid_pitch_mm: '0.25' }, grid_transform: { pitch_mm: '0.25' },
              routes: [{ status: 'routed', cost: { via_count: 1, length_mm_estimate: '4.125', bend_count: 2 } }] } },
          { trial_index: 2, eligible: false, fresh_problem: true, fresh_router_state: true,
            status: 'partial_candidate', complete: false, independent_grid_verification: 'fail' },
        ] },
    };
    result.grid_retry.trials[1].result.routes = result.routes;
    result.grid_retry.trials[1].result.candidate_operations = result.candidate_operations;
    result.grid_retry.trials[1].result.copper_connectivity_verification = result.copper_connectivity_verification;
    result.grid_retry.trials[1].result.ratline_pair_provenance = result.ratline_pair_provenance;
    result.grid_retry.trials[1].result.ratline_capture_provenance = result.ratline_capture_provenance;
    result.grid_retry.trials[1].result.routing_scope = result.routing_scope;
    result.grid_retry.trials[1].result.ratline_pair_count = result.ratline_pair_count;
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'incremental-route-task', taskType: 'design.autoplan', status: 'succeeded', result,
      target: { target_sha256: 'c'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.equal(nodes.get('task-conclusion').textContent,
      '受限原生飞线对候选已通过独立网格复核（不是整板完成）');
    assert.match(nodes.get('routing-ir-result').textContent, /仅覆盖原生飞线 2 对/);
    assert.ok(nodes.get('routing-ir-result').textContent.includes('选定飞线对铜接触复核 pass 2/2'));
    assert.match(nodes.get('routing-ir-result').textContent, /未写入 EDA，未运行原生 DRC/);
    assert.match(nodes.get('routing-ir-result').textContent, /重试 3 个网格 · 选择 0.25/);
    assert.match(nodes.get('routing-ir-result').textContent, /选中估算 过孔 1 · 线长 4\.125 mm · 转弯 2/);
    assert.match(nodes.get('task-conclusion-note').textContent, /独立网格复核不是原生 DRC/);
    assert.equal(nodes.get('export-routing-ir-report').disabled, false);

    const duplicatePairResult = { ...result, copper_connectivity_verification: {
      ...result.copper_connectivity_verification,
      pairs: [pairVerification(pairOne), pairVerification(pairOne)],
    } };
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'incremental-route-task', taskType: 'design.autoplan', status: 'succeeded',
      result: duplicatePairResult, target: { target_sha256: 'c'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.ok(nodes.get('routing-ir-result').textContent.includes('选定飞线对铜接触复核 incomplete 2/2'));
    assert.match(nodes.get('routing-ir-result').textContent, /部分或失败/);
    assert.doesNotMatch(nodes.get('task-conclusion').textContent, /候选已通过/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);

    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'incremental-route-task', taskType: 'design.autoplan', status: 'succeeded',
      result: { ...result, selected_trial_index: 0 },
      target: { target_sha256: 'c'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /选择 无通过候选/);
    assert.doesNotMatch(nodes.get('task-conclusion').textContent, /候选已通过/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);

    const mismatchedTrialResult = { ...result, grid_retry: { ...result.grid_retry,
      trials: result.grid_retry.trials.map((trial, index) => index === 1
        ? { ...trial, result: { ...trial.result, candidate_operations: [] } } : trial),
    } };
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'incremental-route-task', taskType: 'design.autoplan', status: 'succeeded',
      result: mismatchedTrialResult,
      target: { target_sha256: 'c'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /选择 无通过候选/);
    assert.doesNotMatch(nodes.get('task-conclusion').textContent, /候选已通过/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);

    const mismatchedTrialCopperResult = { ...result, grid_retry: { ...result.grid_retry,
      trials: result.grid_retry.trials.map((trial, index) => index === 1
        ? { ...trial, result: { ...trial.result, copper_connectivity_verification: {
          ...result.copper_connectivity_verification, status: 'unknown', pairs: [],
        } } } : trial),
    } };
    renderTaskState({ ready: true, storageAvailable: true, busy: false, error: null, active: {
      taskId: 'incremental-route-task', taskType: 'design.autoplan', status: 'succeeded',
      result: mismatchedTrialCopperResult,
      target: { target_sha256: 'c'.repeat(64) }, events: [], lastSequence: 1,
    } });
    assert.match(nodes.get('routing-ir-result').textContent, /选择 无通过候选/);
    assert.doesNotMatch(nodes.get('task-conclusion').textContent, /候选已通过/);
    assert.equal(nodes.get('build-design-apply-plan').disabled, true);
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});

test('native declaration capture compares the same Board without exporting raw identities', async () => {
  const html = readFileSync(new URL('./index.html', import.meta.url), 'utf8');
  const nodes = new Map([...html.matchAll(/\bid="([^"]+)"/g)].map(match => [match[1], new Element()]));
  const previousDocument = globalThis.document;
  const previousEda = globalThis.eda;
  let focused = { uuid: 'native-pcb', documentType: 3, parentProjectUuid: 'native-project' };
  const netlistFile = value => {
    const bytes = new TextEncoder().encode(JSON.stringify(value));
    return { size: bytes.byteLength, async arrayBuffer() { return bytes.buffer; } };
  };
  const pcbNetlist = { projectId: 'native-project', components: { pcb: {
    props: { Designator: 'U1' }, pinInfoMap: { one: { number: '1', net: 'GND' }, two: { number: '2', net: 'GND' } },
  } } };
  const schematicNetlist = { projectId: 'native-project', components: { schematic: {
    props: { 'Unique ID': 'native-component-id', Designator: 'U1' },
    pinInfoMap: { one: { number: '1', net: 'VCC' }, two: { number: '2', net: 'GND' } },
  } } };
  const pin = (number, primitiveId) => ({
    getState_PrimitiveId() { return primitiveId; }, getState_PinNumber() { return number; },
    getState_PinName() { return `P${number}`; }, getState_NoConnected() { return false; },
  });
  const component = {
    getState_PrimitiveId() { return 'native-component'; }, getState_UniqueId() { return 'native-component-id'; },
    getState_Designator() { return 'U1'; }, getState_Name() { return 'MCU'; },
    async getAllPins() { return [pin('1', 'native-pin-1'), pin('2', 'native-pin-2')]; },
  };
  const api = {
    dmt_Project: { async getCurrentProjectInfo() { return { uuid: 'native-project', name: 'native-project', friendlyName: 'Native Fixture' }; } },
    dmt_SelectControl: { async getCurrentDocumentInfo() { return focused; } },
    dmt_Board: { async getAllBoardsInfo() { return [{ name: 'Native Board', parentProjectUuid: 'native-project',
      schematic: { uuid: 'native-schematic', page: [{ uuid: 'native-schematic-page' }] },
      pcb: { uuid: 'native-pcb' } }]; } },
    pcb_PrimitiveComponent: { async getAll() { return [component]; } },
    pcb_PrimitivePad: { async getAll() { return []; } },
    pcb_Net: { async getAllNets() { return [{ net: 'VCC', length: 0 }, { net: 'GND', length: 0 }]; } },
    pcb_Drc: { async getAllDifferentialPairs() { return []; } },
    pcb_ManufactureData: { async getNetlistFile() { return netlistFile(pcbNetlist); } },
    sch_PrimitiveComponent: { async getAll() { return [{
      getState_PrimitiveId() { return 'native-component'; }, getState_UniqueId() { return 'native-component-id'; },
      getState_Designator() { return 'U1'; }, async getAllPins() { return [pin('1', 'native-pin-1'), pin('2', 'native-pin-2')]; },
    }]; } },
    sch_Net: { async getCurrentProjectAllNets() { return [{ schematicUuid: 'native-schematic', nets: [
      { net: 'VCC', wires: [{ pageUuid: 'native-schematic-page' }] },
      { net: 'GND', wires: [{ pageUuid: 'native-schematic-page' }] },
    ] }]; } },
    sch_ManufactureData: { async getNetlistFile() { return netlistFile(schematicNetlist); } },
  };
  globalThis.document = panelDocument(nodes);
  globalThis.eda = api;
  try {
    await import('./panel.js?native-netlist-pair');
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    await nodes.get('capture-native-netlist').click();
    assert.match(nodes.get('native-netlist-compare-status').textContent, /PCB原生网表已仅保存在当前面板内存/);
    focused = { uuid: 'native-schematic-page', documentType: 1, parentProjectUuid: 'native-project' };
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    await nodes.get('capture-native-netlist').click();
    assert.equal(nodes.get('compare-native-netlists').disabled, false);
    await nodes.get('compare-native-netlists').click();
    assert.match(nodes.get('native-netlist-compare-status').textContent, /overall unknown/);
    assert.match(nodes.get('native-netlist-compare-status').textContent, /Net 分配差异 1/);
    assert.doesNotMatch(nodes.get('native-netlist-compare-status').textContent, /native-project|native-schematic|native-pcb|PRIVATE|U1|VCC|GND/);
    focused = { uuid: 'other-document', documentType: 3, parentProjectUuid: 'native-project' };
    await nodes.get('compare-native-netlists').click();
    assert.match(nodes.get('native-netlist-compare-status').textContent, /原生网表比较失败/);
    focused = { uuid: 'native-pcb', documentType: 3, parentProjectUuid: 'native-project' };
    await nodes.get('refresh').click();
    await waitFor(() => nodes.get('runtime-state').textContent === '已读取');
    assert.equal(nodes.get('compare-native-netlists').disabled, true,
      'Refreshing the PCB invalidates its earlier native netlist capture and comparison.');
    assert.match(nodes.get('native-netlist-compare-status').textContent, /对应旧网表已失效/);
    await new Promise(resolve => setTimeout(resolve, 40));
  } finally {
    globalThis.document = previousDocument;
    globalThis.eda = previousEda;
  }
});
