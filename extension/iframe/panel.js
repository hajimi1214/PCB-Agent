import extensionManifest from '../extension.json' with { type: 'json' };

globalThis.__pcbAgentPanelBooted = true;
import { captureCurrentScope, preflightCurrentScope } from './capture.js';
import { canonicalJson, KernelConnection, sha256Hex, targetForSnapshot } from './ipc.js';
import { createStorageModelTaskStore, ModelValidationTasks, isFinishedTask,
  taskConnectionRecoveryMessage } from './tasks.js';
import { createPcbPreview } from './preview.js';
import { renderAutodesignPreview } from './autodesign-preview.js';
import { buildAutodesignReview, buildRepairCandidateReviewPackage,
  inspectRepairCandidateReviewPackage } from './autodesign-review.js';
import { createBoardOutlinePreview } from './board-outline-preview.js';
import { buildCapturedBoardOutlineAreaInputs } from './board-outline-area.js';
import { buildCapturePcbIrV1 } from './pcb-ir.js';
import { compareDrcRuns, runPcbDrc } from './drc.js';
import { readPcbRatlines } from './ratlines.js';
import { buildNativeRoutingRequest, cancelNativeRouting, getNativeRoutingStatus,
  nativeRoutingSaveEligible, startNativeRouting } from './native-routing.js';
import { buildRatlineRoutingPairs, ratlineRowsSignature, resolveRatlineEndpointSelection } from './ratline-endpoint-selection.js';
import { createGeometryPreview } from './geometry-preview.js';
import { createInventoryFilter } from './inventory-filter.js';
import { compareNetNameInventories } from './net-name-compare.js';
import { buildNetNameComparisonCsv } from './net-name-compare-csv.js';
import { buildComponentInventoryCsv } from './component-inventory-csv.js';
import { buildBoardInventoryCsv } from './board-inventory-csv.js';
import { buildTaskInventoryCsv } from './task-inventory-csv.js';
import { buildFootprintPadCsv } from './footprint-pad-csv.js';
import { buildFootprintPadMatches } from './footprint-pad-match.js';
import { buildFootprintPadMatchCsv } from './footprint-pad-match-csv.js';
import { createFootprintPreview } from './footprint-preview.js';
import { buildSchematicPinNetCsv } from './schematic-pin-net-csv.js';
import { buildSchematicNcCsv } from './schematic-nc-csv.js';
import { buildComponentRollup } from './component-rollup.js';
import { buildComponentRollupCsv } from './component-rollup-csv.js';
import { buildPinPadCandidateReport } from './pin-pad-candidates.js';
import { buildPinPadCandidateCsv } from './pin-pad-candidate-csv.js';
import { comparePcbComponentSnapshots } from './component-snapshot-diff.js';
import { buildComponentSnapshotDiffCsv } from './component-snapshot-diff-csv.js';
import { downloadSchematicBom } from './bom-export.js';
import { buildFreeroutingImportGuardPlan, decodeCandidateSes, downloadCandidateSes, encodeDsnFile,
  verifyFreeroutingImportReadback } from './freerouting-candidate.js';
import { buildBomCaptureCoverageCsv } from './bom-capture-coverage.js';
import { compareFootprintPadDefinitions } from './bom-footprint-compare.js';
import { buildBomCostCsv } from './bom-cost-csv.js';
import { buildBomCostInputCsv, parseBomCostInputCsv } from './bom-cost-input-csv.js';
import { buildStackupLayerCrosswalk } from './stackup-layer-crosswalk.js';
import { buildStackupLayerCrosswalkCsv } from './stackup-layer-crosswalk-csv.js';
import { buildCandidateReselectionBaseline, buildCandidateReselectionFailureReview,
  buildCandidateReselectionReview, buildCandidateReviewAudit,
  buildDesignApplyPlan, buildIncrementalRatlineApplyPlan, buildRoutingApplyPlan, candidateReselectionReviewReceipt,
  createDesignApplyController, createOfficialEdaWriteHost, inspectDesignApplyDryRunPackage,
  serializeDesignApplyPlanDryRun } from './design-apply.js';
import { bindIsolatedCopyToTarget, createIsolatedLocalCopy, inspectIsolatedCopyPreflight, isTrustedIsolatedCopyBinding,
  registerIsolatedCopy, requestEdaConfirmation, restoreIsolatedCopyFromRegistration } from './isolated-copy.js';
import { buildSourceFormatRecoveryState } from './import-source.js';
import { buildImportRecoveryDiagnosticReceipt, IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA,
  inspectImportRecoveryDiagnosticExport, inspectImportRecoveryDiagnosticReceipt, normalizeImportRecoveryState,
  transitionImportRecovery } from './import-recovery.js';
import { createNativeWritebackGuard } from './native-writeback-guard.js';
import { classifyNetlistGate, netlistGateMessage } from './netlist-gate.js';
import { bindNativeNetlistComparisonTarget, compareNativeNetlists,
  proveNativeNetlistCaptureCoverage } from './native-netlist-compare.js';
import { buildProductionGate } from './production-gate.js';
import { buildDesignInputPreflight, designInputPreflightMessage } from './design-input-preflight.js';
import { buildDesignWorkflowSummary, formatDesignWorkflowSummary } from './design-workflow-summary.js';
import { buildHostPreflight, hostApiHandshakeTransition, resolveHostApiHandshake,
  summarizeChunkedIpcCapability } from './host-preflight.js';
import { createPendingReopenReceipt, persistPendingReopenReceipt, restorePendingReopenReceipt,
  persistWritebackSummary, restoreWritebackSummary, safeReopenSummary, safeWritebackSummary } from './independent-reopen.js';
import { createSchematicLayoutBoard } from './schematic-layout.js';

const byId = id => document.getElementById(id);
const boardOutlinePreview = createBoardOutlinePreview({
  svg: byId('board-outline-preview'), status: byId('board-outline-preview-status'),
});
const outlineAreaUnit = byId('outline-area-unit');
const outlineAreaSource = byId('outline-area-source');
const loadOutlineAreaButton = byId('load-outline-area');
let capturedOutlineAreaSelection = null;
const refreshButton = byId('refresh');
const inventory = byId('inventory');
const inventoryFilterInput = byId('inventory-filter');
const boardInventoryFilter = byId('board-inventory-filter');
const boardInventoryFilterStatus = byId('board-inventory-filter-status');
const inventoryFilter = createInventoryFilter({
  input: inventoryFilterInput, container: inventory, status: byId('inventory-filter-status'),
});
const netPadFilter = byId('net-pad-filter');
const exportIrButton = byId('export-ir');
const exportAnalysisReportButton = byId('export-analysis-report');
const copperPrimitiveFilter = byId('copper-primitive-filter');
const netFilter = byId('net-filter');
const stageSchematicPinPadButton = byId('stage-schematic-pin-pad');
const buildPinPadCandidatesButton = byId('build-pin-pad-candidates');
const exportPinPadCandidatesCsvButton = byId('export-pin-pad-candidates-csv');
const pinPadCandidateFilterInput = byId('pin-pad-candidate-filter');
const pinPadCandidateStatusFilter = byId('pin-pad-candidate-status-filter');
const pinPadCandidateFilterStatus = byId('pin-pad-candidate-filter-status');
const kernelOrigin = globalThis.location?.origin;
byId('kernel-origin').textContent = typeof kernelOrigin === 'string' && kernelOrigin.length > 0
  ? kernelOrigin : '未知';
async function copyKernelOrigin() {
  const message = byId('kernel-origin-copy-message');
  const clipboard = globalThis.navigator?.clipboard;
  if (typeof kernelOrigin !== 'string' || kernelOrigin.length === 0 || kernelOrigin === 'null') {
    message.textContent = kernelOrigin === 'null'
      ? '当前 IFrame Origin 为 null，内核不接受不透明来源；无法复制为可用白名单值。'
      : '当前 IFrame Origin 不可用；请检查上方显示。';
    return;
  }
  if (typeof clipboard?.writeText !== 'function') {
    message.textContent = '剪贴板 API 不可用；请选中上方 Origin 文本手动复制。';
    return;
  }
  try {
    await clipboard.writeText(kernelOrigin);
    message.textContent = '已复制当前 IFrame Origin。';
  } catch {
    message.textContent = '无法写入剪贴板；请选中上方 Origin 文本手动复制。';
  }
}
const runPcbDrcButton = byId('run-pcb-drc');
const readPcbRatlinesButton = byId('read-pcb-ratlines');
const runNativeRoutingButton = byId('run-native-routing');
const cancelNativeRoutingButton = byId('cancel-native-routing');
const exportRatlinesButton = byId('export-ratlines');
const exportRatlinesCsvButton = byId('export-ratlines-csv');
const ratlineFilter = byId('ratline-filter');
const clearRatlineFilterButton = byId('clear-ratline-filter');
const drcFilter = byId('drc-filter');
const drcCopperOnly = byId('drc-copper-only');
const selectFilteredDrcObjectsButton = byId('select-filtered-drc-objects');
const drcBulkSelectionStatus = byId('drc-bulk-selection-status');
const MAX_DRC_BULK_SELECTION_IDS = 50;
const exportDrcButton = byId('export-drc');
const exportDrcCsvButton = byId('export-drc-csv');
const exportFilteredDrcCsvButton = byId('export-filtered-drc-csv');
const exportPadNetCsvButton = byId('export-pad-net-csv');
const exportNetInventoryCsvButton = byId('export-net-inventory-csv');
const exportComponentInventoryCsvButton = byId('export-component-inventory-csv');
const exportFootprintPadCsvButton = byId('export-footprint-pad-csv');
const exportFootprintPadMatchesCsvButton = byId('export-footprint-pad-matches-csv');
const exportComponentRollupCsvButton = byId('export-component-rollup-csv');
const exportSchematicPinNetCsvButton = byId('export-schematic-pin-net-csv');
const exportSchematicNcCsvButton = byId('export-schematic-nc-csv');
const exportSchematicBomButton = byId('export-schematic-bom');
const schematicBomFormat = byId('schematic-bom-format');
const exportBomCaptureCoverageButton = byId('export-bom-capture-coverage');
const captureBomCostInputButton = byId('capture-bom-cost-input');
const submitBomCostButton = byId('submit-bom-cost');
const submitManufacturingCostButton = byId('submit-manufacturing-cost');
const manufacturingCostInput = byId('manufacturing-cost-input');
const exportBomCostInputCsvButton = byId('export-bom-cost-input-csv');
const importBomCostInputCsvButton = byId('import-bom-cost-input-csv');
const bomCostInputCsvFile = byId('bom-cost-input-csv-file');
const bomCostInputExportStatus = byId('bom-cost-input-export-status');
const bomCostInput = byId('bom-cost-input');
const bomBudgetCurrencyInput = byId('bom-budget-currency');
const bomBudgetAmountInput = byId('bom-budget-amount');
const bomPreferredBrandsInput = byId('bom-preferred-brands');
const searchBomCandidateButton = byId('search-bom-candidate');
const loadMoreBomCandidateButton = byId('load-more-bom-candidates');
const bomCandidateReferenceInput = byId('bom-candidate-reference');
const bomCandidateLcscInput = byId('bom-candidate-lcsc-id');
const bomCandidateManualPartNumberInput = byId('bom-candidate-manual-part-number');
const addBomManualCandidateButton = byId('add-bom-manual-candidate');
const bomCandidateRemovePartNumberInput = byId('bom-candidate-remove-part-number');
const removeBomCandidateButton = byId('remove-bom-candidate');
const bomCandidateResults = byId('bom-candidate-results');
const bomPriceReferenceInput = byId('bom-price-reference');
const bomPricePartNumberInput = byId('bom-price-part-number');
const bomPriceStatusInput = byId('bom-price-status');
const bomPriceCurrencyInput = byId('bom-price-currency');
const bomPriceTierInput = byId('bom-price-tier');
const bomPriceUnitInput = byId('bom-price-unit');
const bomPriceSourceInput = byId('bom-price-source');
const bomPriceUpdatedInput = byId('bom-price-updated');
const bomSupplyStockInput = byId('bom-supply-stock');
const bomSupplyLeadTimeInput = byId('bom-supply-lead-time');
const bomManufacturingDifficultyInput = byId('bom-manufacturing-difficulty');
const applyBomPriceButton = byId('apply-bom-price');
const removeBomPriceTierButton = byId('remove-bom-price-tier');
const bomCompatibilityControls = {
  electrical_compatible: byId('bom-compat-electrical'),
  package_compatible: byId('bom-compat-package'),
  temperature_ok: byId('bom-compat-temperature'),
  power_ok: byId('bom-compat-power'),
  manufacturing_ok: byId('bom-compat-manufacturing'),
};
const bomCompatibilityReferenceInput = byId('bom-compat-reference');
const bomCompatibilityPartNumberInput = byId('bom-compat-part-number');
const applyBomCompatibilityButton = byId('apply-bom-compatibility');
const bomCandidateBrandReferenceInput = byId('bom-candidate-brand-reference');
const bomCandidateBrandPartNumberInput = byId('bom-candidate-brand-part-number');
const bomCandidateBrandInput = byId('bom-candidate-brand');
const applyBomCandidateBrandButton = byId('apply-bom-candidate-brand');
const exportBomCostCsvButton = byId('export-bom-cost-csv');
const bomCostExportMessage = byId('bom-cost-export-message');
const exportLayerInventoryCsvButton = byId('export-layer-inventory-csv');
const exportBoardInventoryCsvButton = byId('export-board-inventory-csv');
const exportPhysicalStackupCsvButton = byId('export-physical-stackup-csv');
const exportStackupLayerCrosswalkCsvButton = byId('export-stackup-layer-crosswalk-csv');
const exportCopperPrimitivesCsvButton = byId('export-copper-primitives-csv');
const constraintRegionFilter = byId('constraint-region-filter');
const exportConstraintRegionsCsvButton = byId('export-constraint-regions-csv');
const compareNetNamesButton = byId('compare-net-names');
const exportNetNameComparisonCsvButton = byId('export-net-name-comparison-csv');
const submitGeometryButton = byId('submit-geometry');
const submitAutodesignButton = byId('submit-autodesign');
const submitIncrementalRouteButton = byId('submit-incremental-route');
const submitRoutingIrButton = byId('submit-routing-ir');
const submitRoutingIrRetryButton = byId('submit-routing-ir-retry');
const submitFreeroutingCandidateButton = byId('submit-freerouting-candidate');
const downloadFreeroutingCandidateButton = byId('download-freerouting-candidate');
const applyFreeroutingCandidateButton = byId('apply-freerouting-candidate');
const freeroutingCandidateStatus = byId('freerouting-candidate-status');
const routingIrGridPitch = byId('routing-ir-grid-pitch');
const routingIrObjectiveProfile = byId('routing-ir-objective-profile');
const routingIrRetryPitches = byId('routing-ir-retry-pitches');
const routingIrRules = byId('routing-ir-rules');
const routingIrTraceHintFile = byId('routing-ir-trace-hint-file');
const loadRoutingIrTraceHintsButton = byId('load-routing-ir-trace-hints');
const routingIrDifferentialPairRules = byId('routing-ir-differential-pair-rules');
const routingIrRatlineOnly = byId('routing-ir-ratline-only');
const exportRoutingIrReportButton = byId('export-routing-ir-report');
const autodesignInput = byId('autodesign-input');
const autodesignGridPitch = byId('autodesign-grid-pitch');
const autodesignViaBudget = byId('autodesign-via-budget');
const autodesignAllowedLayers = byId('autodesign-allowed-layers');
const prepareAutodesignInputButton = byId('prepare-autodesign-input');
const autodesignResultFile = byId('autodesign-result-file');
const exportAutodesignReviewButton = byId('export-autodesign-review');
const exportRepairCandidatePackageButton = byId('export-repair-candidate-package');
const recomputeAutodesignPreviewCandidateButton = byId('recompute-autodesign-preview-candidate');
const acceptCandidateReselectionButton = byId('accept-candidate-reselection');
const rejectCandidateReselectionButton = byId('reject-candidate-reselection');
const exportCandidateReselectionReviewButton = byId('export-candidate-reselection-review');
const rerunDefaultAfterReselectionButton = byId('rerun-default-after-reselection');
const exportDesignReportButton = byId('export-design-report');
const buildDesignApplyPlanButton = byId('build-design-apply-plan');
const exportDesignApplyPlanButton = byId('export-design-apply-plan');
const designApplyDryRunFileInput = byId('design-apply-dry-run-file');
const inspectDesignApplyDryRunButton = byId('inspect-design-apply-dry-run');
const applyDesignCandidateButton = byId('apply-design-candidate');
const prepareIsolatedCopyButton = byId('prepare-isolated-copy');
const checkIsolatedCopyButton = byId('check-isolated-copy');
const createLayoutBoardButton = byId('create-layout-board');
const retryDesignRepairButton = byId('retry-design-repair');
const designRepairProposalSelect = byId('design-repair-proposal');
const acceptDesignRepairPreviewButton = byId('accept-design-repair-preview');
const designRepairPreviewOutput = byId('design-repair-preview');
const geometryModeSelect = byId('geometry-mode');
const geometryTrackASelect = byId('geometry-track-a');
const geometryTrackBSelect = byId('geometry-track-b');
const geometryPointASelect = byId('geometry-point-a');
const geometryPointBSelect = byId('geometry-point-b');
const loadCapturedTracksButton = byId('load-captured-tracks');
const geometryPreview = createGeometryPreview({ svg: byId('geometry-preview'), status: byId('geometry-preview-status') });
const geometryAreaHelp = '面积试算使用 operation:"area"、context 和 polygon:{kind:"polygon",outer:[["0","0"],["10","0"],["10","10"],["0","10"]],holes:[]}；坐标使用十进制字符串，无需 precision 或 A/B。';
byId('geometry-input').setAttribute('title', geometryAreaHelp);
byId('geometry-result').textContent = `编辑输入并连接内核后运行。${geometryAreaHelp}`;

const pcbPreview = createPcbPreview({
  svg: byId('pcb-preview'),
  status: byId('pcb-preview-status'),
  details: byId('pcb-preview-details'),
});
let lastSnapshot = null;
let preferredBrandsEdited = false;
let lastSuccessfulPcbSnapshot = null;
let lastSuccessfulPcbCapturedAt = null;
let lastSnapshotCapturedAt = null;
let lastSnapshotTarget = null;
let routingIrDifferentialPairRulesBoundSnapshot = null;
let routingIrTraceHintBundle = null;
let routingIrTraceHintBundleSha256 = null;
const footprintRenderObjectUrls = new Set();
let snapshotTargetGeneration = 0;
let currentCopperPrimitives;
let currentCopperPrimitiveDocument = null;
let currentCopperPrimitiveSelectionRows = null;
let currentNets;
let currentNetStatistic;
let currentNetPads = [];
let currentNetComponents = [];
let currentNetPins = [];
let currentPhysicalPadCoverage = null;
let currentLogicalPinCoverage = null;
let currentExplicitNoConnectCoverage = null;
let currentNetDocument = null;
let currentNetCopperPrimitives = null;
let selectedNetName = null;
let netNameComparisonRunning = false;
let currentNetNameComparison = null;
let currentNetNameComparisonSnapshot = null;
let currentNetNameComparisonAt = null;
let currentDrcResult = null;
let currentDrcSnapshot = null;
let currentDrcSequence = null;
let lastCompleteDrcRun = null;
let currentNetlistGate = null;
let capturedSchematicNativeNetlist = null;
let capturedPcbNativeNetlist = null;
let currentNativeNetlistComparison = null;
let netlistGateEvidenceSequence = 0;
let nativeNetlistCaptureRunning = false;
let nativeNetlistComparisonRunning = false;
let nativeNetlistCaptureGeneration = 0;
let nativeNetlistComparisonGeneration = 0;
let currentDesignInputPreflight = null;
let currentRatlineExport = null;
let currentRatlineSnapshot = null;
let nativeRoutingRunning = false;
let nativeRoutingJobId = null;
let nativeRoutingTarget = null;
let nativeRoutingGuard = null;
let nativeRoutingGuardHandle = null;
let nativeRoutingCancelRequested = false;
let nativeRoutingOutcomeUnknown = false;
let nativeRoutingRecoveryStored = false;
let nativeRoutingRecoveryGeneration = 0;
let nativeRoutingRecoveryTargetSha256 = null;
let freeroutingCandidateApplyInProgress = false;
let freeroutingCandidatePreflightPending = false;
let currentTaskReceipt = null;
let currentTaskInventory = null;
let currentGeometryRun = null;
let currentAutodesignResult = null;
let currentAutodesignResultSource = null;
let autodesignPreviewResult = null;
let previewedAutodesignCandidateId = null;
let candidateReselectionBaseline = null;
let currentCandidateReselectionReview = null;
let currentDesignApplyPlan = null;
let currentDesignApplyReceipt = null;
let currentIndependentReopenReceipt = null;
let trustedIsolatedCopy = null;
let trustedIsolatedBinding = null;
let isolatedCopyRegistrationReady = false;
let isolatedCopyInProgress = false;
let isolatedCopyOutcomeUnknown = false;
let isolatedCopyRecoveryState = null;
let layoutBoardInProgress = false;
let designWriteOutcomeUnknown = false;
let designWriteGuardError = null;
let designWriteGuardProbeKey = null;
let designWriteGuardProbeState = 'idle';
let designWriteGuardProbeGeneration = 0;
let currentAutodesignResultTaskId = null;
let currentRoutingIrResult = null;
let currentRoutingIrResultTaskId = null;
let routingObjectiveRunContextByTaskId = new Map();
let routingObjectiveComparisonsByContext = new Map();
let routingObjectiveTargetSha = null;
let currentDesignRepairResult = null;
let currentDesignRepairPreview = null;
let currentDesignRepairAdoption = null;
let currentRepairRecomputeContext = null;
const autodesignInputsByTaskId = new Map();
let pendingAutodesignResubmission = null;
let trustedAutodesignTaskId = null;
let invalidatedAutodesignTaskId = null;
let lastAutodesignDraftRuleFacts = null;
let incrementalLockedRouteTaskId = null;
let currentBomCostResult = null;
let currentManufacturingCostResult = null;
let currentManufacturingCostTaskId = null;
let selectedRatlineNet = null;
let drcRunning = false;
let drcBulkSelectionRunning = false;
let copperBulkSelectionRunning = false;
let schematicBomExportRunning = false;
let bomCandidateSearchRunning = false;
let currentBomCandidateSearch = null;
let ratlinesRunning = false;
let selectedDrcRule = null;
let kernel = null;
let kernelState = 'disconnected';
let currentHostDiagnostics = null;
let currentHostApiHandshake = { status: 'unknown', reason: 'host_api_handshake_unavailable' };
let hostApiRecaptureRequired = false;
let modelTasks = null;
let taskAutoRefreshTimer = null;
let taskAutoRefreshId = null;
let taskAutoRefreshCount = 0;
let currentPcbIr = null;
let currentPcbIrTargetSha256 = null;
let capturedGeometryTrackSelection = null;
let capturedGeometrySelectionDirty = false;
let candidateSchematicSnapshot = null;
let candidateSchematicTarget = null;
let candidateSchematicCapturedAt = null;
let currentPinPadCandidateReport = null;
let footprintPadFilterSequence = 0;
let currentComponentSnapshotDiff = null;
let currentComponentSnapshotDiffMetadata = null;

function showMessage(text, tone = 'neutral') {
  byId('message').textContent = text;
  const state = byId('runtime-state');
  state.textContent = tone === 'good' ? '已读取' : tone === 'bad' ? '读取失败' : '等待读取';
  state.className = `pill ${tone}`;
}

function setKernelState(state, message) {
  kernelState = state;
  if (state !== 'connected') {
    const previousHandshake = currentHostApiHandshake;
    currentHostApiHandshake = { status: 'unknown', reason: 'host_api_handshake_unavailable' };
    if (previousHandshake.status === 'compatible') {
      invalidateHostBoundState('本机内核连接已断开；当前捕获、候选和写回计划已清除。重新认证并检查宿主版本后再读取。');
    }
  }
  byId('pairing-token').disabled = state !== 'disconnected';
  byId('probe-kernel').disabled = state !== 'disconnected';
  byId('connect-kernel').disabled = state !== 'disconnected';
  byId('disconnect-kernel').disabled = state === 'disconnected';
  const badge = byId('kernel-state');
  badge.textContent = state === 'connected' ? '已认证' : state === 'connecting' ? '连接中' : '未连接';
  badge.className = `pill ${state === 'connected' ? 'good' : state === 'connecting' ? 'neutral' : state === 'disconnected' ? 'bad' : 'neutral'}`;
  byId('kernel-message').textContent = message;
  byId('query-eda-cli-status').disabled = state !== 'connected';
  byId('query-cli-extension-status').disabled = state !== 'connected';
  byId('query-cli-capabilities').disabled = state !== 'connected';
  byId('run-host-diagnostics').disabled = false;
  if (state !== 'connected') {
    currentHostDiagnostics = null;
    byId('export-host-diagnostics').disabled = true;
    byId('host-diagnostics-result').textContent = '尚未运行';
    byId('host-diagnostics-message').textContent = '宿主 API 版本状态已清除；IFrame 只读捕获可用，但候选资格与隔离写入需重新认证并核对版本。';
  }
  if (state !== 'connected') {
    clearEdaCliStatus();
    byId('eda-cli-status-message').textContent = '连接本地内核后可查询；CLI 状态未知，且不证明当前 IFrame 与工程身份绑定。';
    clearCliExtensionStatus();
    clearCliCapabilities();
  }
  updateHostApiControls();
  updateDesignApplyControls();
  updateIsolatedCopyControls();
  refreshHostPreflightStatus();
}

function refreshHostPreflightStatus() {
  const diagnostics = currentHostDiagnostics;
  const hostTransport = summarizeHostTransport(globalThis.eda, kernel);
  const preflight = buildHostPreflight({
    hostTransport,
    capture: diagnostics?.current_project_capture,
    runMode: diagnostics?.run_mode,
    cli: diagnostics?.cli,
    extension: diagnostics?.extension_registry,
  });
  byId('host-preflight-status').textContent = hostPreflightMessage(preflight);
}

function kernelStateChanged(state, message) {
  setKernelState(state, message);
  if (modelTasks) renderTaskState({ busy: modelTasks.busy, active: modelTasks.active, error: modelTasks.error });
}

function textFact(fact, formatter = value => String(value)) {
  if (fact?.status !== 'observed') return '未知';
  return formatter(fact.value);
}

function nativeNetLengthJson(fact) {
  if (fact?.status !== 'observed') return '未知';
  const value = fact.value;
  if (!(value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value)))) {
    return '未知';
  }
  const json = JSON.stringify(value);
  return typeof json === 'string' && json.length <= 128 ? json : '未知';
}

function countFact(fact) {
  return textFact(fact, value => String(value.count));
}

function setCount(id, scopeId, fact) {
  byId(id).textContent = countFact(fact);
  byId(scopeId).textContent = fact?.status === 'observed'
    ? fact.value.scope.replaceAll('_', ' ')
    : fact?.reason || 'unknown';
}

function addCell(row, label, fact, formatter) {
  const cell = document.createElement('div');
  cell.className = 'inventory-cell';
  const caption = document.createElement('span');
  caption.className = 'inventory-label';
  caption.textContent = label;
  const value = document.createElement('span');
  value.textContent = textFact(fact, formatter);
  if (fact?.status !== 'observed') value.title = fact?.reason || '未观测';
  row.append(caption, value);
}

function formatPin(pin) {
  const number = textFact(pin.number, value => value);
  const pinName = textFact(pin.name, value => value);
  const nc = pin.noConnect?.status === 'observed' ? (pin.noConnect.value ? ' · NC' : '') : ' · NC 未知';
  const net = pin.net?.status === 'observed'
    ? typeof pin.net.value === 'string' && pin.net.value.length > 0
      ? ` · Net ${pin.net.value}` : pin.net.value === null ? ' · 未连接（网表）' : ' · Net 未知（网表值无效）'
    : ` · Net 未知${pin.net?.reason ? `（${pin.net.reason}）` : ''}`;
  const differentialPairClass = pin.differentialPairClass?.status === 'observed' &&
    typeof pin.differentialPairClass.value === 'string' && pin.differentialPairClass.value.trim()
    ? ` · 差分对类 ${pin.differentialPairClass.value}` : '';
  return `${number}${pinName !== '未知' ? ` ${pinName}` : ''}${nc}${net}${differentialPairClass}`;
}

function appendSchematicPinCrossProbe(container, pin, netName) {
  const snapshot = lastSnapshot;
  const primitiveId = pin?.primitiveId?.status === 'observed' ? pin.primitiveId.value : null;
  const designator = pin?.designator?.status === 'observed' ? pin.designator.value : null;
  const number = pin?.number?.status === 'observed' ? pin.number.value : null;
  const key = typeof designator === 'string' && designator && typeof number === 'string' && number
    ? `${designator}_${number}` : null;
  const matches = key ? currentNetPins.filter(candidate =>
    candidate?.designator?.status === 'observed' && candidate.designator.value === designator &&
    candidate?.number?.status === 'observed' && candidate.number.value === number) : [];
  const api = globalThis.eda?.sch_SelectControl;
  if (!key || matches.length !== 1 || typeof primitiveId !== 'string' || !primitiveId ||
    currentNetPins.filter(candidate => candidate?.primitiveId?.status === 'observed' &&
      candidate.primitiveId.value === primitiveId).length !== 1 ||
    pin?.net?.status !== 'observed' || pin.net.value !== netName ||
    snapshot?.status !== 'observed' || snapshot?.project?.status !== 'observed' ||
    snapshot?.currentDocument?.status !== 'observed' || snapshot.currentDocument.value?.documentType !== 1 ||
    currentNetDocument !== snapshot.currentDocument ||
    typeof api?.doCrossProbeSelect !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary schematic-pin-cross-probe-action';
  button.textContent = '交叉定位此 Pin（Beta）';
  const note = document.createElement('small');
  note.className = 'message schematic-pin-cross-probe-note';
  note.textContent = '使用 EDA 原生交叉探针；可能改变选择和高亮，不修改工程。此逻辑 Pin 不代表已验证的 Pin→Pad 绑定。';
  const status = document.createElement('small');
  status.className = 'message schematic-pin-cross-probe-status';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      const [project, current] = await Promise.all([
        eda?.dmt_Project?.getCurrentProjectInfo?.(),
        eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
      ]);
      const currentPinMatches = currentNetPins.filter(candidate =>
        candidate?.primitiveId?.status === 'observed' && candidate.primitiveId.value === primitiveId &&
        candidate?.designator?.status === 'observed' && candidate.designator.value === designator &&
        candidate?.number?.status === 'observed' && candidate.number.value === number &&
        candidate?.net?.status === 'observed' && candidate.net.value === netName);
      if (lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        snapshot.currentDocument.value?.documentType !== 1 ||
        project?.uuid !== snapshot.project.value.uuid || current?.uuid !== snapshot.currentDocument.value.uuid ||
        current?.documentType !== 1 || currentPinMatches.length !== 1 ||
        currentNetPins.filter(candidate => candidate?.designator?.status === 'observed' &&
          candidate.designator.value === designator && candidate?.number?.status === 'observed' &&
          candidate.number.value === number).length !== 1) {
        status.textContent = '当前工程、原理图页或逻辑 Pin—Net 捕获已变化；请重新读取后操作。';
        return;
      }
      if (api.doCrossProbeSelect(undefined, [key], undefined, true, true) !== true) {
        status.textContent = 'EDA 原生交叉探针未接受此 Pin 定位请求。';
        return;
      }
      const selectedApi = globalThis.eda?.sch_SelectControl;
      if (typeof selectedApi?.getAllSelectedPrimitives_PrimitiveId !== 'function') {
        status.textContent = 'EDA 已接受交叉探针请求；当前 API 没有已选 Pin ID 读回，定位结果未确认。';
        return;
      }
      const selectedIds = await selectedApi.getAllSelectedPrimitives_PrimitiveId();
      const [afterProject, afterCurrent] = await Promise.all([
        eda?.dmt_Project?.getCurrentProjectInfo?.(),
        eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
      ]);
      if (lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        afterProject?.uuid !== snapshot.project.value.uuid || afterCurrent?.uuid !== snapshot.currentDocument.value.uuid ||
        afterCurrent?.documentType !== 1) {
        status.textContent = 'API 已接受交叉探针请求，但读回期间工程或原理图页已变化；结果未确认。';
        return;
      }
      status.textContent = Array.isArray(selectedIds) && selectedIds.includes(primitiveId)
        ? 'EDA 已接受交叉探针，并读回确认此 Pin 处于选中状态；实际画布定位效果仍待宿主验证。'
        : 'EDA 已接受交叉探针请求，但读回未包含此 Pin ID；定位结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `原理图 Pin 交叉定位失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  container.append(button, note, status);
}

function appendSchematicNetCrossProbe(container, netRow, netName) {
  const snapshot = lastSnapshot;
  const capturedDocument = currentNetDocument;
  const api = globalThis.eda?.sch_SelectControl;
  const matchingRows = Array.isArray(currentNets) ? currentNets.filter(row =>
    row?.name?.status === 'observed' && row.name.value === netName) : [];
  if (typeof netName !== 'string' || !netName || matchingRows.length !== 1 ||
    matchingRows[0] !== netRow || snapshot?.status !== 'observed' ||
    snapshot?.project?.status !== 'observed' || capturedDocument !== snapshot.currentDocument ||
    capturedDocument?.status !== 'observed' || capturedDocument.value?.documentType !== 1 ||
    typeof api?.doCrossProbeSelect !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary schematic-net-cross-probe-action';
  button.textContent = '交叉定位此 Net（Beta）';
  const note = document.createElement('small');
  note.className = 'message schematic-net-cross-probe-note';
  note.textContent = '使用 EDA 原生交叉探针选择并高亮此 Net；可能改变当前画布选择，不修改工程。Net 捕获可能不完整，真实宿主定位效果尚未验证。';
  const status = document.createElement('small');
  status.className = 'message schematic-net-cross-probe-status';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      const [project, current] = await Promise.all([
        eda?.dmt_Project?.getCurrentProjectInfo?.(),
        eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
      ]);
      const currentRows = Array.isArray(currentNets) ? currentNets.filter(row =>
        row?.name?.status === 'observed' && row.name.value === netName) : [];
      if (lastSnapshot !== snapshot || currentNetDocument !== capturedDocument ||
        project?.uuid !== snapshot.project.value.uuid || current?.uuid !== capturedDocument.value.uuid ||
        current?.documentType !== 1 || currentRows.length !== 1 || currentRows[0] !== netRow ||
        !Array.isArray(currentNets) || !currentNets.includes(netRow)) {
        status.textContent = '当前工程、原理图页或 Net 捕获已变化；请重新读取后操作。';
        return;
      }
      if (api.doCrossProbeSelect(undefined, undefined, [netName], true, true) !== true) {
        status.textContent = 'EDA 原生交叉探针未接受此 Net 定位请求。';
        return;
      }
      const [afterProject, afterCurrent] = await Promise.all([
        eda?.dmt_Project?.getCurrentProjectInfo?.(),
        eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
      ]);
      const afterRows = Array.isArray(currentNets) ? currentNets.filter(row =>
        row?.name?.status === 'observed' && row.name.value === netName) : [];
      if (lastSnapshot !== snapshot || currentNetDocument !== capturedDocument ||
        afterProject?.uuid !== snapshot.project.value.uuid || afterCurrent?.uuid !== capturedDocument.value.uuid ||
        afterCurrent?.documentType !== 1 || afterRows.length !== 1 || afterRows[0] !== netRow) {
        status.textContent = 'API 已接受交叉探针请求，但读回期间工程、原理图页或 Net 捕获已变化；结果未确认。';
        return;
      }
      status.textContent = `EDA 已接受对 Net “${netName}”的交叉探针选择和高亮请求；实际画布定位效果尚未通过真实宿主验证。`;
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `原理图 Net 交叉定位失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  container.append(button, note, status);
}

function appendSchematicComponentSelection(container, component) {
  const snapshot = lastSnapshot;
  const primitiveId = component?.primitiveId?.status === 'observed' ? component.primitiveId.value : null;
  const api = globalThis.eda?.sch_SelectControl;
  if (typeof primitiveId !== 'string' || !primitiveId || snapshot?.status !== 'observed' ||
    snapshot?.currentDocument?.status !== 'observed' || snapshot.currentDocument.value?.documentType !== 1 ||
    typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary schematic-component-selection-action';
  button.textContent = '在原理图中选择此器件（Beta）';
  const note = document.createElement('small');
  note.className = 'message schematic-component-selection-note';
  note.textContent = '按唯一捕获器件 ID 选择；可能替换或影响当前选择，不修改工程。真实宿主行为尚未验证。';
  const status = document.createElement('small');
  status.className = 'message schematic-component-selection-status';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      const [project, current] = await Promise.all([
        eda?.dmt_Project?.getCurrentProjectInfo?.(),
        eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
      ]);
      const currentComponents = Array.isArray(lastSnapshot?.details?.components)
        ? lastSnapshot.details.components.filter(row => row?.primitiveId?.status === 'observed' &&
          row.primitiveId.value === primitiveId) : [];
      if (lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        project?.uuid !== snapshot.project.value.uuid || current?.uuid !== snapshot.currentDocument.value.uuid ||
        current?.documentType !== 1 || currentComponents.length !== 1) {
        status.textContent = '当前工程、原理图页或器件捕获已变化；请重新读取后操作。';
        return;
      }
      if (await api.doSelectPrimitives([primitiveId]) !== true) {
        status.textContent = 'EDA 原理图选择 API 未接受此器件 ID。';
        return;
      }
      const selectedIds = await api.getAllSelectedPrimitives_PrimitiveId();
      const [afterProject, afterCurrent] = await Promise.all([
        eda?.dmt_Project?.getCurrentProjectInfo?.(),
        eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
      ]);
      const afterComponents = Array.isArray(lastSnapshot?.details?.components)
        ? lastSnapshot.details.components.filter(row => row?.primitiveId?.status === 'observed' &&
          row.primitiveId.value === primitiveId) : [];
      if (lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        afterProject?.uuid !== snapshot.project.value.uuid || afterCurrent?.uuid !== snapshot.currentDocument.value.uuid ||
        afterCurrent?.documentType !== 1 || afterComponents.length !== 1) {
        status.textContent = 'API 已接受选择请求，但读回期间工程、原理图页或器件捕获已变化；结果未确认。';
        return;
      }
      status.textContent = Array.isArray(selectedIds) && selectedIds.includes(primitiveId)
        ? '已读回确认此原理图器件处于选中状态。'
        : 'API 已接受选择请求，但选中 ID 读回未包含此器件；结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `选择原理图器件失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  container.append(button, note, status);
}

function appendExplicitNcPinDetails(container, pins, coverage, query) {
  const section = document.createElement('section');
  section.className = 'component-row schematic-nc-pin-details';
  const heading = document.createElement('h3');
  heading.textContent = '当前原理图页显式 NC Pin';
  section.append(heading);

  const note = document.createElement('p');
  note.className = 'message';
  note.textContent = '仅列出本次 API 明确标记 noConnect=true 的逻辑 Pin；范围为当前原理图页，捕获可能不完整。unknown 和 false 不推断为 NC。';
  section.append(note);

  if (!Array.isArray(pins)) {
    const unavailable = document.createElement('p');
    unavailable.className = 'empty';
    unavailable.textContent = '本次没有可展示的逻辑 Pin 明细；显式 NC 列表未知。';
    section.append(unavailable);
    container.append(section);
    return;
  }

  const explicitPins = pins.filter(pin => pin?.noConnect?.status === 'observed' && pin.noConnect.value === true);
  const reportedCount = coverage?.status === 'observed' && Number.isSafeInteger(coverage.value?.count)
    ? String(coverage.value.count) : `UNKNOWN:${coverage?.reason || 'explicit_nc_count_unavailable'}`;
  const summary = document.createElement('p');
  summary.className = 'object-list';
  summary.textContent = `本次捕获的明确 NC Pin：${explicitPins.length} 条 · API NC 数 ${reportedCount}。`;
  section.append(summary);

  const visiblePins = explicitPins.filter(pin => !query || [
    pin?.primitiveId, pin?.designator, pin?.number, pin?.name, pin?.net,
  ].some(fact => textFact(fact, value => String(value)).toLowerCase().includes(query)));
  if (visiblePins.length) {
    const rows = document.createElement('ul');
    rows.className = 'schematic-nc-pin-rows';
    for (const pin of visiblePins) {
      const row = document.createElement('li');
      row.className = 'schematic-nc-pin-row';
      const rawNet = textFact(pin?.net, value => value === null ? 'null' : String(value));
      row.textContent = `位号 ${textFact(pin?.designator)} · Pin ${textFact(pin?.number)} · Name ${textFact(pin?.name)} · Net 原值 ${rawNet} · Primitive ID ${textFact(pin?.primitiveId)}`;
      rows.append(row);
    }
    section.append(rows);
  } else {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = query
      ? '当前筛选没有匹配的已捕获显式 NC Pin。'
      : '本次捕获没有 API 明确标记为 NC 的 Pin；这不说明未捕获部分不存在 NC。';
    section.append(empty);
  }
  container.append(section);
}

function formatPad(pad) {
  const id = textFact(pad.primitiveId, value => value);
  const number = textFact(pad.number, value => value);
  const net = textFact(pad.net, value => value);
  const layer = textFact(pad.layer, value => String(value));
  return `Pad ${id} / ${number} / Net ${net} / Layer ${layer}`;
}

function padRawJson(fact) {
  if (fact?.status !== 'observed') return `UNKNOWN:${fact?.reason || 'not_observed'}`;
  let value;
  try {
    value = JSON.stringify(fact.value);
  } catch {
    return 'UNKNOWN:serialization_failed';
  }
  if (value === undefined) return 'UNKNOWN:serialization_failed';
  const bytes = new TextEncoder().encode(value);
  if (bytes.length <= 8192) return value;
  const preview = new TextDecoder().decode(bytes.subarray(0, 8192), { stream: true });
  return `${preview}… [TRUNCATED:>${8192} bytes]`;
}

function padPrimitiveLockText(fact) {
  if (fact?.status !== 'observed') return `锁定状态：UNKNOWN:${fact?.reason || 'not_observed'}`;
  if (typeof fact.value !== 'boolean') return '锁定状态：UNKNOWN:primitive_lock_not_boolean';
  return `锁定状态：${fact.value ? '已锁定' : '未锁定'}`;
}

function appendPadRawGeometry(row, pad) {
  const details = document.createElement('details');
  details.className = 'pad-raw-geometry';
  const summary = document.createElement('summary');
  summary.textContent = `Pad ${textFact(pad?.primitiveId, value => String(value))} · 原始 shape / hole`;
  const identity = document.createElement('p');
  identity.className = 'mono';
  identity.textContent = `Primitive ID：${textFact(pad?.primitiveId, value => String(value))}`;
  const shape = document.createElement('pre');
  shape.className = 'pad-raw-geometry-value';
  shape.textContent = `shape：${padRawJson(pad?.shape)}`;
  const hole = document.createElement('pre');
  hole.className = 'pad-raw-geometry-value';
  hole.textContent = `hole：${padRawJson(pad?.hole)}`;
  const shapeType = document.createElement('p');
  shapeType.className = 'message pad-native-shape-type';
  shapeType.textContent = nativePadShapeType(pad?.shape);
  const position = document.createElement('p');
  position.className = 'message pad-native-position';
  position.textContent = `API 原始 X ${padRawJson(pad?.x)} / Y ${padRawJson(pad?.y)}（资料单位 mil；坐标框架与锚点未验证，不表示空间位置或 Pad 中心）`;
  const lock = document.createElement('p');
  lock.className = 'message pad-lock-status';
  lock.textContent = padPrimitiveLockText(pad?.primitiveLock);
  details.append(summary, identity, shape, hole, shapeType, position, lock);
  appendPadSelectionControl(details, pad);
  appendPadNetHighlightControls(details, pad);
  row.append(details);
}

function appendPadSelectionControl(container, pad, label = '在 EDA 中选择此 Pad（Beta）') {
  const padId = pad?.primitiveId?.status === 'observed' && typeof pad.primitiveId.value === 'string'
    ? pad.primitiveId.value : null;
  appendCapturedPrimitiveSelectionControl(container, padId, label, uniqueCapturedPad, ' Pad', 'pad');
}

function appendCapturedPrimitiveSelectionControl(container, primitiveId, label, resolveCurrentPrimitive,
  primitiveLabel, classPrefix) {
  const captured = typeof primitiveId === 'string' && primitiveId ? resolveCurrentPrimitive(primitiveId) : null;
  const labelGap = primitiveLabel.startsWith(' ') ? ' ' : '';
  const snapshot = lastSnapshot;
  const api = globalThis.eda?.pcb_SelectControl;
  if (!captured || !isCapturedPcbTarget(snapshot) || currentNetDocument !== snapshot.currentDocument ||
    typeof api?.doSelectPrimitives !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = `secondary ${classPrefix}-selection-action`;
  button.textContent = label;
  const note = document.createElement('small');
  note.className = `message ${classPrefix}-selection-note`;
  note.textContent = '选择可能替换或影响当前选择；真实插件宿主行为尚未验证。';
  const status = document.createElement('small');
  status.className = `message ${classPrefix}-selection-status`;
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      const project = await eda?.dmt_Project?.getCurrentProjectInfo?.();
      const current = await eda?.dmt_SelectControl?.getCurrentDocumentInfo?.();
      const currentPrimitive = resolveCurrentPrimitive(primitiveId);
      if (lastSnapshot !== snapshot || !isCapturedPcbTarget(snapshot) ||
        currentNetDocument !== snapshot.currentDocument || project?.uuid !== snapshot.project.value.uuid ||
        current?.uuid !== snapshot.currentDocument.value.uuid || current?.documentType !== 3 ||
        !currentPrimitive || currentPrimitive.primitiveId?.status !== 'observed' ||
        currentPrimitive.primitiveId.value !== primitiveId) {
        status.textContent = `当前工程、PCB 文档或 ${primitiveLabel.trim()} 捕获已变化；请重新捕获后操作。`;
        return;
      }
      const selected = await eda.pcb_SelectControl.doSelectPrimitives([primitiveId]);
      if (selected !== true) {
        status.textContent = `EDA Beta API 未能选择此${primitiveLabel}。`;
        return;
      }
      const readSelectedIds = eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId;
      if (typeof readSelectedIds !== 'function') {
        status.textContent = 'EDA Beta API 已接受选择请求；当前客户端没有可用的选中 ID 读回，无法确认。';
        return;
      }
      try {
        const selectedIds = await readSelectedIds.call(eda.pcb_SelectControl);
        status.textContent = Array.isArray(selectedIds) && selectedIds.includes(primitiveId)
          ? `EDA Beta API 已接受请求，并已读回确认此${primitiveLabel}${labelGap}处于选中状态。`
          : `EDA Beta API 已接受请求，但选中 ID 读回未包含此${primitiveLabel}${labelGap}，未确认其处于选中状态。`;
      } catch {
        status.textContent = 'EDA Beta API 已接受请求，但选中 ID 读回失败，未确认其处于选中状态。';
      }
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `EDA Beta API 选择失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  container.append(button, note, status);
}

function appendPadNetHighlightControls(container, pad, highlightLabel = '高亮该 Net（Beta）',
  unhighlightLabel = '取消该 Net 高亮') {
  const netName = pad?.net?.status === 'observed' && typeof pad.net.value === 'string' && pad.net.value.length > 0
    ? pad.net.value : null;
  const padId = pad?.primitiveId?.status === 'observed' && typeof pad.primitiveId.value === 'string'
    ? pad.primitiveId.value : null;
  if (!netName || !padId || !uniqueCapturedPad(padId)) return;
  appendNetHighlightControls(container, netName, highlightLabel, unhighlightLabel, () => {
    const currentPad = uniqueCapturedPad(padId);
    return currentPad?.net?.status === 'observed' && currentPad.net.value === netName;
  });
}

function appendNetHighlightControls(container, netName, highlightLabel = '高亮该 Net（Beta）',
  unhighlightLabel = '取消该 Net 高亮', validateCapturedNet = () => true) {
  const api = globalThis.eda?.pcb_Net;
  const snapshot = lastSnapshot;
  const capturedDocument = currentNetDocument;
  if (typeof netName !== 'string' || !netName || !hasUniqueCurrentPcbNet(netName) ||
    !isCapturedPcbTarget(snapshot) || capturedDocument !== snapshot.currentDocument ||
    typeof api?.highlightNet !== 'function' || typeof api?.unhighlightNet !== 'function') return;

  const status = document.createElement('small');
  status.className = 'message net-highlight-status';
  const appendAction = (label, method, successLabel) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary net-highlight-action';
    button.textContent = label;
    button.addEventListener('click', async () => {
      button.disabled = true;
      try {
        const eda = globalThis.eda;
        const project = await eda?.dmt_Project?.getCurrentProjectInfo?.();
        const current = await eda?.dmt_SelectControl?.getCurrentDocumentInfo?.();
        const expectedProject = snapshot?.project?.value?.uuid;
        const expectedDocument = capturedDocument?.value?.uuid;
        if (lastSnapshot !== snapshot || currentNetDocument !== capturedDocument ||
          !isCapturedPcbTarget(snapshot) || !expectedProject || !expectedDocument ||
          project?.uuid !== expectedProject ||
          current?.uuid !== expectedDocument || current?.documentType !== 3 ||
          !hasUniqueCurrentPcbNet(netName) || !validateCapturedNet()) {
          status.textContent = '当前工程、PCB 文档或 Net 捕获已变化；请重新捕获后操作。';
          return;
        }
        const result = await eda.pcb_Net[method](netName);
        status.textContent = result
          ? `${successLabel} “${netName}”。这是画布辅助，不表示铜连通或 DRC 通过。`
          : `官方 API 未能${successLabel} “${netName}”。`;
      } catch (error) {
        const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
        status.textContent = `官方 Beta API 调用失败${code}。`;
      } finally {
        button.disabled = false;
      }
    });
    container.append(button);
  };
  appendAction(highlightLabel, 'highlightNet', '已高亮 Net');
  appendAction(unhighlightLabel, 'unhighlightNet', '已取消高亮 Net');
  container.append(status);
}

function appendNetSelectionControl(container, netName) {
  const snapshot = lastSnapshot;
  const capturedDocument = currentNetDocument;
  const api = globalThis.eda?.pcb_Net;
  const capturedPrimitiveIds = currentNetPrimitiveIds(netName, snapshot);
  if (!hasUniqueCurrentPcbNet(netName) || !isCapturedPcbTarget(snapshot) ||
    capturedDocument !== snapshot.currentDocument || typeof api?.selectNet !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary net-selection-action';
  button.textContent = '在 EDA 中选择该 Net（Beta）';
  const note = document.createElement('small');
  note.className = 'message net-selection-note';
  note.textContent = '选择可能替换或影响当前选择；捕获可能不完整，真实宿主行为尚未验证。';
  const status = document.createElement('small');
  status.className = 'message net-selection-status';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      const project = await eda?.dmt_Project?.getCurrentProjectInfo?.();
      const current = await eda?.dmt_SelectControl?.getCurrentDocumentInfo?.();
      if (lastSnapshot !== snapshot || currentNetDocument !== capturedDocument ||
        !isCapturedPcbTarget(snapshot) || project?.uuid !== snapshot.project.value.uuid ||
        current?.uuid !== capturedDocument.value.uuid || current?.documentType !== 3 ||
        !hasUniqueCurrentPcbNet(netName) ||
        !capturedPrimitiveIds.every(id => currentNetPrimitiveIds(netName, snapshot).includes(id))) {
        status.textContent = '当前工程、PCB 文档或 Net 捕获已变化或没有可核对图元；请重新捕获后操作。';
        return;
      }
      const selected = await eda.pcb_Net.selectNet(netName);
      if (selected !== true) {
        status.textContent = `官方 Beta API 未能选择 Net “${netName}”。`;
        return;
      }
      const readSelectedIds = eda.pcb_SelectControl?.getAllSelectedPrimitives_PrimitiveId;
      if (typeof readSelectedIds !== 'function') {
        status.textContent = `API 已接受对 Net “${netName}”的选择请求；无法读取选中 ID 确认。`;
        return;
      }
      let selectedIds;
      try {
        selectedIds = await readSelectedIds.call(eda.pcb_SelectControl);
      } catch {
        status.textContent = `API 已接受对 Net “${netName}”的选择请求，但选中 ID 读回失败；结果未确认。`;
        return;
      }
      status.textContent = Array.isArray(selectedIds) && capturedPrimitiveIds.some(id => selectedIds.includes(id))
        ? `已读回确认至少一个已捕获 Net “${netName}”图元处于选中状态；捕获可能不完整，不表示网络连通。`
        : `API 已接受对 Net “${netName}”的选择请求，但读回未确认任何已捕获图元；结果未知。`;
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `官方 Beta API 选择 Net 失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  container.append(button, note, status);
  if (capturedPrimitiveIds.length === 0 || typeof api.unselectNet !== 'function') return;
  const unselectButton = document.createElement('button');
  unselectButton.type = 'button';
  unselectButton.className = 'secondary net-unselection-action';
  unselectButton.textContent = '取消选择该 Net（Beta）';
  const unselectNote = document.createElement('small');
  unselectNote.className = 'message net-unselection-note';
  unselectNote.textContent = '仅取消选择该 Net；读回只核对本次捕获图元，捕获可能不完整，真实宿主行为尚未验证。';
  const unselectStatus = document.createElement('small');
  unselectStatus.className = 'message net-unselection-status';
  unselectButton.addEventListener('click', async () => {
    unselectButton.disabled = true;
    try {
      const eda = globalThis.eda;
      const project = await eda?.dmt_Project?.getCurrentProjectInfo?.();
      const current = await eda?.dmt_SelectControl?.getCurrentDocumentInfo?.();
      if (lastSnapshot !== snapshot || currentNetDocument !== capturedDocument ||
        !isCapturedPcbTarget(snapshot) || project?.uuid !== snapshot.project.value.uuid ||
        current?.uuid !== capturedDocument.value.uuid || current?.documentType !== 3 ||
        !hasUniqueCurrentPcbNet(netName) ||
        !capturedPrimitiveIds.every(id => currentNetPrimitiveIds(netName, snapshot).includes(id))) {
        unselectStatus.textContent = '当前工程、PCB 文档或 Net 捕获已变化；请重新捕获后操作。';
        return;
      }
      const unselected = await eda.pcb_Net.unselectNet(netName);
      if (unselected !== true) {
        unselectStatus.textContent = `官方 Beta API 未能取消选择 Net “${netName}”。`;
        return;
      }
      const readSelectedIds = eda.pcb_SelectControl?.getAllSelectedPrimitives_PrimitiveId;
      if (typeof readSelectedIds !== 'function') {
        unselectStatus.textContent = `API 已接受取消选择 Net “${netName}”的请求；无法读取选中 ID 确认。`;
        return;
      }
      let selectedIds;
      try {
        selectedIds = await readSelectedIds.call(eda.pcb_SelectControl);
      } catch {
        unselectStatus.textContent = `API 已接受取消选择 Net “${netName}”的请求，但选中 ID 读回失败；结果未确认。`;
        return;
      }
      unselectStatus.textContent = Array.isArray(selectedIds) &&
        capturedPrimitiveIds.every(id => !selectedIds.includes(id))
        ? `已读回确认所有本次捕获的 Net “${netName}”图元均不在选中集中；捕获可能不完整，不能证明整个 Net 均已取消选择。`
        : `API 已接受取消选择 Net “${netName}”的请求，但读回仍包含已捕获图元或结果无效；未确认。`;
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      unselectStatus.textContent = `官方 Beta API 取消选择 Net 失败${code}。`;
    } finally {
      unselectButton.disabled = false;
    }
  });
  container.append(unselectButton, unselectNote, unselectStatus);
}

function capturedNetPadSelection(netName, snapshot) {
  const pads = Array.isArray(snapshot?.details?.pads) ? snapshot.details.pads : [];
  const copper = Array.isArray(snapshot?.details?.copperPrimitives) ? snapshot.details.copperPrimitives : [];
  const components = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : [];
  const idCounts = new Map();
  for (const primitive of [...pads, ...copper, ...components]) {
    const id = primitive?.primitiveId;
    if (id?.status === 'observed' && typeof id.value === 'string' && id.value) {
      idCounts.set(id.value, (idCounts.get(id.value) || 0) + 1);
    }
  }
  const rows = pads.filter(pad => pad?.net?.status === 'observed' && pad.net.value === netName);
  const ids = [];
  let excludedObjectReferences = 0;
  for (const pad of rows) {
    const id = pad?.primitiveId?.status === 'observed' &&
      typeof pad.primitiveId.value === 'string' && pad.primitiveId.value ? pad.primitiveId.value : null;
    if (!id || idCounts.get(id) !== 1 || uniqueCapturedPad(id) !== pad) {
      excludedObjectReferences += 1;
      continue;
    }
    ids.push(id);
  }
  return { rows, ids, excludedObjectReferences, overLimit: ids.length > MAX_DRC_BULK_SELECTION_IDS };
}

function sameNetPadSelection(left, right) {
  return left.rows.length === right.rows.length && left.rows.every((row, index) => row === right.rows[index]) &&
    left.ids.length === right.ids.length && left.ids.every((id, index) => id === right.ids[index]) &&
    left.excludedObjectReferences === right.excludedObjectReferences && left.overLimit === right.overLimit;
}

function appendNetPadSelectionControl(container, netName) {
  const snapshot = lastSnapshot;
  const capturedDocument = currentNetDocument;
  const selection = capturedNetPadSelection(netName, snapshot);
  const api = globalThis.eda?.pcb_SelectControl;
  if (!hasUniqueCurrentPcbNet(netName) || !isCapturedPcbTarget(snapshot) ||
    capturedDocument !== snapshot.currentDocument || typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary net-pad-selection-action';
  button.textContent = '选择本次已捕获的该 Net Pad（Beta）';
  button.disabled = !selection.ids.length || selection.overLimit;
  const note = document.createElement('small');
  note.className = 'message net-pad-selection-note';
  note.textContent = `仅选择本次唯一捕获的 Pad，最多 ${MAX_DRC_BULK_SELECTION_IDS} 个；捕获可能不完整，操作可能替换或影响当前选集，不表示电气连通。真实宿主行为尚未验证。`;
  const status = document.createElement('small');
  status.className = 'message net-pad-selection-status';
  status.textContent = selection.overLimit
    ? `唯一 Pad 数超过上限 ${MAX_DRC_BULK_SELECTION_IDS} 个，请缩小范围。`
    : `本次捕获 ${selection.rows.length} 个 Pad；可选唯一 ID ${selection.ids.length} 个，排除缺失或歧义 ID ${selection.excludedObjectReferences} 个。`;
  button.addEventListener('click', async () => {
    if (!selection.ids.length || selection.overLimit) return;
    button.disabled = true;
    let targetStillCurrent = true;
    const captureStillMatches = target => lastSnapshot === snapshot && currentNetDocument === capturedDocument &&
      isCapturedPcbTarget(snapshot) && drcTargetMatchesSnapshot(target, snapshot) &&
      hasUniqueCurrentPcbNet(netName) && sameNetPadSelection(selection, capturedNetPadSelection(netName, snapshot));
    try {
      const eda = globalThis.eda;
      let before;
      try {
        before = await readDrcTarget(eda);
      } catch {
        targetStillCurrent = false;
        status.textContent = '当前工程、PCB 焦点或 Net/Pad 捕获已变化；请重新捕获后操作。';
        return;
      }
      if (!captureStillMatches(before)) {
        targetStillCurrent = false;
        status.textContent = '当前工程、PCB 焦点或 Net/Pad 捕获已变化；请重新捕获后操作。';
        return;
      }
      if (await eda.pcb_SelectControl.doSelectPrimitives(selection.ids) !== true) {
        status.textContent = `EDA Beta API 未接受 Net “${netName}”已捕获 Pad 的选择请求。`;
        return;
      }
      let selectedIds;
      let readbackFailed = false;
      try {
        selectedIds = await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId();
      } catch {
        readbackFailed = true;
      }
      let after;
      try {
        after = await readDrcTarget(eda);
      } catch { /* An accepted request is reported as unconfirmed below. */ }
      if (!captureStillMatches(after || {})) {
        targetStillCurrent = false;
        status.textContent = 'API 已接受请求，但工程、PCB 焦点或 Net/Pad 捕获在读回期间变化；结果未确认。';
        return;
      }
      if (readbackFailed) {
        status.textContent = `API 已接受 ${selection.ids.length} 个 Pad 的选择请求，但选中 ID 读回失败；未确认。`;
        return;
      }
      status.textContent = Array.isArray(selectedIds) && selection.ids.every(id => selectedIds.includes(id))
        ? `已读回确认 ${selection.ids.length} 个本次捕获的 Net “${netName}” Pad 均处于选中状态；不表示电气连通。`
        : 'API 已接受 Pad 选择请求，但读回未包含全部请求 ID；结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `选择 Net “${netName}”的已捕获 Pad 失败${code}。`;
    } finally {
      button.disabled = !targetStillCurrent || !selection.ids.length || selection.overLimit ||
        typeof globalThis.eda?.pcb_SelectControl?.doSelectPrimitives !== 'function' ||
        typeof globalThis.eda?.pcb_SelectControl?.getAllSelectedPrimitives_PrimitiveId !== 'function';
    }
  });
  container.append(button, note, status);
}

function currentNetPrimitiveIds(netName, snapshot) {
  const pads = Array.isArray(snapshot?.details?.pads) ? snapshot.details.pads : [];
  const copper = Array.isArray(snapshot?.details?.copperPrimitives) ? snapshot.details.copperPrimitives : [];
  const counts = new Map();
  for (const primitive of [...pads, ...copper]) {
    const id = primitive?.primitiveId;
    if (primitive?.net?.status === 'observed' && primitive.net.value === netName &&
      id?.status === 'observed' && typeof id.value === 'string' && id.value) {
      counts.set(id.value, (counts.get(id.value) || 0) + 1);
    }
  }
  return [...counts].filter(([, count]) => count === 1).map(([id]) => id);
}

function nativePadShapeType(fact) {
  if (fact?.status !== 'observed' || !Array.isArray(fact.value) || typeof fact.value[0] !== 'string') {
    return '官方 API 外形枚举未知；原始 payload 保留于上方。';
  }
  const labels = {
    ELLIPSE: '圆形/椭圆形', OVAL: '长圆形', RECT: '矩形', NGON: '正多边形', POLYGON: '折线复杂多边形',
  };
  const label = labels[fact.value[0]] || '未识别';
  return `官方 API 枚举：${label}（原值 ${fact.value[0]}）；尺寸与轮廓保留为原始 payload，单位和坐标参考未验证。`;
}

function observedComponentId(fact) {
  if (fact?.status !== 'observed') return { observed: false };
  if (typeof fact.value !== 'string' || fact.value.trim().length === 0) {
    return { observed: true, invalid: true };
  }
  return { observed: true, id: fact.value };
}

// Only attach a Pad if its observed ownership evidence resolves to one
// existing, unique component. Orphaned, conflicting and empty IDs remain
// visible in the separate unassociated summary.
function groupPadsByComponent(components, pads) {
  const idCounts = new Map();
  for (const component of components || []) {
    const identity = observedComponentId(component?.primitiveId);
    if (!identity.id) continue;
    idCounts.set(identity.id, (idCounts.get(identity.id) || 0) + 1);
  }

  const byComponent = new Map();
  const unassociated = [];
  for (const pad of pads || []) {
    const componentFact = observedComponentId(pad?.componentPrimitiveId);
    const parentFact = observedComponentId(pad?.parentComponentPrimitiveId);
    let reason = null;
    if ((componentFact.observed && componentFact.invalid) || (parentFact.observed && parentFact.invalid)) {
      reason = '组件 ID 为空或无效';
    } else if (pad?.componentPrimitiveId && !componentFact.id) {
      const reportedParent = parentFact.id;
      const parentCount = reportedParent ? idCounts.get(reportedParent) || 0 : 0;
      reason = String(pad.componentPrimitiveId.reason || '').includes('conflict')
        ? '组件归属证据冲突'
        : reportedParent && parentCount === 0 ? '引用器件不存在'
          : reportedParent && parentCount > 1 ? '器件 ID 不唯一' : '组件归属未确认';
    } else {
      const owners = [componentFact.id, parentFact.id].filter(Boolean);
      const uniqueOwners = new Set(owners);
      if (uniqueOwners.size > 1) {
        reason = '组件归属证据冲突';
      } else if (uniqueOwners.size === 0) {
        reason = '组件归属未观测';
      } else {
        const [id] = uniqueOwners;
        const count = idCounts.get(id) || 0;
        if (count === 0) reason = '引用器件不存在';
        else if (count > 1) reason = '器件 ID 不唯一';
        else {
          const list = byComponent.get(id) || [];
          list.push(pad);
          byComponent.set(id, list);
        }
      }
    }
    if (reason) unassociated.push({ pad, reason });
  }
  return { byComponent, unassociated };
}

// A pin can only be shown under a component when its observed owner resolves
// to exactly one observed component.  An unknown owner is deliberately kept
// in a separate bucket; using the literal key "unknown" would attach every
// such pin to every component whose own ID is unknown.
function groupPinsByComponent(components, pins) {
  const idCounts = new Map();
  for (const component of components || []) {
    if (component?.primitiveId?.status !== 'observed') continue;
    const id = component.primitiveId.value;
    if (typeof id !== 'string' || id.length === 0) continue;
    idCounts.set(id, (idCounts.get(id) || 0) + 1);
  }
  const byComponent = new Map();
  const unassociated = [];
  for (const pin of pins || []) {
    const idFact = pin?.componentPrimitiveId;
    const id = idFact?.status === 'observed' && typeof idFact.value === 'string' && idFact.value.length > 0
      ? idFact.value : null;
    if (id !== null && idCounts.get(id) === 1) {
      const list = byComponent.get(id) || [];
      list.push(pin);
      byComponent.set(id, list);
    } else {
      unassociated.push(pin);
    }
  }
  return { byComponent, unassociated, idCounts };
}

export function renderInventory(snapshot) {
  releaseFootprintRenderImages();
  if (selectedNetName !== null) {
    selectedNetName = null;
    netFilter.value = '';
  }
  inventory.replaceChildren();
  const scope = snapshot.currentDocument?.status === 'observed'
    ? snapshot.currentDocument.value.documentType === 3 ? 'PCB 文档' : snapshot.currentDocument.value.documentType === 1 ? '当前原理图页' : '其它文档'
    : '未知范围';
  byId('inventory-scope').textContent = scope;
  byId('inventory-scope').className = 'pill neutral';
  const components = snapshot.details?.components || [];
  renderComponentRollup(snapshot);
  const { byComponent: pinsByComponent, unassociated: unassociatedPins, idCounts: componentIdCounts } =
    groupPinsByComponent(components, snapshot.details?.pins || []);
  const { byComponent: padsByComponent, unassociated: unassociatedPads } =
    groupPadsByComponent(components, snapshot.details?.pads || []);
  const copperPrimitives = snapshot.details?.copperPrimitives;
  const copperPrimitiveRows = Array.isArray(copperPrimitives) ? copperPrimitives : [];
  renderNetInventory(snapshot.statistics?.nets, snapshot.details?.nets, snapshot.currentDocument,
    snapshot.details?.pads, components, snapshot.details?.pins,
    snapshot.statistics?.logicalPins, snapshot.statistics?.explicitNoConnects, copperPrimitives,
    snapshot.statistics?.physicalPads);
  renderNetRuleInventory(snapshot.statistics?.netRules, snapshot.details?.netRules,
    snapshot.statistics?.routingRuleFacts);
  renderCopperPrimitiveInventory(copperPrimitives, snapshot.currentDocument);
  renderPouredCopperInventory(snapshot.statistics?.pouredCopperRegions,
    snapshot.details?.pouredCopperRegions, snapshot.currentDocument);
  renderConstraintRegions(snapshot.statistics?.constraintRegions,
    snapshot.details?.constraintRegions, snapshot.currentDocument);

  const anyRows = components.length || pinsByComponent.size || unassociatedPins.length || padsByComponent.size ||
    unassociatedPads.length || copperPrimitiveRows.length;
  if (!anyRows) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '主对象列表为空；Net、PCB 图层、铜图元、覆铜与区域对象请见各自明细。';
    inventory.append(empty);
    inventoryFilter.refresh();
    return;
  }

  for (const component of components) {
    const key = component.primitiveId?.status === 'observed'
      && typeof component.primitiveId.value === 'string'
      && component.primitiveId.value.length > 0
      && componentIdCounts.get(component.primitiveId.value) === 1
      ? component.primitiveId.value : null;
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    const designator = textFact(component.designator, value => value);
    const name = textFact(component.name, value => value);
    heading.textContent = name === '未知' ? designator : `${designator} · ${name}`;
    const identity = document.createElement('small');
    identity.className = 'mono';
    identity.textContent = textFact(component.primitiveId, value => value);
    article.append(heading, identity);
    if (key !== null && snapshot.currentDocument?.status === 'observed'
      && snapshot.currentDocument.value?.documentType === 3) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary component-focus';
      locate.textContent = '定位位置示意';
      locate.addEventListener('click', () => {
        if (pcbPreview.selectComponentByPrimitiveId(key)) {
          byId('pcb-preview-status').textContent = '已从器件清单选择该器件中心位置示意；不表示封装或焊盘坐标。';
          byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        } else {
          byId('pcb-preview-status').textContent = '该器件没有可观测位置示意，无法定位。';
        }
      });
      article.append(locate);
    }
    if (key !== null && snapshot.currentDocument?.status === 'observed' &&
      snapshot.currentDocument.value?.documentType === 1) appendSchematicComponentSelection(article, component);
    const facts = document.createElement('div');
    facts.className = 'inventory-grid';
    addCell(facts, '坐标 X', component.x, value => String(value));
    addCell(facts, '坐标 Y', component.y, value => String(value));
    addCell(facts, '旋转', component.rotation, value => `${value}°`);
    addCell(facts, '层', component.layer, value => String(value));
    addCell(facts, '镜像（API 原值）', component.mirror, value => String(value));
    addCell(facts, '锁定状态', component.primitiveLock, value =>
      value === true ? '已锁定' : value === false ? '未锁定' : '未知');
    addCell(facts, '器件类型（API 原值）', component.componentType, value => String(value));
    addCell(facts, '计入 BOM', component.addIntoBom, value =>
      value === true ? '是' : value === false ? '否' : '未知');
    addCell(facts, '器件库名称', component.libraryComponentName, value => String(value));
    addCell(facts, '器件库 UUID', component.libraryComponentUuid, value => String(value));
    addCell(facts, '封装库名称', component.footprintName, value => String(value));
    addCell(facts, '封装 UUID', component.footprintUuid, value => String(value));
    addCell(facts, '制造商', component.manufacturer, value => String(value));
    addCell(facts, '制造商编号', component.manufacturerId, value => String(value));
    addCell(facts, '供应商', component.supplier, value => String(value));
    addCell(facts, '供应商编号', component.supplierId, value => String(value));
    addCell(facts, '其它器件属性（API 原值）', component.otherProperty, value => JSON.stringify(value));
    article.append(facts);

    const pins = key === null ? [] : pinsByComponent.get(key) || [];
    if (pins.length) {
      const pinLine = document.createElement('p');
      pinLine.className = 'object-list';
      pinLine.textContent = `逻辑 Pin：${pins.map(formatPin).join('；')}`;
      article.append(pinLine);
    }

    const pads = key === null ? [] : padsByComponent.get(key) || [];
    if (pads.length) {
      const padLine = document.createElement('div');
      padLine.className = 'object-list';
      padLine.textContent = `物理 Pad：${pads.map(formatPad).join('；')}`;
      for (const pad of pads) appendPadRawGeometry(padLine, pad);
      article.append(padLine);
    }
    if (snapshot.currentDocument?.status === 'observed' && snapshot.currentDocument.value?.documentType === 3) {
      const footprintPadDetails = appendFootprintLibraryPadDetails(article, component, snapshot.details?.footprints);
      appendFootprintPadMatches(article, component, snapshot.details?.pads, snapshot.details?.footprints,
        key !== null, snapshot.statistics?.physicalPads, footprintPadDetails);
      appendOfficialFootprintRender(article, component);
    }
    inventory.append(article);
  }

  if (unassociatedPins.length) {
    const unassociated = document.createElement('p');
    unassociated.className = 'object-list';
    unassociated.textContent = `未关联或归属未知 Pin：${unassociatedPins.map(formatPin).join('；')}`;
    inventory.append(unassociated);
  }

  if (unassociatedPads.length) {
    const unassociated = document.createElement('div');
    unassociated.className = 'object-list';
    unassociated.textContent = `未关联或归属未知物理 Pad：${unassociatedPads.map(({ pad, reason }) => `${formatPad(pad)}（${reason}）`).join('；')}`;
    for (const { pad } of unassociatedPads) appendPadRawGeometry(unassociated, pad);
    inventory.append(unassociated);
  }
  inventoryFilter.refresh();
}

function releaseFootprintRenderImages() {
  for (const url of footprintRenderObjectUrls) URL.revokeObjectURL(url);
  footprintRenderObjectUrls.clear();
}

function appendOfficialFootprintRender(container, component) {
  const footprintUuid = component.footprintUuid;
  const libraryUuid = component.footprintLibraryUuid;
  if (footprintUuid?.status !== 'observed' || typeof footprintUuid.value !== 'string' || !footprintUuid.value ||
      libraryUuid?.status !== 'observed' || typeof libraryUuid.value !== 'string' || !libraryUuid.value) return;

  const section = document.createElement('section');
  section.className = 'object-list official-footprint-render';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = '查看嘉立创官方封装渲染图';
  button.setAttribute('aria-expanded', 'false');
  const status = document.createElement('p');
  status.className = 'message';
  status.setAttribute('role', 'status');
  status.textContent = '按需调用 Beta API；渲染图不提供可用于独立几何检查的数据。';
  const image = document.createElement('img');
  image.className = 'footprint-render-image';
  image.alt = '嘉立创 EDA 官方封装库渲染图';
  image.hidden = true;
  let loaded = false;
  let objectUrl = null;

  button.addEventListener('click', async () => {
    if (loaded) {
      image.hidden = !image.hidden;
      button.setAttribute('aria-expanded', String(!image.hidden));
      button.textContent = image.hidden ? '查看嘉立创官方封装渲染图' : '隐藏官方封装渲染图';
      return;
    }
    const api = globalThis.eda?.lib_Footprint;
    if (typeof api?.getRenderImage !== 'function') {
      status.textContent = '官方封装渲染图未知（api_missing:lib_Footprint.getRenderImage）。';
      return;
    }
    button.disabled = true;
    status.textContent = '正在请求官方封装渲染图…';
    try {
      const blob = await api.getRenderImage({ footprintUuid: footprintUuid.value, libraryUuid: libraryUuid.value });
      if (!blob || typeof blob !== 'object' || !Number.isFinite(blob.size) || blob.size < 0 ||
          typeof blob.type !== 'string' || typeof URL?.createObjectURL !== 'function') {
        status.textContent = '官方封装渲染图未知（render_blob_unavailable）。';
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      footprintRenderObjectUrls.add(objectUrl);
      image.src = objectUrl;
      image.hidden = false;
      image.onerror = () => {
        if (objectUrl) {
          URL.revokeObjectURL(objectUrl);
          footprintRenderObjectUrls.delete(objectUrl);
          objectUrl = null;
        }
        loaded = false;
        image.hidden = true;
        status.textContent = '官方封装渲染图加载失败；请重新读取后再试。';
      };
      loaded = true;
      button.textContent = '隐藏官方封装渲染图';
      button.setAttribute('aria-expanded', 'true');
      status.textContent = `已取得官方渲染图（${blob.type || 'MIME 未知'}，${blob.size} bytes）；用于显示，不提供独立几何检查。`;
    } catch {
      status.textContent = '官方封装渲染图未知（render_request_failed）。';
    } finally {
      button.disabled = false;
    }
  });
  section.append(button, status, image);
  container.append(section);
}

function appendFootprintLibraryPadDetails(container, component, footprints) {
  const searchableFact = fact => {
    if (fact?.status !== 'observed') return `unknown ${fact?.reason || 'not_observed'}`;
    try { return String(JSON.stringify(fact.value) ?? fact.value ?? ''); } catch { return ''; }
  };
  const section = document.createElement('section');
  section.className = 'object-list footprint-library-pad-details';
  const heading = document.createElement('h4');
  heading.textContent = '封装库焊盘定义（封装局部）';
  section.append(heading);

  const note = document.createElement('p');
  note.className = 'message';
  note.textContent = '以下是封装库坐标（mil），不代表 PCB 实例焊盘坐标、网络归属或 Pin→Pad 绑定。';
  section.append(note);

  const libraryUuid = component.footprintLibraryUuid;
  const footprintUuid = component.footprintUuid;
  const identityObserved = libraryUuid?.status === 'observed' && typeof libraryUuid.value === 'string' && libraryUuid.value &&
    footprintUuid?.status === 'observed' && typeof footprintUuid.value === 'string' && footprintUuid.value;
  const identity = document.createElement('p');
  identity.className = 'message mono';
  identity.textContent = identityObserved
    ? `库 UUID ${libraryUuid.value} · 封装 UUID ${footprintUuid.value}`
    : `封装库身份未知（${libraryUuid?.reason || footprintUuid?.reason || 'footprint_library_identity_not_observed'}）`;
  section.append(identity);

  if (!identityObserved) {
    container.append(section);
    return null;
  }
  const matches = (Array.isArray(footprints) ? footprints : []).filter(row =>
    row?.libraryUuid?.status === 'observed' && row.libraryUuid.value === libraryUuid.value &&
    row?.uuid?.status === 'observed' && row.uuid.value === footprintUuid.value);
  if (matches.length !== 1) {
    const unavailable = document.createElement('p');
    unavailable.className = 'empty';
    unavailable.textContent = matches.length > 1
      ? '封装库几何记录不唯一；焊盘定义未展示。'
      : '封装焊盘定义未知（footprint_geometry_not_captured）。';
    section.append(unavailable);
    container.append(section);
    return null;
  }

  const geometry = matches[0].geometry;
  const padRows = geometry?.status === 'observed' && Array.isArray(geometry.value?.pads?.value)
    ? geometry.value.pads.value : null;
  if (padRows === null) {
    const unavailable = document.createElement('p');
    unavailable.className = 'empty';
    unavailable.textContent = `封装焊盘定义未知（${geometry?.reason || 'footprint_geometry_not_observed'}）。`;
    section.append(unavailable);
    container.append(section);
    return null;
  }
  if (!padRows.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '封装 API 返回 0 个焊盘。';
    section.append(empty);
  }
  let padFilterInput = null;
  let padFilterStatus = null;
  let previewButton = null;
  let previewContainer = null;
  let preview = null;
  let filterRows = () => {};
  if (padRows.length) {
    const filter = document.createElement('div');
    filter.className = 'preview-search footprint-pad-filter-control';
    const label = document.createElement('label');
    const filterId = `footprint-pad-filter-${++footprintPadFilterSequence}`;
    label.setAttribute('for', filterId);
    label.textContent = '筛选封装 Pad';
    padFilterInput = document.createElement('input');
    padFilterInput.className = 'footprint-pad-filter';
    padFilterInput.id = filterId;
    padFilterInput.type = 'search';
    padFilterInput.autocomplete = 'off';
    padFilterInput.spellcheck = false;
    padFilterInput.placeholder = '编号、ID、类型、尺寸、层 ID 或 BBox';
    padFilterInput.setAttribute('aria-label', '筛选封装库 Pad');
    filter.append(label, padFilterInput);
    padFilterStatus = document.createElement('p');
    padFilterStatus.className = 'message footprint-pad-filter-status';
    padFilterStatus.setAttribute('role', 'status');
    padFilterStatus.setAttribute('aria-live', 'polite');

    previewButton = document.createElement('button');
    previewButton.type = 'button';
    previewButton.className = 'secondary footprint-preview-toggle';
    previewButton.textContent = '预览封装局部 Pad';
    previewButton.setAttribute('aria-expanded', 'false');
    previewContainer = document.createElement('div');
    previewContainer.className = 'footprint-preview';
    previewContainer.hidden = true;
    const canvas = document.createElement('div');
    canvas.className = 'preview-canvas';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    canvas.append(svg);
    const status = document.createElement('p');
    status.className = 'message';
    status.setAttribute('role', 'status');
    const details = document.createElement('div');
    details.className = 'preview-details';
    previewContainer.append(canvas, status, details);
    previewButton.addEventListener('click', () => {
      previewContainer.hidden = !previewContainer.hidden;
      previewButton.setAttribute('aria-expanded', String(!previewContainer.hidden));
      if (!preview && !previewContainer.hidden) {
        preview = createFootprintPreview({ svg, status, details });
        preview.render(matches[0]);
      }
    });
    section.append(previewButton, previewContainer);
    section.append(filter, padFilterStatus);
  }
  const rows = document.createElement('ul');
  rows.className = 'footprint-library-pad-rows';
  const rowSearchValues = [];
  const libraryPadRowsById = new Map();
  const duplicateLibraryPadIds = new Set();
  for (const pad of padRows) {
    const row = document.createElement('li');
    const fact = (value, formatter = item => String(item)) => value?.status === 'observed'
      ? formatter(value.value) : `未知（${value?.reason || 'not_observed'}）`;
    const number = fact(pad.padNumber);
    const id = fact(pad.padId);
    const x = fact(pad.x, value => `${value} mil`);
    const y = fact(pad.y, value => `${value} mil`);
    const shape = fact(pad.shape);
    const width = fact(pad.width, value => `${value} mil`);
    const height = fact(pad.height, value => `${value} mil`);
    const bbox = fact(pad.bbox, value => JSON.stringify(value));
    const type = fact(pad.type);
    const layerIds = fact(pad.layerIds, value => JSON.stringify(value));
    row.textContent = `Pad ${number} · ID ${id} · 局部 X ${x} · Y ${y} · 形状 ${shape} · 尺寸 ${width} × ${height} · 类型 ${type} · 层 ID ${layerIds} · API BBox 原值 ${bbox}（文档声明 mil / PCB 坐标系；不与封装局部 X/Y 合并）`;
    rowSearchValues.push([
      pad.padNumber, pad.padId, pad.shape, pad.type, pad.width, pad.height, pad.layerIds, pad.bbox,
    ].map(searchableFact).join(' ').toLowerCase());
    if (pad.padId?.status === 'observed' && typeof pad.padId.value === 'string' && pad.padId.value) {
      if (libraryPadRowsById.has(pad.padId.value)) duplicateLibraryPadIds.add(pad.padId.value);
      else libraryPadRowsById.set(pad.padId.value, row);
    }
    rows.append(row);
  }
  section.append(rows);
  if (padRows.length) {
    const empty = document.createElement('p');
    empty.className = 'empty footprint-pad-filter-empty';
    empty.textContent = '当前搜索没有匹配的封装 Pad。';
    empty.hidden = true;
    section.append(empty);
    filterRows = () => {
      const query = padFilterInput.value.trim().toLowerCase();
      let visible = 0;
      for (let index = 0; index < rows.children.length; index += 1) {
        const row = rows.children[index];
        row.hidden = Boolean(query) && !rowSearchValues[index].includes(query);
        if (!row.hidden) visible += 1;
      }
      padFilterStatus.textContent = `显示 ${visible} / ${padRows.length} 个封装 Pad；筛选仅影响此列表，不改变预览或 CSV。`;
      empty.hidden = visible !== 0;
    };
    padFilterInput.addEventListener('input', filterRows);
    filterRows();
  }
  container.append(section);
  return {
    focusPad(padId) {
      const row = libraryPadRowsById.get(padId);
      if (!row || duplicateLibraryPadIds.has(padId)) return false;
      if (padFilterInput) {
        padFilterInput.value = '';
        filterRows();
      }
      row.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      if (previewContainer && previewButton) {
        if (previewContainer.hidden) previewButton.click();
        if (preview && preview.selectByPadId(padId)) return true;
        if (!preview) {
          preview = createFootprintPreview({
            svg: previewContainer.children[0]?.children[0],
            status: previewContainer.children[1], details: previewContainer.children[2],
          });
          preview.render(matches[0]);
          if (preview.selectByPadId(padId)) return true;
        }
      }
      return false;
    },
  };
}

function appendFootprintPadMatches(container, component, instancePads, footprints, componentIdentityUnique,
  physicalPadCoverage, footprintPadDetails = null) {
  const section = document.createElement('section');
  section.className = 'object-list footprint-pad-match-details';
  const heading = document.createElement('h4');
  heading.textContent = 'PCB 实例 Pad 与封装库 Pad 编号对照';
  section.append(heading);

  const note = document.createElement('p');
  note.className = 'message';
  note.textContent = '仅在身份唯一的器件实例内按精确 Pad 编号对照；唯一编号匹配时才比较金属化布尔属性及可确认的孔/外形参数。孔位置和方向不比较；参数相同不证明坐标或完整几何一致，也不代表 Pin→Pad 电气绑定。归属未知的全局 Pad 不纳入任一器件。';
  section.append(note);

  const libraryUuid = component.footprintLibraryUuid;
  const footprintUuid = component.footprintUuid;
  const componentIdentityObserved = libraryUuid?.status === 'observed' && typeof libraryUuid.value === 'string' && libraryUuid.value &&
    footprintUuid?.status === 'observed' && typeof footprintUuid.value === 'string' && footprintUuid.value;
  const matches = componentIdentityObserved ? (Array.isArray(footprints) ? footprints : []).filter(row =>
    row?.libraryUuid?.status === 'observed' && row.libraryUuid.value === libraryUuid.value &&
    row?.uuid?.status === 'observed' && row.uuid.value === footprintUuid.value) : [];
  const report = buildFootprintPadMatches(component, instancePads, matches.length === 1 ? matches[0] : null,
    componentIdentityUnique, physicalPadCoverage);

  const summary = document.createElement('p');
  summary.className = 'message';
  summary.textContent = `编号组：唯一匹配 ${report.summary.unique} · 缺失一侧 ${report.summary.missing} · 多重候选 ${report.summary.ambiguous} · 未知 ${report.summary.unknown}`;
  section.append(summary);

  const filter = document.createElement('div');
  filter.className = 'preview-search footprint-pad-match-filter-control';
  const searchLabel = document.createElement('label');
  const filterId = `footprint-pad-match-filter-${++footprintPadFilterSequence}`;
  searchLabel.setAttribute('for', filterId);
  searchLabel.textContent = '搜索 Pad 对照';
  const search = document.createElement('input');
  search.id = filterId;
  search.className = 'footprint-pad-match-search';
  search.type = 'search';
  search.autocomplete = 'off';
  search.spellcheck = false;
  search.placeholder = '编号、ID、属性或原因';
  const statusLabel = document.createElement('label');
  statusLabel.setAttribute('for', `${filterId}-status`);
  statusLabel.textContent = '状态';
  const statusFilter = document.createElement('select');
  statusFilter.id = `${filterId}-status`;
  statusFilter.className = 'footprint-pad-match-status-filter';
  for (const [value, label] of [
    ['all', '全部'], ['unique', '唯一编号匹配'], ['mismatch', '不一致'], ['unknown', '未知'],
    ['ambiguous', '歧义'], ['missing', '缺少一侧'],
  ]) {
    const option = document.createElement('option');
    option.value = value;
    option.textContent = label;
    statusFilter.append(option);
  }
  filter.append(searchLabel, search, statusLabel, statusFilter);
  section.append(filter);

  const filterStatus = document.createElement('p');
  filterStatus.className = 'message footprint-pad-match-filter-status';
  filterStatus.setAttribute('role', 'status');
  filterStatus.setAttribute('aria-live', 'polite');
  section.append(filterStatus);

  const rows = document.createElement('ul');
  rows.className = 'footprint-pad-match-rows';
  const filterRowsData = [];
  const labels = { unique: '唯一编号匹配', missing: '缺少一侧', ambiguous: '编号重复/候选歧义', unknown: '未知' };
  const metallizationLabels = { match: '一致', mismatch: '不一致', unknown: '未知' };
  const holeTypeLabels = { match: '一致', mismatch: '不一致', unknown: '未知' };
  const holeDimensionLabels = { match: '相同', mismatch: '不同', unknown: '未知', not_applicable: '不适用' };
  const shapeTypeLabels = { match: '一致', mismatch: '不同', unknown: '未知' };
  const shapeDimensionLabels = {
    match: '相同', mismatch: '不同', unknown: '未知', not_applicable: '不可比较', not_comparable: '不可比较',
  };
  const formatHoleType = (value, status) => value === null
    ? status === 'unknown' ? '未知' : '无孔'
    : typeof value === 'string' ? value : '未知';
  const formatHoleDimensions = (value, status) => {
    if (status === 'not_applicable') return '不适用';
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '未知';
    const dimensionLabels = { diameter: '直径', width: '宽', length: '长', side: '边长' };
    const entries = Object.entries(value).filter(([, dimension]) =>
      typeof dimension === 'number' && Number.isFinite(dimension));
    return entries.length
      ? entries.map(([key, dimension]) => `${dimensionLabels[key] || key} ${dimension} mil`).join(' × ')
      : '未知';
  };
  const formatRawParameters = value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return '未知';
    try { return JSON.stringify(value); } catch { return '未知'; }
  };
  for (const match of report.rows) {
    const row = document.createElement('li');
    const padNumber = match.padNumber === null ? 'Pad 编号未知' : `Pad ${match.padNumber}`;
    const instanceIds = match.instancePadIds.length ? match.instancePadIds.join(', ') : '无实例 Pad';
    const libraryIds = match.libraryPadIds.length ? match.libraryPadIds.join(', ') : '无库定义';
    const comparison = match.metallizationComparison;
    const comparisonValue = value => typeof value === 'boolean' ? String(value) : '未知';
    const metallization = ` · 金属化：${metallizationLabels[comparison?.status] || '未知'}（PCB ${comparisonValue(comparison?.instanceValue)} · 封装库 ${comparisonValue(comparison?.libraryValue)}${comparison?.reason ? `；${comparison.reason}` : ''}）`;
    const hole = match.holeComparison;
    const dimensionStatus = holeDimensionLabels[hole?.dimensionsStatus] || '未知';
    const holeComparison = ` · 孔类别：${holeTypeLabels[hole?.typeStatus] || '未知'}（实例 ${formatHoleType(hole?.instanceType, hole?.typeStatus)} · 封装库 ${formatHoleType(hole?.libraryType, hole?.typeStatus)}） · 孔尺寸：${dimensionStatus}（实例 ${formatHoleDimensions(hole?.instanceDimensions, hole?.dimensionsStatus)} · 封装库 ${formatHoleDimensions(hole?.libraryDimensions, hole?.dimensionsStatus)}）${hole?.reason ? ` · 孔对照原因：${hole.reason}` : ''}`;
    const shape = match.shapeComparison || { typeStatus: 'unknown', dimensionsStatus: 'unknown', reason: 'shape_comparison_not_provided' };
    const shapeComparison = ` · 外形类别：${shapeTypeLabels[shape.typeStatus] || '未知'}（实例 ${shape.instanceType ?? '未知'} · 封装库 ${shape.libraryType ?? '未知'}） · 外形参数：${shapeDimensionLabels[shape.dimensionsStatus] || '未知'}（实例 ${formatRawParameters(shape.instanceDimensions)} · 封装库 ${formatRawParameters(shape.libraryDimensions)}）${shape.reason ? ` · 外形对照原因：${shape.reason}` : ''}`;
    row.textContent = `${padNumber} · ${labels[match.status] || '未知'} · PCB Pad：${instanceIds} · 封装库 Pad：${libraryIds}${metallization}${holeComparison}${shapeComparison}${match.reason ? ` · ${match.reason}` : ''}`;
    if (match.status === 'unique' && match.libraryPadIds.length === 1 && footprintPadDetails) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary footprint-pad-match-focus';
      locate.textContent = '在封装预览中定位';
      locate.addEventListener('click', () => {
        const selected = footprintPadDetails.focusPad(match.libraryPadIds[0]);
        locate.textContent = selected ? '已在封装预览中定位' : '无法在封装预览中定位';
        if (selected) locate.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' });
      });
      row.append(locate);
    }
    if (match.status === 'unique' && match.instancePadIds.length === 1 &&
      instancePads.filter(pad => pad?.primitiveId?.status === 'observed' &&
        pad.primitiveId.value === match.instancePadIds[0]).length === 1) {
      const instancePadId = match.instancePadIds[0];
      const capturedPad = instancePads.find(pad => pad?.primitiveId?.status === 'observed' &&
        pad.primitiveId.value === instancePadId);
      const inspect = document.createElement('button');
      inspect.type = 'button';
      inspect.className = 'secondary footprint-pad-instance-focus';
      inspect.textContent = '查看 PCB Pad 原始明细';
      inspect.addEventListener('click', () => {
        inspect.textContent = showCapturedPadDetails(instancePadId)
          ? '已展开 PCB Pad 原始明细' : 'PCB Pad 明细当前不可用';
      });
      row.append(inspect);
      if (capturedPad?.x?.status === 'observed' && Number.isFinite(capturedPad.x.value) &&
        capturedPad.y?.status === 'observed' && Number.isFinite(capturedPad.y.value)) {
        const position = document.createElement('button');
        position.type = 'button';
        position.className = 'secondary footprint-pad-instance-position';
        position.textContent = '查看 PCB Pad 原始 X/Y';
        const positionDetails = document.createElement('small');
        positionDetails.className = 'footprint-pad-instance-position-facts';
        positionDetails.hidden = true;
        positionDetails.textContent = `API 原始 X ${capturedPad.x.value} / Y ${capturedPad.y.value} mil；坐标框架及几何锚点未验证，只显示字段，不叠加到空间图或用于几何判定。`;
        position.addEventListener('click', () => {
          positionDetails.hidden = false;
        });
        row.append(position);
        row.append(positionDetails);
      }
    }
    const comparisons = [comparison?.status, hole?.typeStatus, hole?.dimensionsStatus, shape?.typeStatus, shape?.dimensionsStatus];
    filterRowsData.push({
      row,
      search: row.textContent.toLowerCase(),
      mismatch: comparisons.includes('mismatch'),
      unknown: match.status === 'unknown' || comparisons.includes('unknown'),
      status: match.status,
    });
    rows.append(row);
  }
  if (!report.rows.length) {
    const empty = document.createElement('li');
    empty.textContent = '没有可对照的 Pad 编号。';
    rows.append(empty);
  }
  section.append(rows);
  const empty = document.createElement('li');
  empty.className = 'empty footprint-pad-match-filter-empty';
  empty.textContent = '当前筛选没有匹配的 Pad 对照。';
  empty.hidden = true;
  rows.append(empty);
  const applyFilters = () => {
    const query = search.value.trim().toLowerCase();
    const selected = statusFilter.value || 'all';
    let visible = 0;
    for (const item of filterRowsData) {
      const statusMatches = selected === 'all' || selected === 'mismatch' && item.mismatch ||
        selected === 'unique' && item.status === 'unique' ||
        selected === 'unknown' && item.unknown || selected === 'ambiguous' && item.status === 'ambiguous' ||
        selected === 'missing' && item.status === 'missing';
      item.row.hidden = !statusMatches || Boolean(query) && !item.search.includes(query);
      if (!item.row.hidden) visible += 1;
    }
    if (!report.rows.length) empty.hidden = true;
    else empty.hidden = visible !== 0;
    filterStatus.textContent = `显示 ${visible} / ${report.rows.length} 条 Pad 对照；筛选仅影响此列表，不改变完整 CSV。`;
  };
  search.addEventListener('input', applyFilters);
  statusFilter.addEventListener('change', applyFilters);
  applyFilters();
  container.append(section);
}

function renderComponentRollup(snapshot) {
  const container = byId('component-rollup');
  container.replaceChildren();
  const rollup = buildComponentRollup(snapshot);
  const scope = rollup.scope === 'current_schematic_page' ? '当前原理图页'
    : rollup.scope === 'current_pcb_document' ? '当前 PCB 文档' : '当前文档未知';
  const summary = document.createElement('p');
  summary.className = 'message';
  const reported = rollup.reportedCount === null ? 'UNKNOWN:component_total_unavailable' : String(rollup.reportedCount);
  const captured = rollup.capturedCount === null ? 'UNKNOWN:component_details_unavailable' : String(rollup.capturedCount);
  const coverage = rollup.coverageStatus === 'observed'
    ? rollup.reportedCount === rollup.capturedCount ? '数量与明细行相符' : 'API 数与明细行不一致'
    : `覆盖未知 · ${rollup.coverageReason || 'component_inventory_incomplete'}`;
  summary.textContent = `器件数量摘要（${scope}）：API 报告 ${reported}，已捕获明细 ${captured}，可归并器件库+封装身份组 ${rollup.groups.length}；${coverage}。仅按已观测身份完全匹配归并，不是采购 BOM；真实价格、库存和兼容性尚未接入。`;
  container.append(summary);

  if (rollup.groups.length) {
    const table = document.createElement('table');
    table.className = 'component-rollup-table';
    const head = document.createElement('thead');
    const headerRow = document.createElement('tr');
    for (const label of ['器件库条目', '封装', '数量', '位号']) {
      const cell = document.createElement('th');
      cell.scope = 'col';
      cell.textContent = label;
      headerRow.append(cell);
    }
    head.append(headerRow);
    const body = document.createElement('tbody');
    for (const group of rollup.groups) {
      const row = document.createElement('tr');
      const device = document.createElement('td');
      device.textContent = `${group.device.name || '器件名未知'} · ${group.device.uuid}`;
      device.title = `器件库 UUID：${group.device.libraryUuid}`;
      const footprint = document.createElement('td');
      footprint.textContent = `${group.footprint.name || '封装名未知'} · ${group.footprint.uuid}`;
      footprint.title = `封装库 UUID：${group.footprint.libraryUuid}`;
      const quantity = document.createElement('td');
      quantity.textContent = String(group.quantity);
      const references = document.createElement('td');
      references.textContent = group.references.length
        ? group.references.join('、')
        : `位号未知 ${group.unknownReferenceCount} 项`;
      row.append(device, footprint, quantity, references);
      body.append(row);
    }
    table.append(head, body);
    container.append(table);
  }
  if (rollup.unclassifiedCount) {
    const note = document.createElement('p');
    note.className = 'empty';
    note.textContent = `${rollup.unclassifiedCount} 个已捕获器件因身份不完整而未归并：`;
    container.append(note);
    const reasons = document.createElement('ul');
    reasons.className = 'component-rollup-unclassified';
    for (const item of rollup.unclassified) {
      const row = document.createElement('li');
      const reference = item.reference || `明细 ${item.componentIndex + 1}`;
      row.textContent = `${reference}：${item.reasons.join('；')}`;
      reasons.append(row);
    }
    container.append(reasons);
  } else if (rollup.capturedCount === 0) {
    const note = document.createElement('p');
    note.className = 'empty';
    note.textContent = '本次捕获没有器件明细。';
    container.append(note);
  }
}

export function renderNetRuleInventory(statistic, rows, routingRuleFacts = null) {
  const container = byId('net-rule-inventory');
  if (!container) return;
  container.replaceChildren();
  const routingValues = routingRuleFacts?.status === 'observed' &&
    routingRuleFacts.value && typeof routingRuleFacts.value === 'object' ? routingRuleFacts.value : null;
  const numericRuleLabels = [
    ['trace_width_mm', '线宽'], ['clearance_mm', 'Track/导电间距'],
    ['via_diameter_mm', '过孔外径'], ['via_clearance_mm', '过孔/导电间距'],
  ];
  const trackRuleReasonLabels = {
    net_rule_numeric_track_layer_data_unavailable: '线宽规则没有可读取的层级数据',
    net_rule_numeric_track_layer_value_unknown: '至少一层的线宽数值或单位未知',
    net_rule_numeric_track_layer_bounds_incomplete: '层默认线宽不同，且缺少完整 min/max 范围',
    net_rule_numeric_track_layer_bounds_incompatible: '跨层统一默认线宽与至少一层 min/max 范围冲突',
  };
  const numericRows = numericRuleLabels.map(([key, label]) => {
    const fact = routingValues?.[key];
    const trackRuleReason = key === 'trace_width_mm' ? trackRuleReasonLabels[fact?.reason] : null;
    const value = fact?.status === 'observed' && typeof fact.value?.value === 'string' &&
      fact.value.unit === 'mm' ? `${fact.value.value} mm${key === 'trace_width_mm' &&
        fact.value.selection === 'maximum_layer_default_within_all_layer_bounds'
        ? '（跨层最大默认值，已核对全部层范围）' : ''}` :
      trackRuleReason ? `未知（${trackRuleReason}）` : '未知';
    return `${label}：${value}`;
  });
  const allNumericRulesObserved = numericRuleLabels.every(([key]) =>
    routingValues?.[key]?.status === 'observed' &&
    typeof routingValues[key].value?.value === 'string' && routingValues[key].value.unit === 'mm');
  const perNetRoutingFacts = routingValues?.per_net;
  const perNetRoutingCount = perNetRoutingFacts && typeof perNetRoutingFacts === 'object' && !Array.isArray(perNetRoutingFacts)
    ? Object.keys(perNetRoutingFacts).length : 0;
  const netRuleAssignmentCount = statistic?.status === 'observed'
    ? statistic.value?.netCount + statistic.value?.memberCount : null;
  const inventoryNetNames = Array.isArray(rows) ? rows.flatMap(record => record?.type === 'net'
    ? [record.name] : record?.type === 'netClass' && Array.isArray(record.sub)
      ? record.sub.map(member => member?.name) : []) : [];
  const inventoryNetNamesValid = inventoryNetNames.length === netRuleAssignmentCount &&
    inventoryNetNames.every(name => typeof name === 'string' && name.length > 0) &&
    new Set(inventoryNetNames).size === inventoryNetNames.length &&
    perNetRoutingFacts && Object.keys(perNetRoutingFacts).length === inventoryNetNames.length &&
    inventoryNetNames.every(name => Object.hasOwn(perNetRoutingFacts, name));
  const perNetWidthsComplete = statistic?.status === 'observed' && Array.isArray(rows) &&
    statistic.value?.count === rows.length &&
    Number.isSafeInteger(netRuleAssignmentCount) && netRuleAssignmentCount > 0 &&
    inventoryNetNamesValid && netRuleAssignmentCount === perNetRoutingCount && Object.values(perNetRoutingFacts).every(fact =>
      fact?.trace_width_mm?.status === 'observed' && typeof fact.trace_width_mm.value?.value === 'string' &&
      fact.trace_width_mm.value.unit === 'mm');
  const perNetClearancesComplete = statistic?.status === 'observed' && Array.isArray(rows) &&
    statistic.value?.count === rows.length &&
    Number.isSafeInteger(netRuleAssignmentCount) && netRuleAssignmentCount > 0 &&
    inventoryNetNamesValid && netRuleAssignmentCount === perNetRoutingCount && Object.values(perNetRoutingFacts).every(fact =>
      fact?.clearance_mm?.status === 'observed' && typeof fact.clearance_mm.value?.value === 'string' &&
      fact.clearance_mm.value.unit === 'mm');
  const perNetViaDiametersComplete = statistic?.status === 'observed' && Array.isArray(rows) &&
    statistic.value?.count === rows.length &&
    Number.isSafeInteger(netRuleAssignmentCount) && netRuleAssignmentCount > 0 &&
    inventoryNetNamesValid && netRuleAssignmentCount === perNetRoutingCount && Object.values(perNetRoutingFacts).every(fact =>
      fact?.via_diameter_mm?.status === 'observed' && typeof fact.via_diameter_mm.value?.value === 'string' &&
      fact.via_diameter_mm.value.unit === 'mm');
  const perNetViaClearancesComplete = statistic?.status === 'observed' && Array.isArray(rows) &&
    statistic.value?.count === rows.length &&
    Number.isSafeInteger(netRuleAssignmentCount) && netRuleAssignmentCount > 0 &&
    inventoryNetNamesValid && netRuleAssignmentCount === perNetRoutingCount && Object.values(perNetRoutingFacts).every(fact =>
      fact?.via_clearance_mm?.status === 'observed' && typeof fact.via_clearance_mm.value?.value === 'string' &&
      fact.via_clearance_mm.value.unit === 'mm');
  const widthsComplete = routingValues?.trace_width_mm?.status === 'observed' || perNetWidthsComplete;
  const clearancesComplete = routingValues?.clearance_mm?.status === 'observed' || perNetClearancesComplete;
  const viaDiametersComplete = routingValues?.via_diameter_mm?.status === 'observed' || perNetViaDiametersComplete;
  const viaClearancesComplete = routingValues?.via_clearance_mm?.status === 'observed' || perNetViaClearancesComplete;
  const routingRuleSetComplete = widthsComplete && clearancesComplete && viaDiametersComplete && viaClearancesComplete;
  const numericSummary = document.createElement('p');
  numericSummary.className = 'message';
  numericSummary.textContent = `保守全局路由规则：${numericRows.join(' · ')}。` +
    (allNumericRulesObserved
      ? '四项数值已观测；仍需满足 PCB-IR 其他硬门槛，且不代表原生 DRC 通过。'
      : routingRuleSetComplete
        ? '线宽、Track 间距与 Via 外径/净空已从全局或完整逐 Net 规则捕获；仍须满足 PCB-IR 其他硬门槛。'
        : '路由尺寸或逐 Net 规则覆盖未完整观测，自动路由门槛保持关闭。');
  const edgeFact = routingValues?.edge_clearance_mm;
  const edgeClearanceText = edgeFact?.status === 'observed' &&
    typeof edgeFact.value?.value === 'string' && edgeFact.value.unit === 'mm'
    ? edgeFact.value.value + ' mm' : '未知';
  const viaDrillFact = routingValues?.via_drill_mm;
  const viaDrillText = viaDrillFact?.status === 'observed' &&
    typeof viaDrillFact.value?.value === 'string' && viaDrillFact.value.unit === 'mm'
    ? viaDrillFact.value.value + ' mm' : '未知（制造规则未闭合）';
  numericSummary.textContent += ' 板边净空：' + edgeClearanceText + '。过孔钻孔：' + viaDrillText + '。';
  container.append(numericSummary);
  const perNetWidthRows = perNetWidthsComplete ? Object.entries(perNetRoutingFacts)
    .map(([name, facts]) => [name, facts.trace_width_mm.value.value])
    .sort(([left], [right]) => left.localeCompare(right)) : [];
  if (perNetWidthRows.length) {
    const perNetSummary = document.createElement('p');
    perNetSummary.className = 'message';
    perNetSummary.textContent = 'Net 专属线宽：' + perNetWidthRows.slice(0, 64)
      .map(([name, value]) => name + ' ' + value + ' mm').join(' · ') +
      (perNetWidthRows.length > 64 ? ' · 另有 ' + (perNetWidthRows.length - 64) + ' 个 Net 未展开' : '');
    container.append(perNetSummary);
  }
  const perNetClearanceRows = perNetClearancesComplete ? Object.entries(perNetRoutingFacts)
    .map(([name, facts]) => [name, facts.clearance_mm.value.value])
    .sort(([left], [right]) => left.localeCompare(right)) : [];
  if (perNetClearanceRows.length) {
    const perNetSummary = document.createElement('p');
    perNetSummary.className = 'message';
    perNetSummary.textContent = 'Net 专属 Track/导电间距：' + perNetClearanceRows.slice(0, 64)
      .map(([name, value]) => name + ' ' + value + ' mm').join(' · ') +
      (perNetClearanceRows.length > 64 ? ' · 另有 ' + (perNetClearanceRows.length - 64) + ' 个 Net 未展开' : '');
    container.append(perNetSummary);
  }
  const perNetViaRows = perNetViaDiametersComplete && perNetViaClearancesComplete
    ? Object.entries(perNetRoutingFacts)
      .map(([name, facts]) => [name, facts.via_diameter_mm.value.value,
        facts.via_clearance_mm.value.value, facts.via_drill_mm?.status === 'observed'
          ? facts.via_drill_mm.value?.value : null])
      .sort(([left], [right]) => left.localeCompare(right)) : [];
  if (perNetViaRows.length) {
    const perNetSummary = document.createElement('p');
    perNetSummary.className = 'message';
    perNetSummary.textContent = 'Net 专属 Via：' + perNetViaRows.slice(0, 64)
      .map(([name, diameter, clearance, drill]) => name + ' OD ' + diameter + ' / 净空 ' + clearance +
        ' / ID ' + (drill ?? '未知')).join(' · ') +
      (perNetViaRows.length > 64 ? ' · 另有 ' + (perNetViaRows.length - 64) + ' 个 Net 未展开' : '');
    container.append(perNetSummary);
  }
  if (statistic?.status !== 'observed' || !Array.isArray(rows) || statistic.value?.count !== rows.length) {
    const message = document.createElement('p');
    message.className = 'message';
    message.textContent = 'Net 规则引用：' + (statistic?.reason ||
      (statistic?.status === 'unsupported' ? '当前 API 返回结构不支持安全解析' : '未知或未读取')) +
      '；引用信息和未观测数值保持未知。';
    container.append(message);
    return;
  }
  const summary = document.createElement('p');
  summary.className = 'message';
  const configurationName = statistic.value.configurationName?.status === 'observed'
    ? statistic.value.configurationName.value : '未知';
  summary.textContent = `Net 规则引用：${statistic.value.classCount} 个类、${statistic.value.netCount} 个独立 Net、` +
    `${statistic.value.memberCount} 条类成员；覆盖${statistic.value.coverage === 'complete' ? '完整' : '部分'}。` +
    `当前配置：${configurationName}。规则名/默认/未设置是 EDA 引用，不是尺寸或优先级结论。`;
  container.append(summary);
  const labels = {
    safe_spacing: '安全间距', track: 'Track', via_size: 'Via Size', copper_zone: 'Copper Zone',
    plane_zone: 'Plane Zone', blind_buried_via: 'Blind/Buried Via', net_length_range: 'Net Length Range',
    solder_mask_expansion: 'Solder Mask Expansion', paste_mask_expansion: 'Paste Mask Expansion',
  };
  const displayField = fact => fact?.status === 'observed'
    ? fact.value?.kind === 'unset' ? '未设置' : fact.value?.kind === 'default' ? '默认'
      : fact.value?.kind === 'configured' && typeof fact.value.name === 'string'
        ? fact.value.name : '未知'
    : fact?.status === 'unsupported' ? '不支持' : '未知';
  let renderedMembers = 0;
  for (const record of rows.slice(0, 256)) {
    const item = document.createElement('article');
    item.className = 'component-row';
    const title = document.createElement('h4');
    title.textContent = (record.type === 'netClass' ? 'Net-class · ' : 'Net · ') + record.name;
    item.append(title);
    const fields = document.createElement('p');
    fields.className = 'object-list';
    fields.textContent = Object.entries(labels).map(([key, label]) =>
      `${label}：${displayField(record.fields?.[key])}`).join(' · ');
    item.append(fields);
    if (record.type === 'netClass' && Array.isArray(record.sub)) {
      for (const entry of record.sub) {
        if (renderedMembers >= 512) break;
        renderedMembers += 1;
        const sub = document.createElement('p');
        sub.className = 'object-list';
        sub.textContent = '成员 Net · ' + entry.name + '：' + Object.entries(labels)
          .map(([key, label]) => `${label} ${displayField(entry.fields?.[key])}`).join(' · ');
        item.append(sub);
      }
      if (record.sub.length > Math.min(512, renderedMembers)) {
        const omitted = document.createElement('p');
        omitted.className = 'message';
        omitted.textContent = '部分成员规则未展开，以保持面板响应。';
        item.append(omitted);
      }
    }
    container.append(item);
  }
  if (rows.length > 256) {
    const omitted = document.createElement('p');
    omitted.className = 'message';
    omitted.textContent = `其余 ${rows.length - 256} 条规则未展开。`;
    container.append(omitted);
  }
}

export function renderNetInventory(statistic, rows, currentDocument, pads = [], components = [], pins = [],
  logicalPinCoverage = null, explicitNoConnectCoverage = null, copperPrimitives = null,
  physicalPadCoverage = null) {
  currentNets = rows;
  currentNetStatistic = statistic;
  currentNetPads = Array.isArray(pads) ? pads : [];
  currentNetComponents = Array.isArray(components) ? components : [];
  currentNetPins = Array.isArray(pins) ? pins : [];
  currentLogicalPinCoverage = logicalPinCoverage;
  currentExplicitNoConnectCoverage = explicitNoConnectCoverage;
  currentNetDocument = currentDocument;
  currentNetCopperPrimitives = Array.isArray(copperPrimitives) ? copperPrimitives : null;
  currentPhysicalPadCoverage = physicalPadCoverage;
  const list = byId('net-inventory');
  const note = byId('net-browser-note');
  const count = byId('net-browser-count');
  list.replaceChildren();

  const documentType = currentDocument?.status === 'observed' ? currentDocument.value?.documentType : null;
  exportSchematicBomButton.disabled = currentDocument !== lastSnapshot?.currentDocument ||
    lastSnapshot?.status !== 'observed' || lastSnapshot?.project?.status !== 'observed' || documentType !== 1 ||
    typeof globalThis.eda?.sch_ManufactureData?.getBomFile !== 'function';
  schematicBomFormat.disabled = exportSchematicBomButton.disabled;
  netPadFilter.disabled = documentType !== 3;
  if (documentType !== 3) netPadFilter.value = 'all';
  const pinCoverage = byId('schematic-pin-net-coverage');
  if (documentType === 1) {
    const capturedRows = Array.isArray(pins) ? pins : null;
    const totals = { mapped: 0, empty: 0, unknown: 0, explicitNc: 0, ncUnknown: 0 };
    for (const pin of capturedRows || []) {
      const net = pin?.net;
      if (net?.status === 'observed' && (net.value === null || net.value === '')) totals.empty += 1;
      else if (net?.status === 'observed' && typeof net.value === 'string') totals.mapped += 1;
      else totals.unknown += 1;
      const noConnect = pin?.noConnect;
      if (noConnect?.status === 'observed' && noConnect.value === true) totals.explicitNc += 1;
      else if (noConnect?.status !== 'observed' || typeof noConnect.value !== 'boolean') totals.ncUnknown += 1;
    }
    const reportedCount = logicalPinCoverage?.status === 'observed' &&
      Number.isSafeInteger(logicalPinCoverage.value?.count)
      ? String(logicalPinCoverage.value.count)
      : `UNKNOWN:${logicalPinCoverage?.reason || 'logical_pin_count_unavailable'}`;
    const ncReportedCount = explicitNoConnectCoverage?.status === 'observed' &&
      Number.isSafeInteger(explicitNoConnectCoverage.value?.count)
      ? String(explicitNoConnectCoverage.value.count)
      : `UNKNOWN:${explicitNoConnectCoverage?.reason || 'explicit_nc_count_unavailable'}`;
    pinCoverage.textContent = `本次捕获逻辑 Pin：明细行 ${capturedRows?.length ?? 'UNKNOWN:not_returned'}；API Pin 数 ${reportedCount}；Net 非空 ${totals.mapped}、空/无连接 ${totals.empty}、未知 ${totals.unknown}；显式 NC ${totals.explicitNc}（API 数 ${ncReportedCount}），NC 未知 ${totals.ncUnknown}。各计数分别保留，不表示完整工程覆盖。`;
  } else {
    pinCoverage.textContent = documentType === null
      ? '当前文档身份未知；原理图 Pin—Net 摘要不可用。'
      : '当前焦点不是原理图页；本次没有原理图 Pin—Net 摘要。';
  }
  if (![1, 3].includes(documentType)) {
    count.textContent = '未知';
    note.textContent = currentDocument?.status === 'observed'
      ? '当前文档不支持 Net 清单读取。'
      : '当前焦点文档未知；没有可确认的 Net 清单。';
    netFilter.value = '';
    return;
  }

  note.textContent = documentType === 1
    ? '范围为当前原理图页；Wire 计数来自页 UUID 匹配的网络信息。仅将已观测且名称完全相同的逻辑 Pin 显示在唯一 Net 行下；清单可能不完整，且不表示 Pin→Pad 映射。'
    : '范围为当前 PCB；API Length 以 JSON 原始值显示，单位和计算含义未知。按 Pad 原始 Net 名精确列出已捕获物理 Pad；捕获可能不完整，不推导逻辑 Pin→Pad，也不表示连通或 DRC。可筛选对应名称的铜图元，或重新读取飞线并按此名称筛选。';
  const query = typeof netFilter.value === 'string' ? netFilter.value.trim().toLowerCase() : '';

  if (!Array.isArray(rows)) {
    count.textContent = statistic?.status === 'observed'
      ? `API 统计 ${statistic.value.count} 个网络，但没有可展示的网络明细。`
      : `网络清单未知 · ${statistic?.reason || '未观测'}`;
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前捕获没有返回 Net 明细。';
    list.append(empty);
    if (documentType === 1) appendExplicitNcPinDetails(list, pins, explicitNoConnectCoverage, query);
    return;
  }

  const netNameCounts = new Map();
  for (const row of rows) {
    if (row?.name?.status !== 'observed' || typeof row.name.value !== 'string') continue;
    netNameCounts.set(row.name.value, (netNameCounts.get(row.name.value) || 0) + 1);
  }
  const padsForNet = name => currentNetPads.filter(pad => pad?.net?.status === 'observed' &&
    typeof pad.net.value === 'string' && pad.net.value === name);
  const netInventoryComplete = statistic?.status === 'observed' &&
    Number.isSafeInteger(statistic.value?.count) && statistic.value.count === rows.length;
  const netNamesComplete = netInventoryComplete && rows.every(row => row?.name?.status === 'observed' &&
    typeof row.name.value === 'string' && netNameCounts.get(row.name.value) === 1);
  const padInventoryComplete = physicalPadCoverage?.status === 'observed' &&
    Number.isSafeInteger(physicalPadCoverage.value?.count) &&
    physicalPadCoverage.value.count === currentNetPads.length &&
    currentNetPads.every(pad => pad?.net?.status === 'observed' &&
      (typeof pad.net.value === 'string' || pad.net.value === null));
  const noCapturedPadFilterAvailable = netNamesComplete && padInventoryComplete;
  const pinsForNet = name => currentNetPins.filter(pin => pin?.net?.status === 'observed' &&
    typeof pin.net.value === 'string' && pin.net.value === name);
  const pinSearchText = pin => [pin?.primitiveId, pin?.componentPrimitiveId, pin?.designator,
    pin?.number, pin?.name].map(fact => textFact(fact, value => String(value))).join(' ').toLowerCase();
  const visible = rows.filter(row => {
    const name = row?.name?.status === 'observed' && typeof row.name.value === 'string'
      ? row.name.value : '';
    const explicitNetClasses = row?.explicitNetClassNames?.status === 'observed' &&
      Array.isArray(row.explicitNetClassNames.value)
      ? row.explicitNetClassNames.value.join(' ').toLowerCase() : '';
    if (selectedNetName !== null) return name === selectedNetName;
    const padFilterMode = netPadFilter.value || 'all';
    if (documentType === 3 && padFilterMode !== 'all') {
      if (!name || netNameCounts.get(name) !== 1) return false;
      const hasCapturedPad = padsForNet(name).length > 0;
      if (padFilterMode === 'has-captured-pad' && !hasCapturedPad) return false;
      if (padFilterMode === 'no-captured-pad' && (!noCapturedPadFilterAvailable || hasCapturedPad)) return false;
    }
    if (!query || name.toLowerCase().includes(query) || explicitNetClasses.includes(query)) return true;
    if (!name || netNameCounts.get(name) !== 1) return false;
    return documentType === 3
      ? padsForNet(name).some(pad => netPadSearchText(pad, currentNetComponents).includes(query))
      : documentType === 1 && pinsForNet(name).some(pin => pinSearchText(pin).includes(query));
  });
  count.textContent = statistic?.status === 'observed'
    ? `显示 ${visible.length} / ${rows.length} 个网络 · 捕获统计 ${statistic.value.count}`
    : `显示 ${visible.length} / ${rows.length} 个网络 · 捕获统计未知`;
  if (documentType === 3) {
    const netClassStatistic = lastSnapshot?.statistics?.netClasses;
    count.textContent += netClassStatistic?.status === 'observed' &&
      Number.isSafeInteger(netClassStatistic.value?.count) && Number.isSafeInteger(netClassStatistic.value?.memberCount)
      ? ' · 显式 Net-class ' + netClassStatistic.value.count + ' 个 / ' + netClassStatistic.value.memberCount + ' 条成员关系（不包含规则尺寸）'
      : ' · 显式 Net-class 清单未知：' + (netClassStatistic?.reason || 'not_observed');
  }
  if (documentType === 3 && netPadFilter.value === 'no-captured-pad' && !noCapturedPadFilterAvailable) {
    count.textContent += ' · 无同名 Pad 筛选不可判定：Net 名称或 Net/Pad 覆盖不完整';
  }

  if (visible.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = documentType === 3 && netPadFilter.value === 'no-captured-pad' && !noCapturedPadFilterAvailable
      ? '当前捕获不足以判断哪些 Net 没有同名 Pad。'
      : rows.length ? '没有匹配的 Net 或物理 Pad。' : 'API 返回的网络明细为空。';
    list.append(empty);
    if (documentType === 1) appendExplicitNcPinDetails(list, pins, explicitNoConnectCoverage, query);
    return;
  }

  for (const row of visible.slice(0, 200)) {
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    heading.textContent = textFact(row?.name, value => String(value));
    if (row?.name?.status !== 'observed') heading.title = row?.name?.reason || '网络名称未知';
    article.append(heading);
    const netNameForHighlight = row?.name?.status === 'observed' && typeof row.name.value === 'string'
      ? row.name.value : null;
    if (documentType === 3 && netNameForHighlight && netNameCounts.get(netNameForHighlight) === 1) {
      appendNetLengthRefreshControl(article, netNameForHighlight, row);
      appendNetHighlightControls(article, netNameForHighlight);
      appendNetSelectionControl(article, netNameForHighlight);
      appendNetPadSelectionControl(article, netNameForHighlight);
    }
    if (documentType === 1 && netNameForHighlight && netNameCounts.get(netNameForHighlight) === 1) {
      appendSchematicNetCrossProbe(article, row, netNameForHighlight);
    }

    const detail = document.createElement('p');
    detail.className = 'object-list';
    detail.textContent = documentType === 1
      ? `当前页 Wire 数：${textFact(row?.wireCount, value => String(value))}`
      : `PCB API 原始长度（JSON；单位和含义未知）：${nativeNetLengthJson(row?.length)}`;
    article.append(detail);
    if (documentType === 3) {
      const netClassDetail = document.createElement('p');
      netClassDetail.className = 'object-list';
      const netClassFact = row?.explicitNetClassNames;
      if (netClassFact?.status === 'observed' && Array.isArray(netClassFact.value)) {
        netClassDetail.textContent = netClassFact.value.length
          ? '显式 Net-class 成员：' + netClassFact.value.join('、') + '（默认类归属与规则尺寸未推断）'
          : '显式 Net-class 清单未列出该 Net；默认类归属与规则尺寸未知。';
      } else {
        netClassDetail.textContent = '显式 Net-class 成员未知 · ' + (netClassFact?.reason || 'not_observed');
      }
      article.append(netClassDetail);
    }
    if (documentType === 1) {
      const pinDetail = document.createElement('div');
      pinDetail.className = 'object-list';
      const netName = row?.name?.status === 'observed' && typeof row.name.value === 'string'
        ? row.name.value : null;
      if (netName === null) {
        pinDetail.textContent = '逻辑 Pin：Net 名称未知，无法安全归类。';
      } else if (netNameCounts.get(netName) !== 1) {
        pinDetail.textContent = '逻辑 Pin：Net 名称重复，无法安全归类。';
      } else {
        const matchingPins = pinsForNet(netName);
        const visiblePins = matchingPins.filter(pin => !query || netName.toLowerCase().includes(query) ||
          pinSearchText(pin).includes(query));
        if (visiblePins.length) {
          const pinTitle = document.createElement('strong');
          pinTitle.textContent = '已观测逻辑 Pin（不保证完整；不表示 Pin→Pad 映射）：';
          pinDetail.append(pinTitle);
          const pinRows = document.createElement('ul');
          pinRows.className = 'schematic-pin-net-rows';
          for (const pin of visiblePins) {
            const pinRow = document.createElement('li');
            pinRow.className = 'schematic-pin-net-row';
            const designator = textFact(pin?.designator, value => String(value));
            const primitiveId = textFact(pin?.primitiveId, value => String(value));
            pinRow.textContent = `${designator} · Pin ${formatPin(pin)} · ID ${primitiveId}`;
            appendSchematicPinCrossProbe(pinRow, pin, netName);
            pinRows.append(pinRow);
          }
          pinDetail.append(pinRows);
        } else {
          pinDetail.textContent = query
            ? '当前筛选没有匹配的已观测逻辑 Pin。'
            : '未捕获到 Net 名称完全匹配的已观测逻辑 Pin；这不表示该 Net 没有 Pin。';
        }
      }
      article.append(pinDetail);
    }
    if (documentType === 3) {
      const padDetail = document.createElement('div');
      padDetail.className = 'object-list';
      const netName = row?.name?.status === 'observed' && typeof row.name.value === 'string'
        ? row.name.value : null;
      if (netName === null || !netName) {
        padDetail.textContent = '物理 Pad：网络名称未知。';
      } else if (netNameCounts.get(netName) !== 1) {
        padDetail.textContent = '物理 Pad：Net 名称重复，无法安全对应。';
      } else {
        const matchingPads = padsForNet(netName);
        if (matchingPads.length) {
          const padTitle = document.createElement('strong');
          padTitle.textContent = '已捕获物理 Pad（不保证完整）：';
          padDetail.append(padTitle);
          const padRows = document.createElement('ul');
          padRows.className = 'pad-net-rows';
          const visiblePads = matchingPads.filter(pad => !query || netName.toLowerCase().includes(query) ||
            netPadSearchText(pad, currentNetComponents).includes(query));
          for (const pad of visiblePads) {
            const padRow = document.createElement('li');
            padRow.className = 'pad-net-row';
            const owner = netPadOwner(pad, currentNetComponents);
            const label = document.createElement('span');
            const padNumber = textFact(pad?.number, value => String(value));
            const padId = textFact(pad?.primitiveId, value => String(value));
            label.textContent = `${owner.label} · Pad ${padNumber}（ID ${padId}）`;
            padRow.append(label);
            const ownerResolution = capturedPadOwnerResolution(pad, currentNetComponents);
            if (ownerResolution.status !== 'resolved') {
              const resolutionDetail = document.createElement('small');
              resolutionDetail.className = 'pad-net-facts';
              resolutionDetail.textContent = `器件归属状态：${ownerResolution.status} · 原因：${ownerResolution.reason}`;
              padRow.append(resolutionDetail);
            }
            if (owner.componentPrimitiveId) {
              const locate = document.createElement('button');
              locate.type = 'button';
              locate.className = 'secondary pad-net-focus';
              locate.textContent = '定位器件中心';
              locate.addEventListener('click', () => {
                if (pcbPreview.selectComponentByPrimitiveId(owner.componentPrimitiveId)) {
                  byId('pcb-preview-status').textContent = '已从 Net/Pad 清单选择该器件中心；此示意不表示 Pad 坐标。';
                  byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                } else {
                  byId('pcb-preview-status').textContent = '该器件没有可观测位置示意，无法定位。';
                }
              });
              padRow.append(locate);
              const captured = uniqueCapturedPad(padId);
              if (captured?.x?.status === 'observed' && Number.isFinite(captured.x.value) &&
                captured?.y?.status === 'observed' && Number.isFinite(captured.y.value)) {
                const locatePosition = document.createElement('button');
                locatePosition.type = 'button';
                locatePosition.className = 'secondary pad-net-position-focus';
                locatePosition.textContent = '查看 Pad 原始 X/Y';
                locatePosition.addEventListener('click', () => {
                  if (pcbPreview.selectPadByPrimitiveId(padId)) {
                    byId('pcb-preview-status').textContent = '已显示该 Pad 的 API 原始 X/Y 字段；坐标框架和锚点未验证，未叠加到器件位置图。';
                    byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
                  } else {
                    byId('pcb-preview-status').textContent = '该 Pad 原始 X/Y 当前无法显示：Pad ID、器件归属或器件预览位置无法唯一确认。';
                  }
                });
                padRow.append(locatePosition);
              }
            }
            const rawValue = fact => fact?.status === 'observed' &&
              (typeof fact.value === 'string' || typeof fact.value === 'boolean' ||
                (typeof fact.value === 'number' && Number.isFinite(fact.value)))
              ? String(fact.value) : '未知';
            const padTypeValue = pad?.padType?.status === 'observed'
              ? `${({ 0: '普通焊盘', 1: '测试点', 2: '标识点' }[pad.padType.value] || '未识别')}（原值 ${rawValue(pad.padType)}）`
              : '未知';
            const nativeFacts = document.createElement('small');
            nativeFacts.className = 'pad-net-facts';
            nativeFacts.textContent = `原始 API：X ${rawValue(pad?.x)} · Y ${rawValue(pad?.y)} · 旋转 ${rawValue(pad?.rotation)} · Layer ${rawValue(pad?.layer)} · Pad 类型 ${padTypeValue} · 金属化 ${rawValue(pad?.metallization)} · 孔偏移 X ${rawValue(pad?.holeOffsetX)} Y ${rawValue(pad?.holeOffsetY)} · 孔角 ${rawValue(pad?.holeRotation)}；坐标、孔偏移单位与参考框架未验证。`;
            padRow.append(nativeFacts);
            appendPadRawGeometry(padRow, pad);
            padRows.append(padRow);
          }
          padDetail.append(padRows);
          if (query && !visiblePads.length) {
            const noPadMatch = document.createElement('p');
            noPadMatch.textContent = '当前筛选没有匹配的已捕获物理 Pad。';
            padDetail.append(noPadMatch);
          }
        } else {
          padDetail.textContent = query
            ? '当前筛选没有匹配的已捕获物理 Pad。'
            : '未捕获到该网络的已观测物理 Pad；这不表示网络没有焊盘。';
        }
      }
      article.append(padDetail);

      if (netName && netNameCounts.get(netName) === 1) {
        const copperAction = document.createElement('div');
        copperAction.className = 'task-controls';
        const filterButton = document.createElement('button');
        filterButton.type = 'button';
        filterButton.className = 'secondary';
        filterButton.textContent = '在铜图元明细中筛选此 Net';
        filterButton.disabled = !Array.isArray(currentNetCopperPrimitives);
        filterButton.addEventListener('click', () => {
          if (!Array.isArray(currentNetCopperPrimitives)) return;
          copperPrimitiveFilter.value = '';
          renderCopperPrimitiveInventory(currentNetCopperPrimitives, currentNetDocument, netName);
          byId('copper-primitives').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        });
        copperAction.append(filterButton);

        const ratlineButton = document.createElement('button');
        ratlineButton.type = 'button';
        ratlineButton.className = 'secondary';
        ratlineButton.textContent = '读取并筛选此 Net 飞线';
        ratlineButton.disabled = !isCapturedPcbTarget(lastSnapshot) || ratlinesRunning;
        ratlineButton.addEventListener('click', async () => {
          if (ratlineButton.disabled) return;
          ratlineButton.disabled = true;
          await readCurrentPcbRatlines(netName);
          ratlineButton.disabled = !isCapturedPcbTarget(lastSnapshot) || ratlinesRunning;
        });
        copperAction.append(ratlineButton);
        article.append(copperAction);
      }
    }
    list.append(article);
  }

  if (visible.length > 200) {
    const cap = document.createElement('p');
    cap.className = 'message';
    cap.textContent = `仅显示前 200 个匹配网络，共 ${visible.length} 个。`;
    list.append(cap);
  }
  if (documentType === 1) appendExplicitNcPinDetails(list, pins, explicitNoConnectCoverage, query);
}

function netPadOwner(pad, components) {
  const ownerFact = pad?.componentPrimitiveId || pad?.parentComponentPrimitiveId;
  const ownerIds = [ownerFact, pad?.parentComponentPrimitiveId].map(observedComponentId);
  const validIds = ownerIds.filter(identity => identity.id).map(identity => identity.id);
  const uniqueOwnerIds = new Set(validIds);
  if (uniqueOwnerIds.size !== 1 || ownerIds.some(identity => identity.invalid) ||
    (pad?.componentPrimitiveId && pad.componentPrimitiveId.status !== 'observed')) {
    return { label: '器件归属未知', componentPrimitiveId: null };
  }
  const [ownerId] = uniqueOwnerIds;
  const matches = components.filter(component => observedComponentId(component?.primitiveId).id === ownerId);
  if (matches.length !== 1) return { label: '器件归属未知', componentPrimitiveId: null };
  const designator = textFact(matches[0].designator, value => String(value));
  return {
    label: designator === '未知' ? '器件位号未知' : designator,
    componentPrimitiveId: ownerId,
  };
}

function capturedPadOwnerResolution(pad, components) {
  const componentFact = pad?.componentPrimitiveId;
  const parentFact = pad?.parentComponentPrimitiveId;
  const componentId = observedComponentId(componentFact);
  const parentId = observedComponentId(parentFact);
  if ((componentId.observed && componentId.invalid) || (parentId.observed && parentId.invalid)) {
    return { status: 'unknown', reason: 'owner_id_empty_or_invalid', componentPrimitiveId: null };
  }
  if (componentFact && componentFact.status !== 'observed') {
    return {
      status: componentFact.reason?.includes('conflict') ? 'conflict' : 'unknown',
      reason: componentFact.reason || 'component_owner_not_observed',
      componentPrimitiveId: null,
    };
  }
  const ownerIds = new Set([componentId.id, parentId.id].filter(Boolean));
  if (ownerIds.size > 1 || [componentFact, parentFact].some(fact =>
    fact?.status === 'unknown' && fact.reason === 'pad_parent_component_conflict')) {
    return { status: 'conflict', reason: 'pad_owner_evidence_conflict', componentPrimitiveId: null };
  }
  if (ownerIds.size === 0) {
    return {
      status: 'unknown',
      reason: componentFact?.reason || parentFact?.reason || 'pad_owner_not_observed',
      componentPrimitiveId: null,
    };
  }
  const [ownerId] = ownerIds;
  const matches = components.filter(component => observedComponentId(component?.primitiveId).id === ownerId);
  if (matches.length !== 1) {
    return {
      status: 'unknown',
      reason: matches.length ? 'component_identity_not_unique_in_capture' : 'component_not_present_in_capture',
      componentPrimitiveId: null,
    };
  }
  return { status: 'resolved', reason: 'unique_observed_component_in_capture', componentPrimitiveId: ownerId };
}

function netPadSearchText(pad, components) {
  const value = fact => fact?.status === 'observed' &&
    (typeof fact.value === 'string' || (typeof fact.value === 'number' && Number.isFinite(fact.value)))
    ? String(fact.value) : '未知';
  const owner = netPadOwner(pad, components);
  const ownerDiagnostics = [pad?.componentPrimitiveId, pad?.parentComponentPrimitiveId]
    .flatMap(fact => [fact?.status, fact?.reason])
    .filter(value => typeof value === 'string')
    .join(' ');
  return `${owner.label} Pad ${value(pad?.number)} ID ${value(pad?.primitiveId)} ` +
    `X ${value(pad?.x)} Y ${value(pad?.y)} ${value(pad?.rotation)} ${value(pad?.layer)} ${ownerDiagnostics}`.toLowerCase();
}

const copperPrimitiveLabels = Object.freeze({
  line: '直线走线',
  arc: '圆弧走线',
  via: '过孔',
  board_outline: '板框折线',
  copper_pour: '覆铜边框',
});

function observedSearchValue(fact) {
  return fact?.status === 'observed' && (typeof fact.value === 'string' || typeof fact.value === 'number')
    ? String(fact.value) : '';
}

function primitiveMatches(row, query) {
  if (!query) return true;
  return [
    row?.kind,
    copperPrimitiveLabels[row?.kind],
    observedSearchValue(row?.primitiveId),
    observedSearchValue(row?.net),
    observedSearchValue(row?.layer),
  ].some(value => typeof value === 'string' && value.toLowerCase().includes(query));
}

function addCopperPrimitiveFields(fields, primitive) {
  const addPrimitiveCell = (row, label, fact, formatter = value => String(value)) => {
    const cell = document.createElement('div');
    cell.className = 'inventory-cell';
    const caption = document.createElement('span');
    caption.className = 'inventory-label';
    caption.textContent = label;
    const value = document.createElement('span');
    if (fact?.status === 'observed') value.textContent = formatter(fact.value);
    else {
      const reason = typeof fact?.reason === 'string' && fact.reason.length ? fact.reason : '未观测';
      value.textContent = `未知 · ${reason}`;
      value.title = reason;
    }
    cell.append(caption, value);
    row.append(cell);
  };
  const netText = value => value === '' ? '""（API 原值）' : String(value);
  const addRawPolygonSource = (label, fact) => {
    if (fact?.status !== 'observed') {
      addPrimitiveCell(fields, label, fact);
      return;
    }
    const cell = document.createElement('div');
    cell.className = 'inventory-cell';
    const disclosure = document.createElement('details');
    disclosure.className = 'raw-source-details';
    const summary = document.createElement('summary');
    summary.className = 'inventory-label';
    summary.textContent = `${label} · 展开查看`;
    const source = document.createElement('pre');
    source.className = 'task-result';
    source.textContent = '展开后加载原始 API 值。';
    disclosure.addEventListener('toggle', () => {
      if (disclosure.open && source.textContent === '展开后加载原始 API 值。') {
        source.textContent = JSON.stringify(fact.value, null, 2);
      }
    });
    disclosure.append(summary, source);
    cell.append(disclosure);
    fields.append(cell);
  };
  addPrimitiveCell(fields, 'Primitive ID', primitive.primitiveId);
  if (primitive.kind === 'line' || primitive.kind === 'arc') {
    addPrimitiveCell(fields, 'Net', primitive.net, netText);
    addPrimitiveCell(fields, 'Layer', primitive.layer);
    addPrimitiveCell(fields, '起点 X · API 原值', primitive.startX);
    addPrimitiveCell(fields, '起点 Y · API 原值', primitive.startY);
    addPrimitiveCell(fields, '终点 X · API 原值', primitive.endX);
    addPrimitiveCell(fields, '终点 Y · API 原值', primitive.endY);
    addPrimitiveCell(fields, '线宽 · API 原值', primitive.lineWidth);
    if (primitive.kind === 'arc') addPrimitiveCell(fields, '弧角 · API 原值', primitive.arcAngle);
  } else if (primitive.kind === 'via') {
    addPrimitiveCell(fields, 'Net', primitive.net, netText);
    addPrimitiveCell(fields, 'Layer', primitive.layer);
    addPrimitiveCell(fields, 'X · API 原值', primitive.x);
    addPrimitiveCell(fields, 'Y · API 原值', primitive.y);
    addPrimitiveCell(fields, '孔径 · API 原值', primitive.holeDiameter);
    addPrimitiveCell(fields, '外径 · API 原值', primitive.diameter);
    if (primitive.viaType !== undefined) addPrimitiveCell(fields, '过孔类型', primitive.viaType);
    if (primitive.blindViaRule !== undefined) addPrimitiveCell(fields, '盲埋孔规则', primitive.blindViaRule);
  } else if (primitive.kind === 'board_outline') {
    addPrimitiveCell(fields, 'Net', primitive.net, netText);
    addPrimitiveCell(fields, 'Layer', primitive.layer);
    addPrimitiveCell(fields, '线宽 · API 原值', primitive.lineWidth);
    if (primitive.polygonSource !== undefined) {
      addRawPolygonSource('Polygon source · API 原值', primitive.polygonSource);
    }
  } else if (primitive.kind === 'copper_pour') {
    addPrimitiveCell(fields, 'Net', primitive.net, netText);
    addPrimitiveCell(fields, 'Layer', primitive.layer);
    addPrimitiveCell(fields, '边框线宽 · API 原值', primitive.lineWidth);
    if (primitive.pourFillMethod !== undefined) addPrimitiveCell(fields, '填充方法', primitive.pourFillMethod);
    if (primitive.pourName !== undefined) addPrimitiveCell(fields, '名称', primitive.pourName);
    if (primitive.complexPolygonSource !== undefined) {
      addRawPolygonSource('Complex polygon source · API 原值', primitive.complexPolygonSource);
    }
  }
}

function renderCopperPrimitiveInventory(rows, currentDocument, netNameFilter = null, primitiveIdFilter = null,
  layerIdFilter = null) {
  const list = byId('copper-primitives');
  const count = byId('copper-primitive-count');
  for (const child of Array.from(count.children || [])) child.remove();
  currentCopperPrimitives = rows;
  currentCopperPrimitiveDocument = currentDocument;
  currentCopperPrimitiveSelectionRows = null;
  list.replaceChildren();

  if (currentDocument?.status !== 'observed') {
    count.textContent = '当前文档状态未知；PCB 铜图元不显示。';
    return;
  }
  if (currentDocument.value?.documentType !== 3) {
    count.textContent = '当前焦点不是 PCB；板级铜图元不适用。';
    return;
  }
  if (!Array.isArray(rows)) {
    count.textContent = '铜图元明细未捕获；请参考上方统计，列表空白不表示对象不存在。';
    return;
  }
  if (rows.length === 0) {
    count.textContent = '捕获明细 0 条；请结合上方对象统计判断，空列表本身不证明采集完整。';
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前捕获未返回铜图元明细。';
    list.append(empty);
    return;
  }

  const query = String(copperPrimitiveFilter.value || '').trim().toLowerCase();
  const scoped = rows.filter(row => (netNameFilter === null ||
      (row?.net?.status === 'observed' && row.net.value === netNameFilter)) &&
    (primitiveIdFilter === null || observedSearchValue(row?.primitiveId) === primitiveIdFilter) &&
    (layerIdFilter === null || observedLayerId(row?.layer) === layerIdFilter));
  const matching = scoped.filter(row => primitiveMatches(row, query));
  currentCopperPrimitiveSelectionRows = matching;
  const visible = matching.slice(0, 200);
  const bulkSelection = getCopperBulkSelection(matching);
  const filterLabel = primitiveIdFilter !== null ? `对象 ${primitiveIdFilter} 铜图元`
    : layerIdFilter !== null ? `API Layer ID ${layerIdFilter}（精确匹配已捕获图元）`
      : netNameFilter === null ? '本次捕获明细' : `Net ${netNameFilter} 铜图元`;
  count.textContent = `${filterLabel}${layerIdFilter !== null ? ' ·' : ''}` +
    `匹配 ${matching.length} / ${scoped.length} 条${matching.length > visible.length ? `；显示前 ${visible.length} 条` : ''}` +
    `；唯一可选 ID ${bulkSelection.ids.length} 个，排除缺失/歧义 ID ${bulkSelection.excludedObjectReferences} 个。` +
    (layerIdFilter !== null ? '未知 Layer ID 已排除，结果不代表该层完整覆盖。' : '');
  appendCopperBulkSelectionControl(count, bulkSelection, rows, lastSnapshot, currentDocument,
    netNameFilter, primitiveIdFilter, layerIdFilter);
  if (matching.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '没有匹配的铜图元。';
    list.append(empty);
    return;
  }

  for (const primitive of visible) {
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    heading.textContent = copperPrimitiveLabels[primitive?.kind] || `对象类型未知 · ${String(primitive?.kind ?? 'unknown')}`;
    article.append(heading);
    const fields = document.createElement('div');
    fields.className = 'inventory-grid';
    addCopperPrimitiveFields(fields, primitive || {});
    article.append(fields);
    appendCopperNetNavigation(article, primitive);
    const primitiveId = primitive?.primitiveId?.status === 'observed' &&
      typeof primitive.primitiveId.value === 'string' && primitive.primitiveId.value.length > 0
      ? primitive.primitiveId.value : null;
    const label = copperPrimitiveLabels[primitive?.kind];
    if (primitiveId && label) {
      appendCapturedPrimitiveSelectionControl(article, primitiveId, `在 EDA 中选择此${label}（Beta）`,
        uniqueCapturedCopperPrimitive, label, 'copper');
    }
    list.append(article);
  }
}

function getCopperBulkSelection(matching) {
  const ids = new Set();
  let excludedObjectReferences = 0;
  for (const primitive of matching) {
    const id = primitive?.primitiveId?.status === 'observed' &&
      typeof primitive.primitiveId.value === 'string' && primitive.primitiveId.value.length > 0
      ? primitive.primitiveId.value : null;
    if (!id || !uniqueCapturedCopperPrimitive(id)) {
      excludedObjectReferences += 1;
      continue;
    }
    ids.add(id);
  }
  return { rows: matching, ids: [...ids], excludedObjectReferences, overLimit: ids.size > MAX_DRC_BULK_SELECTION_IDS };
}

function sameCopperBulkSelection(left, right) {
  return left.rows.length === right.rows.length && left.rows.every((row, index) => row === right.rows[index]) &&
    left.ids.length === right.ids.length && left.ids.every((id, index) => id === right.ids[index]) &&
    left.excludedObjectReferences === right.excludedObjectReferences && left.overLimit === right.overLimit;
}

function appendCopperBulkSelectionControl(container, selection, capturedRows, snapshot, capturedDocument,
  netNameFilter, primitiveIdFilter, layerIdFilter) {
  const api = globalThis.eda?.pcb_SelectControl;
  const capturedTextFilter = String(copperPrimitiveFilter.value || '');
  const targetIsCurrent = isCapturedPcbTarget(snapshot) && currentNetDocument === capturedDocument &&
    capturedDocument === snapshot.currentDocument && currentCopperPrimitives === capturedRows &&
    currentCopperPrimitiveDocument === capturedDocument;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary copper-bulk-selection-action';
  button.textContent = '在 EDA 中选择当前筛选铜图元（Beta）';
  button.disabled = copperBulkSelectionRunning || !targetIsCurrent || !selection.ids.length || selection.overLimit ||
    typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function';
  const note = document.createElement('small');
  note.className = 'message copper-bulk-selection-note';
  note.textContent = `仅选择本次筛选中唯一捕获的 ID，最多 ${MAX_DRC_BULK_SELECTION_IDS} 个；选择可能替换或影响当前选集。真实宿主行为尚未验证。`;
  const status = document.createElement('small');
  status.className = 'message copper-bulk-selection-status';
  status.textContent = selection.overLimit
    ? `唯一可选对象超过上限 ${MAX_DRC_BULK_SELECTION_IDS} 个，请缩小筛选范围。`
    : `当前筛选可选 ${selection.ids.length} 个唯一图元；排除缺失或歧义 ID ${selection.excludedObjectReferences} 条。`;
  button.addEventListener('click', async () => {
    if (copperBulkSelectionRunning || !selection.ids.length || selection.overLimit) return;
    copperBulkSelectionRunning = true;
    button.disabled = true;
    let targetStillCurrent = targetIsCurrent;
    const currentSelection = () => {
      const query = String(copperPrimitiveFilter.value || '').trim().toLowerCase();
      const scoped = capturedRows.filter(row => (netNameFilter === null ||
          (row?.net?.status === 'observed' && row.net.value === netNameFilter)) &&
        (primitiveIdFilter === null || observedSearchValue(row?.primitiveId) === primitiveIdFilter) &&
        (layerIdFilter === null || observedLayerId(row?.layer) === layerIdFilter));
      return getCopperBulkSelection(scoped.filter(row => primitiveMatches(row, query)));
    };
    const captureStillMatches = target => lastSnapshot === snapshot && currentNetDocument === capturedDocument &&
      currentCopperPrimitives === capturedRows && currentCopperPrimitiveDocument === capturedDocument &&
      currentCopperPrimitiveSelectionRows === selection.rows &&
      isCapturedPcbTarget(snapshot) && drcTargetMatchesSnapshot(target, snapshot) &&
      String(copperPrimitiveFilter.value || '') === capturedTextFilter &&
      sameCopperBulkSelection(selection, currentSelection());
    try {
      const eda = globalThis.eda;
      let before;
      try {
        before = await readDrcTarget(eda);
      } catch {
        targetStillCurrent = false;
        status.textContent = '当前工程、PCB 焦点或铜图元捕获已变化；请重新捕获后操作。';
        return;
      }
      if (!captureStillMatches(before)) {
        targetStillCurrent = false;
        status.textContent = '当前工程、PCB 焦点、筛选条件或铜图元捕获已变化；请重新捕获后操作。';
        return;
      }
      if (await eda.pcb_SelectControl.doSelectPrimitives(selection.ids) !== true) {
        status.textContent = 'EDA Beta API 未接受筛选铜图元的选择请求。';
        return;
      }
      let selectedIds;
      let readbackFailed = false;
      try {
        selectedIds = await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId();
      } catch {
        readbackFailed = true;
      }
      let after;
      try {
        after = await readDrcTarget(eda);
      } catch { /* Report an accepted but unconfirmed request below. */ }
      if (!captureStillMatches(after || {})) {
        targetStillCurrent = false;
        status.textContent = 'API 已接受选择请求，但工程、PCB 焦点、筛选条件或铜图元捕获在读回期间变化；请求未确认。';
        return;
      }
      if (readbackFailed) {
        status.textContent = `API 已接受 ${selection.ids.length} 个对象的选择请求，但选中 ID 读回失败；未确认。`;
        return;
      }
      status.textContent = Array.isArray(selectedIds) && selection.ids.every(id => selectedIds.includes(id))
        ? `已读回确认 ${selection.ids.length} 个筛选铜图元均处于选中状态；排除缺失或歧义 ID ${selection.excludedObjectReferences} 条。`
        : 'API 已接受选择请求，但读回未包含全部请求 ID；结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `选择筛选铜图元失败${code}。`;
    } finally {
      copperBulkSelectionRunning = false;
      button.disabled = !targetStillCurrent || !selection.ids.length || selection.overLimit ||
        typeof globalThis.eda?.pcb_SelectControl?.doSelectPrimitives !== 'function' ||
        typeof globalThis.eda?.pcb_SelectControl?.getAllSelectedPrimitives_PrimitiveId !== 'function';
    }
  });
  container.append(button, note, status);
}

function appendCopperNetNavigation(article, primitive) {
  if (currentNetDocument?.status !== 'observed' || currentNetDocument.value?.documentType !== 3 ||
    !Array.isArray(currentNets)) return;
  const netName = primitive?.net?.status === 'observed' && typeof primitive.net.value === 'string'
    ? primitive.net.value : null;
  if (!netName) return;
  if (!hasUniqueCurrentPcbNet(netName)) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = '查看同名 Net 与 Pad';
  button.addEventListener('click', () => showNetDetails(netName));
  article.append(button);
}

function hasUniqueCurrentPcbNet(netName) {
  return currentNetDocument?.status === 'observed' && currentNetDocument.value?.documentType === 3 &&
    Array.isArray(currentNets) && typeof netName === 'string' && netName.length > 0 &&
    currentNets.filter(row => row?.name?.status === 'observed' && row.name.value === netName).length === 1;
}

async function isCurrentPcbNetLengthTarget(snapshot, capturedDocument, capturedRows, capturedRow, netName) {
  const matchesCapture = () => lastSnapshot === snapshot && currentNetDocument === capturedDocument &&
    capturedDocument === snapshot?.currentDocument && currentNets === capturedRows &&
    capturedRows.includes(capturedRow) && isCapturedPcbTarget(snapshot) && hasUniqueCurrentPcbNet(netName);
  if (!matchesCapture()) return false;

  const eda = globalThis.eda;
  const getProject = eda?.dmt_Project?.getCurrentProjectInfo;
  const getDocument = eda?.dmt_SelectControl?.getCurrentDocumentInfo;
  if (typeof getProject !== 'function' || typeof getDocument !== 'function') return false;
  const [project, current] = await Promise.all([
    getProject.call(eda.dmt_Project),
    getDocument.call(eda.dmt_SelectControl),
  ]);
  const projectUuid = snapshot.project.value.uuid;
  return matchesCapture() && project?.uuid === projectUuid &&
    current?.uuid === capturedDocument.value.uuid && current?.documentType === 3 &&
    (current.parentProjectUuid === undefined || current.parentProjectUuid === projectUuid);
}

function appendNetLengthRefreshControl(article, netName, capturedRow) {
  const snapshot = lastSnapshot;
  const capturedDocument = currentNetDocument;
  const capturedRows = currentNets;
  if (!hasUniqueCurrentPcbNet(netName) || !isCapturedPcbTarget(snapshot) ||
    capturedDocument !== snapshot.currentDocument || !capturedRows.includes(capturedRow) ||
    typeof globalThis.eda?.pcb_Net?.getNetLength !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary net-length-refresh-action';
  button.textContent = '重新读取长度';
  const status = document.createElement('small');
  status.className = 'message net-length-refresh-status';
  status.textContent = '尚未重新读取 API 长度。';
  button.addEventListener('click', async () => {
    button.disabled = true;
    status.textContent = '正在重新读取…';
    try {
      let beforeMatches;
      try {
        beforeMatches = await isCurrentPcbNetLengthTarget(snapshot, capturedDocument, capturedRows,
          capturedRow, netName);
      } catch {
        status.textContent = '无法确认当前工程和 PCB 身份；未显示长度。';
        return;
      }
      if (!beforeMatches) {
        status.textContent = '当前工程、PCB 文档或 Net 捕获已变化；请重新捕获后读取。';
        return;
      }

      let value;
      let readFailed = false;
      try {
        const api = globalThis.eda?.pcb_Net;
        value = await api.getNetLength.call(api, netName);
      } catch {
        readFailed = true;
      }

      let afterMatches;
      try {
        afterMatches = await isCurrentPcbNetLengthTarget(snapshot, capturedDocument, capturedRows,
          capturedRow, netName);
      } catch {
        status.textContent = '读取后无法确认当前工程和 PCB 身份；长度结果作废。';
        return;
      }
      if (!afterMatches) {
        status.textContent = '读取期间工程、PCB 文档或 Net 捕获已变化；长度结果作废，请重新捕获。';
      } else if (readFailed) {
        status.textContent = '重新读取失败；长度未知。';
      } else if (typeof value === 'undefined') {
        status.textContent = '重新读取返回 undefined；长度未知。';
      } else if ((typeof value === 'number' && Number.isFinite(value)) || typeof value === 'string') {
        status.textContent = `重新读取 API 原值（JSON；单位和含义未知）：${JSON.stringify(value)}。不表示连通性或布线完成。`;
      } else {
        status.textContent = '重新读取返回非 number/string 值；长度未知。';
      }
    } finally {
      button.disabled = false;
    }
  });
  article.append(button, status);
}

function showNetDetails(netName) {
  if (!hasUniqueCurrentPcbNet(netName)) return;
  selectedNetName = netName;
  netPadFilter.value = 'all';
  netFilter.value = netName;
  renderNetInventory(currentNetStatistic, currentNets, currentNetDocument, currentNetPads,
    currentNetComponents, currentNetPins, currentLogicalPinCoverage,
    currentExplicitNoConnectCoverage, currentNetCopperPrimitives, currentPhysicalPadCoverage);
  byId('net-inventory').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
}

function factValueText(fact) {
  if (fact?.status !== 'observed') return `未知 · ${fact?.reason || '未观测'}`;
  return fact.value !== null && typeof fact.value === 'object'
    ? JSON.stringify(fact.value) : String(fact.value);
}

function renderConstraintRegions(statistic, rows, currentDocument) {
  const count = byId('constraint-region-count');
  const scope = byId('constraint-region-scope');
  const note = byId('constraint-region-note');
  const filterStatus = byId('constraint-region-filter-status');
  const list = byId('constraint-regions');
  list.replaceChildren();

  if (currentDocument?.status !== 'observed') {
    count.textContent = '未知';
    scope.textContent = '当前文档状态未知';
    note.textContent = '当前无法确认焦点文档，区域图元保持未知。';
    filterStatus.textContent = '当前文档身份未知；区域明细不可筛选。';
    return;
  }
  if (currentDocument.value?.documentType !== 3) {
    count.textContent = '不适用';
    scope.textContent = '当前焦点不是 PCB';
    note.textContent = 'PCB 区域图元只适用于当前 PCB 焦点。';
    filterStatus.textContent = '当前焦点不是 PCB；区域明细不适用。';
    return;
  }

  if (statistic?.status === 'observed') {
    count.textContent = String(statistic.value.count);
    scope.textContent = '当前 PCB 区域图元';
  } else {
    count.textContent = '未知';
    scope.textContent = statistic?.reason || 'unknown';
  }
  if (!Array.isArray(rows)) {
    note.textContent = statistic?.status === 'observed'
      ? `API 统计为 ${statistic.value.count} 个区域图元；对象明细未捕获。`
      : statistic?.reason || '区域图元库存未知。';
    filterStatus.textContent = '区域对象明细未知；无法筛选。';
    return;
  }
  note.textContent = '规则类型、图层和锁定状态按 API 原值显示；Polygon source 按需展开，不推断区域几何、约束效果、DRC 或制造合规。';
  const query = String(constraintRegionFilter.value || '').trim().toLowerCase();
  const searchableFields = ['primitiveId', 'layer', 'ruleType', 'regionName', 'lineWidth', 'primitiveLock', 'polygonSource'];
  const matching = rows.filter(region => searchableFields.some(field =>
    factValueText(region?.[field]).toLowerCase().includes(query)));
  const visible = matching.slice(0, 200);
  filterStatus.textContent = query
    ? `筛选匹配 ${matching.length} / ${rows.length} 条${matching.length > visible.length ? `；显示前 ${visible.length} 条` : ''}。字段均为 API 原值，unknown 可按原因搜索。`
    : `捕获明细 ${rows.length} 条${rows.length > visible.length ? `；显示前 ${visible.length} 条` : ''}。可按 API 原值或 unknown 原因筛选。`;
  if (rows.length === 0) {
    note.textContent = statistic?.status === 'observed'
      ? `API 返回 ${statistic.value.count} 个区域图元；明细行 ${rows.length} 个。`
      : '区域明细为空；对象统计仍未知。';
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前捕获没有返回区域图元明细。';
    list.append(empty);
    return;
  }
  if (matching.length === 0) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '没有匹配的区域图元。';
    list.append(empty);
    return;
  }

  for (const region of visible) {
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    heading.textContent = `区域图元 ${factValueText(region?.primitiveId)}`;
    article.append(heading);
    const metadata = document.createElement('p');
    metadata.className = 'object-list';
    metadata.textContent = `Layer · API 原值：${factValueText(region?.layer)} · RuleType · API 原值：${factValueText(region?.ruleType)} · RegionName · API 原值：${factValueText(region?.regionName)} · LineWidth · API 原值：${factValueText(region?.lineWidth)} · PrimitiveLock · API 原值：${factValueText(region?.primitiveLock)}`;
    article.append(metadata);

    const sourceDetails = document.createElement('details');
    sourceDetails.className = 'raw-source-details';
    const summary = document.createElement('summary');
    summary.textContent = 'Polygon source · API 原值 · 展开查看';
    const source = document.createElement('pre');
    source.className = 'task-result';
    source.textContent = '展开后加载原始 API 值。';
    sourceDetails.addEventListener('toggle', () => {
      if (sourceDetails.open && source.textContent === '展开后加载原始 API 值。') {
        source.textContent = region?.polygonSource?.status === 'observed'
          ? JSON.stringify(region.polygonSource.value, null, 2) : factValueText(region?.polygonSource);
      }
    });
    sourceDetails.append(summary, source);
    article.append(sourceDetails);
    list.append(article);
  }
  if (matching.length > visible.length) {
    const cap = document.createElement('p');
    cap.className = 'message';
    cap.textContent = `仅显示前 200 个匹配区域图元，共匹配 ${matching.length} 条、捕获 ${rows.length} 条。`;
    list.append(cap);
  }
}

function renderPouredCopperInventory(statistic, rows, currentDocument) {
  const count = byId('poured-copper-count');
  const scope = byId('poured-copper-scope');
  const note = byId('poured-copper-note');
  const list = byId('poured-copper-regions');
  list.replaceChildren();

  if (currentDocument?.status !== 'observed') {
    count.textContent = '未知';
    scope.textContent = '当前文档状态未知';
    note.textContent = '当前无法确认焦点文档，已生成覆铜填充保持未知。';
    return;
  }
  if (currentDocument.value?.documentType !== 3) {
    count.textContent = '不适用';
    scope.textContent = '当前焦点不是 PCB';
    note.textContent = '已生成覆铜填充只适用于当前 PCB 焦点。';
    return;
  }

  if (statistic?.status === 'observed') {
    const value = statistic.value;
    count.textContent = `${value.count} / ${Number.isInteger(value.fillCount) ? value.fillCount : '未知'}`;
    scope.textContent = '填充图元 / 子区域';
  } else {
    count.textContent = '未知';
    scope.textContent = statistic?.reason || 'unknown';
  }

  if (!Array.isArray(rows)) {
    note.textContent = statistic?.status === 'observed'
      ? `API 统计为 ${statistic.value.count} 个已生成填充图元、${statistic.value.fillCount} 个子区域；明细未捕获。`
      : statistic?.reason || '已生成覆铜填充明细未知。';
    return;
  }
  if (rows.length === 0) {
    note.textContent = statistic?.status === 'observed'
      ? `API 返回 ${statistic.value.count} 个填充图元、${statistic.value.fillCount} 个子区域；明细行 ${rows.length} 个。`
      : '已生成覆铜填充明细为空；对象统计仍未知。';
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前捕获没有返回已生成覆铜填充对象。';
    list.append(empty);
    return;
  }

  note.textContent = '边框与已生成填充分开显示；Polygon source 按原值查看，不推断几何、DRC 或连通。';

  for (const poured of rows.slice(0, 200)) {
    const fills = poured?.fills?.status === 'observed' && Array.isArray(poured.fills.value)
      ? poured.fills.value : null;
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    heading.textContent = `填充图元 ${factValueText(poured?.primitiveId)} · 子区域 ${fills ? fills.length : '未知'}`;
    article.append(heading);
    const metadata = document.createElement('p');
    metadata.className = 'object-list';
    metadata.textContent = `关联覆铜边框 ID：${factValueText(poured?.pourPrimitiveId)} · 铜层：${factValueText(poured?.layer)}`;
    article.append(metadata);

    if (fills) {
      for (const [index, fill] of fills.entries()) {
        const section = document.createElement('details');
        section.className = 'raw-source-details';
        const summary = document.createElement('summary');
        summary.textContent = `子区域 ${index + 1} · ID ${factValueText(fill?.id)} · fill ${factValueText(fill?.fill)} · 线宽 ${factValueText(fill?.lineWidth)} · 展开 Polygon source 原值`;
        const source = document.createElement('pre');
        source.className = 'task-result';
        source.textContent = '展开后加载原始 API 值。';
        section.addEventListener('toggle', () => {
          if (section.open && source.textContent === '展开后加载原始 API 值。') {
            source.textContent = fill?.pathSource?.status === 'observed'
              ? JSON.stringify(fill.pathSource.value, null, 2) : factValueText(fill?.pathSource);
          }
        });
        section.append(summary, source);
        article.append(section);
      }
    } else {
      const unknown = document.createElement('p');
      unknown.className = 'object-list';
      unknown.textContent = `填充子区域：${factValueText(poured?.fills)}`;
      article.append(unknown);
    }
    list.append(article);
  }
  if (rows.length > 200) {
    const cap = document.createElement('p');
    cap.className = 'message';
    cap.textContent = `仅显示前 200 个填充图元，共捕获 ${rows.length} 个。`;
    list.append(cap);
  }
}

function isCapturedPcbTarget(snapshot) {
  const project = snapshot?.project;
  const currentDocument = snapshot?.currentDocument;
  const board = snapshot?.board;
  return project?.status === 'observed' && typeof project.value?.uuid === 'string' &&
    currentDocument?.status === 'observed' && currentDocument.value?.documentType === 3 &&
    typeof currentDocument.value?.uuid === 'string' && board?.status === 'observed' &&
    board.value?.parentProjectUuid?.value === project.value.uuid &&
    board.value?.pcbUuid?.value === currentDocument.value.uuid;
}

function canRenderPanelState() {
  return typeof document !== 'undefined' && typeof document.getElementById === 'function' &&
    Boolean(document.getElementById('task-message'));
}

function updateDrcButton() {
  runPcbDrcButton.disabled = drcRunning || nativeRoutingJobId !== null ||
    refreshButton.getAttribute('aria-busy') === 'true' || !isCapturedPcbTarget(lastSnapshot);
}

function updateRatlineButton() {
  readPcbRatlinesButton.disabled = ratlinesRunning || nativeRoutingJobId !== null ||
    refreshButton.getAttribute('aria-busy') === 'true' || !isCapturedPcbTarget(lastSnapshot);
  updateNativeRoutingControls();
}

function nativeRoutingBindingMatchesSnapshot(snapshot) {
  const target = trustedIsolatedBinding?.target;
  const pcbDocuments = Array.isArray(target?.documents)
    ? target.documents.filter(row => row?.kind === 'pcb') : [];
  return isTrustedIsolatedCopyBinding(trustedIsolatedBinding) && isolatedCopyRegistrationReady &&
    isCapturedPcbTarget(snapshot) && target?.target_sha256 === lastSnapshotTarget?.target_sha256 &&
    target.project?.native_id === snapshot.project.value.uuid &&
    target.board?.native_id === snapshot.board.value.identity?.value &&
    pcbDocuments.length === 1 && pcbDocuments[0].native_id === snapshot.currentDocument.value.uuid;
}

function updateNativeRoutingControls() {
  if (!runNativeRoutingButton || !cancelNativeRoutingButton) return;
  if (nativeRoutingJobId) {
    runNativeRoutingButton.disabled = nativeRoutingRunning || drcRunning || ratlinesRunning ||
      refreshButton.getAttribute('aria-busy') === 'true';
    runNativeRoutingButton.textContent = nativeRoutingRunning
      ? '正在检查原生布线作业…' : '继续检查原生布线作业';
    cancelNativeRoutingButton.disabled = nativeRoutingCancelRequested ||
      typeof globalThis.eda?.pcb_Document?.cancelAutoJob !== 'function';
    return;
  }
  const api = globalThis.eda;
  const runMode = currentHostApiHandshake.status === 'incompatible'
    ? { status: 'unknown', mode: 'unknown' } : summarizeRunMode(api);
  const ratlines = currentRatlineExport?.result;
  const ratlineCaptureReady = currentRatlineSnapshot === lastSnapshot && ratlines?.status === 'observed' &&
    ratlines.complete === true && ratlines.truncated === false && Number.isSafeInteger(ratlines.total) &&
    ratlines.total > 0 && Array.isArray(ratlines.rows) && ratlines.rows.length === ratlines.total;
  runNativeRoutingButton.disabled = currentHostApiHandshake.status !== 'compatible' ||
    nativeRoutingRunning || refreshButton.getAttribute('aria-busy') === 'true' ||
    !nativeRoutingBindingMatchesSnapshot(lastSnapshot) || currentNetlistGate?.canWrite !== true ||
    nativeRoutingOutcomeUnknown ||
    !ratlineCaptureReady || runMode.status !== 'observed' || runMode.mode !== 'offline' ||
    typeof api?.sys_Dialog?.showConfirmationMessage !== 'function' ||
    typeof api?.pcb_Document?.startAutoRouting !== 'function' ||
    typeof api?.pcb_Document?.getAutoJobStatus !== 'function' ||
    typeof api?.sys_Storage?.getExtensionUserConfig !== 'function' ||
    typeof api?.sys_Storage?.setExtensionUserConfig !== 'function';
  runNativeRoutingButton.textContent = '在隔离副本中运行嘉立创原生布线';
  cancelNativeRoutingButton.disabled = true;
}

function updateNetNameComparisonButton() {
  compareNetNamesButton.disabled = netNameComparisonRunning ||
    refreshButton.getAttribute('aria-busy') === 'true' || !isCapturedPcbTarget(lastSnapshot);
  exportNetNameComparisonCsvButton.disabled = netNameComparisonRunning || !currentNetNameComparison ||
    !['observed', 'partial'].includes(currentNetNameComparison.status) ||
    currentNetNameComparisonSnapshot !== lastSnapshot;
}

function resetNetNameComparison(message) {
  currentNetNameComparison = null;
  currentNetNameComparisonSnapshot = null;
  currentNetNameComparisonAt = null;
  byId('net-name-comparison-status').textContent = message;
  byId('net-name-comparison-export-message').textContent =
    '仅导出最近一次完整或部分名称比较结果；新读取或重比较后旧结果失效。Net 名称相同不证明电气连通或 Pin—Pad 映射。';
  byId('net-name-comparison').replaceChildren();
  updateNetNameComparisonButton();
}

function renderNetNameComparison(result) {
  currentNetNameComparison = result;
  currentNetNameComparisonSnapshot = lastSnapshot;
  currentNetNameComparisonAt = new Date().toISOString();
  updateNetNameComparisonButton();
  const status = byId('net-name-comparison-status');
  const output = byId('net-name-comparison');
  output.replaceChildren();
  const reasons = result.reason.length ? ` 原因：${result.reason.join('、')}。` : '';
  if (result.status === 'unknown') {
    status.textContent = `无法比较关联原理图与 PCB 的 Net 名称。${reasons}`;
    return;
  }

  const isEqual = result.schematicOnly.length === 0 && result.pcbOnly.length === 0;
  status.textContent = result.status === 'observed'
    ? isEqual
      ? `Net 名称集合一致：原理图 ${result.schematicCount} 项，PCB ${result.pcbCount} 项。${reasons}`
      : `Net 名称集合有差异：原理图 ${result.schematicCount} 项，PCB ${result.pcbCount} 项，共同名称 ${result.commonNames.length} 项。${reasons}`
    : `Net 名称比较不完整：已捕获原理图 ${result.schematicNames.length} 项，PCB ${result.pcbNames.length} 项。${reasons}`;
  for (const [title, names] of [
    ['仅在关联原理图返回', result.schematicOnly],
    ['仅在当前 PCB 返回', result.pcbOnly],
  ]) {
    const row = document.createElement('p');
    row.className = 'object-list';
    row.textContent = `${title}：${names.length ? names.join('、') : '无已观测差异'}`;
    output.append(row);
  }
  const note = document.createElement('p');
  note.className = 'message';
  note.textContent = '此比较只核对返回的 Net 名称，不证明 Pin→Pad 映射、网络电气连通、DRC、制造或功能通过。Pro 4.1.126 中关联原理图 Net API 标记为 Alpha；从 PCB 焦点读取尚未由真实宿主验证。';
  output.append(note);
}

async function compareCurrentPcbNetNames() {
  if (netNameComparisonRunning || refreshButton.getAttribute('aria-busy') === 'true') return;
  const api = globalThis.eda;
  const snapshot = lastSnapshot;
  const board = snapshot?.board?.status === 'observed' ? snapshot.board.value : null;
  const schematicUuid = board?.schematicUuid?.status === 'observed' ? board.schematicUuid.value : null;
  if (!api || !isCapturedPcbTarget(snapshot) || typeof schematicUuid !== 'string' || !schematicUuid) {
    resetNetNameComparison('无法确认当前 PCB 与关联原理图；请重新读取工程。');
    return;
  }

  netNameComparisonRunning = true;
  updateNetNameComparisonButton();
  resetNetNameComparison('正在读取关联原理图 Net 名称…');
  try {
    const before = await readDrcTarget(api);
    if (!drcTargetMatchesSnapshot(before, snapshot)) {
      resetNetNameComparison('工程或焦点 PCB 已变化；比较结果已丢弃，请重新读取。');
      return;
    }
    let schematicProjectNets = null;
    try {
      if (typeof api.sch_Net?.getCurrentProjectAllNets === 'function') {
        schematicProjectNets = await api.sch_Net.getCurrentProjectAllNets();
      }
    } catch {
      schematicProjectNets = null;
    }
    const after = await readDrcTarget(api);
    if (lastSnapshot !== snapshot || !sameDrcTarget(before, after) || !drcTargetMatchesSnapshot(after, snapshot)) {
      resetNetNameComparison('工程或焦点 PCB 在比较期间发生变化；结果已丢弃，请重新读取。');
      return;
    }
    const result = compareNetNameInventories({
      pcbNetsFact: snapshot.statistics.nets,
      pcbNetRows: snapshot.details?.nets,
      schematicProjectNets,
      schematicUuid,
    });
    renderNetNameComparison(result);
  } catch (error) {
    resetNetNameComparison(`Net 名称比较失败：${error instanceof Error ? error.message : '结果未知'}。`);
  } finally {
    netNameComparisonRunning = false;
    updateNetNameComparisonButton();
  }
}

function exportCurrentNetNameComparisonCsv() {
  const result = currentNetNameComparison;
  const snapshot = currentNetNameComparisonSnapshot;
  if (exportNetNameComparisonCsvButton.disabled || !result || snapshot !== lastSnapshot) return;
  const projectUuid = snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null;
  const pcbDocumentUuid = snapshot?.currentDocument?.status === 'observed'
    ? snapshot.currentDocument.value?.uuid : null;
  const csv = buildNetNameComparisonCsv(result, {
    projectUuid, pcbDocumentUuid, comparedAt: currentNetNameComparisonAt,
  });
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-net-name-comparison.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('net-name-comparison-export-message').textContent =
    `已导出最近一次 ${result.status === 'observed' ? '完整' : '部分'} Net 名称对照；名称相同不证明电气连通或 Pin—Pad 映射。`;
}

function resetRatlineResult(message, count = '未知') {
  currentRatlineExport = null;
  currentRatlineSnapshot = null;
  selectedRatlineNet = null;
  ratlineFilter.value = '';
  exportRatlinesButton.disabled = true;
  exportRatlinesCsvButton.disabled = true;
  clearRatlineFilterButton.disabled = true;
  byId('ratline-summary-scope').textContent = '尚未读取';
  byId('ratline-summary-note').textContent = '汇总只代表本次捕获到的飞线。';
  byId('ratline-net-groups').replaceChildren();
  byId('ratline-filter-status').textContent = '尚未读取飞线。';
  byId('ratline-export-message').textContent = '导出只包含本次已捕获飞线，并保留读取是否完整。';
  byId('ratline-status').textContent = message;
  byId('ratline-total').textContent = count;
  byId('ratline-rows').replaceChildren();
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = '尚无飞线数据。';
  byId('ratline-rows').append(empty);
  updateRatlineButton();
}

function renderRatlineCapture() {
  const capture = currentRatlineExport?.result;
  const groupsElement = byId('ratline-net-groups');
  const rowsElement = byId('ratline-rows');
  const filterStatus = byId('ratline-filter-status');
  groupsElement.replaceChildren();
  rowsElement.replaceChildren();
  if (!capture || !Array.isArray(capture.rows)) return;

  const rows = capture.rows;
  const groups = new Map();
  for (const row of rows) groups.set(row.net, (groups.get(row.net) || 0) + 1);
  const isComplete = capture.complete && !capture.truncated;
  byId('ratline-summary-scope').textContent = isComplete ? '完整捕获' : '部分捕获';
  byId('ratline-summary-scope').className = `pill ${isComplete ? 'good' : 'neutral'}`;
  byId('ratline-summary-note').textContent = isComplete
    ? '按 Net 统计本次完整捕获的飞线数；坐标与长度均为 API 原始值，单位未验证；点击网络可筛选下方明细。'
    : '读取不完整；以下是已捕获飞线数，不代表各 Net 的完整未连接数量；坐标与长度均为 API 原始值，单位未验证。';

  for (const [net, count] of [...groups].sort(([left], [right]) => left.localeCompare(right))) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = `secondary ratline-net-filter${selectedRatlineNet === net ? ' active' : ''}`;
    button.textContent = `${net} · 已捕获 ${count} 条`;
    button.setAttribute('aria-pressed', String(selectedRatlineNet === net));
    button.addEventListener('click', () => {
      selectedRatlineNet = selectedRatlineNet === net ? null : net;
      renderRatlineCapture();
    });
    groupsElement.append(button);
    if (hasUniqueCurrentPcbNet(net)) {
      const detailsButton = document.createElement('button');
      detailsButton.type = 'button';
      detailsButton.className = 'secondary ratline-net-details';
      detailsButton.textContent = '查看 Net/Pad 明细';
      detailsButton.setAttribute('aria-label', `查看 ${net} Net/Pad 明细`);
      detailsButton.addEventListener('click', () => showNetDetails(net));
      groupsElement.append(detailsButton);
    }
  }

  const query = typeof ratlineFilter.value === 'string' ? ratlineFilter.value.trim().toLowerCase() : '';
  const visible = rows.filter(row => (!selectedRatlineNet || row.net === selectedRatlineNet) &&
    (!query || [row.net, row.primitiveId, row.startId, row.endId]
      .some(value => value.toLowerCase().includes(query))));
  clearRatlineFilterButton.disabled = !selectedRatlineNet && !query;
  filterStatus.textContent = `显示 ${visible.length} / ${rows.length} 条已捕获飞线` +
    (selectedRatlineNet ? ` · Net ${selectedRatlineNet}` : '') +
    (query ? ` · 搜索“${ratlineFilter.value.trim()}”` : '');

  if (!visible.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = rows.length ? '没有匹配的已捕获飞线。' : '本次捕获没有飞线明细。';
    rowsElement.append(empty);
    return;
  }
  for (const row of visible) {
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    heading.textContent = `网络 ${row.net} · 飞线 ${row.primitiveId}`;
    article.append(heading);
    const detail = document.createElement('p');
    detail.className = 'object-list';
    detail.textContent = `API 原始值（坐标与长度单位未验证）：起点 ${row.startId} (${row.start.x}, ${row.start.y}) · 终点 ${row.endId} (${row.end.x}, ${row.end.y}) · 长度 ${row.length} · 锁定 ${row.locked ? '是' : '否'}`;
    article.append(detail);
    appendRatlineEndpointNavigation(article, row.startId, '起点');
    appendRatlineEndpointNavigation(article, row.endId, '终点');
    appendRatlineEndpointPairSelection(article, row);
    rowsElement.append(article);
  }
}

function resetDrcResult(message, label = '尚未检查') {
  currentDrcResult = null;
  currentDrcSnapshot = null;
  currentDrcSequence = null;
  selectedDrcRule = null;
  currentDesignApplyPlan = null;
  byId('design-apply-plan-json').textContent = '没有生成计划。';
  exportDrcButton.disabled = true;
  exportDrcCsvButton.disabled = true;
  exportFilteredDrcCsvButton.disabled = true;
  byId('drc-export-message').textContent = '导出只包含插件已捕获的 DRC 数据；明细可能不完整。';
  drcFilter.value = '';
  drcCopperOnly.checked = false;
  drcCopperOnly.disabled = true;
  selectFilteredDrcObjectsButton.disabled = true;
  drcBulkSelectionStatus.textContent = '筛选并运行 DRC 后，可选择当前已捕获且唯一匹配的对象；选择可能替换或影响当前选集。真实宿主行为尚未验证。';
  byId('drc-status').textContent = message;
  byId('drc-result-state').textContent = label;
  byId('drc-result-state').className = 'pill neutral';
  byId('drc-total-count').textContent = '未知';
  byId('drc-failed-items').textContent = '未知';
  byId('drc-checked-at').textContent = '未知';
  byId('drc-groups').replaceChildren();
  byId('drc-filter-status').textContent = '尚未读取 DRC 明细。';
  byId('drc-violations').replaceChildren();
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = '尚无 DRC 明细。';
  byId('drc-violations').append(empty);
  currentNetlistGate = null;
  const gateStatus = byId('netlist-gate-status');
  if (gateStatus) gateStatus.textContent = '尚未运行完整 DRC；没有网表检查证据，审核计划和写回保持关闭。';
  updateDesignApplyControls();
  updateDrcButton();
}

function drcStateLabel(state) {
  return ({
    notChecked: '尚未检查',
    checking: '正在检查',
    passed: '通过',
    failed: '存在违规',
    incomplete: '检查不完整',
  })[state] || '状态未知';
}

function drcTargetKey(target) {
  if (typeof target?.projectUuid !== 'string' || !target.projectUuid ||
    typeof target.documentUuid !== 'string' || !target.documentUuid || target.documentType !== 3) return null;
  return JSON.stringify([target.projectUuid, target.documentUuid, target.documentType]);
}

function nativeNetlistBoardKey(projectUuid, pcbUuid, schematicUuid) {
  return [projectUuid, pcbUuid, schematicUuid].every(value => typeof value === 'string' && value.length > 0)
    ? JSON.stringify([projectUuid, pcbUuid, schematicUuid]) : null;
}

function nativeNetlistPairReady() {
  const schematic = capturedSchematicNativeNetlist;
  const pcb = capturedPcbNativeNetlist;
  const board = lastSnapshot?.board?.status === 'observed' ? lastSnapshot.board.value : null;
  const currentBoardKey = nativeNetlistBoardKey(lastSnapshot?.project?.status === 'observed'
    ? lastSnapshot.project.value?.uuid : null,
  board?.pcbUuid?.status === 'observed' ? board.pcbUuid.value : null,
  board?.schematicUuid?.status === 'observed' ? board.schematicUuid.value : null);
  return Boolean(schematic && pcb && currentBoardKey && schematic.boardKey === currentBoardKey &&
    pcb.boardKey === currentBoardKey && schematic.boardKey === pcb.boardKey &&
    schematic.projectUuid === pcb.projectUuid && schematic.pcbUuid === pcb.pcbUuid &&
    schematic.schematicUuid === pcb.schematicUuid);
}

function refreshCurrentNetlistGate() {
  if (!currentDrcResult) return;
  currentNetlistGate = classifyNetlistGate(currentDrcResult, currentDrcSnapshot,
    currentDrcSnapshot === lastSnapshot ? currentNativeNetlistComparison : null, currentDrcSequence,
    currentDrcSnapshot === lastSnapshot ? lastSnapshotTarget?.target_sha256 : null);
  if (currentNetlistGate.canPrepareReviewPlan !== true) {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '没有生成计划。';
  }
  const gateStatus = byId('netlist-gate-status');
  if (gateStatus) {
    gateStatus.textContent = netlistGateMessage(currentNetlistGate) ||
      '网表比较和当前完整 DRC 通过；仍需可信隔离副本绑定及写后验证。';
    gateStatus.className = 'message ' + (currentNetlistGate.status === 'blocked' ||
      currentNetlistGate.status === 'unknown' || currentNetlistGate.status === 'not_verified' ? 'bad' : '');
  }
  updateDesignApplyControls();
  updateNativeRoutingControls();
}

function updateNativeNetlistControls() {
  const snapshot = lastSnapshot;
  const documentType = snapshot?.currentDocument?.status === 'observed'
    ? snapshot.currentDocument.value?.documentType : null;
  const canCapture = snapshot?.status === 'observed' && snapshotIdentityIsObserved(snapshot) &&
    [1, 3].includes(documentType) && !nativeNetlistCaptureRunning;
  byId('capture-native-netlist').disabled = !canCapture;
  byId('compare-native-netlists').disabled = !nativeNetlistPairReady() || nativeNetlistComparisonRunning;
}

function resetNativeNetlistPair(message) {
  nativeNetlistCaptureGeneration += 1;
  nativeNetlistComparisonGeneration += 1;
  nativeNetlistCaptureRunning = false;
  nativeNetlistComparisonRunning = false;
  capturedSchematicNativeNetlist = null;
  capturedPcbNativeNetlist = null;
  currentNativeNetlistComparison = null;
  byId('native-netlist-compare-status').textContent = message;
  updateNativeNetlistControls();
  refreshCurrentNetlistGate();
}

async function captureCurrentNativeNetlist() {
  if (nativeNetlistCaptureRunning) return;
  const api = globalThis.eda;
  const snapshot = lastSnapshot;
  const projectUuid = snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null;
  const currentDocument = snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value : null;
  const board = snapshot?.board?.status === 'observed' ? snapshot.board.value : null;
  const pcbUuid = board?.pcbUuid?.status === 'observed' ? board.pcbUuid.value : null;
  const schematicUuid = board?.schematicUuid?.status === 'observed' ? board.schematicUuid.value : null;
  const boardKey = nativeNetlistBoardKey(projectUuid, pcbUuid, schematicUuid);
  if (!api || snapshot?.status !== 'observed' || !snapshotIdentityIsObserved(snapshot) || !boardKey ||
      !currentDocument || ![1, 3].includes(currentDocument.documentType)) {
    resetNativeNetlistPair('无法将当前文档绑定到唯一 Board；请刷新有效的 PCB 或原理图页后再采集。');
    return;
  }

  const isPcb = currentDocument.documentType === 3;
  const sideLabel = isPcb ? 'PCB' : '原理图';
  if (isPcb) capturedPcbNativeNetlist = null;
  else capturedSchematicNativeNetlist = null;
  nativeNetlistComparisonGeneration += 1;
  currentNativeNetlistComparison = null;
  updateNativeNetlistControls();
  refreshCurrentNetlistGate();
  const nativeCapture = isPcb ? api.pcb_ManufactureData?.getNetlistFile : api.sch_ManufactureData?.getNetlistFile;
  if (typeof nativeCapture !== 'function') {
    byId('native-netlist-compare-status').textContent = `当前客户端未提供${sideLabel}原生网表导出 API；旧${sideLabel}捕获已清除。`;
    return;
  }
  const generation = ++nativeNetlistCaptureGeneration;
  nativeNetlistCaptureRunning = true;
  updateNativeNetlistControls();
  byId('native-netlist-compare-status').textContent = `正在只读采集当前${sideLabel}原生网表；不会切换文档或写入工程。`;
  try {
    const operation = (async () => {
      const fail = code => Object.assign(new Error(), { code });
      const beforeProject = await api.dmt_Project.getCurrentProjectInfo();
      const beforeDocument = await api.dmt_SelectControl.getCurrentDocumentInfo();
      if (beforeProject?.uuid !== projectUuid || beforeDocument?.uuid !== currentDocument.uuid ||
          beforeDocument?.documentType !== currentDocument.documentType || beforeDocument?.parentProjectUuid !== projectUuid) {
        throw fail('target_changed_before_capture');
      }
      const file = await nativeCapture.call(isPcb ? api.pcb_ManufactureData : api.sch_ManufactureData, undefined, 'JLCEDA');
      if (!file || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 4 * 1024 * 1024 ||
          typeof file.arrayBuffer !== 'function') throw fail('native_netlist_file_unavailable_or_over_limit');
      const bytes = await file.arrayBuffer();
      if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size) throw fail('native_netlist_size_mismatch');
      let netlist;
      try { netlist = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
      catch { throw fail('native_netlist_json_invalid'); }
      if (!netlist || typeof netlist !== 'object' || Array.isArray(netlist) || netlist.projectId !== projectUuid ||
          (!Array.isArray(netlist.components) && (!netlist.components || typeof netlist.components !== 'object'))) {
        throw fail('native_netlist_identity_or_shape_invalid');
      }
      const [afterProject, afterDocument] = await Promise.all([
        api.dmt_Project.getCurrentProjectInfo(), api.dmt_SelectControl.getCurrentDocumentInfo(),
      ]);
      if (lastSnapshot !== snapshot || afterProject?.uuid !== projectUuid || afterDocument?.uuid !== currentDocument.uuid ||
          afterDocument?.documentType !== currentDocument.documentType || afterDocument?.parentProjectUuid !== projectUuid) {
        throw fail('target_changed_during_capture');
      }
      const captureTarget = await targetForSnapshot(snapshot);
      if (lastSnapshot !== snapshot) throw fail('target_changed_during_capture');
      const coverage = proveNativeNetlistCaptureCoverage(netlist, snapshot, isPcb ? 'pcb' : 'schematic',
        captureTarget.target_sha256);
      return { fileSize: file.size, capture: { netlist, projectUuid, pcbUuid, schematicUuid,
        documentUuid: currentDocument.uuid, boardKey, capturedAt: new Date().toISOString(),
        sourceMetadata: { format: 'JLCEDA', coverage } } };
    })();
    const outcomePromise = operation.then(value => ({ value }), error => ({ error }));
    let timeoutHandle;
    const timeoutPromise = new Promise(resolve => {
      timeoutHandle = setTimeout(() => resolve({ timedOut: true }), 30_000);
    });
    const outcome = await Promise.race([outcomePromise, timeoutPromise]);
    clearTimeout(timeoutHandle);
    if (outcome.timedOut) {
      nativeNetlistCaptureGeneration += 1;
      nativeNetlistCaptureRunning = false;
      byId('native-netlist-compare-status').textContent = `原生网表采集等待超过 30 秒；宿主请求可能仍运行，但迟到结果会丢弃。可确认当前目标后重试。`;
      updateNativeNetlistControls();
      return;
    }
    if (outcome.error) throw outcome.error;
    if (generation !== nativeNetlistCaptureGeneration) return;
    const { capture, fileSize } = outcome.value;
    if (isPcb) capturedPcbNativeNetlist = capture;
    else capturedSchematicNativeNetlist = capture;
    currentNativeNetlistComparison = null;
    const schematicState = capturedSchematicNativeNetlist ? `已采集 ${capturedSchematicNativeNetlist.capturedAt}` : '未采集';
    const pcbState = capturedPcbNativeNetlist ? `已采集 ${capturedPcbNativeNetlist.capturedAt}` : '未采集';
    byId('native-netlist-compare-status').textContent = `${sideLabel}原生网表仅保存在当前面板内存（${fileSize} bytes）；原理图 ${schematicState}，PCB ${pcbState}。两侧采集时刻不同，后续仍须同板完整原生 DRC。`;
    if (capture.sourceMetadata.coverage?.status === 'verified') {
      byId('native-netlist-compare-status').textContent += ' 本侧组件与 Pin/Pad 覆盖已和当前捕获精确对账。';
    } else {
      byId('native-netlist-compare-status').textContent += ' 本侧覆盖无法精确证明；比较不会解锁写回。';
    }
  } catch (error) {
    if (generation === nativeNetlistCaptureGeneration) {
      const safeCodes = new Set(['target_changed_before_capture', 'native_netlist_file_unavailable_or_over_limit',
        'native_netlist_size_mismatch', 'native_netlist_json_invalid', 'native_netlist_identity_or_shape_invalid',
        'target_changed_during_capture']);
      const code = safeCodes.has(error?.code) ? error.code : 'native_netlist_capture_failed';
      if (isPcb) capturedPcbNativeNetlist = null;
      else capturedSchematicNativeNetlist = null;
      currentNativeNetlistComparison = null;
      byId('native-netlist-compare-status').textContent = `原生网表采集未完成（${code}）；没有导出文件或修改工程。`;
    }
  } finally {
    if (generation === nativeNetlistCaptureGeneration) {
      nativeNetlistCaptureRunning = false;
      updateNativeNetlistControls();
    }
  }
}

function summarizeNativeNetlistComparison(comparison) {
  const counts = comparison?.counts || {};
  const differenceCount = ['component_missing_from_pcb', 'component_extra_on_pcb', 'pin_missing_from_pcb',
    'pin_extra_on_pcb', 'net_assignment_mismatches'].reduce((sum, key) => sum +
      (Number.isSafeInteger(counts[key]) ? counts[key] : 0), 0);
  const coverage = comparison?.status === 'unknown' ? 'overall unknown（捕获覆盖或字段尚不足以证明完整比较）' : comparison?.status;
  return `原生声明比较：${coverage}；已观测器件/Pin/Net 差异计数 ${differenceCount}。` +
    `SCH 器件 ${counts.schematic_component_count ?? '未知'}，PCB 器件 ${counts.pcb_component_count ?? '未知'}；` +
    `缺失器件 ${counts.component_missing_from_pcb ?? '未知'}，多余器件 ${counts.component_extra_on_pcb ?? '未知'}，` +
    `缺失 Pin ${counts.pin_missing_from_pcb ?? '未知'}，多余 Pin ${counts.pin_extra_on_pcb ?? '未知'}，` +
    `Net 分配差异 ${counts.net_assignment_mismatches ?? '未知'}。Pin→Pad、物理铜连通和 DRC 均未由此证明。`;
}

async function compareCapturedNativeNetlists() {
  if (nativeNetlistComparisonRunning || !nativeNetlistPairReady()) {
    byId('native-netlist-compare-status').textContent = '比较需要同一 project / Board 的 SCH 与 PCB 原生网表采集。';
    return;
  }
  const schematicCapture = capturedSchematicNativeNetlist;
  const pcbCapture = capturedPcbNativeNetlist;
  const generation = ++nativeNetlistComparisonGeneration;
  nativeNetlistComparisonRunning = true;
  currentNativeNetlistComparison = null;
  refreshCurrentNetlistGate();
  updateNativeNetlistControls();
  try {
    const operation = (async () => {
      const projectUuid = pcbCapture.projectUuid;
      if (schematicCapture.projectUuid !== projectUuid || schematicCapture.boardKey !== pcbCapture.boardKey) {
        throw new Error('capture_target_mismatch');
      }
      const api = globalThis.eda;
      const [currentProject, focusedDocument, boards] = await Promise.all([
        api?.dmt_Project?.getCurrentProjectInfo?.(), api?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
        api?.dmt_Board?.getAllBoardsInfo?.(),
      ]);
      const focusMatchesPair = (focusedDocument?.uuid === schematicCapture.documentUuid &&
        focusedDocument?.documentType === 1) || (focusedDocument?.uuid === pcbCapture.documentUuid &&
        focusedDocument?.documentType === 3);
      const pcbMatches = Array.isArray(boards) ? boards.filter(item =>
        item?.parentProjectUuid === projectUuid && item?.pcb?.uuid === pcbCapture.pcbUuid) : [];
      const exactBoardMatches = pcbMatches.filter(item => item?.schematic?.uuid === pcbCapture.schematicUuid);
      if (currentProject?.uuid !== projectUuid || focusedDocument?.parentProjectUuid !== projectUuid ||
          !focusMatchesPair || pcbMatches.length !== 1 || exactBoardMatches.length !== 1) {
        throw new Error('current_board_association_unavailable');
      }
      const compared = compareNativeNetlists({
        schematicNetlist: schematicCapture.netlist, pcbNetlist: pcbCapture.netlist,
        expectedProjectUuid: projectUuid, schematicSourceMetadata: schematicCapture.sourceMetadata,
        pcbSourceMetadata: pcbCapture.sourceMetadata,
      });
      return { comparison: compared, target: { projectUuid, pcbUuid: pcbCapture.pcbUuid,
        schematicUuid: pcbCapture.schematicUuid } };
    })();
    const outcomePromise = operation.then(value => ({ value }), () => ({ error: true }));
    let timeoutHandle;
    const timeoutPromise = new Promise(resolve => {
      timeoutHandle = setTimeout(() => resolve({ timedOut: true }), 15_000);
    });
    const outcome = await Promise.race([outcomePromise, timeoutPromise]);
    clearTimeout(timeoutHandle);
    if (outcome.timedOut) {
      nativeNetlistComparisonGeneration += 1;
      nativeNetlistComparisonRunning = false;
      currentNativeNetlistComparison = null;
      byId('native-netlist-compare-status').textContent = '原生声明比较等待超过 15 秒；宿主读取可能仍运行，但迟到结果会丢弃。确认当前工程后可重试。';
      updateNativeNetlistControls();
      refreshCurrentNetlistGate();
      return;
    }
    if (generation !== nativeNetlistComparisonGeneration) return;
    if (outcome.error) throw new Error('native_netlist_compare_failed');
    currentNativeNetlistComparison = bindNativeNetlistComparisonTarget(outcome.value.comparison,
      outcome.value.target, ++netlistGateEvidenceSequence);
    byId('native-netlist-compare-status').textContent = summarizeNativeNetlistComparison(currentNativeNetlistComparison);
    refreshCurrentNetlistGate();
  } catch {
    if (generation === nativeNetlistComparisonGeneration) {
      currentNativeNetlistComparison = null;
      byId('native-netlist-compare-status').textContent = '原生网表比较失败；没有输出工程明细或改变 EDA。';
      refreshCurrentNetlistGate();
    }
  } finally {
    if (generation === nativeNetlistComparisonGeneration) {
      nativeNetlistComparisonRunning = false;
      updateNativeNetlistControls();
    }
  }
}

function isCompleteDrcRun(result) {
  return result?.status === 'observed' && ['passed', 'failed'].includes(result.state) &&
    result.violationsTruncated === false && Array.isArray(result.violations) &&
    result.reportedViolationCount === result.violations.length;
}

async function runAuthorizedFreshNetlistDrc(api, expectedTarget) {
  const fail = code => Object.assign(new Error(code), { code });
  if (!api || drcRunning || currentNetlistGate?.canWrite !== true ||
    !isTrustedIsolatedCopyBinding(trustedIsolatedBinding) ||
    trustedIsolatedBinding.target?.target_sha256 !== expectedTarget?.target_sha256 ||
    lastSnapshotTarget?.target_sha256 !== expectedTarget?.target_sha256 ||
    (refreshButton.getAttribute('aria-busy') === 'true' && !nativeRoutingRunning)) {
    throw fail('authorized_write_preflight_unavailable');
  }
  const ownsRefreshBusy = refreshButton.getAttribute('aria-busy') !== 'true';
  drcRunning = true;
  if (ownsRefreshBusy) refreshButton.setAttribute('aria-busy', 'true');
  runPcbDrcButton.setAttribute('aria-busy', 'true');
  updateDrcButton();
  updateRatlineButton();
  try {
    const mode = summarizeRunMode(api);
    if (mode.status !== 'observed' || mode.mode !== 'offline') throw fail('authorized_write_requires_offline_mode');
    const nativeComparison = currentNativeNetlistComparison;
    const snapshot = await captureWithPreflight(api);
    const snapshotTarget = await targetForSnapshot(snapshot);
    if (snapshotTarget.target_sha256 !== expectedTarget.target_sha256 ||
      !drcTargetMatchesSnapshot(await readDrcTarget(api), snapshot)) {
      throw fail('authorized_write_target_changed_before_fresh_drc');
    }
    const before = await readDrcTarget(api);
    if (!drcTargetMatchesSnapshot(before, snapshot)) throw fail('authorized_write_target_changed_before_fresh_drc');
    const drcSequence = ++netlistGateEvidenceSequence;
    const result = await runPcbDrc(api);
    const after = await readDrcTarget(api);
    if (!sameDrcTarget(before, after) || !drcTargetMatchesSnapshot(after, snapshot)) {
      throw fail('authorized_write_target_changed_during_fresh_drc');
    }
    const afterSnapshot = await captureWithPreflight(api);
    const afterTarget = await targetForSnapshot(afterSnapshot);
    const afterMode = summarizeRunMode(api);
    if (afterTarget.target_sha256 !== expectedTarget.target_sha256 ||
      lastSnapshotTarget?.target_sha256 !== expectedTarget.target_sha256 ||
      currentNativeNetlistComparison !== nativeComparison || afterMode.status !== 'observed' || afterMode.mode !== 'offline') {
      throw fail('authorized_write_evidence_changed_during_fresh_drc');
    }
    if (result?.status !== 'observed') {
      currentDrcResult = result;
      currentDrcSnapshot = lastSnapshot;
      currentDrcSequence = drcSequence;
      currentNetlistGate = classifyNetlistGate(result, lastSnapshot, nativeComparison, drcSequence,
        lastSnapshotTarget?.target_sha256);
      updateDesignApplyControls();
      throw fail('authorized_write_fresh_drc_unavailable');
    }
    const targetKey = drcTargetKey(after);
    const currentRun = targetKey ? { target_key: targetKey, result } : null;
    const previousRun = currentRun && lastCompleteDrcRun?.target_key === targetKey ? lastCompleteDrcRun : null;
    const drcComparison = previousRun ? compareDrcRuns(previousRun, currentRun) : null;
    const complete = Boolean(currentRun) && isCompleteDrcRun(result);
    lastCompleteDrcRun = complete ? currentRun : null;
    renderDrcResult(result, drcComparison, complete && !previousRun, drcSequence);
    if (currentDrcSnapshot !== lastSnapshot || currentNetlistGate?.canWrite !== true ||
      currentNativeNetlistComparison !== nativeComparison) {
      throw fail('authorized_write_netlist_gate_not_passed_after_fresh_drc');
    }
    return { target: afterTarget, comparison: nativeComparison, result: currentDrcResult, sequence: currentDrcSequence };
  } finally {
    drcRunning = false;
    runPcbDrcButton.removeAttribute('aria-busy');
    if (ownsRefreshBusy) refreshButton.removeAttribute('aria-busy');
    updateDrcButton();
    updateRatlineButton();
    updateDesignApplyControls();
  }
}

function renderDrcResult(result, comparison = null, baselineEstablished = false, drcSequence = null) {
  currentDrcResult = result;
  currentDrcSnapshot = lastSnapshot;
  currentDrcSequence = drcSequence;
  currentNetlistGate = classifyNetlistGate(result, lastSnapshot, currentNativeNetlistComparison,
    currentDrcSequence, lastSnapshotTarget?.target_sha256);
  if (currentNetlistGate.canPrepareReviewPlan !== true) {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '没有生成计划。';
  }
  exportDrcButton.disabled = false;
  exportDrcCsvButton.disabled = !isCapturedPcbTarget(lastSnapshot);
  const label = drcStateLabel(result.state);
  const summary = result.state === 'passed'
    ? 'EDA 原生 DRC 返回通过；这不代表其他工程质量门槛通过。'
    : result.state === 'failed'
      ? 'EDA 原生 DRC 检出违规，请查看下方明细。'
      : result.state === 'incomplete'
        ? 'EDA 原生 DRC 检查不完整；失败规则可能导致部分结果缺失。'
        : `EDA DRC 返回状态：${label}。`;
  const comparisonSummary = comparison?.status === 'compared'
    ? `相对上次同板完整检查：新增 ${comparison.counts.introduced}，仍存在 ${comparison.counts.persistent}，已消除 ${comparison.counts.resolved}；仅是 DRC 明细差分，不代表自动修复或生产通过。`
    : comparison?.status === 'unknown'
      ? '本次或上次 DRC 明细不完整/截断，未计算差分。'
      : baselineEstablished
        ? '本次是该板首次完整 DRC 检查，已作为当前面板会话比较基线。'
        : '';
  byId('drc-status').textContent = [summary, comparisonSummary].filter(Boolean).join(' ');
  byId('drc-result-state').textContent = label;
  byId('drc-result-state').className = `pill ${result.state === 'passed' ? 'good' : ['failed', 'incomplete'].includes(result.state) ? 'bad' : 'neutral'}`;
  byId('drc-total-count').textContent = String(result.totalCount);
  byId('drc-failed-items').textContent = String(result.failedItems);
  byId('drc-checked-at').textContent = Number.isSafeInteger(result.checkedAt) && result.checkedAt >= 0
    ? new Date(result.checkedAt).toLocaleString('zh-CN') : 'API 未提供';
  const gateStatus = byId('netlist-gate-status');
  if (gateStatus) {
    gateStatus.textContent = netlistGateMessage(currentNetlistGate) ||
      '本次原生网表比较与完整 DRC 通过；这仍不代表电气、制造或生产验收通过。';
    gateStatus.className = 'message ' + (currentNetlistGate.status === 'blocked' ||
      currentNetlistGate.status === 'unknown' || currentNetlistGate.status === 'not_verified' ? 'bad' : '');
  }
  updateDesignApplyControls();

  renderDrcGroups(result);
  renderDrcViolations(result);
}

function renderDrcGroups(result) {
  const groups = byId('drc-groups');
  groups.replaceChildren();
  if (Array.isArray(result.groups) && result.groups.length) {
    for (const group of result.groups) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'secondary';
      button.textContent = `${group.name}：${group.count}${selectedDrcRule === group.name ? ' · 已筛选' : ''}`;
      button.setAttribute('aria-pressed', String(selectedDrcRule === group.name));
      button.addEventListener('click', () => {
        selectedDrcRule = selectedDrcRule === group.name ? null : group.name;
        renderDrcGroups(currentDrcResult);
        renderDrcViolations(currentDrcResult);
      });
      item.append(button);
      groups.append(item);
    }
    if (result.groupsTruncated) {
      const item = document.createElement('li');
      item.textContent = `分组过多，仅显示前 ${result.groups.length} 组（API 返回 ${result.reportedGroupCount} 组）。`;
      groups.append(item);
    }
  } else {
    const item = document.createElement('li');
    item.textContent = 'API 未返回分组统计。';
    groups.append(item);
  }
}

function renderDrcViolations(result) {
  const violations = byId('drc-violations');
  const filtered = filteredDrcViolations(result);
  exportFilteredDrcCsvButton.disabled = !filtered.length || currentDrcSnapshot !== lastSnapshot ||
    !isCapturedPcbTarget(lastSnapshot);
  const query = drcFilter.value.trim();
  byId('drc-filter-status').textContent = `已捕获明细匹配 ${filtered.length}/${result.violations.length} 项；DRC 总数 ${result.totalCount} 项。` +
    (selectedDrcRule !== null ? ` 规则筛选：${selectedDrcRule}。` : '') +
    (query ? ` 文本筛选：“${drcFilter.value.trim()}”。` : '') +
    (query && filtered.length === 0 ? ' 无匹配项不代表没有其他违规。' : '');
  violations.replaceChildren();
  if (!filtered.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = query || selectedDrcRule !== null
      ? '当前筛选条件下没有匹配的已捕获 DRC 明细；若结果截断，可能仍有未显示违规。'
      : result.totalCount === 0 ? 'DRC 未返回违规项。' : '当前没有可展示的违规明细。';
    violations.append(empty);
  }
  for (const violation of filtered) {
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h3');
    heading.textContent = `${violation.ruleName} · ${violation.errorType}`;
    article.append(heading);
    const detail = document.createElement('p');
    detail.className = 'object-list';
    const position = violation.position;
    detail.textContent = `图元 ${violation.globalIndex} · 图层 ${violation.layerIds.join(', ') || '未知'} · 位置 (${position.x}, ${position.y}) mil · 对象 ${violation.obj1} (${violation.obj1Type})${violation.obj2 ? ` / ${violation.obj2} (${violation.obj2Type || '类型未知'})` : ''}`;
    article.append(detail);
    const explanation = document.createElement('p');
    explanation.className = 'object-list';
    explanation.textContent = violation.explanation;
    article.append(explanation);
    appendDrcPadNavigation(article, violation);
    appendDrcComponentNavigation(article, violation);
    appendDrcCopperNavigation(article, violation);
    appendDrcPairSelection(article, result, violation);
    violations.append(article);
  }
  if (result.violationsTruncated || result.totalCount > result.violations.length) {
    const cap = document.createElement('p');
    cap.className = 'message';
    cap.textContent = `仅展示 ${result.violations.length} 项违规明细；DRC 总数为 ${result.totalCount}。`;
    violations.append(cap);
  }
  renderDrcBulkSelection(result);
}

function filteredDrcViolations(result) {
  const query = drcFilter.value.trim().toLocaleLowerCase('zh-CN');
  return result.violations.slice(0, 200).filter(violation => {
    if (selectedDrcRule !== null && violation.ruleName !== selectedDrcRule) return false;
    if (!query) return true;
    const position = violation.position;
    return [
      violation.ruleName, violation.errorType, violation.explanation, violation.globalIndex,
      violation.layerIds.join(' '), position.x, position.y,
      violation.obj1, violation.obj1Type, violation.obj2 || '', violation.obj2Type || '',
    ].join(' ').toLocaleLowerCase('zh-CN').includes(query);
  });
}

function getDrcBulkSelection(result) {
  const copperOnly = drcCopperOnly.checked === true;
  const rows = filteredDrcViolations(result);
  const ids = new Set();
  let excludedObjectReferences = 0;
  let excludedNonCopperReferences = 0;
  let rowsWithoutSelectableObjects = 0;
  for (const violation of rows) {
    let rowHasSelectableObject = false;
    for (const [idKey, typeKey] of [['obj1', 'obj1Type'], ['obj2', 'obj2Type']]) {
      const id = violation?.[idKey];
      if (typeof id !== 'string' || !id) continue;
      const type = violation?.[typeKey];
      if (copperOnly && !['line', 'arc', 'via'].includes(type)) {
        excludedNonCopperReferences += 1;
        continue;
      }
      if (!uniqueCapturedDrcObject(id, type)) {
        excludedObjectReferences += 1;
        continue;
      }
      ids.add(id);
      rowHasSelectableObject = true;
    }
    if (!rowHasSelectableObject) rowsWithoutSelectableObjects += 1;
  }
  return {
    rows,
    ids: [...ids],
    copperOnly,
    excludedObjectReferences,
    excludedNonCopperReferences,
    rowsWithoutSelectableObjects,
    filterText: drcFilter.value,
    selectedRule: selectedDrcRule,
    overLimit: ids.size > MAX_DRC_BULK_SELECTION_IDS,
  };
}

function sameDrcBulkSelection(left, right) {
  return left.filterText === right.filterText && left.selectedRule === right.selectedRule &&
    left.copperOnly === right.copperOnly &&
    left.rows.length === right.rows.length && left.rows.every((row, index) => row === right.rows[index]) &&
    left.ids.length === right.ids.length && left.ids.every((id, index) => id === right.ids[index]);
}

function renderDrcBulkSelection(result) {
  const selection = getDrcBulkSelection(result);
  const api = globalThis.eda?.pcb_SelectControl;
  const targetIsCurrent = currentDrcResult === result && currentDrcSnapshot === lastSnapshot &&
    isCapturedPcbTarget(lastSnapshot) && currentNetDocument === lastSnapshot.currentDocument;
  drcCopperOnly.disabled = !targetIsCurrent;
  selectFilteredDrcObjectsButton.disabled = drcBulkSelectionRunning || !targetIsCurrent || !selection.ids.length ||
    selection.overLimit ||
    typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function';
  drcBulkSelectionStatus.textContent = `当前筛选明细 ${selection.rows.length} 项；可选的唯一匹配图元 ${selection.ids.length} 个；排除对象引用 ${selection.excludedObjectReferences} 个；排除非铜对象引用 ${selection.excludedNonCopperReferences} 个；无可选对象的违规行 ${selection.rowsWithoutSelectableObjects} 项。` +
    `${selection.copperOnly ? '已启用铜类筛选，仅包含走线、圆弧和过孔。' : ''}范围仅为已捕获的前 200 条违规明细，DRC 总数 ${result.totalCount} 项。官方未定义 DRC 类型枚举，仅尝试 Pad、器件、line、arc、via 的精确匹配。选择可能替换或影响当前选集；真实宿主行为尚未验证。`;
  if (selection.overLimit) {
    drcBulkSelectionStatus.textContent += ` 已超过批量选择上限 ${MAX_DRC_BULK_SELECTION_IDS} 个，请缩小筛选范围后再选择。`;
  }
}

selectFilteredDrcObjectsButton.addEventListener('click', async () => {
  if (drcBulkSelectionRunning) return;
  const result = currentDrcResult;
  const snapshot = currentDrcSnapshot;
  if (!result || !snapshot) return;
  const selection = getDrcBulkSelection(result);
  if (!selection.ids.length) return;
  if (selection.overLimit) {
    drcBulkSelectionStatus.textContent += ` 已超过批量选择上限 ${MAX_DRC_BULK_SELECTION_IDS} 个，请缩小筛选范围后再选择。`;
    return;
  }
  drcBulkSelectionRunning = true;
  selectFilteredDrcObjectsButton.disabled = true;
  try {
    const eda = globalThis.eda;
    let before;
    try {
      before = await readDrcTarget(eda);
    } catch {
      drcBulkSelectionStatus.textContent = '当前工程、PCB 焦点、DRC 结果或对象捕获已变化；请重新捕获并运行 DRC。';
      return;
    }
    const latestSelection = getDrcBulkSelection(result);
    if (latestSelection.overLimit) {
      drcBulkSelectionStatus.textContent = `当前候选超过批量选择上限 ${MAX_DRC_BULK_SELECTION_IDS} 个，请缩小筛选范围后再选择。`;
      return;
    }
    if (currentDrcResult !== result || currentDrcSnapshot !== snapshot || lastSnapshot !== snapshot ||
      !isCapturedPcbTarget(snapshot) || currentNetDocument !== snapshot.currentDocument ||
      !drcTargetMatchesSnapshot(before, snapshot) || !sameDrcBulkSelection(selection, latestSelection)) {
      drcBulkSelectionStatus.textContent = '当前工程、PCB 焦点、DRC 结果、筛选条件或对象捕获已变化；请重新捕获并运行 DRC。';
      return;
    }
    if (await eda.pcb_SelectControl.doSelectPrimitives(selection.ids) !== true) {
      drcBulkSelectionStatus.textContent = 'EDA Beta API 未接受筛选对象的选择请求。';
      return;
    }
    let selectedIds;
    let readbackFailed = false;
    try {
      selectedIds = await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId();
    } catch {
      readbackFailed = true;
    }
    let after;
    try {
      after = await readDrcTarget(eda);
    } catch { /* Report an accepted but unconfirmed request below. */ }
    const postSelection = getDrcBulkSelection(result);
    if (currentDrcResult !== result || currentDrcSnapshot !== snapshot || lastSnapshot !== snapshot ||
      !isCapturedPcbTarget(snapshot) || currentNetDocument !== snapshot.currentDocument ||
      !drcTargetMatchesSnapshot(after || {}, snapshot) || !sameDrcBulkSelection(selection, postSelection)) {
      drcBulkSelectionStatus.textContent = 'API 已接受选择请求，但无法确认读回后的工程、PCB 焦点、DRC 结果、筛选条件或对象捕获仍匹配；请求未确认。';
      return;
    }
    if (readbackFailed) {
      drcBulkSelectionStatus.textContent = `API 已接受 ${selection.ids.length} 个对象的选择请求，但选中 ID 读回失败；未确认。`;
      return;
    }
    const confirmed = Array.isArray(selectedIds) && selection.ids.every(id => selectedIds.includes(id));
    drcBulkSelectionStatus.textContent = confirmed
      ? `已读回确认 ${selection.ids.length} 个筛选对象均处于选中状态；排除对象引用 ${selection.excludedObjectReferences} 个；排除非铜对象引用 ${selection.excludedNonCopperReferences} 个。`
      : `API 已接受 ${selection.ids.length} 个对象的选择请求，但读回未包含全部请求 ID；结果未确认。`;
  } catch (error) {
    const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
    drcBulkSelectionStatus.textContent = `选择筛选 DRC 对象失败${code}。`;
  } finally {
    drcBulkSelectionRunning = false;
    if (currentDrcResult === result && currentDrcSnapshot === snapshot && lastSnapshot === snapshot) {
      const latestSelection = getDrcBulkSelection(result);
      const api = globalThis.eda?.pcb_SelectControl;
      selectFilteredDrcObjectsButton.disabled = !latestSelection.ids.length || latestSelection.overLimit ||
        typeof api?.doSelectPrimitives !== 'function' ||
        typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function';
    }
  }
});

drcFilter.addEventListener('input', () => {
  if (currentDrcResult) renderDrcViolations(currentDrcResult);
});

drcCopperOnly.addEventListener('change', () => {
  if (currentDrcResult) renderDrcViolations(currentDrcResult);
});

function appendDrcPadNavigation(article, violation) {
  const pads = Array.isArray(lastSnapshot?.details?.pads) ? lastSnapshot.details.pads : [];
  const components = Array.isArray(lastSnapshot?.details?.components) ? lastSnapshot.details.components : [];
  for (const [objectKey, typeKey] of [['obj1', 'obj1Type'], ['obj2', 'obj2Type']]) {
    const primitiveId = violation?.[objectKey];
    if (violation?.[typeKey] !== 'pad' || typeof primitiveId !== 'string' || primitiveId.length === 0) continue;
    const matches = pads.filter(pad => pad?.primitiveId?.status === 'observed' &&
      pad.primitiveId.value === primitiveId);
    if (matches.length !== 1) continue;
    appendPadNetNavigation(article, matches[0]);
    appendPadNetHighlightControls(article, matches[0], `高亮 ${objectKey} Pad 所属 Net（Beta）`,
      `取消 ${objectKey} Pad 所属 Net 高亮`);
    appendPadSelectionControl(article, matches[0], `在 EDA 中选择 ${objectKey} Pad（Beta）`);
    const owner = netPadOwner(matches[0], components);
    if (!owner.componentPrimitiveId) continue;

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = `定位 ${objectKey} 对应器件中心`;
    button.addEventListener('click', () => {
      if (pcbPreview.selectComponentByPrimitiveId(owner.componentPrimitiveId)) {
        byId('pcb-preview-status').textContent = 'DRC Pad 对象已定位到器件中心示意；不表示 Pad 几何，也不是 DRC 自动修复。';
        byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } else {
        byId('pcb-preview-status').textContent = '该 DRC Pad 对象没有可观测器件位置示意，无法定位。';
      }
    });
    article.append(button);
    const captured = matches[0];
    if (captured?.x?.status === 'observed' && Number.isFinite(captured.x.value) &&
      captured?.y?.status === 'observed' && Number.isFinite(captured.y.value)) {
      const positionButton = document.createElement('button');
      positionButton.type = 'button';
      positionButton.className = 'secondary drc-pad-position-focus';
      positionButton.textContent = `查看 ${objectKey} Pad 原始 X/Y`;
      positionButton.addEventListener('click', () => {
        if (pcbPreview.selectPadByPrimitiveId(primitiveId)) {
          byId('pcb-preview-status').textContent = '已显示该 DRC Pad 的 API 原始 X/Y 字段；坐标框架和锚点未验证，未叠加到器件位置图，也不是 DRC 自动修复。';
          byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        } else {
          byId('pcb-preview-status').textContent = '该 DRC Pad 的原始 X/Y 当前无法显示：Pad ID、器件归属或器件预览位置无法唯一确认。';
        }
      });
      article.append(positionButton);
    }
  }
}

function appendDrcComponentNavigation(article, violation) {
  const components = Array.isArray(lastSnapshot?.details?.components) ? lastSnapshot.details.components : [];
  for (const [objectKey, typeKey] of [['obj1', 'obj1Type'], ['obj2', 'obj2Type']]) {
    const primitiveId = violation?.[objectKey];
    if (violation?.[typeKey] !== 'component' || typeof primitiveId !== 'string' || primitiveId.length === 0) continue;
    const matches = components.filter(component => component?.primitiveId?.status === 'observed' &&
      component.primitiveId.value === primitiveId);
    if (matches.length !== 1) continue;

    appendCapturedPrimitiveSelectionControl(article, primitiveId,
      `在 EDA 中选择 ${objectKey} 器件（Beta）`, uniqueCapturedComponent, '器件', 'component');

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = `定位 ${objectKey} 对应器件中心`;
    button.addEventListener('click', () => {
      if (pcbPreview.selectComponentByPrimitiveId(primitiveId)) {
        byId('pcb-preview-status').textContent = 'DRC 器件对象已定位到器件中心示意；不表示实际 EDA 选择，也不是 DRC 自动修复。';
        byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      } else {
        byId('pcb-preview-status').textContent = '该 DRC 器件对象没有可观测位置示意，无法定位。';
      }
    });
    article.append(button);
  }
}

function appendPadNetNavigation(article, pad, label = '查看该 Pad 所属 Net') {
  if (currentNetDocument?.status !== 'observed' || currentNetDocument.value?.documentType !== 3 ||
    !Array.isArray(currentNets)) return;
  const netName = pad?.net?.status === 'observed' && typeof pad.net.value === 'string'
    ? pad.net.value : null;
  if (!netName) return;
  if (!hasUniqueCurrentPcbNet(netName)) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = label;
  button.addEventListener('click', () => showNetDetails(netName));
  article.append(button);
}

function appendDrcCopperNavigation(article, violation) {
  const primitives = Array.isArray(lastSnapshot?.details?.copperPrimitives)
    ? lastSnapshot.details.copperPrimitives : [];
  for (const objectKey of ['obj1', 'obj2']) {
    const primitiveId = violation?.[objectKey];
    if (typeof primitiveId !== 'string' || primitiveId.length === 0) continue;
    const matches = primitives.filter(row => row?.primitiveId?.status === 'observed' &&
      row.primitiveId.value === primitiveId);
    if (matches.length !== 1) continue;

    appendCapturedPrimitiveSelectionControl(article, primitiveId,
      `在 EDA 中选择 ${objectKey} 铜图元（Beta）`, uniqueCapturedCopperPrimitive, '铜图元', 'copper');

    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'secondary';
    button.textContent = `筛选 ${objectKey} 捕获铜图元`;
    button.addEventListener('click', () => {
      copperPrimitiveFilter.value = '';
      renderCopperPrimitiveInventory(primitives, lastSnapshot.currentDocument, null, primitiveId);
      byId('copper-primitives').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    });
    article.append(button);
  }
}

function appendDrcPairSelection(article, result, violation) {
  const objectIds = [violation?.obj1, violation?.obj2];
  if (objectIds.some(id => typeof id !== 'string' || !id) || objectIds[0] === objectIds[1] ||
    currentDrcResult !== result || currentDrcSnapshot !== lastSnapshot ||
    !isCapturedPcbTarget(lastSnapshot) || currentNetDocument !== lastSnapshot.currentDocument) return;
  const api = globalThis.eda?.pcb_SelectControl;
  if (typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function' ||
    !uniqueCapturedDrcObject(objectIds[0], violation.obj1Type) ||
    !uniqueCapturedDrcObject(objectIds[1], violation.obj2Type)) return;

  const snapshot = lastSnapshot;
  const capturedDocument = currentNetDocument;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary drc-pair-selection-action';
  button.textContent = '在 EDA 中选择这两个对象（Beta）';
  const note = document.createElement('small');
  note.className = 'message drc-pair-selection-note';
  note.textContent = '选择可能替换或影响现有选择；仅当两个图元 ID 都读回时才确认。真实宿主行为尚未验证。';
  const status = document.createElement('small');
  status.className = 'message drc-pair-selection-status';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      let before;
      try {
        before = await readDrcTarget(eda);
      } catch {
        status.textContent = '当前工程、PCB 焦点、DRC 结果或对象捕获已变化；请重新捕获并运行 DRC。';
        return;
      }
      if (lastSnapshot !== snapshot || currentDrcResult !== result || currentDrcSnapshot !== snapshot ||
        currentNetDocument !== capturedDocument || !isCapturedPcbTarget(snapshot) ||
        !drcTargetMatchesSnapshot(before, snapshot) ||
        !uniqueCapturedDrcObject(objectIds[0], violation.obj1Type) ||
        !uniqueCapturedDrcObject(objectIds[1], violation.obj2Type)) {
        status.textContent = '当前工程、PCB 焦点、DRC 结果或对象捕获已变化；请重新捕获并运行 DRC。';
        return;
      }
      if (await eda.pcb_SelectControl.doSelectPrimitives(objectIds) !== true) {
        status.textContent = 'EDA Beta API 未接受两个 DRC 对象的选择请求。';
        return;
      }
      let selectedIds;
      try {
        selectedIds = await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId();
      } catch {
        status.textContent = 'API 已接受选择请求，但选中 ID 读回失败；两个对象均未确认。';
        return;
      }
      const confirmed = Array.isArray(selectedIds) && objectIds.every(id => selectedIds.includes(id));
      status.textContent = confirmed
        ? '已读回确认这两个 DRC 对象均处于选中状态。'
        : 'API 已接受选择请求，但读回未同时包含两个对象 ID；结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `选择 DRC 对象失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  article.append(button, note, status);
}

async function readDrcTarget(api) {
  if (typeof api?.dmt_Project?.getCurrentProjectInfo !== 'function' ||
    typeof api?.dmt_SelectControl?.getCurrentDocumentInfo !== 'function') {
    throw new Error('当前工程或焦点文档身份 API 不可用。');
  }
  const project = await api.dmt_Project.getCurrentProjectInfo();
  const current = await api.dmt_SelectControl.getCurrentDocumentInfo();
  if (typeof project?.uuid !== 'string' || typeof current?.uuid !== 'string' ||
    current.documentType !== 3 || (current.parentProjectUuid && current.parentProjectUuid !== project.uuid)) {
    throw new Error('当前焦点不是可确认的 PCB。');
  }
  return { projectUuid: project.uuid, documentUuid: current.uuid, documentType: current.documentType };
}

function drcTargetMatchesSnapshot(target, snapshot) {
  return isCapturedPcbTarget(snapshot) && target.projectUuid === snapshot.project.value.uuid &&
    target.documentUuid === snapshot.currentDocument.value.uuid && target.documentType === 3;
}

function sameDrcTarget(left, right) {
  return left.projectUuid === right.projectUuid && left.documentUuid === right.documentUuid &&
    left.documentType === right.documentType;
}

async function runCurrentPcbDrc() {
  if (drcRunning || refreshButton.getAttribute('aria-busy') === 'true') return;
  const api = globalThis.eda;
  const snapshot = lastSnapshot;
  if (!api || !isCapturedPcbTarget(snapshot)) {
    lastCompleteDrcRun = null;
    resetDrcResult('需要先读取可确认的当前 PCB。', '不适用');
    return;
  }

  drcRunning = true;
  refreshButton.setAttribute('aria-busy', 'true');
  runPcbDrcButton.setAttribute('aria-busy', 'true');
  updateDrcButton();
  updateRatlineButton();
  resetDrcResult('正在重新计算当前 PCB 的原生 DRC…', '检查中');
  try {
    const before = await readDrcTarget(api);
    if (!drcTargetMatchesSnapshot(before, snapshot)) {
      lastCompleteDrcRun = null;
      resetDrcResult('当前工程或焦点文档已变化；本次 DRC 未启动，请重新读取。', '目标已变化');
      return;
    }

    const drcSequence = ++netlistGateEvidenceSequence;
    const result = await runPcbDrc(api);
    const after = await readDrcTarget(api);
    if (!sameDrcTarget(before, after) || !drcTargetMatchesSnapshot(after, snapshot)) {
      lastCompleteDrcRun = null;
      resetDrcResult('检查期间工程或焦点文档发生变化；结果已丢弃，请重新读取。', '目标已变化');
      return;
    }
    if (result?.status !== 'observed') {
      lastCompleteDrcRun = null;
      resetDrcResult(`DRC 未能产生可用结果：${result?.reason || '结果未知'}。`, '检查失败');
      return;
    }
    const targetKey = drcTargetKey(after);
    const currentRun = targetKey ? { target_key: targetKey, result } : null;
    const previousRun = currentRun && lastCompleteDrcRun?.target_key === targetKey
      ? lastCompleteDrcRun : null;
    const comparison = previousRun ? compareDrcRuns(previousRun, currentRun) : null;
    const complete = Boolean(currentRun) && isCompleteDrcRun(result);
    lastCompleteDrcRun = complete ? currentRun : null;
    renderDrcResult(result, comparison, complete && !previousRun, drcSequence);
  } catch (error) {
    lastCompleteDrcRun = null;
    resetDrcResult(`DRC 检查失败：${error instanceof Error ? error.message : '结果未知'}。`, '检查失败');
  } finally {
    drcRunning = false;
    refreshButton.removeAttribute('aria-busy');
    runPcbDrcButton.removeAttribute('aria-busy');
    updateDrcButton();
    updateRatlineButton();
  }
}

async function readCurrentPcbRatlines(netNameFilter = null) {
  if (ratlinesRunning || refreshButton.getAttribute('aria-busy') === 'true') return;
  const api = globalThis.eda;
  const snapshot = lastSnapshot;
  if (!api || !isCapturedPcbTarget(snapshot)) {
    resetRatlineResult('需要先读取可确认的当前 PCB。');
    return;
  }

  ratlinesRunning = true;
  refreshButton.setAttribute('aria-busy', 'true');
  readPcbRatlinesButton.setAttribute('aria-busy', 'true');
  updateRatlineButton();
  resetRatlineResult('正在读取当前 PCB 的原生飞线…');
  try {
    const before = await readDrcTarget(api);
    if (!drcTargetMatchesSnapshot(before, snapshot)) {
      resetRatlineResult('当前工程或焦点文档已变化；飞线未读取，请重新读取工程。');
      return;
    }

    const result = await readPcbRatlines(api);
    const after = await readDrcTarget(api);
    if (!sameDrcTarget(before, after) || !drcTargetMatchesSnapshot(after, snapshot)) {
      resetRatlineResult('读取期间工程或焦点文档发生变化；本次结果已丢弃，请重新读取。');
      return;
    }
    if (result?.status !== 'observed' || !Array.isArray(result.rows)) {
      resetRatlineResult(`飞线结果未知：${result?.reason || '当前没有可用结果'}。`);
      return;
    }

    const board = snapshot.board.value;
    currentRatlineExport = {
      schema_id: 'pcb-agent-ratline-capture/1',
      captured_at: new Date().toISOString(),
      target: {
        project_uuid: snapshot.project.value.uuid,
        board_identity: board.identity?.value || null,
        pcb_uuid: snapshot.currentDocument.value.uuid,
      },
      result: {
        status: result.status,
        reason: result.reason,
        total: result.total,
        reported_total: result.reportedTotal,
        complete: result.complete,
        truncated: result.truncated,
        rows: result.rows,
      },
    };
    currentRatlineSnapshot = snapshot;
    selectedRatlineNet = netNameFilter;
    ratlineFilter.value = '';
    exportRatlinesButton.disabled = false;
    exportRatlinesCsvButton.disabled = false;

    const total = Number.isSafeInteger(result.total) && result.total >= 0 ? result.total : result.rows.length;
    byId('ratline-total').textContent = result.complete && !result.truncated
      ? String(total) : `至少 ${result.rows.length} 条${Number.isSafeInteger(result.reportedTotal) ? `（API 总数 ${result.reportedTotal}）` : ''}`;
    byId('ratline-status').textContent = result.complete && !result.truncated
      ? total === 0 ? 'API 完整读取当前 PCB，没有未连接网络飞线。' : `API 完整读取当前 PCB，共 ${total} 条飞线。`
      : `飞线读取不完整；当前显示 ${result.rows.length} 条，计数不能作为零飞线结论。`;

    renderRatlineCapture();
    if (netNameFilter) byId('ratline-net-groups').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  } catch (error) {
    resetRatlineResult(`飞线读取失败：${error instanceof Error ? error.message : '结果未知'}。`);
  } finally {
    ratlinesRunning = false;
    refreshButton.removeAttribute('aria-busy');
    readPcbRatlinesButton.removeAttribute('aria-busy');
    updateDrcButton();
    updateRatlineButton();
  }
}

function sameNativeRoutingTargetIdentity(left, right) {
  const leftPcb = Array.isArray(left?.documents) ? left.documents.filter(row => row?.kind === 'pcb') : [];
  const rightPcb = Array.isArray(right?.documents) ? right.documents.filter(row => row?.kind === 'pcb') : [];
  return typeof left?.project?.native_id === 'string' && left.project.native_id === right?.project?.native_id &&
    typeof left?.board?.native_id === 'string' && left.board.native_id === right?.board?.native_id &&
    leftPcb.length === 1 && rightPcb.length === 1 && leftPcb[0].native_id === rightPcb[0].native_id;
}

function nativeRoutingSafeErrorCode(error, fallback = 'native_routing_unknown') {
  return typeof error?.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(error.code)
    ? error.code : fallback;
}

function clearNativeRoutingJob() {
  nativeRoutingJobId = null;
  nativeRoutingTarget = null;
  nativeRoutingGuard = null;
  nativeRoutingGuardHandle = null;
  nativeRoutingCancelRequested = false;
  nativeRoutingRecoveryStored = false;
}

async function restorePendingNativeRoutingJob(snapshot, target) {
  const binding = trustedIsolatedBinding;
  if (!nativeRoutingBindingMatchesSnapshot(snapshot) || target?.target_sha256 !== lastSnapshotTarget?.target_sha256 ||
    !isTrustedIsolatedCopyBinding(binding) || nativeRoutingJobId) return false;
  const recoveryTargetSha256 = target.target_sha256;
  if (nativeRoutingRecoveryTargetSha256 === recoveryTargetSha256) return false;
  nativeRoutingRecoveryTargetSha256 = recoveryTargetSha256;
  const generation = ++nativeRoutingRecoveryGeneration;
  try {
    const guard = createNativeWritebackGuard(globalThis.eda?.sys_Storage);
    const pending = await guard.findPendingNativeRoutingJob(target);
    if (!pending || generation !== nativeRoutingRecoveryGeneration || lastSnapshot !== snapshot ||
      !nativeRoutingBindingMatchesSnapshot(snapshot) || target.target_sha256 !== lastSnapshotTarget?.target_sha256) return false;
    nativeRoutingGuard = guard;
    nativeRoutingGuardHandle = pending.handle;
    nativeRoutingTarget = target;
    nativeRoutingJobId = pending.jobId;
    nativeRoutingCancelRequested = false;
    nativeRoutingRecoveryStored = true;
    nativeRoutingOutcomeUnknown = false;
    designWriteOutcomeUnknown = false;
    designWriteGuardError = null;
    designWriteGuardProbeGeneration += 1;
    designWriteGuardProbeKey = null;
    designWriteGuardProbeState = 'idle';
    byId('native-routing-status').textContent = '已从本地防重放日志恢复原生布线作业；等待你继续只读轮询或请求取消，不会重新启动布线。';
    updateNativeRoutingControls();
    updateDesignApplyControls();
    return true;
  } catch (error) {
    if (generation !== nativeRoutingRecoveryGeneration || lastSnapshot !== snapshot) return false;
    nativeRoutingOutcomeUnknown = true;
    designWriteOutcomeUnknown = true;
    byId('native-routing-status').textContent = '发现未解决的本地写入 attempt（' +
      nativeRoutingSafeErrorCode(error, 'design_apply_recovery_required') +
      '）；未重新启动布线。请核实隔离副本并按恢复流程处理。';
    updateNativeRoutingControls();
    updateDesignApplyControls();
    return false;
  }
}

async function settleNativeRoutingJob(status, { nativeAttemptId = null, errorCode = null } = {}) {
  if (!nativeRoutingGuard || !nativeRoutingGuardHandle) return;
  const guard = nativeRoutingGuard;
  const handle = nativeRoutingGuardHandle;
  await guard.settle(handle, { status, nativeAttemptId, errorCode });
  nativeRoutingGuardHandle = null;
}

async function refreshAfterNativeRouting(saveStatus, expectedTarget) {
  nativeRoutingRunning = false;
  refreshButton.removeAttribute('aria-busy');
  updateDrcButton();
  updateRatlineButton();
  updateDesignApplyControls();
  try {
    await readCurrentDocument();
    if (!isCapturedPcbTarget(lastSnapshot)) {
      byId('native-routing-status').textContent = saveStatus + '；保存后重新读取未确认，请手动核对当前隔离副本。';
      return;
    }
    const readbackTarget = await targetForSnapshot(lastSnapshot);
    if (!sameNativeRoutingTargetIdentity(expectedTarget, readbackTarget) || !trustedIsolatedCopy) {
      nativeRoutingOutcomeUnknown = true;
      designWriteOutcomeUnknown = true;
      byId('native-routing-status').textContent = saveStatus + '；保存后的当前目标与已授权隔离副本不匹配，已跳过飞线/DRC 后续检查，且禁止自动重试。';
      updateDesignApplyControls();
      return;
    }
    lastSnapshotTarget = readbackTarget;
    trustedIsolatedBinding = bindIsolatedCopyToTarget(trustedIsolatedCopy, readbackTarget);
    if (!nativeRoutingBindingMatchesSnapshot(lastSnapshot)) {
      nativeRoutingOutcomeUnknown = true;
      designWriteOutcomeUnknown = true;
      byId('native-routing-status').textContent = saveStatus + '；保存后隔离副本绑定未能重新建立，已跳过飞线/DRC 后续检查，且禁止自动重试。';
      updateDesignApplyControls();
      return;
    }
    await readCurrentPcbRatlines();
    await runCurrentPcbDrc();
    const ratlines = currentRatlineExport?.result;
    const ratlineSummary = ratlines?.status === 'observed' && ratlines.complete && !ratlines.truncated
      ? '当前仍有 ' + ratlines.total + ' 条飞线' : '当前飞线完整读回未知';
    byId('native-routing-status').textContent = saveStatus + '；' + ratlineSummary +
      '。原生 DRC 结果见上方状态；制造验收仍未完成。';
  } catch {
    byId('native-routing-status').textContent = saveStatus + '；保存后的读回或 DRC 未能完成，请手动检查当前隔离副本。';
  }
}

async function finishNativeRoutingJob(status) {
  const api = globalThis.eda;
  const jobId = nativeRoutingJobId;
  if (!nativeRoutingSaveEligible(status)) {
    const safeDiscard = ['canceled', 'failed'].includes(status.state) && status.partial === false;
    try {
      await settleNativeRoutingJob(safeDiscard ? 'rolled_back' : 'outcome_unknown', {
        nativeAttemptId: jobId,
        errorCode: status.error?.code || (safeDiscard ? null : 'native_routing_result_unknown'),
      });
    } catch {
      nativeRoutingOutcomeUnknown = true;
      designWriteOutcomeUnknown = true;
    }
    if (!safeDiscard) {
      nativeRoutingOutcomeUnknown = true;
      designWriteOutcomeUnknown = true;
    }
    clearNativeRoutingJob();
    byId('native-routing-status').textContent = safeDiscard
      ? 'EDA 原生布线' + (status.state === 'canceled' ? '已取消' : '失败') +
        '；宿主确认中间结果未提交，未保存。可在检查副本后重新读取。'
      : 'EDA 原生布线终态为 ' + status.state + '，但未确认 partial=false；未保存或自动重试。请检查隔离副本后从干净副本恢复。';
    return;
  }

  try {
    const freshSnapshot = await captureWithPreflight(api);
    const freshTarget = await targetForSnapshot(freshSnapshot);
    if (!sameNativeRoutingTargetIdentity(nativeRoutingTarget, freshTarget)) {
      throw Object.assign(new Error('native_routing_target_changed_before_save'), { code: 'native_routing_target_changed_before_save' });
    }
    const currentTarget = await readDrcTarget(api);
    if (!drcTargetMatchesSnapshot(currentTarget, freshSnapshot)) {
      throw Object.assign(new Error('native_routing_target_changed_before_save'), { code: 'native_routing_target_changed_before_save' });
    }
    if (await api.pcb_Document.save() !== true) {
      throw Object.assign(new Error('native_routing_save_failed'), { code: 'native_routing_save_failed' });
    }
    await settleNativeRoutingJob('save_requested', { nativeAttemptId: jobId });
    const expectedTarget = nativeRoutingTarget;
    clearNativeRoutingJob();
    await refreshAfterNativeRouting('EDA 原生布线作业完成，PCB save() 返回成功', expectedTarget);
  } catch (error) {
    try {
      await settleNativeRoutingJob('outcome_unknown', {
        nativeAttemptId: jobId, errorCode: nativeRoutingSafeErrorCode(error, 'native_routing_save_or_readback_unknown'),
      });
    } catch { }
    nativeRoutingOutcomeUnknown = true;
    designWriteOutcomeUnknown = true;
    clearNativeRoutingJob();
    byId('native-routing-status').textContent = 'EDA 原生布线已结束，但目标或保存结果未确认（' +
      nativeRoutingSafeErrorCode(error, 'native_routing_save_or_readback_unknown') + '）；未自动重试，请检查隔离副本。';
  }
}

async function monitorNativeRoutingJob(api) {
  while (nativeRoutingJobId) {
    const jobId = nativeRoutingJobId;
    const status = await getNativeRoutingStatus(api, jobId);
    if (['completed', 'canceled', 'failed'].includes(status.state)) {
      await finishNativeRoutingJob(status);
      return;
    }
    byId('native-routing-status').textContent = 'EDA 原生布线作业 ' + status.state + ' · ' +
      status.progress + '%；不会重复启动。';
    await new Promise(resolve => setTimeout(resolve, 1000));
  }
}

async function runNativeRoutingOnIsolatedCopy() {
  if (currentHostApiHandshake.status !== 'compatible') {
    byId('native-routing-status').textContent = '原生布线已拒绝：宿主 API 版本握手未通过；未启动 EDA 操作。';
    return;
  }
  if (nativeRoutingRunning) return;
  const api = globalThis.eda;
  if (!api) return;
  nativeRoutingRunning = true;
  refreshButton.setAttribute('aria-busy', 'true');
  updateDrcButton();
  updateRatlineButton();
  updateDesignApplyControls();
  try {
    if (nativeRoutingJobId) {
      byId('native-routing-status').textContent = '继续只读轮询已有原生布线作业；不会重新启动。';
      await monitorNativeRoutingJob(api);
      return;
    }
    if (nativeRoutingOutcomeUnknown || designWriteOutcomeUnknown) {
      throw Object.assign(new Error('native_routing_recovery_required'), { code: 'design_apply_recovery_required' });
    }
    if (!nativeRoutingBindingMatchesSnapshot(lastSnapshot) || currentNetlistGate?.canWrite !== true) {
      throw Object.assign(new Error('native_routing_isolated_copy_or_netlist_gate_unavailable'), {
        code: 'native_routing_isolated_copy_or_netlist_gate_unavailable',
      });
    }
    const binding = trustedIsolatedBinding;
    const snapshot = await captureWithPreflight(api);
    const target = await targetForSnapshot(snapshot);
    if (!nativeRoutingBindingMatchesSnapshot(lastSnapshot) ||
      target.target_sha256 !== binding.target.target_sha256 || target.target_sha256 !== lastSnapshotTarget?.target_sha256) {
      throw Object.assign(new Error('native_routing_target_changed_before_start'), { code: 'native_routing_target_changed_before_start' });
    }
    const mode = summarizeRunMode(api);
    if (mode.status !== 'observed' || mode.mode !== 'offline') {
      throw Object.assign(new Error('native_routing_requires_offline_mode'), { code: 'native_routing_requires_offline_mode' });
    }
    const before = await readDrcTarget(api);
    if (!drcTargetMatchesSnapshot(before, snapshot)) {
      throw Object.assign(new Error('native_routing_target_changed_before_start'), { code: 'native_routing_target_changed_before_start' });
    }
    const ratlines = await readPcbRatlines(api);
    const after = await readDrcTarget(api);
    if (!sameDrcTarget(before, after) || !drcTargetMatchesSnapshot(after, snapshot)) {
      throw Object.assign(new Error('native_routing_target_changed_before_start'), { code: 'native_routing_target_changed_before_start' });
    }
    const latestSnapshot = await captureWithPreflight(api);
    const latestTarget = await targetForSnapshot(latestSnapshot);
    if (latestTarget.target_sha256 !== target.target_sha256) {
      throw Object.assign(new Error('native_routing_target_changed_before_start'), { code: 'native_routing_target_changed_before_start' });
    }
    const request = buildNativeRoutingRequest(latestSnapshot, ratlines);
    const planBody = {
      schema_id: 'pcb-agent-native-routing-plan/1', target: latestTarget,
      request: {
        RoutingNets: request.RoutingNets, layers: request.layers,
        existingPrimitiveMode: request.existingPrimitiveMode, optimization: request.optimization,
      },
    };
    const plan = { ...planBody, plan_sha256: await sha256Hex(canonicalJson(planBody)) };
    const guard = createNativeWritebackGuard(api.sys_Storage);
    await guard.inspect(latestTarget, plan);
    const approved = await requestEdaConfirmation({ api,
      message: '即将在已绑定的本地隔离副本中，使用嘉立创 EDA 原生引擎处理 ' + request.RoutingNets.length +
        ' 个有飞线网络、' + request.layers.length + ' 个启用铜层；保留已有走线。仅在作业正常完成且目标身份未变化时保存，' +
        '之后读取飞线并运行原生 DRC。原始工程不会写入。确认启动？',
      title: 'PCB-Agent 隔离副本原生布线', confirmLabel: '授权并启动', cancelLabel: '取消',
    });
    if (approved !== true) {
      byId('native-routing-status').textContent = '已取消授权；未启动原生布线，也未写入工程。';
      return;
    }
    const confirmedSnapshot = await captureWithPreflight(api);
    const confirmedTarget = await targetForSnapshot(confirmedSnapshot);
    const confirmedCurrent = await readDrcTarget(api);
    if (confirmedTarget.target_sha256 !== latestTarget.target_sha256 ||
      !drcTargetMatchesSnapshot(confirmedCurrent, confirmedSnapshot)) {
      throw Object.assign(new Error('native_routing_target_changed_before_start'), { code: 'native_routing_target_changed_before_start' });
    }
    const authorizedFreshDrc = await runAuthorizedFreshNetlistDrc(api, latestTarget);
    nativeRoutingGuard = guard;
    nativeRoutingTarget = confirmedTarget;
    nativeRoutingGuardHandle = await guard.begin(confirmedTarget, plan);
    let nativeRoutingDispatchStarted = false;
    try {
      const dispatchSnapshot = await captureWithPreflight(api);
      const dispatchTarget = await targetForSnapshot(dispatchSnapshot);
      const dispatchCurrent = await readDrcTarget(api);
      if (dispatchTarget.target_sha256 !== latestTarget.target_sha256 ||
        !drcTargetMatchesSnapshot(dispatchCurrent, dispatchSnapshot) || currentNetlistGate?.canWrite !== true ||
        currentDrcSnapshot !== lastSnapshot || currentDrcResult !== authorizedFreshDrc.result ||
        currentDrcSequence !== authorizedFreshDrc.sequence || currentNativeNetlistComparison !== authorizedFreshDrc.comparison ||
        summarizeRunMode(api).mode !== 'offline') {
        throw Object.assign(new Error('native_routing_target_changed_before_dispatch'), {
          code: 'native_routing_target_changed_before_dispatch',
        });
      }
      nativeRoutingDispatchStarted = true;
      const started = await startNativeRouting(api, request);
      nativeRoutingJobId = started.jobId;
      nativeRoutingCancelRequested = false;
      let recoveryStored = true;
      try {
        await guard.attachNativeRoutingJob(nativeRoutingGuardHandle, started.jobId);
        nativeRoutingRecoveryStored = true;
      } catch {
        recoveryStored = false;
        nativeRoutingRecoveryStored = false;
      }
      byId('native-routing-status').textContent = '已启动 EDA 原生布线（' + request.RoutingNets.length +
        ' 个网络、' + request.layers.length + ' 个启用铜层）；' +
        (recoveryStored ? '作业句柄已写入本地恢复日志，正在轮询。' : '本地恢复日志写入失败，请保持面板打开；正在轮询。');
      updateNativeRoutingControls();
      await monitorNativeRoutingJob(api);
    } catch (error) {
      if (nativeRoutingJobId) {
        const code = nativeRoutingSafeErrorCode(error, 'native_routing_status_unknown');
        byId('native-routing-status').textContent = '已启动的原生布线作业仍保留；本次状态轮询失败（' + code +
          '）。不会重新启动，' + (nativeRoutingRecoveryStored
            ? '可再次只读轮询或请求取消。'
            : '请保持面板打开后再次轮询，尚无跨面板恢复记录。');
        return;
      }
      if (!nativeRoutingDispatchStarted) {
        await settleNativeRoutingJob('not_started', {
          errorCode: nativeRoutingSafeErrorCode(error, 'native_routing_target_changed_before_dispatch'),
        });
        clearNativeRoutingJob();
        throw error;
      }
      await settleNativeRoutingJob('outcome_unknown', {
        errorCode: nativeRoutingSafeErrorCode(error, 'native_routing_start_unknown'),
      });
      nativeRoutingOutcomeUnknown = true;
      designWriteOutcomeUnknown = true;
      clearNativeRoutingJob();
      throw error;
    }
  } catch (error) {
    const code = nativeRoutingSafeErrorCode(error, 'native_routing_preflight_failed');
    if (code === 'design_apply_recovery_required') {
      nativeRoutingOutcomeUnknown = true;
      designWriteOutcomeUnknown = true;
    }
    byId('native-routing-status').textContent = '原生布线未启动或结果不确定（' + code +
      '）；没有自动重试。检查目标隔离副本后再继续。';
  } finally {
    nativeRoutingRunning = false;
    refreshButton.removeAttribute('aria-busy');
    updateDrcButton();
    updateRatlineButton();
    updateDesignApplyControls();
  }
}

async function cancelActiveNativeRoutingJob() {
  if (!nativeRoutingJobId || nativeRoutingCancelRequested) return;
  try {
    const accepted = await cancelNativeRouting(globalThis.eda, nativeRoutingJobId);
    if (accepted) {
      nativeRoutingCancelRequested = true;
      byId('native-routing-status').textContent = '已请求取消；等待宿主确认终态。取消会丢弃本次未提交的中间布线结果。';
    } else {
      byId('native-routing-status').textContent = '宿主未接受取消请求；正在保留作业并等待状态读回。';
    }
  } catch (error) {
    byId('native-routing-status').textContent = '取消请求未确认（' +
      nativeRoutingSafeErrorCode(error, 'native_routing_cancel_unknown') + '）；作业仍保持锁定。';
  } finally {
    updateNativeRoutingControls();
  }
}

function appendRatlineEndpointNavigation(article, padPrimitiveId, endpointLabel) {
  if (typeof padPrimitiveId !== 'string' || !padPrimitiveId || !ratlineCaptureMatchesCurrentPcb()) return;
  const pad = uniqueCapturedPad(padPrimitiveId);
  if (!pad) return;

  const inspectPad = document.createElement('button');
  inspectPad.type = 'button';
  inspectPad.className = 'secondary';
  inspectPad.textContent = `查看${endpointLabel} Pad 明细`;
  inspectPad.addEventListener('click', () => {
    if (ratlineCaptureMatchesCurrentPcb() && uniqueCapturedPad(padPrimitiveId)) {
      showCapturedPadDetails(padPrimitiveId);
    }
  });
  article.append(inspectPad);

  if (pad.x?.status === 'observed' && Number.isFinite(pad.x.value) &&
    pad.y?.status === 'observed' && Number.isFinite(pad.y.value)) {
    const position = document.createElement('button');
    position.type = 'button';
    position.className = 'secondary ratline-pad-position';
    position.textContent = `查看${endpointLabel} Pad 原始 X/Y`;
    const positionDetails = document.createElement('small');
    positionDetails.className = 'ratline-pad-position-facts';
    positionDetails.hidden = true;
    positionDetails.textContent = `API 原始 X ${pad.x.value} / Y ${pad.y.value} mil；坐标框架及几何锚点未验证，只显示字段，不叠加到空间图或用于几何判定。`;
    position.addEventListener('click', () => {
      if (ratlineCaptureMatchesCurrentPcb() && uniqueCapturedPad(padPrimitiveId)) {
        positionDetails.hidden = false;
      } else {
        positionDetails.hidden = true;
      }
    });
    article.append(position, positionDetails);
  }

  const pads = Array.isArray(lastSnapshot?.details?.pads) ? lastSnapshot.details.pads : [];
  const components = Array.isArray(lastSnapshot?.details?.components) ? lastSnapshot.details.components : [];
  appendPadNetNavigation(article, pad, `查看${endpointLabel} Pad 所属 Net`);
  appendPadNetHighlightControls(article, pad, `高亮${endpointLabel} Pad 所属 Net（Beta）`,
    `取消${endpointLabel} Pad 所属 Net 高亮`);
  appendPadSelectionControl(article, pad, `在 EDA 中选择${endpointLabel} Pad（Beta）`);
  const owner = netPadOwner(pad, components);
  if (!owner.componentPrimitiveId) return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary';
  button.textContent = `定位${endpointLabel}器件中心`;
  button.addEventListener('click', () => {
    if (pcbPreview.selectComponentByPrimitiveId(owner.componentPrimitiveId)) {
      byId('pcb-preview-status').textContent = '飞线端点仅定位到器件中心示意；不是端点/Pad 几何、导线创建或修复。';
      byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    } else {
      byId('pcb-preview-status').textContent = '该飞线端点没有可观测器件位置示意，无法定位。';
    }
  });
  article.append(button);
}

function appendRatlineEndpointPairSelection(article, row) {
  const capture = currentRatlineExport;
  const snapshot = currentRatlineSnapshot;
  const pads = lastSnapshot?.details?.pads;
  const pair = resolveRatlineEndpointSelection(row, pads);
  const api = globalThis.eda?.pcb_SelectControl;
  const note = document.createElement('small');
  note.className = 'message ratline-pair-selection-note';
  note.textContent = '仅选择此行已捕获飞线的起止 Pad，不代表飞线清单完整；选择可能替换或影响当前选集，真实宿主行为尚未验证。';

  if (!ratlineCaptureMatchesCurrentPcb() || pair.status !== 'observed' ||
    typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function') {
    const reason = pair.reason === 'endpoint_pad_ambiguous' ? '端点 Pad ID 在当前捕获中有歧义。'
      : pair.reason === 'endpoint_pad_not_uniquely_captured' ? '至少一个端点 Pad 未唯一出现在当前捕获中。'
        : pair.reason === 'endpoint_ids_not_distinct' ? '飞线端点 ID 相同，不能安全选择一对 Pad。'
          : pair.reason === 'endpoint_id_unavailable' ? '飞线端点 ID 未知。'
            : pair.reason === 'pad_capture_unavailable' ? '当前没有可用的 Pad 捕获。'
              : !ratlineCaptureMatchesCurrentPcb() ? '飞线捕获与当前 PCB 不匹配。'
                : '当前客户端没有完整的选择与选中 ID 读回 API。';
    note.textContent = `不能选择此飞线的两个端点：${reason} ${note.textContent}`;
    article.append(note);
    return;
  }

  const result = capture.result;
  const status = document.createElement('small');
  status.className = 'message ratline-pair-selection-status';
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary ratline-pair-selection-action';
  button.textContent = '在 EDA 中选择此飞线的两个端点（Beta）';
  button.addEventListener('click', async () => {
    button.disabled = true;
    try {
      const eda = globalThis.eda;
      let before;
      try {
        before = await readDrcTarget(eda);
      } catch {
        status.textContent = '当前工程、PCB 焦点、飞线结果或端点 Pad 捕获已变化；请重新读取后操作。';
        return;
      }
      const currentPair = resolveRatlineEndpointSelection(row, lastSnapshot?.details?.pads);
      if (currentRatlineExport !== capture || currentRatlineSnapshot !== snapshot ||
        currentRatlineExport?.result !== result || !result.rows.includes(row) ||
        lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        !ratlineCaptureMatchesCurrentPcb() || !drcTargetMatchesSnapshot(before, snapshot) ||
        currentPair.status !== 'observed' || currentPair.startId !== pair.startId || currentPair.endId !== pair.endId) {
        status.textContent = '当前工程、PCB 焦点、飞线结果或端点 Pad 捕获已变化；请重新读取后操作。';
        return;
      }
      if (await eda.pcb_SelectControl.doSelectPrimitives(pair.ids) !== true) {
        status.textContent = 'EDA Beta API 未接受此飞线两个端点的选择请求。';
        return;
      }

      let selectedIds;
      let readbackFailed = false;
      try {
        selectedIds = await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId();
      } catch {
        readbackFailed = true;
      }
      let after;
      try {
        after = await readDrcTarget(eda);
      } catch { /* An accepted request without a stable post-read target remains unconfirmed. */ }
      const afterPair = resolveRatlineEndpointSelection(row, lastSnapshot?.details?.pads);
      if (currentRatlineExport !== capture || currentRatlineSnapshot !== snapshot ||
        currentRatlineExport?.result !== result || !result.rows.includes(row) ||
        lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        !ratlineCaptureMatchesCurrentPcb() || !drcTargetMatchesSnapshot(after || {}, snapshot) ||
        !sameDrcTarget(before, after || {}) || afterPair.status !== 'observed' ||
        afterPair.startId !== pair.startId || afterPair.endId !== pair.endId) {
        status.textContent = 'API 已接受选择请求，但工程、PCB 焦点或端点捕获在读回期间变化；结果未确认。';
        return;
      }
      if (readbackFailed) {
        status.textContent = 'API 已接受两个端点的选择请求，但选中 ID 读回失败；结果未确认。';
        return;
      }
      status.textContent = Array.isArray(selectedIds) && pair.ids.every(id => selectedIds.includes(id))
        ? '已读回确认此飞线的两个端点 Pad 均处于选中状态。'
        : 'API 已接受选择请求，但读回未包含两个端点 ID；结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `选择飞线端点失败${code}。`;
    } finally {
      button.disabled = false;
    }
  });
  article.append(button, note, status);
}

function ratlineCaptureMatchesCurrentPcb() {
  const target = currentRatlineExport?.target;
  const currentBoardIdentity = lastSnapshot?.board?.value?.identity?.value || null;
  return currentRatlineSnapshot === lastSnapshot && isCapturedPcbTarget(lastSnapshot) &&
    target?.project_uuid === lastSnapshot.project.value.uuid &&
    target?.pcb_uuid === lastSnapshot.currentDocument.value.uuid &&
    target?.board_identity === currentBoardIdentity;
}

function resetPinPadCandidateReport(message) {
  currentPinPadCandidateReport = null;
  exportPinPadCandidatesCsvButton.disabled = true;
  pinPadCandidateFilterInput.disabled = true;
  pinPadCandidateStatusFilter.disabled = true;
  pinPadCandidateFilterStatus.textContent = '冲突筛选仅列出已观测冲突；未知不代表无冲突。';
  byId('pin-pad-candidate-status').textContent = message;
  byId('pin-pad-candidate-report').replaceChildren();
}

function candidateReportMatchesCurrentPcb(report) {
  const source = report?.provenance?.pcb;
  const targetDocument = lastSnapshotTarget?.documents?.find(row => row.kind === 'pcb');
  return isCapturedPcbTarget(lastSnapshot) && source?.projectUuid?.status === 'observed' &&
    source.projectUuid.value === lastSnapshotTarget?.project?.native_id &&
    source.documentUuid?.status === 'observed' && source.documentUuid.value === targetDocument?.native_id &&
    source.documentUuid.value === lastSnapshot.currentDocument.value.uuid &&
    source.captureSha256?.status === 'observed' && source.captureSha256.value === targetDocument?.capture_sha256;
}

function uniqueCapturedPad(primitiveId) {
  const pads = lastSnapshot?.details?.pads;
  if (!isCapturedPcbTarget(lastSnapshot) || !Array.isArray(pads)) return null;
  const matches = pads.filter(pad => pad?.primitiveId?.status === 'observed' &&
    pad.primitiveId.value === primitiveId);
  return matches.length === 1 ? matches[0] : null;
}

function uniqueCapturedComponent(primitiveId) {
  const components = lastSnapshot?.details?.components;
  if (!isCapturedPcbTarget(lastSnapshot) || !Array.isArray(components)) return null;
  const matches = components.filter(component => component?.primitiveId?.status === 'observed' &&
    component.primitiveId.value === primitiveId);
  return matches.length === 1 ? matches[0] : null;
}

function uniqueCapturedCopperPrimitive(primitiveId) {
  const primitives = lastSnapshot?.details?.copperPrimitives;
  if (!isCapturedPcbTarget(lastSnapshot) || !Array.isArray(primitives)) return null;
  const matches = primitives.filter(primitive => primitive?.primitiveId?.status === 'observed' &&
    primitive.primitiveId.value === primitiveId);
  return matches.length === 1 ? matches[0] : null;
}

function uniqueCapturedDrcObject(primitiveId, type) {
  const matchingKinds = [
    ['pad', lastSnapshot?.details?.pads],
    ['component', lastSnapshot?.details?.components],
    ['copper', lastSnapshot?.details?.copperPrimitives],
  ].filter(([, rows]) => Array.isArray(rows) && rows.some(row =>
    row?.primitiveId?.status === 'observed' && row.primitiveId.value === primitiveId)).map(([kind]) => kind);
  if (matchingKinds.length !== 1) return null;
  if (type === 'pad' && matchingKinds[0] === 'pad') return uniqueCapturedPad(primitiveId);
  if (type === 'component' && matchingKinds[0] === 'component') return uniqueCapturedComponent(primitiveId);
  if (matchingKinds[0] === 'copper') {
    const expectedKind = ({ line: 'line', arc: 'arc', via: 'via' })[type];
    const primitive = uniqueCapturedCopperPrimitive(primitiveId);
    return expectedKind && primitive?.kind === expectedKind ? primitive : null;
  }
  return null;
}

function showCapturedPadDetails(primitiveId) {
  if (!uniqueCapturedPad(primitiveId)) return false;
  inventoryFilterInput.value = primitiveId;
  inventoryFilter.refresh();
  const findDetails = (element, componentRow = null, objectList = null) => {
    if (element?.className === 'component-row') componentRow = element;
    else if (element?.className === 'object-list') objectList = element;
    if (element?.className === 'pad-raw-geometry' && element.children?.[1]?.textContent === `Primitive ID：${primitiveId}`) {
      return { details: element, scrollTarget: componentRow || objectList };
    }
    for (const child of element?.children || []) {
      const match = findDetails(child, componentRow, objectList);
      if (match) return match;
    }
    return null;
  };
  const match = findDetails(inventory);
  if (!match) return false;
  match.details.open = true;
  match.scrollTarget?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
  return true;
}

function updatePinPadCandidateControls(snapshot) {
  const documentType = snapshot?.currentDocument?.status === 'observed'
    ? snapshot.currentDocument.value?.documentType : null;
  stageSchematicPinPadButton.disabled = snapshot?.status !== 'observed' || documentType !== 1 ||
    !Array.isArray(snapshot.details?.components) || !Array.isArray(snapshot.details?.pins);
  buildPinPadCandidatesButton.disabled = !candidateSchematicSnapshot || !candidateSchematicTarget || !isCapturedPcbTarget(snapshot);
  const stagedDocument = candidateSchematicSnapshot?.currentDocument?.value?.uuid || '未知';
  const stagedDigest = candidateSchematicTarget?.documents?.find(row => row.native_id === stagedDocument)?.capture_sha256;
  byId('pin-pad-candidate-source').textContent = candidateSchematicSnapshot
    ? `暂存原理图页 ${stagedDocument}（${candidateSchematicSnapshot.details.pins.length} 条捕获 Pin；SHA-256 ${typeof stagedDigest === 'string' ? `${stagedDigest.slice(0, 12)}…` : '未知'}；${candidateSchematicCapturedAt || '时间未知'}）。这是只读捕获摘要；原理图重新读取后需重新暂存。`
    : '尚未暂存原理图页；捕获仅保留在此面板内存中。';
}

function candidateStatusLabel(status) {
  return ({
    candidate_unconfirmed: '候选未确认', candidate: '候选未确认', ambiguous: '歧义候选',
    unmatched: '未找到候选 Pad', unknown: '字段未知', net_mismatch: 'Net 冲突',
    nc_conflict: 'NC 冲突',
  })[status] || `候选状态：${status || 'unknown'}`;
}

function pinPadCandidateRowMatches(row, query, selectedStatus) {
  const conflicts = Array.isArray(row?.conflicts) ? row.conflicts : [];
  const facts = [row?.componentDesignator, row?.pin?.primitiveId, row?.pin?.componentPrimitiveId,
    row?.pin?.number, row?.pin?.name, row?.pin?.net, row?.pin?.noConnect, row?.pad?.primitiveId,
    row?.pad?.componentPrimitiveId, row?.pad?.parentComponentPrimitiveId, row?.pad?.number, row?.pad?.net];
  const hasUnknown = row?.status === 'unknown' || row?.netStatus === 'unknown' ||
    facts.some(fact => fact?.status !== 'observed');
  const statusMatches = selectedStatus === 'all' ||
    selectedStatus === 'conflict' && (row?.netStatus === 'mismatch' || conflicts.length > 0) ||
    selectedStatus === 'unknown' && hasUnknown ||
    ['candidate', 'ambiguous', 'unmatched'].includes(selectedStatus) && row?.status === selectedStatus;
  if (!statusMatches) return false;
  if (!query) return true;
  const reasons = Array.isArray(row?.reasons) ? row.reasons : [row?.reason];
  const searchableText = value => value && typeof value === 'object' && Object.hasOwn(value, 'status')
    ? factValueText(value) : value ?? '';
  const searchable = [row?.componentDesignator, row?.pin?.primitiveId, row?.pin?.number, row?.pin?.name,
    row?.pin?.net, row?.pad?.primitiveId, row?.pad?.number, row?.pad?.net, row?.pad?.x, row?.pad?.y,
    row?.status, row?.netStatus,
    ...conflicts, ...reasons].map(searchableText).join(' ').toLowerCase();
  return searchable.includes(query);
}

function pinPadReferenceRowMatches(row, query, selectedStatus) {
  const status = row?.status === 'unreferenced' ? 'unreferenced' : 'unknown';
  if (selectedStatus !== 'all' && selectedStatus !== status) return false;
  const searchableText = value => value && typeof value === 'object' && Object.hasOwn(value, 'status')
    ? factValueText(value) : value ?? '';
  return !query || [row?.componentDesignator, row?.pad?.primitiveId, row?.pad?.componentPrimitiveId,
    row?.pad?.parentComponentPrimitiveId, row?.pad?.number, row?.pad?.net, row?.pad?.x, row?.pad?.y,
    row?.reason, status]
    .map(searchableText).join(' ').toLowerCase().includes(query);
}

function renderPinPadCandidateReport(report) {
  currentPinPadCandidateReport = report && typeof report === 'object' ? report : null;
  exportPinPadCandidatesCsvButton.disabled = !currentPinPadCandidateReport;
  const available = report?.status === 'available';
  pinPadCandidateFilterInput.disabled = !available;
  pinPadCandidateStatusFilter.disabled = !available;
  const status = byId('pin-pad-candidate-status');
  const container = byId('pin-pad-candidate-report');
  container.replaceChildren();
  if (report?.status !== 'available') {
    status.textContent = `无法生成 Pin—Pad 候选报告：${report?.reason || 'capture_or_target_unavailable'}。`;
    pinPadCandidateFilterStatus.textContent = '冲突筛选仅列出已观测冲突；未知不代表无冲突。';
    return;
  }
  const summary = report.summary || {};
  const rows = Array.isArray(report.rows) ? report.rows : [];
  const unknownCount = rows.filter(row => row?.status === 'unknown' || row?.netStatus === 'unknown').length;
  status.textContent = `候选 ${summary.candidateCount ?? '未知'} · 歧义 ${summary.ambiguousCount ?? '未知'} · 已观测冲突 ${summary.conflictCount ?? '未知'} · 未匹配 ${summary.unmatchedCount ?? '未知'} · Net 状态未知 ${unknownCount}。所有候选均未确认绑定；未知不代表无冲突。`;
  const coverage = report.coverage || {};
  const provenance = report.provenance || {};
  const sourceLabel = (label, source) => {
    const digest = source?.captureSha256;
    const digestText = digest?.status === 'observed' && typeof digest.value === 'string'
      ? `${digest.value.slice(0, 12)}…` : factValueText(digest);
    return `${label} ${factValueText(source?.documentUuid)} · SHA-256 ${digestText} · ${factValueText(source?.capturedAt)}`;
  };
  const sourceNote = document.createElement('p');
  sourceNote.className = 'message';
  sourceNote.textContent = `只读捕获来源：${sourceLabel('原理图', provenance.schematic)}；${sourceLabel('PCB', provenance.pcb)}。摘要标识各自捕获内容，不认证当前 EDA 会话或工程路径。`;
  container.append(sourceNote);
  const coverageNote = document.createElement('p');
  coverageNote.className = 'message';
  const pinCoverage = coverage.schematicPins;
  const padCoverage = coverage.pcbPads;
  coverageNote.textContent = `捕获范围：原理图 Pin ${pinCoverage?.status || 'unknown'}${pinCoverage?.reason ? `（${pinCoverage.reason}）` : ''}；PCB Pad ${padCoverage?.status || 'unknown'}${padCoverage?.reason ? `（${padCoverage.reason}）` : ''}。覆盖不完整时，缺行不表示不存在。`;
  container.append(coverageNote);

  const query = pinPadCandidateFilterInput.value.trim().toLowerCase();
  const selectedStatus = pinPadCandidateStatusFilter.value || 'all';
  const unreferencedPads = Array.isArray(report.unreferencedPads) ? report.unreferencedPads : [];
  const matchingPadReferences = unreferencedPads.filter(row => pinPadReferenceRowMatches(row, query, selectedStatus));
  const padReferenceSection = document.createElement('section');
  padReferenceSection.className = 'object-list pin-pad-reverse-coverage';
  const padReferenceHeading = document.createElement('h4');
  padReferenceHeading.textContent = `PCB Pad 反向引用检查：未找到精确原理图编号引用 ${unreferencedPads.filter(row => row?.status === 'unreferenced').length} · 状态未知 ${unreferencedPads.filter(row => row?.status !== 'unreferenced').length}`;
  padReferenceSection.append(padReferenceHeading);
  const padReferenceNote = document.createElement('p');
  padReferenceNote.className = 'message';
  padReferenceNote.textContent = '“未找到精确原理图编号引用”只表示当前两份捕获中没有相同位号与编号的 Pin；不表示 Pad 电气未连接或设计错误。unknown 表示捕获覆盖或字段不足，不能据此判断是否存在对应 Pin。';
  padReferenceSection.append(padReferenceNote);
  for (const row of matchingPadReferences.slice(0, 300)) {
    const item = document.createElement('article');
    item.className = 'component-row';
    const heading = document.createElement('h5');
    heading.textContent = `${row?.status === 'unreferenced' ? '未找到精确原理图编号引用' : '引用状态未知'} · 位号 ${factValueText(row?.componentDesignator)} · Pad ${factValueText(row?.pad?.number)} · ID ${factValueText(row?.pad?.primitiveId)}`;
    item.append(heading);
    const reason = document.createElement('p');
    reason.className = 'message';
    reason.textContent = `原因：${row?.reason || 'pad_reference_reason_unknown'}；Net 原值：${factValueText(row?.pad?.net)}；器件 ID：${factValueText(row?.pad?.componentPrimitiveId)}；父器件 ID：${factValueText(row?.pad?.parentComponentPrimitiveId)}`;
    item.append(reason);
    const padId = row?.pad?.primitiveId?.status === 'observed' &&
      typeof row.pad.primitiveId.value === 'string' && row.pad.primitiveId.value.length > 0
      ? row.pad.primitiveId.value : null;
    if (padId && candidateReportMatchesCurrentPcb(report) && uniqueCapturedPad(padId)) {
      const inspect = document.createElement('button');
      inspect.type = 'button';
      inspect.className = 'secondary pin-pad-reverse-pad-focus';
      inspect.textContent = '查看捕获的 Pad 明细';
      inspect.addEventListener('click', () => {
        if (candidateReportMatchesCurrentPcb(report) && uniqueCapturedPad(padId)) showCapturedPadDetails(padId);
      });
      item.append(inspect);
    }
    const raw = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '查看完整 PCB Pad 捕获字段';
    const rawValue = document.createElement('pre');
    try { rawValue.textContent = JSON.stringify(row?.pad ?? null, null, 2); }
    catch { rawValue.textContent = '未知（pad_capture_not_serializable）'; }
    raw.append(summary, rawValue);
    item.append(raw);
    padReferenceSection.append(item);
  }
  if (matchingPadReferences.length > 300) {
    const cap = document.createElement('p');
    cap.className = 'message';
    cap.textContent = `当前筛选匹配 ${matchingPadReferences.length} 项，仅显示前 300 项；完整报告仍可导出。`;
    padReferenceSection.append(cap);
  }
  if (unreferencedPads.length && !matchingPadReferences.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前状态与搜索条件没有匹配的 PCB Pad 反向引用记录。';
    padReferenceSection.append(empty);
  }
  container.append(padReferenceSection);

  if (!rows.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前两份捕获没有可列出的 Pin—Pad 对照行；这不是绑定成功或零连接的结论。';
    container.append(empty);
    pinPadCandidateFilterStatus.textContent = `报告没有可列出的 Pin—Pad 对照行；反向 Pad 显示 ${Math.min(matchingPadReferences.length, 300)} / ${matchingPadReferences.length} 项；这不是绑定成功或零连接的结论。`;
    return;
  }
  const filteredRows = rows.filter(row => pinPadCandidateRowMatches(row, query, selectedStatus));
  const shownRows = filteredRows.slice(0, 300);
  const filterName = ({ all: '全部', candidate: '候选', ambiguous: '歧义', unmatched: '未匹配', conflict: '冲突', unknown: '未知', unreferenced: '未找到精确引用' })[selectedStatus]
    || '全部';
  const searchText = query ? `、搜索“${pinPadCandidateFilterInput.value.trim()}”` : '';
  pinPadCandidateFilterStatus.textContent = `当前筛选“${filterName}”${searchText}：显示 ${shownRows.length} / ${filteredRows.length} 条；原报告共 ${rows.length} 条；反向 Pad 显示 ${Math.min(matchingPadReferences.length, 300)} / ${matchingPadReferences.length} 项。冲突筛选仅列出已观测冲突，未知不代表无冲突。`;
  if (!filteredRows.length) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = '当前状态与搜索条件没有匹配行；筛选结果不改变完整报告。';
    container.append(empty);
    return;
  }
  for (const row of shownRows) {
    const article = document.createElement('article');
    article.className = 'component-row';
    const heading = document.createElement('h4');
    heading.textContent = `${factValueText(row.componentDesignator)} · Pin ${factValueText(row.pin?.number)} ↔ Pad ${factValueText(row.pad?.number)} · ${candidateStatusLabel(row.status)}`;
    article.append(heading);
    const metadata = document.createElement('p');
    metadata.className = 'object-list';
    const pinNet = factValueText(row.pin?.net);
    const padNet = factValueText(row.pad?.net);
    const netStatus = ({ match: '名称一致（仍非绑定证据）', mismatch: '名称不同', unknown: '未知' })[row.netStatus]
      || row.netStatus || 'unknown';
    const conflicts = Array.isArray(row.conflicts) && row.conflicts.length
      ? ` · 冲突标记 ${row.conflicts.join('、')}` : '';
    metadata.textContent = `Pin ID ${factValueText(row.pin?.primitiveId)} · Pin Net ${pinNet} · Pad ID ${factValueText(row.pad?.primitiveId)} · Pad Net ${padNet} · Net 对照 ${netStatus}${conflicts}`;
    article.append(metadata);
    const padCoordinates = document.createElement('p');
    padCoordinates.className = 'message pin-pad-candidate-coordinates';
    padCoordinates.textContent = `候选 Pad API 原始 X ${factValueText(row.pad?.x)} / Y ${factValueText(row.pad?.y)}；坐标框架及几何锚点未验证，候选关系不表示 Pin→Pad 绑定。`;
    article.append(padCoordinates);
    const padId = row.pad?.primitiveId?.status === 'observed' &&
      typeof row.pad.primitiveId.value === 'string' && row.pad.primitiveId.value.length > 0
      ? row.pad.primitiveId.value : null;
    if (padId && candidateReportMatchesCurrentPcb(report) && uniqueCapturedPad(padId)) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary';
      locate.textContent = '查看捕获的 Pad 明细';
      locate.addEventListener('click', () => {
        if (candidateReportMatchesCurrentPcb(report) && uniqueCapturedPad(padId)) showCapturedPadDetails(padId);
      });
      article.append(locate);
    }
    appendCandidatePadSelectionControl(article, report, row, padId);
    const reasons = Array.isArray(row.reasons) ? row.reasons : row.reason ? [row.reason] : [];
    if (reasons.length) {
      const reason = document.createElement('p');
      reason.className = 'message';
      reason.textContent = reasons.join(' · ');
      article.append(reason);
    }
    container.append(article);
  }
  if (filteredRows.length > 300) {
    const cap = document.createElement('p');
    cap.className = 'message';
    cap.textContent = `当前筛选匹配 ${filteredRows.length} 条，仅显示前 300 条；完整 ${rows.length} 条报告仍可导出。`;
    container.append(cap);
  }
}

function appendCandidatePadSelectionControl(article, report, row, padId) {
  const snapshot = lastSnapshot;
  const api = globalThis.eda?.pcb_SelectControl;
  if (!padId || !candidateReportMatchesCurrentPcb(report) || !uniqueCapturedPad(padId) ||
    typeof api?.doSelectPrimitives !== 'function' ||
    typeof api?.getAllSelectedPrimitives_PrimitiveId !== 'function') return;

  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'secondary pin-pad-candidate-pad-selection-action';
  button.textContent = '在 EDA 中选择此候选 Pad（Beta）';
  const note = document.createElement('small');
  note.className = 'message pin-pad-candidate-pad-selection-note';
  note.textContent = '仅选择此候选 Pad，不确认 Pin→Pad 绑定；可能影响当前选集，真实宿主行为尚未验证。';
  const status = document.createElement('small');
  status.className = 'message pin-pad-candidate-pad-selection-status';
  button.addEventListener('click', async () => {
    button.disabled = true;
    let targetChanged = false;
    try {
      const eda = globalThis.eda;
      let before;
      try {
        before = await readDrcTarget(eda);
      } catch {
        targetChanged = true;
        status.textContent = '当前工程或 PCB 焦点不可确认；请重新读取工程并生成 Pin—Pad 候选报告。';
        return;
      }
      if (currentPinPadCandidateReport !== report || !report.rows.includes(row) ||
        lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        !candidateReportMatchesCurrentPcb(report) || !drcTargetMatchesSnapshot(before, snapshot) ||
        !uniqueCapturedPad(padId)) {
        targetChanged = true;
        status.textContent = '当前工程、PCB 焦点、候选报告或 Pad 捕获已变化；请重新读取并生成候选报告。';
        return;
      }
      if (await eda.pcb_SelectControl.doSelectPrimitives([padId]) !== true) {
        status.textContent = 'EDA Beta API 未接受候选 Pad 的选择请求。';
        return;
      }

      let selectedIds;
      let readbackFailed = false;
      try {
        selectedIds = await eda.pcb_SelectControl.getAllSelectedPrimitives_PrimitiveId();
      } catch {
        readbackFailed = true;
      }
      let after;
      try {
        after = await readDrcTarget(eda);
      } catch { /* An accepted request without a stable post-read target remains unconfirmed. */ }
      if (currentPinPadCandidateReport !== report || !report.rows.includes(row) ||
        lastSnapshot !== snapshot || currentNetDocument !== snapshot.currentDocument ||
        !candidateReportMatchesCurrentPcb(report) || !drcTargetMatchesSnapshot(after || {}, snapshot) ||
        !sameDrcTarget(before, after || {}) || !uniqueCapturedPad(padId)) {
        targetChanged = true;
        status.textContent = 'API 已接受选择请求，但候选报告、Pad 捕获或工程目标在读回期间变化；结果未确认。';
        return;
      }
      if (readbackFailed) {
        status.textContent = 'API 已接受选择请求，但选中 ID 读回失败；结果未确认。';
        return;
      }
      status.textContent = Array.isArray(selectedIds) && selectedIds.includes(padId)
        ? '已读回确认此候选 Pad 处于选中状态；Pin→Pad 关系仍未确认。'
        : 'API 已接受选择请求，但选中 ID 读回未包含此候选 Pad；结果未确认。';
    } catch (error) {
      const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
      status.textContent = `选择候选 Pad 失败${code}。`;
    } finally {
      if (!targetChanged) button.disabled = false;
    }
  });
  article.append(button, note, status);
}

function clearStagedSchematicCandidates() {
  candidateSchematicSnapshot = null;
  candidateSchematicTarget = null;
  candidateSchematicCapturedAt = null;
}

async function stageCurrentSchematicForPinPadCandidates() {
  const snapshot = lastSnapshot;
  if (stageSchematicPinPadButton.disabled || snapshot?.currentDocument?.value?.documentType !== 1) return;
  const capturedAt = lastSnapshotCapturedAt;
  clearStagedSchematicCandidates();
  resetPinPadCandidateReport('正在为当前原理图捕获生成只读摘要…');
  stageSchematicPinPadButton.disabled = true;
  try {
    const target = await targetForSnapshot(snapshot);
    if (lastSnapshot !== snapshot) {
      byId('pin-pad-candidate-status').textContent = '原理图在暂存摘要生成期间已重新读取；请重新暂存当前页。';
      return;
    }
    candidateSchematicSnapshot = snapshot;
    candidateSchematicTarget = target;
    candidateSchematicCapturedAt = capturedAt;
    resetPinPadCandidateReport('已暂存当前原理图页及捕获摘要。切换到关联 PCB 后生成候选；候选不会成为工程绑定。');
  } catch {
    clearStagedSchematicCandidates();
    resetPinPadCandidateReport('无法为原理图捕获生成摘要；请重新读取并重试暂存。');
  } finally {
    updatePinPadCandidateControls(lastSnapshot);
  }
}

async function buildCurrentPinPadCandidateReport() {
  if (buildPinPadCandidatesButton.disabled) return;
  const schematicSnapshot = candidateSchematicSnapshot;
  const schematicTarget = candidateSchematicTarget;
  const schematicCapturedAt = candidateSchematicCapturedAt;
  const pcbSnapshot = lastSnapshot;
  const pcbCapturedAt = lastSnapshotCapturedAt;
  try {
    const pcbTarget = await targetForSnapshot(pcbSnapshot);
    if (candidateSchematicSnapshot !== schematicSnapshot || candidateSchematicTarget !== schematicTarget || lastSnapshot !== pcbSnapshot) {
      resetPinPadCandidateReport('候选生成期间工程捕获已变化；请基于当前两份捕获重新生成。');
      return;
    }
    lastSnapshotTarget = pcbTarget;
    renderPinPadCandidateReport(buildPinPadCandidateReport(schematicSnapshot, pcbSnapshot, {
      schematic: { target: schematicTarget, capturedAt: schematicCapturedAt },
      pcb: { target: pcbTarget, capturedAt: pcbCapturedAt },
    }));
  } catch {
    resetPinPadCandidateReport('无法生成候选报告：输入捕获格式无效或不完整。');
  }
}

function exportPinPadCandidateReportCsv() {
  const report = currentPinPadCandidateReport;
  if (exportPinPadCandidatesCsvButton.disabled || !report) return;
  const csv = buildPinPadCandidateCsv(report, candidateSchematicSnapshot, lastSnapshot);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-pin-pad-candidates.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const rowCount = Array.isArray(report.rows) ? report.rows.length : 0;
  const padReferenceCount = Array.isArray(report.unreferencedPads) ? report.unreferencedPads.length : 0;
  byId('pin-pad-candidate-export-message').textContent =
    `已导出 ${rowCount} 条候选对照记录及 ${padReferenceCount} 条 PCB Pad 反向引用状态（含完整报告，不受面板显示上限影响）；候选未确认绑定，不含价格。`;
}

function renderBomCaptureCoverage(snapshot) {
  const summary = byId('bom-capture-coverage-summary');
  const exportButton = byId('export-bom-capture-coverage');
  const schematicPage = snapshot?.status === 'observed' && snapshot.currentDocument?.status === 'observed' &&
    snapshot.currentDocument.value?.documentType === 1;
  const components = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : null;
  exportButton.disabled = !schematicPage || components === null;
  if (!schematicPage) {
    summary.textContent = '仅适用于当前原理图页；请先读取原理图页。';
    return;
  }
  const coverage = snapshot.statistics?.components;
  const reportedCount = coverage?.status === 'observed' && Number.isSafeInteger(coverage.value?.count) &&
    coverage.value.count >= 0 ? coverage.value.count : null;
  if (components === null) {
    summary.textContent = `当前原理图页器件覆盖 ${coverage?.status || 'unknown'} · API 报告数 ${reportedCount ?? 'unknown'} · 捕获数 unknown · AddIntoBom true / false / unknown 均为 unknown。当前没有可导出的器件捕获。`;
    return;
  }

  const counts = { true: 0, false: 0, unknown: 0 };
  for (const component of components) {
    const fact = component?.addIntoBom;
    if (fact?.status === 'observed' && typeof fact.value === 'boolean') counts[String(fact.value)] += 1;
    else counts.unknown += 1;
  }
  const inventoryStatus = typeof coverage?.status === 'string' ? coverage.status : 'unknown';
  const possiblyIncomplete = inventoryStatus !== 'observed' || reportedCount === null ||
    reportedCount !== components.length || counts.unknown > 0;
  summary.textContent = `仅当前原理图页：器件覆盖 ${inventoryStatus} · API 报告数 ${reportedCount ?? 'unknown'} · 捕获数 ${components.length} · AddIntoBom true ${counts.true} / false ${counts.false} / unknown ${counts.unknown}。${possiblyIncomplete ? '捕获或加入 BOM 状态可能不完整；unknown 未计为 false。' : 'API 报告数与捕获数一致，AddIntoBom 状态均已观测。'}`;
}

function exportBomCaptureCoverageCsv() {
  const snapshot = lastSnapshot;
  if (exportBomCaptureCoverageButton.disabled || snapshot?.currentDocument?.status !== 'observed' ||
    snapshot.currentDocument.value?.documentType !== 1 || !Array.isArray(snapshot.details?.components)) return;
  const csv = buildBomCaptureCoverageCsv(snapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-bom-capture-coverage.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('bom-capture-coverage-status').textContent =
    `已导出当前原理图页 ${snapshot.details.components.length} 条器件捕获记录及 AddIntoBom 状态；unknown 保留为 unknown。`;
}

function clearBomCandidateSearch(message = '工程数据已刷新；候选搜索已清除，请重新检索。') {
  currentBomCandidateSearch = null;
  bomCandidateResults.replaceChildren();
  updateBomCandidatePagination();
  byId('bom-candidate-message').textContent = message;
}

function renderSnapshot(snapshot) {
  const pendingResubmission = pendingAutodesignResubmission;
  pendingAutodesignResubmission = null;
  hostApiRecaptureRequired = false;
  const capturedAt = new Date().toISOString();
  const previousRoutingObjectiveTargetSha = lastSnapshotTarget?.target_sha256 || routingObjectiveTargetSha;
  const beforeSnapshot = lastSuccessfulPcbSnapshot;
  const beforeCapturedAt = lastSuccessfulPcbCapturedAt;
  const currentPcbSnapshot = isCapturedPcbTarget(snapshot) ? snapshot : null;
  const activeAutodesignTask = modelTasks?.active?.taskType === 'design.autoplan'
    ? modelTasks.active : null;
  invalidatedAutodesignTaskId = activeAutodesignTask?.taskId || null;
  lastSuccessfulPcbSnapshot = currentPcbSnapshot;
  lastSuccessfulPcbCapturedAt = currentPcbSnapshot ? capturedAt : null;
  clearIrPreview('工程数据已刷新；可重新生成本地预览。');
  const invalidatedSchematic = snapshot?.currentDocument?.status === 'observed' &&
    snapshot.currentDocument.value?.documentType === 1 && candidateSchematicSnapshot !== null;
  if (invalidatedSchematic) clearStagedSchematicCandidates();
  lastSnapshot = snapshot;
  const currentBoard = snapshot?.board?.status === 'observed' ? snapshot.board.value : null;
  const currentBoardKey = nativeNetlistBoardKey(snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null,
    currentBoard?.pcbUuid?.status === 'observed' ? currentBoard.pcbUuid.value : null,
    currentBoard?.schematicUuid?.status === 'observed' ? currentBoard.schematicUuid.value : null);
  if ((capturedSchematicNativeNetlist && capturedSchematicNativeNetlist.boardKey !== currentBoardKey) ||
      (capturedPcbNativeNetlist && capturedPcbNativeNetlist.boardKey !== currentBoardKey)) {
    resetNativeNetlistPair('工程或 Board 目标已变化；旧原生网表对已清除，请在同一关联 Board 重新采集。');
  } else if (snapshot?.currentDocument?.status === 'observed') {
    const documentType = snapshot.currentDocument.value?.documentType;
    let invalidated = false;
    if (documentType === 3 && capturedPcbNativeNetlist?.documentUuid === snapshot.currentDocument.value?.uuid) {
      capturedPcbNativeNetlist = null;
      invalidated = true;
    }
    if (documentType === 1 && capturedSchematicNativeNetlist?.schematicUuid ===
      (currentBoard?.schematicUuid?.status === 'observed' ? currentBoard.schematicUuid.value : null)) {
      capturedSchematicNativeNetlist = null;
      invalidated = true;
    }
    if (invalidated) {
      nativeNetlistComparisonGeneration += 1;
      nativeNetlistComparisonRunning = false;
      currentNativeNetlistComparison = null;
      byId('native-netlist-compare-status').textContent = '当前 PCB 或关联 SCH 已重新捕获；对应旧网表已失效，请重新采集后比较。';
    }
  }
  updateNativeNetlistControls();
  refreshCurrentNetlistGate();
  currentDesignInputPreflight = buildDesignInputPreflight(snapshot);
  const preflightStatus = byId('design-input-preflight-status');
  preflightStatus.textContent = designInputPreflightMessage(currentDesignInputPreflight);
  preflightStatus.className = 'message ' + (currentDesignInputPreflight.ready ? 'good' : 'bad');
  const activeCopperLayers = snapshot?.details?.layers?.filter(layer =>
    layer?.name?.status === 'observed' && typeof layer.name.value === 'string' &&
    layer?.type?.status === 'observed' && ['SIGNAL', 'PLANE'].includes(layer.type.value) &&
    layer?.layerStatus?.status === 'observed' && Number.isSafeInteger(layer.layerStatus.value) &&
    layer.layerStatus.value !== 0) || [];
  const previousLayerSelection = new Set(Array.from(autodesignAllowedLayers.selectedOptions || [], option => option.value));
  autodesignAllowedLayers.replaceChildren();
  for (const layer of activeCopperLayers) {
    const option = document.createElement('option');
    option.value = layer.name.value;
    option.textContent = layer.name.value;
    option.selected = previousLayerSelection.has(option.value);
    autodesignAllowedLayers.append(option);
  }
  prepareAutodesignInputButton.disabled = currentHostApiHandshake.status === 'incompatible' ||
    !currentDesignInputPreflight.ready || !activeCopperLayers.length;
  byId('autodesign-input-helper-status').textContent = activeCopperLayers.length
    ? '本次 PCB 捕获有 ' + activeCopperLayers.length + ' 个可用铜层；请选择路由策略层。草稿只引用当前捕获 ID/同板已读规则，不会自动提交。'
    : '可路由铜层尚未完整捕获；草稿生成保持关闭。';
  trustedIsolatedBinding = null;
  routingIrDifferentialPairRulesBoundSnapshot = null;
  currentDesignApplyPlan = null;
  currentRoutingIrResult = null;
  currentRoutingIrResultTaskId = null;
  exportRoutingIrReportButton.disabled = true;
  byId('routing-ir-result').textContent = 'PCB/规则已重新捕获；旧路由候选和写回计划已清除。点击“运行 PCB-IR 路由计划”重新评估当前事实。';
  byId('routing-ir-result-json').textContent = '当前捕获尚无路由候选。';
  byId('routing-ir-objective-summary').textContent = '捕获已刷新；请选择策略并运行路由候选。策略比较只保留同一 PCB 捕获、网格和规则输入的估算摘要。';
  renderRoutingIrPreview(byId('routing-ir-preview'), null);
  byId('routing-ir-preview-note').textContent = '请先按当前 PCB/规则重新生成路线；旧捕获路线不会保留。';
  currentAutodesignResultTaskId = null;
  currentAutodesignResult = null;
  currentAutodesignResultSource = null;
  previewedAutodesignCandidateId = null;
  candidateReselectionBaseline = pendingResubmission?.baseline || null;
  currentCandidateReselectionReview = pendingResubmission?.review || null;
  currentDesignRepairResult = null;
  autodesignInputsByTaskId.clear();
  if (pendingResubmission?.sourceTaskId && pendingResubmission.sourceInputRecord) {
    autodesignInputsByTaskId.set(pendingResubmission.sourceTaskId, pendingResubmission.sourceInputRecord);
  }
  currentRepairRecomputeContext = pendingResubmission?.repairContext || null;
  resetDesignRepairProposalState('PCB/规则捕获已刷新；旧修复预览与采纳状态已作废，未写入 EDA。');
  trustedAutodesignTaskId = null;
  incrementalLockedRouteTaskId = null;
  retryDesignRepairButton.disabled = true;
  byId('design-apply-plan-json').textContent = '当前没有可审查的写回计划。';
  byId('autodesign-preview-source').textContent = 'PCB/规则已重新捕获；旧候选已失效。';
  byId('autodesign-preview-candidate-summary').textContent = '候选检查：旧候选已清除；请基于最新捕获重新运行。';
  byId('autodesign-preview-recompute-status').textContent = '请基于最新捕获重新生成候选；旧审核、预览和写回计划不可复用。';
  byId('autodesign-result').textContent = 'PCB/规则已重新捕获；旧自动设计结果不能接受或导出，请生成新候选。';
  byId('autodesign-result-json').textContent = '旧任务回执仍保留在任务历史中，但不再作为当前候选。';
  byId('export-autodesign-result').disabled = true;
  exportAutodesignReviewButton.disabled = true;
  exportDesignReportButton.disabled = true;
  renderAutodesignCandidatePreview(null);
  lastSnapshotCapturedAt = capturedAt;
  clearBomCandidateSearch();
  renderBomCaptureCoverage(snapshot);
  lastSnapshotTarget = null;
  updateDesignApplyControls();
  const generation = ++snapshotTargetGeneration;
  void targetForSnapshot(snapshot).then(target => {
    if (generation !== snapshotTargetGeneration || lastSnapshot !== snapshot) return;
    lastSnapshotTarget = target;
    if (pendingResubmission && target?.target_sha256 !== pendingResubmission.targetSha256) {
      candidateReselectionBaseline = null;
      currentCandidateReselectionReview = { ...(pendingResubmission.review || {}),
        status: 'unverified', verified: false, reasons: ['reselection_capture_changed'],
        result_task_id: null, selected_candidate_id: null };
      currentRepairRecomputeContext = null;
      autodesignInputsByTaskId.clear();
      clearDesignRepairPreview('重算前捕获目标已变化；修复采纳已失效，未提交或写入候选。');
      byId('autodesign-preview-recompute-status').textContent =
        '重算捕获与修复提案来源不同；候选未提交，原候选只保留在历史任务中。';
      const rollback = pendingResubmission.repairContext?.rollbackResult;
      if (rollback?.schema === 'pcb-agent-autodesign/1') {
        const rollbackPreview = { ...rollback, selection: { policy: 'stale_repair_recompute_rollback_preview/1' } };
        renderAutodesignCandidatePreview(rollbackPreview);
        byId('autodesign-preview-source').textContent =
          '重算前捕获目标变化；原修复候选只读保留，不再是当前任务候选。';
        byId('autodesign-result-json').textContent = JSON.stringify(rollbackPreview, null, 2);
        byId('autodesign-result').textContent =
          '修复重算捕获目标已变化；原候选仅只读回看且采纳失效，未提交候选或写入 EDA。';
      }
    }
    if (!previousRoutingObjectiveTargetSha || previousRoutingObjectiveTargetSha !== target?.target_sha256) {
      routingObjectiveRunContextByTaskId.clear();
      routingObjectiveComparisonsByContext.clear();
    }
    routingObjectiveTargetSha = target?.target_sha256 || null;
    trustedIsolatedBinding = trustedIsolatedCopy ? bindIsolatedCopyToTarget(trustedIsolatedCopy, target) : null;
    void restorePendingNativeRoutingJob(snapshot, target);
    if (trustedIsolatedBinding && isTrustedIsolatedCopyBinding(trustedIsolatedBinding)) {
      byId('isolated-copy-status').textContent = '已将当前捕获 PCB 绑定到本插件本次导入的本地副本；请基于此副本重新生成候选，再审核并单独授权写回。保存/同会话读回不等于独立重开或 DRC。';
    } else if (trustedIsolatedCopy) {
      byId('isolated-copy-status').textContent = '本地副本已导入，但当前捕获不是该副本内唯一可绑定的 PCB；请在 EDA 打开该副本中的 PCB 后重新读取。';
    }
    updateIsolatedCopyControls();
    if (!canRenderPanelState()) return;
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null,
      error: modelTasks?.error ?? null });
  }).catch(() => {
    if (generation !== snapshotTargetGeneration || lastSnapshot !== snapshot) return;
    lastSnapshotTarget = null;
    routingObjectiveRunContextByTaskId.clear();
    routingObjectiveComparisonsByContext.clear();
    routingObjectiveTargetSha = null;
    trustedIsolatedBinding = null;
    updateIsolatedCopyControls();
    if (!canRenderPanelState()) return;
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null,
      error: modelTasks?.error ?? null });
  });
  updatePinPadCandidateControls(snapshot);
  resetPinPadCandidateReport(invalidatedSchematic
    ? '原理图页已重新读取；旧暂存和候选报告已作废，请再次暂存后继续。'
    : '工程数据已更新；候选报告需基于暂存原理图页和当前 PCB 重新生成。');
  exportPadNetCsvButton.disabled = !isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.pads);
  exportNetInventoryCsvButton.disabled = !isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.nets);
  exportComponentInventoryCsvButton.disabled = snapshot?.status !== 'observed' ||
    snapshot.project?.status !== 'observed' || snapshot.currentDocument?.status !== 'observed' ||
    !Array.isArray(snapshot.details?.components);
  exportFootprintPadCsvButton.disabled = !isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.footprints);
  exportFootprintPadMatchesCsvButton.disabled = !isCapturedPcbTarget(snapshot) ||
    !Array.isArray(snapshot.details?.components) || !Array.isArray(snapshot.details?.pads) ||
    !Array.isArray(snapshot.details?.footprints);
  exportComponentRollupCsvButton.disabled = exportComponentInventoryCsvButton.disabled;
  exportSchematicPinNetCsvButton.disabled = snapshot?.status !== 'observed' ||
    snapshot.project?.status !== 'observed' || snapshot.currentDocument?.status !== 'observed' ||
    snapshot.currentDocument.value?.documentType !== 1 || !Array.isArray(snapshot.details?.pins);
  exportSchematicNcCsvButton.disabled = exportSchematicPinNetCsvButton.disabled;
  exportLayerInventoryCsvButton.disabled = !isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.layers);
  exportBoardInventoryCsvButton.disabled = snapshot?.status !== 'observed' || !snapshot.details?.boardInventory;
  exportPhysicalStackupCsvButton.disabled = !isCapturedPcbTarget(snapshot);
  exportStackupLayerCrosswalkCsvButton.disabled = !isCapturedPcbTarget(snapshot);
  byId('stackup-layer-crosswalk-export-status').textContent = isCapturedPcbTarget(snapshot)
    ? '导出最近一次 PCB 捕获的叠层—编辑器图层对照，包括未映射、歧义和 unknown。'
    : '读取当前 PCB 后可导出叠层—编辑器图层对照。';
  exportCopperPrimitivesCsvButton.disabled = !isCapturedPcbTarget(snapshot) ||
    !Array.isArray(snapshot.details?.copperPrimitives);
  exportConstraintRegionsCsvButton.disabled = !isCapturedPcbTarget(snapshot) ||
    !Array.isArray(snapshot.details?.constraintRegions);
  resetNetNameComparison(isCapturedPcbTarget(snapshot)
    ? '当前 PCB 尚未与关联原理图比较 Net 名称。'
    : '当前焦点不是可确认的 PCB；Net 名称比较不适用。');
  resetRatlineResult(isCapturedPcbTarget(snapshot)
    ? '尚未读取当前 PCB 飞线。'
    : '当前焦点不是可确认的 PCB；飞线不适用。');
  resetDrcResult(isCapturedPcbTarget(snapshot)
    ? '尚未对当前 PCB 执行 DRC。'
    : '当前焦点不是可确认的 PCB；DRC 不适用。',
  isCapturedPcbTarget(snapshot) ? '尚未检查' : '不适用');
  if (snapshot.project?.status === 'observed') {
    byId('project-friendly-name').textContent = snapshot.project.value.friendlyName;
    byId('project-name').textContent = snapshot.project.value.name;
    byId('project-id').textContent = snapshot.project.value.uuid;
  } else {
    byId('project-friendly-name').textContent = '未知';
    byId('project-name').textContent = '未知';
    byId('project-id').textContent = '未知';
  }
  if (snapshot.currentDocument?.status === 'observed') {
    const document = snapshot.currentDocument.value;
    byId('document-id').textContent = `${document.documentType} / ${document.uuid}`;
  } else byId('document-id').textContent = '未知';

  if (snapshot.board?.status === 'observed') {
    byId('board-name').textContent = snapshot.board.value.name.value;
    byId('board-id').textContent = `${snapshot.board.value.parentProjectUuid.value} / ${snapshot.board.value.schematicUuid.value} / ${snapshot.board.value.pcbUuid.value}`;
  } else {
    byId('board-name').textContent = '未知';
    byId('board-id').textContent = snapshot.board?.reason || '未知';
  }
  renderBoardInventory(snapshot.details?.boardInventory, snapshot.project?.value?.uuid);
  setCount('components', 'components-scope', snapshot.statistics.components);
  setCount('pins', 'pins-scope', snapshot.statistics.logicalPins);
  setCount('pads', 'pads-scope', snapshot.statistics.physicalPads);
  setCount('nets', 'nets-scope', snapshot.statistics.nets);
  setCount('differential-pairs', 'differential-pairs-scope', snapshot.statistics.differentialPairs);
  setCount('copper-layers', 'copper-layers-scope', snapshot.statistics.copperLayers);
  setCount('track-primitives', 'track-primitives-scope', snapshot.statistics.trackPrimitives);
  setCount('vias', 'vias-scope', snapshot.statistics.vias);
  setCount('board-outlines', 'board-outlines-scope', snapshot.statistics.boardOutlines);
  setCount('copper-pours', 'copper-pours-scope', snapshot.statistics.copperPours);
  renderCopperLayerInventory(snapshot.statistics.copperLayers, snapshot.details?.layers);
  renderPhysicalStackup(snapshot.details?.stackup);
  renderStackupLayerCrosswalk(snapshot);
  const nc = snapshot.statistics.explicitNoConnects;
  byId('no-connects').textContent = nc?.status === 'observed' ? String(nc.value.count) : '未知';
  byId('no-connects').title = nc?.reason || '';

  const unknownCount = Object.values(snapshot.statistics).filter(value => value?.status !== 'observed').length;
  byId('coverage').textContent = unknownCount === 0 ? '本范围完整' : `${unknownCount} 项未知 / 不适用`;
  byId('coverage').className = unknownCount === 0 ? 'pill good' : 'pill neutral';
  const docType = snapshot.currentDocument?.status === 'observed' ? snapshot.currentDocument.value.documentType : null;
  const scope = docType === 3 ? 'PCB' : docType === 1 ? '当前原理图页' : '当前文档';
  showMessage(`已读取${scope}可观测字段。该统计只覆盖当前焦点文档；未知值不作推断。`, 'good');
  renderInventory(snapshot);
  renderComponentSnapshotDiff(beforeSnapshot, currentPcbSnapshot, beforeCapturedAt, capturedAt);
  pcbPreview.render(snapshot);
  boardOutlinePreview.render(snapshot);
  renderOutlineAreaOptions(snapshot);
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
}

function renderComponentSnapshotDiff(before, after, beforeCapturedAt, afterCapturedAt) {
  const status = byId('component-change-status');
  const list = byId('component-change-list');
  const exportButton = byId('export-component-change-csv');
  list.replaceChildren();
  currentComponentSnapshotDiff = null;
  currentComponentSnapshotDiffMetadata = null;
  exportButton.disabled = true;
  if (!after) {
    status.textContent = '当前焦点不是可确认的 PCB；已清除比较基线。';
    byId('component-change-export-status').textContent = '当前没有可导出的同一 PCB 连续捕获对照。';
    return;
  }
  if (!before) {
    status.textContent = '已记录此 PCB 的首次成功捕获；再次读取后显示器件姿态变化。';
    byId('component-change-export-status').textContent = '完成同一 PCB 的连续捕获后可导出本次对照摘要。';
    return;
  }

  const result = comparePcbComponentSnapshots(before, after);
  currentComponentSnapshotDiff = result;
  currentComponentSnapshotDiffMetadata = {
    capturedAt: afterCapturedAt,
    beforeProjectUuid: before.project,
    afterProjectUuid: after.project,
    beforeDocumentUuid: before.currentDocument,
    afterDocumentUuid: after.currentDocument,
  };
  if (result.status !== 'compared') {
    status.textContent = result.reason === 'target_mismatch'
      ? 'PCB 工程或文档已改变；当前捕获已成为新基线。'
      : '上一份 PCB 捕获不可用于比较；当前捕获已成为新基线。';
    byId('component-change-export-status').textContent = '本次无法形成同一 PCB 的可比结果，未启用导出。';
    return;
  }

  exportButton.disabled = false;
  byId('component-change-export-status').textContent = `对照区间：${beforeCapturedAt || '未知'} → ${afterCapturedAt}`;
  const changes = result.rows.length;
  status.textContent = `唯一匹配 ${result.matchedCount} 个器件，完整可比且未变化 ${result.unchangedCount} 个；` +
    `捕获差异 ${changes} 项，跳过未知字段 ${result.unknownFieldCount} 个，无法配对 ${result.ambiguousCount} 行。` +
    ' X/Y/旋转为 API 原值；出现/消失仅代表两次捕获集合差异，不证明工程实际增删。';
  const labels = {
    designator: '位号', x: 'X', y: 'Y', rotation: '旋转', layer: '层', mirror: '镜像', primitiveLock: '锁定状态',
  };
  for (const row of result.rows) {
    const item = document.createElement('li');
    const name = row.designator || `器件 ID ${row.primitiveId}`;
    if (row.kind === 'added') item.textContent = `本次捕获新增：${name}（${row.primitiveId}）`;
    else if (row.kind === 'removed') item.textContent = `本次捕获未再出现：${name}（${row.primitiveId}）`;
    else item.textContent = `${name}（${row.primitiveId}）：` + row.changes.map(change =>
      `${labels[change.field] || change.field} ${String(change.before)} → ${String(change.after)}`).join('；') +
      (row.skippedFields.length ? `；未知未比较：${row.skippedFields.map(field => labels[field] || field).join('、')}` : '');
    if (row.kind !== 'removed' && uniqueCapturedComponent(row.primitiveId)) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary component-diff-preview';
      locate.textContent = '在位置示意中定位';
      locate.addEventListener('click', () => {
        byId('pcb-preview-status').textContent = pcbPreview.selectComponentByPrimitiveId(row.primitiveId)
          ? `已从捕获差异定位到 ${name} 的器件中心示意；不表示封装或 Pad 几何。`
          : `${name} 没有可观测器件位置，无法在位置示意中定位。`;
      });
      item.append(locate);
      appendCapturedPrimitiveSelectionControl(item, row.primitiveId, '在 EDA 中选择此器件（Beta）',
        uniqueCapturedComponent, ' 器件', 'component');
    }
    list.append(item);
  }
}

function renderBoardInventory(fact, currentProjectUuid) {
  const note = byId('board-inventory-note');
  const countsNode = byId('board-inventory-counts');
  const list = byId('board-inventory-list');
  list.replaceChildren();
  if (fact?.status !== 'observed' || !Array.isArray(fact.value)) {
    note.textContent = fact?.reason || 'Board 文档关系清单未知。';
    countsNode.textContent = 'Board 关系分类计数未知。';
    boardInventoryFilter.disabled = true;
    boardInventoryFilterStatus.textContent = '当前没有可筛选的 Board 关系捕获。';
    return;
  }
  boardInventoryFilter.disabled = false;
  const displayFact = (field, label) => field?.status === 'observed'
    ? String(field.value) : `未知（${field?.reason || `${label}_not_observed`}）`;
  const counts = { current: 0, otherBoard: 0, otherProject: 0, unknown: 0 };
  for (const board of fact.value) {
    const parentProjectUuid = board?.parentProjectUuid;
    if (parentProjectUuid?.status === 'observed' && typeof currentProjectUuid === 'string' &&
      parentProjectUuid.value !== currentProjectUuid) {
      counts.otherProject += 1;
    } else if (parentProjectUuid?.status !== 'observed' || parentProjectUuid.value !== currentProjectUuid ||
      board?.current?.status !== 'observed' || typeof board.current.value !== 'boolean') {
      counts.unknown += 1;
    } else if (board.current.value) {
      counts.current += 1;
    } else {
      counts.otherBoard += 1;
    }
  }
  countsNode.textContent = `当前焦点关联 ${counts.current} · 同工程其他 Board ${counts.otherBoard} · 其他工程记录 ${counts.otherProject} · 关联未知 ${counts.unknown}（仅统计 API 返回的关系行）`;
  const query = String(boardInventoryFilter.value || '').trim().toLowerCase();
  const searchableValues = board => {
    const values = [board?.ordinal];
    for (const key of ['name', 'parentProjectUuid', 'schematicUuid', 'pcbUuid']) {
      const field = board?.[key];
      if (field?.status === 'observed' && typeof field.value === 'string') values.push(field.value);
    }
    for (const key of ['schematicPageUuids', 'schematicPageNames']) {
      const field = board?.[key];
      if (field?.status === 'observed' && Array.isArray(field.value)) {
        for (const item of field.value) {
          if (typeof item === 'string') values.push(item);
          else if (item?.status === 'observed' && typeof item.value === 'string') values.push(item.value);
        }
      }
    }
    return values.map(value => String(value ?? '')).join(' ').toLowerCase();
  };
  const visibleBoards = fact.value.filter(board => !query || searchableValues(board).includes(query));
  note.textContent = `API 返回 ${fact.value.length} 条 Board 关系元数据；器件、Pin、Pad、Net、图层及铜对象仅按当前焦点读取，其他 Board 的对象数据未读取。`;
  boardInventoryFilterStatus.textContent = query
    ? `搜索“${boardInventoryFilter.value.trim()}”：显示 ${visibleBoards.length} / ${fact.value.length} 条；不重新读取 EDA。`
    : `显示 ${visibleBoards.length} / ${fact.value.length} 条已捕获 Board 关系；不重新读取 EDA。`;
  for (const board of visibleBoards) {
    const row = document.createElement('li');
    const parentProjectUuid = board?.parentProjectUuid;
    const belongsToOtherProject = parentProjectUuid?.status === 'observed' &&
      typeof currentProjectUuid === 'string' && parentProjectUuid.value !== currentProjectUuid;
    const current = belongsToOtherProject ? '其他工程记录'
      : board?.current?.status === 'observed'
        ? board.current.value ? '当前焦点关联' : '非当前焦点关联'
        : `当前关联未知（${board?.current?.reason || 'not_observed'}）`;
    row.textContent = `Board ${board?.ordinal || '未知'} · ${displayFact(board?.name, 'board_name')} · 项目 ${displayFact(board?.parentProjectUuid, 'board_project_identity')} · 原理图 ${displayFact(board?.schematicUuid, 'board_schematic_identity')} · 页面数 ${displayFact(board?.schematicPageCount, 'schematic_page_count')} · PCB ${displayFact(board?.pcbUuid, 'board_pcb_identity')} · ${current}`;
    const canNavigate = parentProjectUuid?.status === 'observed' && parentProjectUuid.value === currentProjectUuid;
    const editor = globalThis.eda?.dmt_EditorControl;
    const navigationAvailable = typeof editor?.openDocument === 'function' &&
      typeof editor?.waitForDocumentReady === 'function' && typeof editor?.activateDocument === 'function';
    if (canNavigate && board?.schematicPageUuids?.status === 'observed' &&
      Array.isArray(board.schematicPageUuids.value)) {
      board.schematicPageUuids.value.forEach((pageUuid, pageIndex) => {
        if (typeof pageUuid !== 'string' || !pageUuid) return;
        const openPage = document.createElement('button');
        openPage.type = 'button';
        openPage.className = 'secondary';
        const pageName = board?.schematicPageNames?.status === 'observed' &&
          board.schematicPageNames.value?.[pageIndex]?.status === 'observed'
          ? board.schematicPageNames.value[pageIndex].value : null;
        const isCurrentPage = lastSnapshot?.currentDocument?.status === 'observed' &&
          lastSnapshot.currentDocument.value?.documentType === 1 &&
          lastSnapshot.currentDocument.value?.uuid === pageUuid;
        const pageLabel = pageName ? `${pageName}（原理图页 ${pageIndex + 1}）` : `原理图页 ${pageIndex + 1}`;
        openPage.textContent = isCurrentPage ? `当前页：${pageLabel}` : `打开 ${pageLabel}`;
        openPage.setAttribute('aria-current', isCurrentPage ? 'page' : 'false');
        openPage.disabled = !navigationAvailable || isCurrentPage;
        if (isCurrentPage) openPage.title = '当前焦点原理图页';
        else if (!navigationAvailable) openPage.title = '当前客户端未提供完整的打开、就绪等待和标签激活 API。';
        openPage.addEventListener('click', () => {
          void openBoardDocument(board, openPage, pageUuid, 1, '原理图页');
        });
        row.append(openPage);
      });
    }
    if (canNavigate && board?.pcbUuid?.status === 'observed' &&
      typeof board.pcbUuid.value === 'string' && board.pcbUuid.value) {
      const openPcb = document.createElement('button');
      openPcb.type = 'button';
      openPcb.className = 'secondary';
      openPcb.textContent = '打开此 Board 的 PCB';
      openPcb.disabled = !navigationAvailable;
      if (openPcb.disabled) openPcb.title = '当前客户端未提供完整的打开、就绪等待和标签激活 API。';
      openPcb.addEventListener('click', () => {
        void openBoardDocument(board, openPcb, board.pcbUuid.value, 3, 'PCB');
      });
      row.append(openPcb);
    }
    list.append(row);
  }
  if (visibleBoards.length === 0) {
    const empty = document.createElement('li');
    empty.textContent = fact.value.length === 0 ? 'API 未返回 Board 关系行。' : '没有匹配的 Board 或原理图页。';
    list.append(empty);
  }
}

async function openBoardDocument(board, button, documentUuid, documentType, label) {
  const snapshot = lastSnapshot;
  const projectUuid = snapshot?.project?.status === 'observed' ? snapshot.project.value?.uuid : null;
  if (!snapshot || typeof projectUuid !== 'string' || typeof documentUuid !== 'string' || !documentUuid ||
    board?.parentProjectUuid?.status !== 'observed' || board.parentProjectUuid.value !== projectUuid) return;
  const api = globalThis.eda;
  const editor = api?.dmt_EditorControl;
  if (typeof editor?.openDocument !== 'function' || typeof editor?.waitForDocumentReady !== 'function' ||
    typeof editor?.activateDocument !== 'function') {
    button.textContent = '打开 PCB 不可用';
    button.disabled = true;
    return;
  }
  button.disabled = true;
  button.textContent = `正在打开${label}…`;
  try {
    if (lastSnapshot !== snapshot || (await api.dmt_Project.getCurrentProjectInfo())?.uuid !== projectUuid) {
      throw new Error('当前工程已变化，请重新读取后再打开 Board。');
    }
    const tabId = await editor.openDocument(documentUuid);
    if (typeof tabId !== 'string' || !tabId) throw new Error(`EDA 未返回${label}标签页。`);
    if (!await editor.waitForDocumentReady(tabId)) throw new Error(`${label}文档未在等待期限内就绪。`);
    if (lastSnapshot !== snapshot || (await api.dmt_Project.getCurrentProjectInfo())?.uuid !== projectUuid) {
      throw new Error('打开期间当前工程已变化，已停止激活目标文档。');
    }
    if (!await editor.activateDocument(tabId)) throw new Error(`EDA 未能激活${label}标签页。`);
    const [project, focused] = await Promise.all([
      api.dmt_Project.getCurrentProjectInfo(), api.dmt_SelectControl.getCurrentDocumentInfo(),
    ]);
    if (project?.uuid !== projectUuid || focused?.parentProjectUuid !== projectUuid ||
      focused?.uuid !== documentUuid || focused?.documentType !== documentType) {
      throw new Error(`打开后焦点工程或${label}身份不符，已停止后续读取。`);
    }
    button.textContent = `已打开${label}，正在刷新…`;
    await readCurrentDocument();
  } catch (error) {
  button.disabled = currentHostApiHandshake.status === 'incompatible';
    button.textContent = error instanceof Error ? `打开失败：${error.message}` : `打开${label}失败`;
  }
}

function clearIrPreview(message) {
  currentPcbIr = null;
  currentPcbIrTargetSha256 = null;
  capturedGeometryTrackSelection = null;
  capturedGeometrySelectionDirty = false;
  renderCapturedGeometryTrackOptions(null);
  exportIrButton.disabled = true;
  exportAnalysisReportButton.disabled = true;
  byId('ir-preview-json').textContent = '尚未生成预览。';
  byId('ir-preview-details').open = false;
  byId('ir-preview-message').textContent = message;
  byId('ir-coverage-status').textContent = '生成 PCB-IR 后显示捕获覆盖；不代表电气、DRC、制造或功能通过。';
  byId('ir-coverage-report').replaceChildren();
  byId('ir-coverage-details').open = false;
}

function capturedGeometryDecimalIsPositive(value) {
  return typeof value === 'string' && value.length <= 96 &&
    /^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) && /[1-9]/.test(value);
}

function halvePositiveDecimal(value) {
  if (!capturedGeometryDecimalIsPositive(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  let numerator = BigInt(`${whole}${fraction}`);
  let scale = fraction.length;
  if (numerator % 2n) {
    numerator *= 5n;
    scale += 1;
  } else {
    numerator /= 2n;
  }
  const digits = numerator.toString().padStart(scale + 1, '0');
  if (!scale) return digits;
  return `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/0+$/, '').replace(/\.$/, '');
}

function capturedGeometryObjects(model) {
  const snapshot = lastSnapshot;
  const board = model?.project?.boards?.length === 1 ? model.project.boards[0] : null;
  const currentDocument = snapshot?.currentDocument;
  if (!board || !snapshotIdentityIsObserved(snapshot) || currentDocument.value.documentType !== 3 ||
    board.identity?.native_id?.replace(/^board:/, '') !== snapshot.board?.value?.identity?.value ||
    board.pcb_document?.status !== 'observed' || board.pcb_document.value.native_id !== currentDocument.value.uuid) return [];
  const primitives = Array.isArray(board.primitives) ? board.primitives : [];
  const idCounts = new Map();
  const sourceIdCounts = new Map();
  for (const row of snapshot.details?.copperPrimitives || []) {
    const id = row?.primitiveId?.status === 'observed' ? row.primitiveId.value : null;
    if (typeof id === 'string' && id) sourceIdCounts.set(id, (sourceIdCounts.get(id) || 0) + 1);
  }
  for (const primitive of primitives) {
    if (typeof primitive?.primitive_id === 'string' && primitive.primitive_id) {
      idCounts.set(primitive.primitive_id, (idCounts.get(primitive.primitive_id) || 0) + 1);
    }
  }
  return primitives.flatMap(primitive => {
    const geometry = primitive?.geometry;
    const value = geometry?.value;
    if (idCounts.get(primitive.primitive_id) !== 1 || sourceIdCounts.get(primitive.primitive_id) !== 1 ||
      !['observed', 'derived'].includes(geometry?.status) ||
      typeof value?.frame_id !== 'string' || !value.frame_id) return [];
    const isTrack = primitive.kind === 'track' && value.kind === 'segment';
    const isVia = primitive.kind === 'via' && value.kind === 'via';
    if (!isTrack && !isVia) return [];
    const dimension = isTrack ? value.width : value.radius;
    if (!['observed', 'derived'].includes(dimension?.status) ||
      !capturedGeometryDecimalIsPositive(dimension.value?.value)) return [];
    const unit = dimension.value.unit;
    if (!['mm', 'mil', 'um', 'inch'].includes(unit)) return [];
    if (isVia && !['observed', 'derived'].includes(value.center?.status)) return [];
    const points = isTrack ? value.points : [value.center.value];
    if (!Array.isArray(points) || points.length !== (isTrack ? 2 : 1)) return [];
    if (!points.every(point => point?.frame_id === value.frame_id && point.x?.unit === unit && point.y?.unit === unit &&
      typeof point.x?.value === 'string' && typeof point.y?.value === 'string' &&
      /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(point.x.value) &&
      /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(point.y.value))) return [];
    const radius = isTrack ? halvePositiveDecimal(dimension.value.value) : dimension.value.value;
    if (!radius) return [];
    return [{
      primitiveId: primitive.primitive_id,
      frameId: value.frame_id,
      unit,
      label: `${isTrack ? '走线' : '过孔'} ${primitive.primitive_id}`,
      shape: isTrack ? { kind: 'capsule', start: [points[0].x.value, points[0].y.value],
        end: [points[1].x.value, points[1].y.value], radius }
        : { kind: 'circle', center: [points[0].x.value, points[0].y.value], radius },
    }];
  });
}

function updateCapturedGeometryTracksButton() {
  const a = geometryTrackASelect.value;
  const b = geometryTrackBSelect.value;
  const pointDistance = geometryModeSelect.value === 'point_distance';
  const tracks = capturedGeometryObjects(currentPcbIr);
  for (const [objectSelect, pointSelect, labelId] of [
    [geometryTrackASelect, geometryPointASelect, 'geometry-point-a-label'],
    [geometryTrackBSelect, geometryPointBSelect, 'geometry-point-b-label'],
  ]) {
    const object = tracks.find(track => track.primitiveId === objectSelect.value);
    const endpoints = object?.shape.kind === 'capsule' ? [['start', '走线起点'], ['end', '走线终点']]
      : object?.shape.kind === 'circle' ? [['center', '过孔中心']] : [['', '先选择对象']];
    const previous = pointSelect.value;
    pointSelect.replaceChildren(...endpoints.map(([value, label]) => {
      const option = document.createElement('option');
      option.value = value;
      option.textContent = label;
      return option;
    }));
    pointSelect.value = endpoints.some(([value]) => value === previous) ? previous : endpoints[0][0];
    pointSelect.hidden = !pointDistance;
    byId(labelId).hidden = !pointDistance;
    pointSelect.disabled = !pointDistance || !object;
  }
  loadCapturedTracksButton.textContent = pointDistance ? '将捕获端点载入两点距离' : '将捕获走线/过孔载入 A/B';
  loadCapturedTracksButton.disabled = !a || !b || a === b ||
    (pointDistance && (!geometryPointASelect.value || !geometryPointBSelect.value));
}

function capturedPointDistanceInput(boardId, a, b, aEndpoint, bEndpoint) {
  const points = [a, b].map((object, index) => {
    const endpoint = [aEndpoint, bEndpoint][index];
    const allowed = object.shape.kind === 'capsule' ? ['start', 'end'] : ['center'];
    if (!allowed.includes(endpoint)) throw new Error('所选测量端点已失效；请重新选择走线起点、终点或过孔中心。');
    return [...object.shape[endpoint]];
  });
  return {
    operation: 'point_distance',
    context: { board_id: boardId, frame_id: a.frameId, unit: a.unit },
    precision: { quantum: '0.001', tolerance: '0', uncertainty: '0' },
    points,
  };
}

function renderCapturedGeometryTrackOptions(model) {
  const tracks = capturedGeometryObjects(model);
  for (const select of [geometryTrackASelect, geometryTrackBSelect]) {
    const placeholder = document.createElement('option');
    placeholder.value = '';
    placeholder.textContent = tracks.length ? '选择有效捕获几何对象' : '当前没有可用的捕获几何对象';
    select.replaceChildren(placeholder);
    for (const track of tracks) {
      const option = document.createElement('option');
      option.value = track.primitiveId;
      option.textContent = track.label;
      select.append(option);
    }
    select.value = '';
  }
  byId('geometry-captured-tracks-status').textContent = !model
    ? 'PCB-IR 预览已清除；请重新生成预览并载入图元。已载入的几何 JSON 不再绑定捕获对象，只能视为手动输入。'
    : tracks.length >= 2
      ? `当前 PCB-IR 有 ${tracks.length} 个几何明确的走线/过孔；未知、弧线及重复 ID 已排除。可载入共同坐标框架内的几何关系或走线端点/过孔中心距离，不代表 Pad 边缘间距、DRC 或制造验证。`
      : `当前 PCB-IR 中可用的走线/过孔为 ${tracks.length} 个；需要至少两个完整、同坐标框架的几何对象。未知、弧线及重复 ID 已排除。`;
  updateCapturedGeometryTracksButton();
}

function renderOutlineAreaOptions(snapshot) {
  capturedOutlineAreaSelection = null;
  const report = buildCapturedBoardOutlineAreaInputs(snapshot, { unit: outlineAreaUnit.value });
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = report.rows.length ? '选择一个轮廓图元' : '先读取 PCB 并指定坐标单位';
  outlineAreaSource.replaceChildren(placeholder);
  for (const row of report.rows) {
    const option = document.createElement('option');
    option.value = row.primitiveId;
    option.textContent = row.primitiveId;
    outlineAreaSource.append(option);
  }
  outlineAreaSource.value = '';
  loadOutlineAreaButton.disabled = true;
  byId('outline-area-status').textContent = report.rows.length
    ? `可选择 ${report.rows.length} 个单独轮廓，跳过 ${report.skipped.length} 个。单位由用户指定，未经 EDA 验证；不合并轮廓、不推断孔洞或可制造面积。`
    : `没有可载入的轮廓：${report.reason || report.skipped[0]?.reason || 'unknown'}。原始坐标的物理单位未知，请仅按已知来源指定单位。`;
}

function loadCapturedTracksIntoGeometryInput() {
  const status = byId('geometry-captured-tracks-status');
  const tracks = capturedGeometryObjects(currentPcbIr);
  const selected = [geometryTrackASelect.value, geometryTrackBSelect.value].map(id =>
    tracks.filter(track => track.primitiveId === id));
  if (selected.some(matches => matches.length !== 1) || selected[0][0].primitiveId === selected[1][0].primitiveId) {
    status.textContent = '所选几何对象已失效、重复或当前 PCB-IR 已变化；请重新生成预览并选择两个不同对象。';
    renderCapturedGeometryTrackOptions(currentPcbIr);
    return;
  }
  const [a, b] = selected.map(matches => matches[0]);
  if (a.frameId !== b.frameId || a.unit !== b.unit) {
    status.textContent = '两个几何对象的坐标框架或单位不同，不能直接比较；请重新选择兼容图元。';
    return;
  }
  let input;
  try { input = JSON.parse(byId('geometry-input').value); }
  catch { status.textContent = '几何试算 JSON 无效；没有修改输入。'; return; }
  if (!input || typeof input !== 'object' || Array.isArray(input) || !input.context ||
    typeof input.context !== 'object' || Array.isArray(input.context)) {
    status.textContent = '几何试算上下文无效；没有修改输入。';
    return;
  }
  const pointDistance = geometryModeSelect.value === 'point_distance';
  if (!pointDistance && input.operation === 'area') {
    status.textContent = '面积试算使用 JSON 中的 polygon，不载入捕获对象 A/B；输入保持不变。';
    return;
  }
  if (pointDistance) {
    input = capturedPointDistanceInput(currentPcbIr.project.boards[0].identity.native_id, a, b,
      geometryPointASelect.value, geometryPointBSelect.value);
  } else {
    input.operation = 'relation';
    delete input.points;
    delete input.polygon;
    input.context.frame_id = a.frameId;
    input.context.unit = a.unit;
    input.a = a.shape;
    input.b = b.shape;
  }
  byId('geometry-input').value = JSON.stringify(input, null, 2);
  capturedGeometryTrackSelection = {
    boardId: currentPcbIr.project.boards[0].identity.native_id,
    a: a.primitiveId,
    b: b.primitiveId,
    ...(pointDistance ? { operation: 'point_distance', aEndpoint: geometryPointASelect.value,
      bEndpoint: geometryPointBSelect.value, frameId: a.frameId, unit: a.unit } : {}),
  };
  capturedGeometrySelectionDirty = false;
  capturedOutlineAreaSelection = null;
  geometryPreview.render(input);
  status.textContent = pointDistance
    ? `已将当前 PCB-IR ${a.label} 的 ${geometryPointASelect.value} 与 ${b.label} 的 ${geometryPointBSelect.value} 载入两点距离；提交前重新读取端点。仅为端点/中心几何距离，不是 Pad 边缘间距或 DRC。`
    : `已将当前 PCB-IR ${a.label} 与 ${b.label} 载入 A/B；请手动运行。结果仅为这些捕获几何的关系，不是 DRC、电气间距或制造验证。过孔仅用外径圆盘，不表示钻孔环形铜或跨层连通。`;
}

const coverageLabels = {
  boards: 'Board', schematics: '原理图文档', symbols: '符号库', devices: '器件库', footprints: '封装库',
  pages: '页面', components: '器件', pins: '逻辑 Pin', nets: 'Net', layers: '图层', stackup: '物理叠层',
  physical_stackup: 'Beta API 物理叠层',
  frames: '坐标框架', primitives: 'PCB 铜/机械图元', bindings: '逻辑 Pin→物理 Pad 绑定',
  no_connects: '显式 NC', constraints: '约束区域', pads: '物理 Pad',
};

function coverageLine(name, coverage) {
  const status = typeof coverage?.status === 'string' ? coverage.status : 'unknown';
  const count = Number.isSafeInteger(coverage?.observed) || Number.isSafeInteger(coverage?.expected)
    ? ` · 已观测 ${Number.isSafeInteger(coverage?.observed) ? coverage.observed : '未知'} / 预期 ${Number.isSafeInteger(coverage?.expected) ? coverage.expected : '未知'}`
    : '';
  const reason = typeof coverage?.omitted_reason === 'string' && coverage.omitted_reason
    ? ` · ${coverage.omitted_reason}` : '';
  return `${coverageLabels[name] || name}：${status}${count}${reason}`;
}

function addCoverageScope(container, title, coverage) {
  const section = document.createElement('section');
  section.className = 'coverage-scope';
  const heading = document.createElement('h3');
  heading.textContent = title;
  const list = document.createElement('ul');
  for (const [name, value] of Object.entries(coverage || {})) {
    const item = document.createElement('li');
    item.textContent = coverageLine(name, value);
    list.append(item);
  }
  if (!list.children.length) {
    const item = document.createElement('li');
    item.textContent = '模型未提供覆盖记录；不能据此推断为空。';
    list.append(item);
  }
  section.append(heading, list);
  container.append(section);
}

function addUnassignedPadScope(container, board, boardIndex) {
  if (!Array.isArray(board.unassigned_pads)) return;
  const section = document.createElement('section');
  section.className = 'coverage-scope';
  const heading = document.createElement('h3');
  heading.textContent = `Board ${boardIndex + 1} · 未确认器件归属的物理 Pad（${board.unassigned_pads.length}）`;
  const list = document.createElement('ul');
  for (const row of board.unassigned_pads) {
    const item = document.createElement('li');
    const padId = typeof row?.pad?.pad_id === 'string' && row.pad.pad_id
      ? row.pad.pad_id : 'Pad ID 未提供';
    const resolution = row?.owner_resolution;
    const status = typeof resolution?.status === 'string' ? resolution.status : 'unknown';
    const reasons = Array.isArray(resolution?.limitation_codes)
      ? resolution.limitation_codes.filter(reason => typeof reason === 'string' && reason)
      : [];
    item.textContent = `Pad ${padId} · 器件归属 ${status}${reasons.length ? ` · 原因：${reasons.join(', ')}` : ' · 原因未知'}`;
    list.append(item);
  }
  section.append(heading, list);
  container.append(section);
}

function summarizeFacts(facts) {
  const counts = new Map();
  const reasons = new Set();
  for (const fact of facts) {
    const status = typeof fact?.status === 'string' ? fact.status : 'unknown';
    counts.set(status, (counts.get(status) || 0) + 1);
    for (const reason of fact?.limitation_codes || []) {
      if (typeof reason === 'string' && reason) reasons.add(reason);
    }
  }
  const summary = [...counts].map(([status, count]) => `${status} ${count}`).join(' · ') || '无已捕获对象';
  return `${summary}${reasons.size ? ` · 原因：${[...reasons].join(', ')}` : ''}`;
}

function renderPcbIrCoverage(model) {
  const project = model.project;
  const report = byId('ir-coverage-report');
  report.replaceChildren();
  const scopes = [Object.values(project.coverage || {}), ...project.boards.map(board => Object.values(board.coverage || {})),
    ...project.schematics.map(schematic => Object.values(schematic.coverage || {})),
    ...project.schematics.flatMap(schematic => schematic.pages.map(page => Object.values(page.coverage || {})))];
  const coverageItems = scopes.flat();
  const statusCounts = new Map();
  for (const item of coverageItems) {
    const state = typeof item?.status === 'string' ? item.status : 'unknown';
    statusCounts.set(state, (statusCounts.get(state) || 0) + 1);
  }
  byId('ir-coverage-status').textContent = `捕获覆盖：${coverageItems.length} 项${[...statusCounts].map(([state, count]) => ` · ${state} ${count}`).join('')}。完整仅指该类数据的捕获覆盖，不代表电气、DRC、制造或功能通过。`;

  addCoverageScope(report, 'Project', project.coverage);
  for (const [index, board] of project.boards.entries()) {
    addCoverageScope(report, `Board ${index + 1}`, board.coverage);
    const componentPoses = board.components.map(component => component.pose);
    const primitiveGeometries = board.primitives.map(primitive => primitive.geometry);
    const padShapeFacts = board.components.flatMap(component => component.pads.flatMap(pad =>
      Object.values(pad.shape || {})));
    const details = document.createElement('section');
    details.className = 'coverage-scope';
    const heading = document.createElement('h3');
    heading.textContent = '几何依赖与未知原因';
    const list = document.createElement('ul');
    for (const [label, summary] of [
      ['器件姿态', summarizeFacts(componentPoses)],
      ['图元几何', summarizeFacts(primitiveGeometries)],
      ['Pad 形状字段', summarizeFacts(padShapeFacts)],
    ]) {
      const item = document.createElement('li');
      item.textContent = `${label}：${summary}`;
      list.append(item);
    }
    details.append(heading, list);
    report.append(details);
    addUnassignedPadScope(report, board, index);
  }
  for (const [index, schematic] of project.schematics.entries()) {
    addCoverageScope(report, `原理图 ${index + 1}`, schematic.coverage);
    for (const [pageIndex, page] of schematic.pages.entries()) {
      addCoverageScope(report, `原理图 ${index + 1} · 页面 ${pageIndex + 1}`, page.coverage);
    }
  }
  byId('ir-coverage-details').open = true;
}

function clearCapturedSnapshot(message) {
  hostApiRecaptureRequired = true;
  const missing = { status: 'unknown', reason: 'capture_unavailable' };
  releaseFootprintRenderImages();
  lastSnapshot = null;
  routingObjectiveRunContextByTaskId.clear();
  routingObjectiveComparisonsByContext.clear();
  routingObjectiveTargetSha = null;
  resetNativeNetlistPair('当前捕获已失效；为避免陈旧配对，已清除面板内存中的原生网表。');
  currentNetlistGate = null;
  currentDesignInputPreflight = null;
  byId('design-input-preflight-status').textContent = '设计输入预检：当前工程捕获不可用；候选生成保持关闭。';
  byId('design-input-preflight-status').className = 'message bad';
  clearBomCandidateSearch('当前工程数据不可用；候选搜索已清除，请重新读取后检索。');
  byId('component-change-status').textContent = '本次捕获失败；上一次成功的 PCB 捕获仍作为后续比较基线。';
  byId('component-change-list').replaceChildren();
  byId('export-component-change-csv').disabled = true;
  byId('component-change-export-status').textContent = '本次读取失败，未生成可导出的新对照。';
  currentComponentSnapshotDiff = null;
  currentComponentSnapshotDiffMetadata = null;
  lastSnapshotCapturedAt = null;
  lastSnapshotTarget = null;
  trustedIsolatedBinding = null;
  snapshotTargetGeneration += 1;
  clearStagedSchematicCandidates();
  updatePinPadCandidateControls(null);
  resetPinPadCandidateReport('当前工程捕获不可用，候选报告已清除。');
  byId('component-rollup').replaceChildren();
  const rollupMessage = document.createElement('p');
  rollupMessage.className = 'empty';
  rollupMessage.textContent = '当前工程数据不可用；器件数量摘要已清除。';
  byId('component-rollup').append(rollupMessage);
  exportPadNetCsvButton.disabled = true;
  exportNetInventoryCsvButton.disabled = true;
  exportComponentInventoryCsvButton.disabled = true;
  exportFootprintPadCsvButton.disabled = true;
  exportFootprintPadMatchesCsvButton.disabled = true;
  exportComponentRollupCsvButton.disabled = true;
  exportSchematicPinNetCsvButton.disabled = true;
  exportSchematicNcCsvButton.disabled = true;
  exportLayerInventoryCsvButton.disabled = true;
  exportBoardInventoryCsvButton.disabled = true;
  exportPhysicalStackupCsvButton.disabled = true;
  exportCopperPrimitivesCsvButton.disabled = true;
  exportConstraintRegionsCsvButton.disabled = true;
  resetNetNameComparison('当前工程数据不可用；请重新读取后再比较。');
  resetRatlineResult('当前工程数据不可用；请重新读取后再获取飞线。');
  resetDrcResult('当前工程数据不可用；请重新读取后再运行 DRC。', '未知');
  for (const id of ['project-friendly-name', 'project-name', 'project-id', 'document-id', 'board-name', 'board-id']) {
    byId(id).textContent = '未知';
  }
  renderBoardInventory(missing, null);
  for (const [id, scopeId] of [
    ['components', 'components-scope'], ['pins', 'pins-scope'], ['pads', 'pads-scope'], ['nets', 'nets-scope'],
    ['copper-layers', 'copper-layers-scope'], ['track-primitives', 'track-primitives-scope'], ['vias', 'vias-scope'],
    ['board-outlines', 'board-outlines-scope'], ['copper-pours', 'copper-pours-scope'],
    ['poured-copper-count', 'poured-copper-scope'], ['constraint-region-count', 'constraint-region-scope'],
  ]) setCount(id, scopeId, missing);
  byId('no-connects').textContent = '未知';
  byId('no-connects').title = message;
  byId('coverage').textContent = '工程数据未知';
  byId('coverage').className = 'pill neutral';
  byId('inventory').replaceChildren();
  const empty = document.createElement('p');
  empty.className = 'empty';
  empty.textContent = '当前工程数据不可用；请重新读取。';
  byId('inventory').append(empty);
  inventoryFilter.refresh();
  byId('inventory-scope').textContent = '未知范围';
  byId('inventory-scope').className = 'pill neutral';
  renderCopperLayerInventory(missing, []);
  renderPhysicalStackup(missing);
  renderNetInventory(missing, undefined, null, [], [], [], missing, missing);
  renderCopperPrimitiveInventory(undefined, null);
  renderPouredCopperInventory(missing, undefined, null);
  renderConstraintRegions(missing, undefined, null);
  pcbPreview.clear(message);
  boardOutlinePreview.render(null);
  renderOutlineAreaOptions(null);
  clearIrPreview(message);
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
}

function renderCopperLayerInventory(fact, layerRows) {
  const list = byId('pcb-layers');
  const note = byId('pcb-layer-note');
  list.replaceChildren();
  if (fact?.status !== 'observed') {
    note.textContent = fact?.reason || '图层信息未知。';
    return;
  }
  if (!Array.isArray(layerRows)) {
    note.textContent = '已读取图层数量，但没有可展示的图层明细。';
    return;
  }
  note.textContent = layerRows.length ? '显示 API 返回的图层 ID、名称、类型与使用状态；不推断 ID 含义。' : 'API 未返回图层行。';
  const factText = (value, missing) => value?.status === 'observed' ? value.value : missing;
  const idCounts = new Map();
  for (const layer of layerRows) {
    const id = observedLayerId(layer?.id);
    if (id !== null) idCounts.set(id, (idCounts.get(id) || 0) + 1);
  }
  const snapshot = lastSnapshot;
  const capturedDocument = snapshot?.currentDocument;
  const capturedCopper = snapshot?.details?.copperPrimitives;
  for (const layer of layerRows) {
    const row = document.createElement('li');
    const nativeId = observedLayerId(layer?.id);
    const id = nativeId === null ? `未知（${layer?.id?.reason || '未观测'}）` : nativeId;
    const nameValue = factText(layer?.name, '名称未知');
    const name = typeof nameValue === 'string' && nameValue.length ? nameValue : '名称未知';
    const typeValue = factText(layer?.type, '类型未知');
    const type = typeof typeValue === 'string' && typeValue.length ? typeValue : '类型未知';
    const rawStatus = factText(layer?.layerStatus, null);
    const status = rawStatus === 0 ? '未使用'
      : rawStatus === 1 ? '显示'
        : rawStatus === 2 ? '隐藏'
          : rawStatus === null ? '状态未知' : String(rawStatus);
    row.textContent = `ID ${id} · ${name} · ${type} · ${status}`;
    if (nativeId !== null && idCounts.get(nativeId) === 1 && isCapturedPcbTarget(snapshot) &&
      capturedDocument?.value?.documentType === 3 && Array.isArray(capturedCopper) && capturedCopper.length > 0) {
      const filterButton = document.createElement('button');
      filterButton.type = 'button';
      filterButton.className = 'secondary layer-copper-filter';
      filterButton.textContent = '筛选此 Layer 的已捕获铜图元';
      filterButton.addEventListener('click', () => {
        if (lastSnapshot !== snapshot || !isCapturedPcbTarget(snapshot) ||
          currentCopperPrimitiveDocument !== capturedDocument || currentCopperPrimitives !== capturedCopper ||
          currentNetDocument !== capturedDocument || observedLayerId(layer?.id) !== nativeId ||
          idCounts.get(nativeId) !== 1) {
          byId('copper-primitive-count').textContent = '当前捕获或图层身份已变化；请重新读取后筛选。';
          return;
        }
        copperPrimitiveFilter.value = '';
        renderCopperPrimitiveInventory(capturedCopper, capturedDocument, null, null, nativeId);
        byId('copper-primitives').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      });
      row.append(filterButton);
    }
    list.append(row);
  }
}

function observedLayerId(fact) {
  if (fact?.status !== 'observed') return null;
  if (typeof fact.value === 'string') return fact.value.length ? fact.value : null;
  return typeof fact.value === 'number' && Number.isSafeInteger(fact.value) ? String(fact.value) : null;
}

function renderPhysicalStackup(fact) {
  const list = byId('physical-stackup-layers');
  const note = byId('physical-stackup-note');
  list.replaceChildren();
  if (fact?.status !== 'observed' || !fact.value || typeof fact.value !== 'object') {
    note.textContent = fact?.reason || '物理叠层未知。';
    return;
  }

  const detail = fact.value;
  const raw = value => typeof value === 'string' ? value : String(value);
  const totalThickness = detail.totalThickness?.status === 'observed'
    ? raw(detail.totalThickness.value) : `未知（${detail.totalThickness?.reason || '未观测'}）`;
  const unit = detail.unit?.status === 'observed'
    ? raw(detail.unit.value) : `未知（${detail.unit?.reason || '未观测'}）`;
  const layers = detail.layers?.status === 'observed' && Array.isArray(detail.layers.value)
    ? detail.layers.value : null;
  note.textContent = `Beta API 原值 · 总厚度 ${totalThickness} ${unit} · 图层 ${layers ? layers.length : '未知'}`;
  if (!layers) {
    const row = document.createElement('li');
    row.textContent = `图层清单未知（${detail.layers?.reason || '未观测'}）`;
    list.append(row);
    return;
  }

  const fields = [
    ['layerId', 'ID'], ['layerName', '名称'], ['layerType', '类型'], ['kind', '类别'],
    ['material', '材料'], ['thickness', '厚度'], ['permittivity', '介电常数', true],
    ['lossTangent', '损耗角正切', true], ['isKeepIsland', 'KeepIsland'], ['zIndex', 'zIndex'],
  ];
  layers.forEach((layer, index) => {
    const row = document.createElement('li');
    const values = fields.map(([key, label, showRawType]) => {
      const value = layer?.[key];
      const shown = value?.status === 'observed'
        ? `${raw(value.value)}${showRawType ? `（API 类型 ${typeof value.value}）` : ''}`
        : `未知（${value?.reason || '未观测'}）`;
      return `${label} ${shown}`;
    });
    row.textContent = `返回顺序 ${index + 1} · ${values.join(' · ')}`;
    list.append(row);
  });
}

function renderStackupLayerCrosswalk(snapshot) {
  const summary = byId('stackup-layer-crosswalk-summary');
  const list = byId('stackup-layer-crosswalk-list');
  list.replaceChildren();
  if (!isCapturedPcbTarget(snapshot)) {
    summary.textContent = '仅适用于已捕获的当前 PCB；物理叠层与编辑器图层对照不适用。';
    return;
  }
  const report = buildStackupLayerCrosswalk(snapshot);
  if (report.status === 'unknown') {
    summary.textContent = `物理叠层—编辑器图层对照未知：${report.reason || 'stackup_crosswalk_unavailable'}`;
    return;
  }
  const { candidate, missing, ambiguous, unknown } = report.summary;
  summary.textContent = `按原始 ID 值精确相等形成候选：候选 ${candidate} · 未映射 ${missing} · 歧义 ${ambiguous} · 未知 ${unknown}。名称与类型仅比较 API 原值；不证明叠层语义映射、物理叠层或制造合规。`;
  const matchLabels = { candidate: '候选 ID 相等', missing: '未映射', ambiguous: '歧义', unknown: '未知' };
  const comparisonLabels = { match: '一致', mismatch: '不同', unknown: '未知' };
  const factText = fact => fact?.status === 'observed'
    ? String(fact.value ?? 'null') : `未知（${fact?.reason || 'not_observed'}）`;
  const editorLayerRows = Array.isArray(snapshot.details?.layers) ? snapshot.details.layers : [];
  const editorLayerIdCounts = new Map();
  for (const layer of editorLayerRows) {
    const id = observedLayerId(layer?.id);
    if (id !== null) editorLayerIdCounts.set(id, (editorLayerIdCounts.get(id) || 0) + 1);
  }
  const capturedCopper = snapshot.details?.copperPrimitives;
  const capturedDocument = snapshot.currentDocument;
  const capturedTarget = {
    projectUuid: snapshot.project.value.uuid,
    boardUuid: snapshot.board.value.pcbUuid.value,
    documentUuid: capturedDocument.value.uuid,
  };
  for (const row of report.rows) {
    const item = document.createElement('li');
    const stackup = row.stackup_layer || {};
    const editor = row.editor_layer;
    const nameStatus = row.name_comparison?.status || 'unknown';
    const typeStatus = row.type_comparison?.status || 'unknown';
    const comparisons = [
      `名称 ${comparisonLabels[nameStatus] || nameStatus}${row.name_comparison?.reason ? `（${row.name_comparison.reason}）` : ''}`,
      `类型 ${comparisonLabels[typeStatus] || typeStatus}${row.type_comparison?.reason ? `（${row.type_comparison.reason}）` : ''}`,
    ];
    const editorText = editor
      ? `编辑器图层 ID ${factText(editor.id)} · ${factText(editor.name)} · ${factText(editor.type)} · 状态 ${factText(editor.layerStatus)}`
      : '编辑器图层字段未知';
    item.textContent = `叠层行 ${row.stackup_index + 1} · ID ${factText(stackup.layerId)} · ${factText(stackup.layerName)} · ${factText(stackup.layerType)} · ID 对照 ${matchLabels[row.match_status] || row.match_status}${row.reason ? `（${row.reason}）` : ''} · ${editorText} · ${comparisons.join(' · ')}`;
    const stackupId = stackup.layerId;
    const editorId = editor?.id;
    const editorLayerId = observedLayerId(editorId);
    if (row.match_status === 'candidate' && stackupId?.status === 'observed' &&
      editorId?.status === 'observed' && stackupId.value === editorId.value &&
      editorLayerId !== null && editorLayerIdCounts.get(editorLayerId) === 1 &&
      Array.isArray(capturedCopper)) {
      const filterButton = document.createElement('button');
      filterButton.type = 'button';
      filterButton.className = 'secondary layer-copper-filter';
      filterButton.textContent = '按候选 Layer ID 筛选已捕获铜图元';
      filterButton.addEventListener('click', () => {
        const currentReport = buildStackupLayerCrosswalk(lastSnapshot);
        const currentRows = currentReport.rows.filter(candidateRow => candidateRow.stackup_index === row.stackup_index);
        const currentRow = currentRows.length === 1 ? currentRows[0] : null;
        const currentEditorLayerId = observedLayerId(currentRow?.editor_layer?.id);
        const currentEditorLayerRows = Array.isArray(lastSnapshot?.details?.layers) ? lastSnapshot.details.layers : [];
        const currentEditorLayerCount = currentEditorLayerRows.filter(layer =>
          observedLayerId(layer?.id) === editorLayerId).length;
        const targetUnchanged = lastSnapshot === snapshot && isCapturedPcbTarget(lastSnapshot) &&
          lastSnapshot.project.value.uuid === capturedTarget.projectUuid &&
          lastSnapshot.board.value.pcbUuid.value === capturedTarget.boardUuid &&
          lastSnapshot.currentDocument.value.uuid === capturedTarget.documentUuid &&
          lastSnapshot.currentDocument === capturedDocument;
        const crosswalkUnchanged = currentRow?.match_status === 'candidate' &&
          currentRow.stackup_layer?.layerId?.status === 'observed' &&
          currentRow.stackup_layer.layerId.value === stackupId.value &&
          currentRow.editor_layer?.id?.status === 'observed' &&
          currentRow.editor_layer.id.value === editorId.value &&
          currentRow.stackup_layer.layerId.value === currentRow.editor_layer.id.value &&
          currentEditorLayerId === editorLayerId && currentEditorLayerCount === 1;
        if (!targetUnchanged || !crosswalkUnchanged ||
          currentCopperPrimitives !== capturedCopper || currentCopperPrimitiveDocument !== capturedDocument ||
          currentNetDocument !== capturedDocument || lastSnapshot.details?.copperPrimitives !== capturedCopper) {
          byId('copper-primitive-count').textContent = '当前捕获、目标或候选图层身份已变化；请重新读取后筛选。';
          return;
        }
        copperPrimitiveFilter.value = '';
        renderCopperPrimitiveInventory(capturedCopper, capturedDocument, null, null, editorLayerId);
        byId('copper-primitives').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      });
      item.append(filterButton);
    }
    list.append(item);
  }
}

const taskStatusText = Object.freeze({
  submitting: '正在提交', accepted: '已接受', running: '正在运行', cancel_requested: '取消请求中',
  succeeded: '任务执行完成', failed: '任务执行失败', cancelled: '已取消', outcome_unknown: '结果未知',
  unavailable: '结果不可恢复',
});

const taskInventoryRows = Object.freeze([
  ['boards', 'Board'],
  ['components', '器件'],
  ['logical_pins', '逻辑 Pin'],
  ['physical_pads', '物理 Pad'],
  ['nets', 'Net'],
  ['explicit_nc', '显式 NC'],
]);

const taskInventoryCoverageLabels = Object.freeze({
  complete: '完整',
  partial: '部分',
  unknown: '未知',
  unsupported: '不支持',
  not_applicable: '不适用',
});

function renderTaskInventory(active, result, busy, error) {
  const status = byId('task-inventory-status');
  const list = byId('task-inventory');
  list.replaceChildren();
  if (busy) {
    status.textContent = '任务处理中；旧清单已清除，完成后再显示该任务提交模型的计数。';
    return;
  }
  if (!active) {
    status.textContent = '尚无成功的 model.validate 任务清单。';
    return;
  }
  if (active.taskType !== 'model.validate') {
    status.textContent = '当前任务不是 PCB-IR model.validate；旧清单已清除。';
    return;
  }
  if (error) {
    status.textContent = '任务状态读取或提交失败；旧清单已清除，当前结果不可用。';
    return;
  }
  if (active.status !== 'succeeded' || !result || typeof result !== 'object' || Array.isArray(result)) {
    status.textContent = `当前任务${taskStatusText[active.status] || '尚无成功结果'}；提交模型清单暂不可用。`;
    return;
  }
  const inventory = result.inventory;
  if (!inventory || typeof inventory !== 'object' || Array.isArray(inventory)) {
    status.textContent = '此内核结果未提供提交模型清单（旧版内核可能不包含 inventory）。';
    return;
  }
  status.textContent = '以下数量由 Python 内核针对该任务实际提交的 PCB-IR 模型计算，不从当前预览重新统计；coverage 为 unknown 时不表示计数为 0。此清单不是 DRC、电气连通或制造检查。';
  for (const [key, label] of taskInventoryRows) {
    const entry = inventory[key];
    const observed = Number.isSafeInteger(entry?.observed) && entry.observed >= 0 ? entry.observed : '未知';
    const expected = entry?.expected === null ? '未知'
      : Number.isSafeInteger(entry?.expected) && entry.expected >= 0 ? entry.expected : '未知';
    const coverage = Object.hasOwn(taskInventoryCoverageLabels, entry?.status) ? entry.status : 'unknown';
    const item = document.createElement('li');
    item.textContent = `${label}：已保留 ${observed} / 预期 ${expected} · coverage ${taskInventoryCoverageLabels[coverage]} (${coverage})`;
    list.append(item);
  }
}

function diagnosticTargetMatchesPcb(target, snapshot) {
  const document = target?.documents?.length === 1 ? target.documents[0] : null;
  return isCapturedPcbTarget(snapshot) && target?.project?.native_id === snapshot.project.value.uuid &&
    target?.board?.native_id === snapshot.board.value.identity?.value && document?.kind === 'pcb' &&
    document.native_id === snapshot.currentDocument.value.uuid &&
    typeof target.target_sha256 === 'string' && target.target_sha256 === lastSnapshotTarget?.target_sha256;
}

function renderDiagnosticSummary(result, target) {
  const counts = byId('task-diagnostic-counts');
  const list = byId('task-diagnostics');
  list.replaceChildren();
  if (!result || !Array.isArray(result.diagnostics)) {
    counts.textContent = '错误/警告数量尚不可判定。';
    return;
  }

  const diagnostics = result.diagnostics;
  const errors = diagnostics.filter(item => item?.level === 'error').length;
  const warnings = diagnostics.filter(item => item?.level === 'warning').length;
  counts.textContent = `错误 ${errors} · 警告 ${warnings}`;
  if (!diagnostics.length) {
    const empty = document.createElement('li');
    empty.textContent = '当前模型结果没有诊断项。';
    list.append(empty);
    return;
  }
  for (const diagnostic of diagnostics) {
    const item = document.createElement('li');
    const text = value => typeof value === 'string' && value.length ? value : '未知';
    const entityId = typeof diagnostic?.entity_id === 'string' && diagnostic.entity_id.length
      ? diagnostic.entity_id : '未提供';
    item.textContent = `级别 ${text(diagnostic?.level)} · 代码 ${text(diagnostic?.code)} · 实体类型 ${text(diagnostic?.entity_type)}`
      + ` · 实体 ID ${entityId}`
      + (typeof diagnostic?.message === 'string' ? ` · ${diagnostic.message}` : '');
    if (diagnostic?.entity_type === 'component' && entityId !== '未提供' &&
      diagnosticTargetMatchesPcb(target, lastSnapshot)) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary component-focus';
      locate.textContent = '定位位置示意';
      locate.addEventListener('click', () => {
        if (pcbPreview.selectComponentByPrimitiveId(entityId)) {
          byId('pcb-preview-status').textContent = '已定位到对应器件中心位置示意；不表示实际 EDA 选择、封装轮廓或焊盘坐标。';
          byId('preview-card').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
        } else {
          byId('pcb-preview-status').textContent = '诊断实体 ID 未唯一匹配当前已观测 PCB 器件，无法定位。';
        }
      });
      item.append(locate);
    } else if (diagnostic?.entity_type === 'physical_pad' && entityId !== '未提供' &&
      diagnosticTargetMatchesPcb(target, lastSnapshot) && Array.isArray(lastSnapshot.details?.pads) &&
      lastSnapshot.details.pads.filter(pad => pad?.primitiveId?.status === 'observed' &&
        pad.primitiveId.value === entityId).length === 1) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary';
      locate.textContent = '查看 Pad 明细';
      locate.addEventListener('click', () => {
        const pads = lastSnapshot?.details?.pads;
        if (!diagnosticTargetMatchesPcb(target, lastSnapshot) || !Array.isArray(pads) ||
          pads.filter(pad => pad?.primitiveId?.status === 'observed' && pad.primitiveId.value === entityId).length !== 1) return;
        inventoryFilterInput.value = entityId;
        inventoryFilter.refresh();
        const findPadDetails = (element, componentRow = null, objectList = null) => {
          if (element?.className === 'component-row') componentRow = element;
          else if (element?.className === 'object-list') objectList = element;
          if (element?.className === 'pad-raw-geometry' && element.children?.[1]?.textContent === `Primitive ID：${entityId}`) {
            return { details: element, scrollTarget: componentRow || objectList };
          }
          for (const child of element?.children || []) {
            const match = findPadDetails(child, componentRow, objectList);
            if (match) return match;
          }
          return null;
        };
        const match = findPadDetails(inventory);
        if (match) {
          match.details.open = true;
          match.scrollTarget?.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
        }
      });
      item.append(locate);
    } else if (diagnostic?.entity_type === 'primitive' && entityId !== '未提供' &&
      diagnosticTargetMatchesPcb(target, lastSnapshot) && Array.isArray(lastSnapshot.details?.copperPrimitives) &&
      lastSnapshot.details.copperPrimitives.filter(primitive => primitive?.primitiveId?.status === 'observed' &&
        primitive.primitiveId.value === entityId).length === 1) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary';
      locate.textContent = '筛选铜图元';
      locate.addEventListener('click', () => {
        const primitives = lastSnapshot?.details?.copperPrimitives;
        if (!diagnosticTargetMatchesPcb(target, lastSnapshot) || !Array.isArray(primitives) ||
          primitives.filter(primitive => primitive?.primitiveId?.status === 'observed' &&
            primitive.primitiveId.value === entityId).length !== 1) return;
        copperPrimitiveFilter.value = '';
        renderCopperPrimitiveInventory(primitives, lastSnapshot.currentDocument, null, entityId);
        byId('copper-primitives').scrollIntoView?.({ behavior: 'smooth', block: 'start' });
      });
      item.append(locate);
    } else if (diagnostic?.entity_type === 'net' && entityId.startsWith('net:') &&
      diagnosticTargetMatchesPcb(target, lastSnapshot) && hasUniqueCurrentPcbNet(entityId.slice(4))) {
      const locate = document.createElement('button');
      locate.type = 'button';
      locate.className = 'secondary';
      locate.textContent = '查看 Net 明细';
      locate.addEventListener('click', () => {
        if (diagnosticTargetMatchesPcb(target, lastSnapshot)) showNetDetails(entityId.slice(4));
      });
      item.append(locate);
    }
    list.append(item);
  }
}

const taskEventLabels = Object.freeze({
  accepted: '内核已接受',
  running: '内核开始计算',
  cancel_requested: '已请求取消',
  cancelled: '内核已取消',
  succeeded: '内核计算完成',
  failed: '内核计算失败',
});

function renderTaskEventTimeline(active) {
  const list = byId('task-event-timeline');
  list.replaceChildren();
  if (!active) return;
  const events = Array.isArray(active.events) ? active.events : [];
  if (!events.length) {
    const empty = document.createElement('li');
    empty.textContent = '该任务暂无已记录事件。';
    list.append(empty);
    return;
  }
  for (const event of events) {
    const sequence = Number.isSafeInteger(event?.sequence) && event.sequence > 0
      ? String(event.sequence) : '未知';
    const eventType = typeof event?.event_type === 'string' ? event.event_type : '';
    const label = taskEventLabels[eventType] || (eventType ? `未知事件（${eventType.slice(0, 64)}）` : '事件类型未知');
    const occurredAt = typeof event?.occurred_at === 'string' && !Number.isNaN(Date.parse(event.occurred_at))
      ? new Date(event.occurred_at).toLocaleString('zh-CN') : '时间未知';
    const item = document.createElement('li');
    item.textContent = `事件 ${sequence} · ${label} · ${occurredAt}`;
    list.append(item);
  }
}

function taskFailureSummary(active) {
  if (active?.status === 'unavailable' && active.error?.code === 'task_result_unavailable_after_reconnect') {
    return '重连后的内核已找不到旧任务，结果不可恢复；没有自动重提。核对当前工程后，可由你手动重新提交一个新任务。';
  }
  if (active?.taskType !== 'design.autoplan' || active.status !== 'failed' ||
    typeof active.error?.code !== 'string') return null;
  const messages = {
    autodesign_candidate_selection_invalid:
      '候选重算请求 ID 无效；请从当前任务的候选比较表重新选择，本次没有生成候选。',
    autodesign_requested_candidate_unverified:
      '候选重算时该候选不在当前结果中或未通过独立网格复核；没有沿用旧预览几何。请按当前捕获重新生成并选择通过复核的候选。',
    autodesign_empty_copper_required:
      '自动设计已停止：当前 PCB 已有铜，但完整自动布局/布线尚未建模现有铜的网络连续性与拆线重布；本次没有生成候选。请保留现有板设计。若只需规划缺失线路，可运行独立 PCB-IR 路由候选，但它不证明旧铜或新铜连通，也不代表 DRC 通过。',
    autodesign_incremental_component_not_locked:
      '增量飞线路由已停止：当前 PCB 中至少一个器件未明确锁定；为避免位姿变化造成旧铜断连，本次没有生成路线候选。请在 EDA 锁定所有当前器件后重新捕获。',
    autodesign_incremental_component_evidence_target_mismatch:
      '增量飞线路由已停止：器件锁定或位姿事实未绑定到同一当前 PCB 捕获；请刷新 PCB 捕获，本次没有生成候选。',
    autodesign_incremental_board_invalid:
      '增量飞线路由已停止：当前 PCB 板或器件清单为空/无效；本次没有生成候选。',
    autodesign_ir_primitive_inventory_api_unavailable:
      '自动设计已停止：当前 EDA API 未提供完整 PCB 图元目录查询。请更新至支持该只读目录接口的版本、重读 PCB 后重试；本次没有生成设计候选。',
    autodesign_ir_primitive_inventory_unreadable:
      '自动设计已停止：PCB 图元目录读取或分页校验失败。请重新捕获当前 PCB 并重试；不完整目录不会进入路由。',
    autodesign_ir_primitive_inventory_identity_reconciliation_incomplete:
      '自动设计已停止：完整图元目录与逐类对象 ID/数量无法一致核对。请刷新当前 PCB 捕获；不会忽略不一致对象继续布线。',
    autodesign_ir_primitive_inventory_or_identity_incomplete:
      '自动设计已停止：PCB 图元库存或对象身份不完整。请重新捕获并确认当前焦点为目标 PCB。',
    autodesign_ir_primitive_categories_unenumerated:
      '自动设计已停止：PCB 图元类别清单未完整枚举。当前数据不能安全用于自动布线。',
    autodesign_ir_global_rules_incomplete:
      '自动设计未生成候选：线宽、导电间距、过孔尺寸/间距或板边距没有完整数值。请补齐请求中的明确硬规则，或提供完整的同板规则事实；仅重新读取但仍未提供数值不会解除阻塞。求解器搜索选项不是制造/电气规则。',
    autodesign_ir_global_rule_unknown:
      '自动设计未生成候选：至少一项硬路由规则仍为 unknown。请检查当前捕获的 PCB 规则事实，不会猜测默认值。',
    autodesign_ir_global_rule_invalid:
      '自动设计未生成候选：线宽、间距、过孔尺寸或板边距数值/单位无效。请提供有限的非负尺寸（线宽与过孔直径须大于 0），并检查单位。',
    autodesign_ir_global_rule_unit_unsupported:
      '自动设计未生成候选：硬路由规则使用当前接口无法安全解释的单位。请按 API 约定提供带明确长度单位的规则值；系统不会猜测或换算未知单位。',
    autodesign_ir_global_rule_evidence_target_mismatch:
      '自动设计未生成候选：硬规则的来源证据不属于当前 PCB。请从当前工程重新捕获规则，不要复用其他 Board 的尺寸或间距。',
    autodesign_ir_placement_rules_incomplete:
      '自动设计未生成候选：板边距或布局间距缺少带证据的完整约束；请补齐同板规则并重新捕获。',
    autodesign_ir_placement_rules_invalid:
      '自动设计未生成候选：布局间距/板边距数值无效，或板边距不适用于当前板尺寸。请复核明确的机械规则。',
    autodesign_ir_constraints_unresolved:
      '自动设计未生成候选：有 PCB 约束字段/适用范围无法解释。请查看捕获规则清单并补齐受支持的明确数值，不会跳过未知约束。',
    autodesign_ir_document_invalid:
      '自动设计未生成候选：PCB-IR 文档无法解码或结构无效。请从当前 PCB 重新捕获并重新生成请求，不要复用旧 JSON。',
    autodesign_ir_explicit_design_facts_required:
      '自动设计未生成候选：请求缺少旋转策略、Pad 类型、逐网布线策略或封装包络等必需事实。请补齐 rules 中对应字段；不能从缺失值推断。',
    autodesign_ir_captured_rule_override:
      '自动设计未生成候选：手填规则与当前 PCB 捕获的同板规则冲突。请保留原生捕获事实或核对手工值，不会覆盖工程规则。',
    autodesign_ir_captured_rules_override_rejected:
      '自动设计未生成候选：路由规则输入与 PCB-IR 中完整捕获的约束值/证据不一致。请重新捕获并使用当前规则。',
    autodesign_ir_component_envelope_unknown:
      '自动设计未生成候选：至少一个封装没有可用的整体布局包络。请核对封装库几何，或提供与本次捕获身份绑定的 footprint_envelopes。',
    autodesign_ir_component_envelope_invalid:
      '自动设计未生成候选：封装整体包络的宽/高不是有效正数。请检查 fullBBox 或同源显式封装尺寸。',
    autodesign_ir_component_envelope_evidence_target_mismatch:
      '自动设计未生成候选：封装包络的证据没有绑定到当前 PCB/封装身份。请从当前 PCB 重新捕获，不要复用其他工程的尺寸。',
    autodesign_ir_net_routing_policy_unknown:
      '自动设计未生成候选：请求 rules 中至少一个 Net 缺少合法的 allowed_layers_by_net 或 max_vias_by_net。请在输入中补齐逐网策略，并按本次捕获的铜层名称核对；这些策略不是 PCB 捕获事实，搜索上限也不是制造规则。',
    autodesign_ir_net_inventory_incomplete:
      '自动设计未生成候选：Pad 的 Net 成员没有完整对账。请补齐 Net/Pad 映射并重读 PCB。',
    autodesign_ir_net_topology_unsupported:
      '自动设计未生成候选：至少一个网络被当前受支持的路由子集省略，可能是物理 Pad 数量不足或端点成员不适用。请核对 Net-to-Pad 映射，并确认目标网络有至少两个可路由 Pad；不一定是未知端点。',
    autodesign_ir_component_identity_invalid:
      '自动设计未生成候选：器件图元与 PCB-IR 器件/封装身份不匹配。请从当前 PCB 重新捕获。',
    autodesign_ir_footprint_identity_unknown:
      '自动设计未生成候选：至少一个器件没有唯一的库封装身份，无法安全应用封装外形。请核对封装分配后重读 PCB。',
    autodesign_ir_component_pose_unsupported:
      '自动设计未生成候选：器件姿态含不支持的镜像/底层/角度事实。请核对位姿或提供受支持的显式策略。',
    autodesign_ir_pad_shape_unsupported:
      '自动设计未生成候选：至少一个 Pad 形状不在当前保守几何支持范围。请补齐该形状模型或更换受支持封装。',
    autodesign_ir_pad_kind_unknown:
      '自动设计未生成候选：Pad 类型无法从镀层、孔与层跨度事实唯一确定；请补齐同板 Pad-kind 来源。',
    autodesign_ir_nonplated_smd_pad_required:
      '自动设计未生成候选：当前 SMD Pad 必须有明确的非镀层事实。请检查原生 Pad 类型/镀层捕获，不要将孔或镀层状态留空。',
    autodesign_ir_single_active_pad_layer_required:
      '自动设计未生成候选：当前 SMD Pad 必须且只能落在一个活动铜层。请核对 Pad 层跨度和已捕获的活动铜层身份。',
    autodesign_ir_pad_kind_hole_conflict:
      '自动设计已停止：Pad-kind 标签与已观测的钻孔/镀层事实矛盾。请修正 Pad 分类或复核原生孔/镀层数据；本次没有生成候选。',
    autodesign_ir_pad_layer_span_unknown:
      '自动设计未生成候选：Pad 的活动铜层跨度未知，无法安全构建焊盘接触。请补齐层身份捕获。',
    autodesign_ir_pad_layer_identity_incomplete:
      '自动设计未生成候选：Pad 层 ID 无法唯一映射到已捕获铜层。请重新捕获并核对层清单。',
    autodesign_ir_pad_position_unknown:
      '自动设计未生成候选：Pad 局部坐标未知，无法安全计算器件移动后的焊盘位置。',
    autodesign_ir_pad_shape_unknown:
      '自动设计未生成候选：Pad 形状事实缺失；不会用圆形默认值替代。请重新读取封装/Pad 几何。',
    autodesign_ir_pad_dimension_unknown:
      '自动设计未生成候选：Pad 尺寸未观测；请补齐真实封装几何，不能按典型尺寸猜测。',
    autodesign_ir_pad_dimension_invalid:
      '自动设计未生成候选：Pad 宽/高不是合法正尺寸。请检查 PCB 原生几何与单位。',
    autodesign_ir_pad_frame_unsupported:
      '自动设计未生成候选：Pad 局部坐标系与 Board 坐标系的父子变换未被支持。请更新捕获模型，不能把坐标直接相加。',
    autodesign_ir_pad_frame_component_pose_mismatch:
      '自动设计未生成候选：封装坐标变换与器件当前位姿不一致。请刷新捕获并核实板上器件坐标。',
    autodesign_ir_outline_obstacle_limit_exceeded:
      '自动设计未生成候选：板框保守网格障碍为空/无法建立，或生成数量超过计算上限。请核对板框几何；若确认只是数量过多，可用更粗求解网格或简化轮廓。未执行任何写入。',
    autodesign_ir_routing_obstacle_limit_exceeded:
      '自动设计未生成候选：PCB 障碍数量超过当前求解器上限。请减少障碍复杂度或使用更粗求解网格。',
    autodesign_ir_placement_obstacle_limit_exceeded:
      '自动设计未生成候选：布局障碍数量超过当前计算上限。请简化规则区域/板框几何后重试。',
    autodesign_ir_allowed_rotations_unknown:
      '自动设计未生成候选：器件旋转策略未能确定。请在输入中为可旋转器件填写 0/90/180/270 度的合法策略，或仅使用已捕获角度。',
    autodesign_ir_tht_pad_layer_span_unknown:
      '自动设计已停止：当前 PCB 捕获没有提供通孔 Pad 的完整铜层跨度。请使用能核对完整活动铜层身份的捕获后重试；不会按默认叠层猜测，也没有生成候选。',
    autodesign_ir_tht_pad_layer_span_incomplete:
      '自动设计已停止：通孔 Pad 的层身份与完整活动铜层清单不一致。请重新捕获并核对各铜层映射；不会忽略缺失层继续布线。',
    autodesign_ir_pad_hole_offset_x_unknown:
      '自动设计已停止：通孔 Pad 的 X 钻孔偏移未知，不能安全定位环形铜接线点。',
    autodesign_ir_pad_hole_offset_y_unknown:
      '自动设计已停止：通孔 Pad 的 Y 钻孔偏移未知，不能安全定位环形铜接线点。',
    autodesign_ir_pad_hole_offset_unsupported:
      '自动设计已停止：当前路由模型不支持偏心通孔，未生成候选。',
    autodesign_ir_pad_plating_hole_conflict:
      '自动设计已停止：焊盘声明为非镀层但原生孔数据不为空。请复核 Pad 钻孔/镀层事实后重读；本次没有生成候选。',
    autodesign_ir_pad_kind_conflict:
      '自动设计已停止：Pad-kind 事实本身存在冲突，不能从孔数据推导分类。请重读当前 PCB 并核实 Pad 类型来源；本次没有生成候选。',
    autodesign_ir_unassigned_pad_net_unknown:
      '自动设计已停止：有未确认器件归属的 Pad，其网络是否为空未知。请先补齐 Net 或器件归属事实；不会忽略该 Pad 继续布线。',
    autodesign_ir_unassigned_pad_net_unsupported:
      '自动设计已停止：未确认器件归属的 Pad 仍绑定网络。请先完成 Pin/Pad 与器件归属映射；本次没有生成候选。',
    autodesign_ir_differential_pair_unsupported:
      '自动设计已停止：Pin 差分对类尚未能映射到当前完整 Board 差分对库存；不会根据孤立 Pin 标记猜测配对或生成普通独立走线候选。',
    autodesign_ir_differential_pair_inventory_incomplete:
      '自动设计已停止：差分对清单未完整捕获或无法与当前 Net 唯一对账。请刷新 PCB 并确认差分对库存完整；本次没有生成候选。',
    autodesign_ir_differential_pair_rules_required:
      '自动设计已停止：请在当前捕获绑定的差分对规则框中为每个 pair_id 输入中心距与容差；本次没有生成候选。',
    autodesign_ir_differential_pair_rules_invalid:
      '自动设计已停止：差分对规则必须逐对给出正中心距和非负容差，且不能包含额外字段；请修正后重试。',
    autodesign_ir_differential_pair_two_terminal_support_required:
      '自动设计已停止：当前差分候选仅支持正负 Net 各两个物理端点；该对拓扑未生成候选。',
    autodesign_ir_differential_pair_net_invalid:
      '自动设计已停止：差分对正负 Net 身份不完整或相同；请重新捕获并核对网络映射。',
    autodesign_differential_pair_rules_unsupported:
      '自动设计已停止：输入中心距低于线宽与净空的保守下界；请调整显式规则后重试。',
    autodesign_differential_pair_topology_unsupported:
      '自动设计已停止：差分端点不能以当前首版要求的恒定平移方式对应，或无共同可用铜层；未生成候选。',
    autodesign_differential_pair_spacing_invalid:
      '自动设计已停止：差分中心距或容差不是有效有限正数；请检查输入。',
    autodesign_differential_pair_route_invalid:
      '自动设计已停止：受限差分路径搜索失败或候选数据无效；请调整规则/布局后重试。',
    autodesign_ir_unassigned_pad_obstacle_missing:
      '自动设计已停止：未分配 Pad 缺少可用于阻挡布线的几何障碍。请重新捕获位置、形状与层信息。',
    autodesign_ir_unassigned_pad_obstacle_invalid:
      '自动设计已停止：未分配 Pad 的障碍层或边界无效。请重读当前 PCB 并核对层映射。',
  };
  const recoveryGroups = [
    ['autodesign_ir_request', '自动设计未生成候选：请求不符合当前 PCB-IR 自动设计输入契约。请检查 board_id、grid_pitch_mm 和 rules 结构；不会从缺失字段推断电气事实。'],
    ['autodesign_ir_rules', '自动设计未生成候选：规则对象缺字段、含不支持字段或结构无效。请检查全局硬规则、逐网策略及封装包络是否来自当前 PCB。'],
    ['autodesign_ir_global_rule_', '自动设计未生成候选：全局路由硬规则的数值或单位无效/不受支持。请提供与当前 PCB 一致、带明确单位的线宽、间距、过孔或板边约束。'],
    ['autodesign_ir_frames_coverage_', '自动设计未生成候选：PCB 坐标框清单覆盖不完整。请刷新当前 Board 与器件/Pad 坐标框捕获后重试。'],
    ['autodesign_ir_components_coverage_', '自动设计未生成候选：器件清单或器件相关几何覆盖不完整。请重新捕获完整 PCB 器件库存。'],
    ['autodesign_ir_nets_coverage_', '自动设计未生成候选：网络清单或 Net-to-Pad 成员覆盖不完整。请重新捕获并核对网络成员对账。'],
    ['autodesign_ir_layers_coverage_', '自动设计未生成候选：活动铜层清单覆盖不完整。请重新捕获完整层库存，不要推断缺失层。'],
    ['autodesign_ir_primitives_coverage_', '自动设计未生成候选：PCB 图元目录覆盖不完整。请刷新图元清单并确认所有类别与分页均完成。'],
    ['autodesign_ir_pads_coverage_', '自动设计未生成候选：物理 Pad 清单覆盖不完整。请重新捕获所有 Pad 并核对与网络/封装成员的对应关系。'],
    ['autodesign_ir_constraints_coverage_', '自动设计未生成候选：PCB 约束库存覆盖不完整。请重新捕获完整同板规则，不能忽略未解释的约束。'],
    ['autodesign_ir_board_', '自动设计未生成候选：Board 身份、坐标框或坐标方向不唯一/不受支持。请确保当前捕获只有唯一目标 Board 与受支持的 Board frame。'],
    ['autodesign_ir_frame_', '自动设计未生成候选：Pad 到 Board 的坐标变换链无效、循环或单位不一致。请重新捕获并核对 Board/封装坐标框，不要直接拼接坐标。'],
    ['autodesign_ir_arc_', '自动设计未生成候选：已有弧形铜线的中心、半径、宽度、网络、坐标框或层事实不完整/不受支持。请补齐当前原生弧线几何，不会忽略障碍。'],
    ['autodesign_ir_copper_region_', '自动设计未生成候选：覆铜区域轮廓、洞区、坐标框、层或 Net 事实不完整/不受支持。请重新捕获完整覆铜几何与映射。'],
    ['autodesign_ir_cutout_', '自动设计未生成候选：板框开槽/内孔几何事实不完整。请补齐当前 Board 的 cutout 几何后重试。'],
    ['autodesign_ir_keepout_', '自动设计未生成候选：禁止布线区域几何或适用铜层不完整。请补齐原生 keepout 外形与层范围。'],
    ['autodesign_ir_logical_pin_', '自动设计未生成候选：逻辑 Pin 与物理 Pad/Net 的交叉绑定不完整或冲突。请核对原理图 Pin、封装 Pad 和当前 PCB 网络映射。'],
    ['autodesign_ir_net_member_', '自动设计未生成候选：Net 成员身份/类型或成员证据无法唯一对应物理 Pad。请重新捕获并核对网络成员。'],
    ['autodesign_ir_net_pad_', '自动设计未生成候选：Net-to-Pad 绑定缺失或所有者/成员关系冲突。请补齐器件、Pad 和网络交叉表。'],
    ['autodesign_ir_circle_', '自动设计未生成候选：圆形障碍无法正确映射到网格或栅格复杂度超限。请核对圆心/半径并调整求解网格。'],
    ['autodesign_ir_edge_clearance_', '自动设计未生成候选：板边距硬约束缺失、无效或单位不受支持。请提供同板、带明确长度单位的边距。'],
    ['autodesign_ir_endpoint_', '自动设计未生成候选：路由端点没有对齐到合法网格位置。请核对 Pad 坐标及求解网格精度。'],
    ['autodesign_ir_hole_', '自动设计未生成候选：孔几何或孔内轮廓未完整观测。请捕获完整孔径、偏移和洞区事实。'],
    ['autodesign_ir_physical_region_', '自动设计未生成候选：实体障碍区域尺寸、位置、形状或栅格化无效/超限。请核对原生障碍几何。'],
    ['autodesign_ir_polygon_obstacle_', '自动设计未生成候选：板上 Polygon 障碍几何/层无效或超出支持上限。请检查封闭轮廓与层映射。'],
    ['autodesign_ir_polygon_', '自动设计未生成候选：Polygon 外环/洞区/坐标框或网格表示不完整。请核对封闭轮廓与完整障碍范围。'],
    ['autodesign_ir_track_', '自动设计未生成候选：已有走线的几何、线宽、层或 Net 身份不完整/不受支持。请刷新现有铜线库存，不会忽略障碍。'],
    ['autodesign_ir_component_', '自动设计未生成候选：器件位号、封装身份、位姿、旋转或关联证据不完整。请核对当前 PCB 器件数据并重新捕获。'],
    ['autodesign_ir_layer_', '自动设计未生成候选：铜层身份/名称未知或无法映射。请刷新完整铜层清单并检查逐网允许层策略。'],
    ['autodesign_ir_net_', '自动设计未生成候选：网络库存、Pad 成员或逐网策略不完整/不受支持。请检查 Net-to-Pad 映射和每网层/via 搜索策略。'],
    ['autodesign_ir_npth_', '自动设计未生成候选：NPTH 必须是非镀层、无 Net 且具有有效孔/层几何；请核对原生孔事实。'],
    ['autodesign_ir_tht_', '自动设计未生成候选：THT 必须镀层、形状受支持且完整跨越活动铜层；请补齐同源孔径/层跨度事实。'],
    ['autodesign_ir_pad_', '自动设计未生成候选：Pad 形状、位置、尺寸、层、Net 或孔事实缺失/矛盾。请核对封装几何与捕获字段，不要用默认尺寸代替。'],
    ['autodesign_ir_via_drill_', '自动设计未生成候选：过孔钻孔值无效或来源未绑定当前 PCB；请检查 drill 小于外径且证据来自同板。'],
    ['autodesign_ir_via_', '自动设计未生成候选：已有过孔的中心、外径、钻孔、层跨度或 Net 身份不完整/无效。请重新捕获当前过孔几何。'],
    ['autodesign_ir_outline_obstacle_', '自动设计未生成候选：板框障碍几何无法转换到当前求解网格；请核对 Board frame、尺寸和求解间距。'],
    ['autodesign_ir_evidence_', '自动设计未生成候选：关键几何或规则缺少可追溯证据。请由当前 PCB 捕获重新生成输入，不能复用无来源数字。'],
    ['autodesign_ir_grid_', '自动设计未生成候选：求解网格间距无效或范围不受支持。请输入有限正数，并确保网格规模未超过内核上限。'],
    ['autodesign_incremental_', '增量飞线路由未生成候选：当前 PCB 绑定、飞线端点或路由证据不完整/不一致。请刷新当前 PCB 与对应飞线捕获后重试；未执行工程写入。'],
  ];
  const unsupportedPrimitive = /^autodesign_ir_primitive_([a-z0-9_]+)_unsupported$/.exec(active.error.code);
  const groupedRecovery = recoveryGroups.find(([prefix]) => active.error.code.startsWith(prefix))?.[1] || null;
  const message = messages[active.error.code] || (unsupportedPrimitive
    ? '自动设计已停止：板上存在当前尚无保守障碍模型的图元类型 ' + unsupportedPrimitive[1] + '。请补齐该类型模型后重试；本次没有生成候选。'
    : active.error.code === 'autodesign_ir_multiple_primitive_kinds_unsupported'
      ? '自动设计已停止：板上存在多类尚无保守障碍模型的图元。请补齐图元模型后重试；本次没有生成候选。'
      : groupedRecovery || '自动设计任务失败（' + active.error.code + '）；没有生成可用候选。');
  return message + ' 诊断码：' + active.error.code;
}

function bomCostScenarioText(name, scenario) {
  if (!scenario || typeof scenario !== 'object') return `${name}: 方案未知。`;
  const total = scenario.total_cost || {};
  const totalText = total.total === null || total.total === undefined
    ? `UNKNOWN${total.reason ? `（${total.reason}）` : ''}`
    : `${total.total} ${total.currency || '币种未知'} · ${total.status || '状态未知'}`;
  const confirmationText = scenario.requires_user_confirmation ? ' · 替换需用户确认' : '';
  const lines = [`${name}：总计 ${totalText} · 替换 ${scenario.replacement_count ?? '未知'} 项${confirmationText}`];
  for (const item of Array.isArray(scenario.items) ? scenario.items : []) {
    const cost = item?.cost || {};
    const costText = cost.total === null || cost.total === undefined
      ? `成本未知${cost.reason ? `（${cost.reason}）` : ''}`
      : `${cost.total} ${cost.currency || '币种未知'} · ${cost.status || '状态未知'}`;
    const unitPrice = cost.unit_price === null || cost.unit_price === undefined
      ? '' : ` · 单价 ${cost.unit_price} ${cost.currency || '币种未知'}`;
    const supply = [
      cost.source && `来源 ${cost.source}`,
      cost.updated_at && `更新 ${cost.updated_at}`,
      cost.price_break_quantity !== null && cost.price_break_quantity !== undefined && `阶梯 ${cost.price_break_quantity}`,
    ].filter(Boolean).join(' · ');
    const availability = `库存 ${item?.stock_quantity ?? 'unknown'} · 交期 ${item?.lead_time_days === null || item?.lead_time_days === undefined
      ? 'unknown' : `${item.lead_time_days} 天`} · 制造难度 ${item?.manufacturing_difficulty ?? 'unknown'}`;
    const brand = typeof item?.brand === 'string' && item.brand.trim()
      ? ` · 品牌（用户录入）${item.brand.trim()}` : '';
    lines.push(`  ${item.reference || '位号未知'}：${item.original_part_number || '原型号未知'} → ${item.selected_part_number || '型号未知'}${brand} · 数量 ${item.quantity ?? '未知'} · ${costText}${unitPrice} · ${availability}${supply ? ` · ${supply}` : ''}`);
    lines.push(`    理由：${bomCostReasonText(item.reason)}${item.requires_user_confirmation ? ' · 替换前需要用户确认' : ''}`);
  }
  return lines.join('\n');
}

function bomCostReasonText(reason) {
  return ({
    preferred_brand_tiebreak_lowest_cost: '品牌偏好在同价候选中优先',
    preferred_brand_tiebreak_best_supply: '品牌偏好在库存与交期相同的候选中优先',
  })[reason] || reason || '未提供';
}

function bomScenarioDifference(name, scenario, original) {
  const amount = scenario?.total_cost?.total;
  const baseline = original?.total_cost?.total;
  const currency = scenario?.total_cost?.currency;
  if (typeof amount !== 'string' || typeof baseline !== 'string' || !currency || currency !== original?.total_cost?.currency) {
    return `${name}与原始方案无法比较（总价未知或币种不同）。`;
  }
  const parse = value => {
    const match = /^(0|[1-9][0-9]*)(?:\.([0-9]+))?$/.exec(value);
    if (!match || value.length > 128) return null;
    return { whole: match[1], fraction: match[2] || '' };
  };
  const left = parse(amount);
  const right = parse(baseline);
  if (!left || !right) return `${name}与原始方案无法比较（总价格式未知）。`;
  const scale = Math.max(left.fraction.length, right.fraction.length);
  const scaled = value => BigInt(value.whole + value.fraction.padEnd(scale, '0'));
  const difference = scaled(right) - scaled(left);
  const magnitude = difference < 0n ? -difference : difference;
  let digits = magnitude.toString().padStart(scale + 1, '0');
  const formatted = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}`.replace(/\.?0+$/, '') : digits;
  if (difference === 0n) return `${name}与原始方案成本相同。`;
  return difference > 0n
    ? `${name}较原始方案节省 ${formatted} ${currency}。`
    : `${name}较原始方案增加 ${formatted} ${currency}。`;
}

function renderBomCostTask(active, result) {
  if (result && typeof result === 'object') {
    byId('bom-cost-message').textContent = '方案基于面板提交的 BOM 与候选事实；价格、库存、交期和制造难度按输入原值展示，未验证来源真实性。没有自动修改原理图，替换候选仍需用户确认。';
    const budget = result.budget_assessment;
    const budgetLines = budget && typeof budget === 'object' ? [
      `预算：${budget.amount} ${budget.currency}`,
      ...['original', 'economic', 'stable_supply'].map(name => {
        const assessment = budget.scenarios?.[name];
        const label = name === 'original' ? '原始方案' : name === 'economic' ? '经济方案' : '稳定供应方案';
        const status = assessment?.status === 'within_budget' ? '预算内'
          : assessment?.status === 'over_budget' ? '超预算'
            : `unknown（${assessment?.reason || '原因未知'}）`;
        return `${label}：${status}`;
      }),
    ] : [];
    byId('bom-cost-result').textContent = [
      `采购数量：${result.order_quantity ?? '未知'} 块板`,
      ...budgetLines,
      bomCostScenarioText('原始方案', result.original),
      bomCostScenarioText('经济方案', result.economic),
      bomCostScenarioText('稳定供应方案', result.stable_supply),
      `成本差异：${bomScenarioDifference('经济方案', result.economic, result.original)} ${bomScenarioDifference('稳定供应方案', result.stable_supply, result.original)}`,
    ].join('\n\n');
  } else {
    byId('bom-cost-message').textContent = active?.error?.code
      ? `BOM 成本任务失败：${active.error.code}`
      : `BOM 成本任务状态：${taskStatusText[active?.status] || '等待操作'}；运行后可读取任务状态。`;
    byId('bom-cost-result').textContent = '当前 BOM 成本任务尚无可显示的成功结果。';
  }
}

function bomPartNumberProperty(properties) {
  if (!properties || typeof properties !== 'object' || Array.isArray(properties)) return null;
  const names = new Set(['mpn', 'manufacturerpartnumber', 'lcscpartnumber', 'lcscpart', 'partnumber', '型号', '料号']);
  for (const [key, value] of Object.entries(properties)) {
    const normalized = key.toLowerCase().replace(/[\s_#-]/g, '');
    if (names.has(normalized) && ['string', 'number'].includes(typeof value) && String(value).trim()) {
      return String(value).trim();
    }
  }
  return null;
}

function bomCandidateAttributeSummary(attributes) {
  if (!attributes || typeof attributes !== 'object' || Array.isArray(attributes)) return '';
  const entries = Object.entries(attributes).filter(([, value]) => ['string', 'number', 'boolean'].includes(typeof value))
    .slice(0, 8).map(([key, value]) => `${key}: ${String(value).slice(0, 80)}`);
  return entries.length ? ` · 属性 ${entries.join(' · ')}${Object.keys(attributes).length > entries.length ? ' · …' : ''}` : '';
}

function parsePreferredBrands(value) {
  const brands = [];
  const seen = new Set();
  for (const brand of String(value || '').split(',').map(item => item.trim()).filter(Boolean)) {
    if (brand.length > 128) return null;
    const key = brand.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      brands.push(brand);
    }
  }
  return brands.length <= 32 ? brands : null;
}

function captureBomCostDraft() {
  const snapshot = lastSnapshot;
  if (!snapshotIdentityIsObserved(snapshot) || snapshot.currentDocument.value.documentType !== 1) {
    byId('bom-cost-input-message').textContent = '请先读取当前原理图页。';
    return;
  }
  const components = Array.isArray(snapshot.details?.components) ? snapshot.details.components : [];
  const componentCoverage = snapshot.statistics?.components;
  const reportedComponentCount = componentCoverage?.status === 'observed' &&
    Number.isSafeInteger(componentCoverage.value?.count) ? componentCoverage.value.count : null;
  const bomComponents = components.filter(component => component?.addIntoBom?.status === 'observed' &&
    component.addIntoBom.value === true);
  const excludedFromBom = components.filter(component => component?.addIntoBom?.status === 'observed' &&
    component.addIntoBom.value === false).length;
  const bomInclusionUnknown = components.length - bomComponents.length - excludedFromBom;
  const coverageNote = `当前原理图页：器件覆盖 ${componentCoverage?.status || 'unknown'}，API 报告数 ${reportedComponentCount ?? '未知'}，捕获明细 ${components.length} 行；成本只按已捕获且明确加入 BOM 的项目计算${reportedComponentCount !== components.length || bomInclusionUnknown > 0 ? '，捕获可能不完整' : ''}。`;
  const references = bomComponents.map(component => component?.designator?.status === 'observed'
    ? component.designator.value : null);
  const invalidReferences = references.some(reference => typeof reference !== 'string' || !reference.trim()) ||
    new Set(references).size !== references.length;
  if (!bomComponents.length || invalidReferences) {
    const issue = bomComponents.length ? '存在缺失/重复位号' : '没有已确认加入 BOM 的器件';
    byId('bom-cost-input-message').textContent = `${coverageNote}当前页${issue}；成本草稿未替换。另排除 ${excludedFromBom} 个明确不计入、${bomInclusionUnknown} 个计入状态未知的器件。`;
    return;
  }
  let orderQuantity = 1;
  let storedPreferredBrands = null;
  try {
    const current = JSON.parse(bomCostInput.value);
    if (Number.isSafeInteger(current?.order_quantity) && current.order_quantity > 0) orderQuantity = current.order_quantity;
    if (Array.isArray(current?.preferred_brands) && current.preferred_brands.every(brand => typeof brand === 'string')) {
      storedPreferredBrands = parsePreferredBrands(current.preferred_brands.join(','));
      if (!bomPreferredBrandsInput.value.trim() && !preferredBrandsEdited && storedPreferredBrands) {
        bomPreferredBrandsInput.value = storedPreferredBrands.join(', ');
      }
    }
  } catch { /* Keep the first-board default when the previous editor contents are invalid. */ }
  const preferredBrands = parsePreferredBrands(bomPreferredBrandsInput.value);
  if (preferredBrands === null) {
    byId('bom-cost-input-message').textContent = '优先品牌最多 32 项，每项不超过 128 个字符；成本草稿未替换。';
    return;
  }
  const lines = bomComponents.map((component, index) => {
    const reference = references[index];
    const partNumber = bomPartNumberProperty(component.otherProperty?.status === 'observed'
      ? component.otherProperty.value : null) || `UNRESOLVED:${reference}`;
    const packageName = component.footprintName?.status === 'observed'
      ? component.footprintName.value : null;
    return {
      reference,
      original_part_number: partNumber,
      quantity_per_board: 1,
      ...(packageName ? { package: packageName } : {}),
      candidates: [{
        part_number: partNumber,
        ...(packageName ? { package: packageName } : {}),
        electrical_compatible: null,
        package_compatible: null,
        temperature_ok: null,
        power_ok: null,
        manufacturing_ok: null,
        price: { status: 'unknown', reason: 'price_not_provided' },
      }],
    };
  });
  const budgetAmount = bomBudgetAmountInput.value.trim();
  const input = { order_quantity: orderQuantity, lines };
  if (preferredBrands.length) input.preferred_brands = preferredBrands;
  if (/^[A-Z]{3}$/.test(bomBudgetCurrencyInput.value.trim().toUpperCase()) &&
    /^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,8})?$/.test(budgetAmount)) {
    input.budget = { currency: bomBudgetCurrencyInput.value.trim().toUpperCase(), amount: budgetAmount };
  }
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  preferredBrandsEdited = false;
  const unresolved = lines.filter(line => line.original_part_number.startsWith('UNRESOLVED:')).length;
  byId('bom-cost-input-message').textContent = `${coverageNote}已捕获 ${lines.length} 个明确加入 BOM 的器件实例；排除 ${excludedFromBom} 个明确不计入、${bomInclusionUnknown} 个计入状态未知的器件。${unresolved} 个缺少明确 MPN/料号，兼容性与价格均为 unknown。可编辑并补入有来源的候选事实。`;
}

async function bomCandidateTargetStillMatches(snapshot, eda) {
  const [project, current] = await Promise.all([
    eda?.dmt_Project?.getCurrentProjectInfo?.(),
    eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
  ]);
  return project?.uuid === snapshot.project.value.uuid && current?.uuid === snapshot.currentDocument.value.uuid &&
    current?.documentType === 1 &&
    (!current.parentProjectUuid || current.parentProjectUuid === snapshot.project.value.uuid);
}

function updateBomCandidatePagination() {
  const search = currentBomCandidateSearch;
  const canLoadMore = search && search.hasMore !== false && Number.isSafeInteger(search.total) && search.offset < search.total;
  loadMoreBomCandidateButton.disabled = bomCandidateSearchRunning || !canLoadMore;
  if (search) {
    loadMoreBomCandidateButton.textContent = Number.isSafeInteger(search.total)
      ? `加载下一页候选（已读 ${search.offset}/${search.total}）` : '加载下一页候选';
  } else {
    loadMoreBomCandidateButton.textContent = '加载下一页候选';
  }
}

function findBomCandidateSearchGroup(result, query) {
  if (!Array.isArray(result)) return null;
  return result.find(item => item?.wd === query) || (result.length === 1 ? result[0] : null);
}

function appendBomCandidateSearchRows(devices, search) {
  let added = 0;
  for (const device of devices) {
    if (typeof device?.uuid !== 'string' || !device.uuid) continue;
    const attributes = device.attributes && typeof device.attributes === 'object' ? device.attributes : {};
    const supplierPart = typeof attributes['Supplier Part'] === 'string' && attributes['Supplier Part'].trim()
      ? attributes['Supplier Part'].trim() : null;
    const partNumber = supplierPart || `LIBRARY:${device.uuid}`;
    if (search.seenUuids.has(device.uuid) || search.seenPartNumbers.has(partNumber)) continue;
    search.seenUuids.add(device.uuid);
    search.seenPartNumbers.add(partNumber);
    const footprintName = typeof device.footprint?.displayTitle === 'string' && device.footprint.displayTitle
      ? device.footprint.displayTitle : null;
    const row = document.createElement('div');
    row.className = 'bom-library-candidate';
    const label = document.createElement('span');
    label.textContent = `${device.displayTitle || device.title || '器件标题未知'} · ${supplierPart || `采购料号未知 · ${device.uuid}`}${footprintName ? ` · 封装 ${footprintName}` : ''}${bomCandidateAttributeSummary(attributes)}`;
    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'secondary';
    add.textContent = '加入候选';
    add.addEventListener('click', async () => {
      if (lastSnapshot !== search.snapshot || !await bomCandidateTargetStillMatches(search.snapshot, globalThis.eda)) {
        byId('bom-candidate-message').textContent = '工程或原理图页已变化；候选未加入草稿。';
        return;
      }
      if (!addBomLibraryCandidate(search.reference, partNumber, footprintName)) {
        byId('bom-candidate-message').textContent = `${partNumber} 已在此位号候选中，或成本草稿已变化；没有重复添加。`;
        return;
      }
      byId('bom-candidate-message').textContent = supplierPart
        ? `已加入 ${device.displayTitle || device.title || supplierPart}（料号 ${supplierPart}）；硬兼容事实与价格/库存/交期仍为 unknown。`
        : `已加入库器件 ${device.displayTitle || device.title || device.uuid}；该结果没有采购料号，成本 JSON 中的 LIBRARY ID 只是库身份，提交前请补充真实型号。兼容性和价格仍为 unknown。`;
    });
    const compare = document.createElement('button');
    compare.type = 'button';
    compare.className = 'secondary';
    compare.textContent = '对照 Pad 定义';
    compare.disabled = !device.footprint?.uuid || !device.footprint?.libraryUuid ||
      typeof globalThis.eda?.lib_Footprint?.getGeometry !== 'function';
    const comparison = document.createElement('small');
    comparison.className = 'message';
    comparison.textContent = compare.disabled ? '候选未关联可查询封装；Pad 定义未知。' : '尚未对照。';
    compare.addEventListener('click', async () => {
      compare.disabled = true;
      await compareBomCandidateFootprint(search.reference, device.footprint, search.snapshot, comparison);
      compare.disabled = !device.footprint?.uuid || !device.footprint?.libraryUuid ||
        typeof globalThis.eda?.lib_Footprint?.getGeometry !== 'function';
    });
    row.append(label, add, compare, comparison);
    bomCandidateResults.append(row);
    added += 1;
  }
  return added;
}

async function loadMoreBomLibraryCandidates() {
  const search = currentBomCandidateSearch;
  if (!search || bomCandidateSearchRunning) return;
  if (lastSnapshot !== search.snapshot || bomCandidateReferenceInput.value.trim() !== search.reference ||
    bomCandidateLcscInput.value.trim() !== search.query) {
    currentBomCandidateSearch = null;
    updateBomCandidatePagination();
    byId('bom-candidate-message').textContent = '原理图页、位号或搜索词已变化；请重新检索。';
    return;
  }
  bomCandidateSearchRunning = true;
  searchBomCandidateButton.disabled = true;
  updateBomCandidatePagination();
  const message = byId('bom-candidate-message');
  try {
    const eda = globalThis.eda;
    if (!await bomCandidateTargetStillMatches(search.snapshot, eda)) {
      currentBomCandidateSearch = null;
      message.textContent = '工程或原理图页已变化；请重新读取后检索。';
      return;
    }
    const result = await eda.lib_Device.batchSearchDevices({
      queries: [{ wd: search.query, limit: 5, offset: search.offset }],
    });
    if (lastSnapshot !== search.snapshot || !await bomCandidateTargetStillMatches(search.snapshot, eda)) {
      currentBomCandidateSearch = null;
      message.textContent = '检索期间原理图焦点已变化；请重新读取后检索。';
      return;
    }
    const group = findBomCandidateSearchGroup(result, search.query);
    const devices = Array.isArray(group?.devices) ? group.devices : [];
    if (!devices.length) {
      if (Number.isSafeInteger(group?.total)) search.total = Math.min(search.total, group.total);
      else search.total = search.offset;
      search.hasMore = false;
      message.textContent = `嘉立创器件库没有返回更多“${search.query}”候选。`;
      return;
    }
    if (Number.isSafeInteger(group.total) && group.total >= 0) search.total = group.total;
    const added = appendBomCandidateSearchRows(devices, search);
    search.offset += devices.length;
    search.hasMore = search.offset < search.total;
    message.textContent = `已展示 ${search.seenUuids.size} 个不同器件库候选，共 ${search.total} 个命中；本页新增 ${added} 个。搜索顺序不代表兼容性或推荐结论，价格/库存仍为 unknown。`;
  } catch (error) {
    const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
    message.textContent = `嘉立创器件库分页检索失败${code}；现有候选保留。`;
  } finally {
    bomCandidateSearchRunning = false;
    searchBomCandidateButton.disabled = !snapshotIdentityIsObserved(lastSnapshot) ||
      lastSnapshot?.currentDocument?.value?.documentType !== 1 ||
      (typeof globalThis.eda?.lib_Device?.getByLcscIds !== 'function' &&
        typeof globalThis.eda?.lib_Device?.batchSearchDevices !== 'function');
    updateBomCandidatePagination();
  }
}

async function searchBomLibraryCandidate() {
  const snapshot = lastSnapshot;
  const reference = bomCandidateReferenceInput.value.trim();
  const query = bomCandidateLcscInput.value.trim();
  const message = byId('bom-candidate-message');
  if (!snapshotIdentityIsObserved(snapshot) || snapshot.currentDocument.value.documentType !== 1 ||
    (typeof globalThis.eda?.lib_Device?.getByLcscIds !== 'function' &&
      typeof globalThis.eda?.lib_Device?.batchSearchDevices !== 'function')) {
    message.textContent = '需要已读取的当前原理图页和可用的嘉立创器件库 API。';
    return;
  }
  if (!reference || query.length < 2 || query.length > 256) {
    message.textContent = '请输入成本草稿中的位号和立创 C 编号或不超过 256 字符的搜索词。';
    return;
  }
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；请先修复草稿再导入库候选。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.lines)) {
    message.textContent = '成本草稿需要包含 lines 数组。';
    return;
  }
  const matchingLines = input.lines.filter(line => line?.reference === reference);
  if (matchingLines.length !== 1) {
    message.textContent = matchingLines.length ? '位号重复，无法确定要添加候选的行。' : '成本草稿中没有此位号。';
    return;
  }
  if (bomCandidateSearchRunning) return;
  bomCandidateSearchRunning = true;
  searchBomCandidateButton.disabled = true;
  currentBomCandidateSearch = null;
  updateBomCandidatePagination();
  bomCandidateResults.replaceChildren();
  const exactLcscId = /^C[0-9]{1,12}$/i.test(query);
  const search = exactLcscId ? null : {
    snapshot, reference, query, offset: 0, total: null, hasMore: true,
    seenUuids: new Set(), seenPartNumbers: new Set(),
  };
  message.textContent = `正在嘉立创器件库中${exactLcscId ? '精确' : '按关键词'}检索 ${query}…`;
  try {
    const eda = globalThis.eda;
    if (lastSnapshot !== snapshot || !await bomCandidateTargetStillMatches(snapshot, eda)) {
      message.textContent = '工程或原理图页已变化；请重新读取后再检索。';
      return;
    }
    const result = exactLcscId
      ? await eda.lib_Device.getByLcscIds(query.toUpperCase())
      : await eda.lib_Device.batchSearchDevices({ queries: [{ wd: query, limit: 5, offset: 0 }] });
    if (lastSnapshot !== snapshot || !await bomCandidateTargetStillMatches(snapshot, eda)) {
      message.textContent = '检索期间原理图焦点已变化；候选未加入草稿。';
      return;
    }
    if (exactLcscId) {
      if (!result || typeof result !== 'object' || typeof result.uuid !== 'string' || !result.uuid ||
        typeof result.libraryUuid !== 'string' || !result.libraryUuid) {
        message.textContent = `嘉立创器件库未找到 ${query.toUpperCase()}；未修改成本草稿。`;
        return;
      }
      const footprintName = typeof result.footprint?.name === 'string' ? result.footprint.name
        : typeof result.footprintName === 'string' ? result.footprintName : null;
      const deviceName = typeof result.name === 'string' && result.name.trim() ? result.name.trim() : '器件名未提供';
      if (!addBomLibraryCandidate(reference, query.toUpperCase(), footprintName)) {
        message.textContent = `${query.toUpperCase()} 已在此位号候选中，或成本草稿已变化；没有重复添加。`;
        return;
      }
      message.textContent = `已按精确 C 编号加入候选 ${query.toUpperCase()}（${deviceName}${footprintName ? ` · 封装 ${footprintName}` : ''}）。兼容性与价格/库存/交期仍为 unknown。`;
      currentBomCandidateSearch = null;
    } else {
      const group = findBomCandidateSearchGroup(result, query);
      const devices = Array.isArray(group?.devices) ? group.devices : null;
      if (!devices?.length) {
        message.textContent = `嘉立创器件库没有返回“${query}”的候选；草稿未修改。`;
        return;
      }
      search.total = Number.isSafeInteger(group.total) && group.total >= 0 ? group.total : devices.length;
      search.offset = devices.length;
      search.hasMore = search.offset < search.total;
      currentBomCandidateSearch = search;
      const added = appendBomCandidateSearchRows(devices, search);
      message.textContent = `已展示 ${search.seenUuids.size} 个不同器件库候选，共 ${search.total} 个命中；本页新增 ${added} 个。搜索顺序不代表兼容性或推荐结论，价格/库存仍为 unknown。`;
    }
  } catch (error) {
    const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
    message.textContent = `嘉立创器件库检索失败${code}；成本草稿未修改。`;
  } finally {
    bomCandidateSearchRunning = false;
    searchBomCandidateButton.disabled = !snapshotIdentityIsObserved(lastSnapshot) ||
      lastSnapshot?.currentDocument?.value?.documentType !== 1 ||
      (typeof globalThis.eda?.lib_Device?.getByLcscIds !== 'function' &&
        typeof globalThis.eda?.lib_Device?.batchSearchDevices !== 'function');
    updateBomCandidatePagination();
  }
}

function addBomLibraryCandidate(reference, partNumber, footprintName) {
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch { return false; }
  const rows = Array.isArray(input?.lines) ? input.lines.filter(line => line?.reference === reference) : [];
  if (rows.length !== 1) return false;
  const line = rows[0];
  const candidates = Array.isArray(line.candidates) ? line.candidates : [];
  if (candidates.some(candidate => candidate?.part_number === partNumber)) return false;
  candidates.push({
    part_number: partNumber,
    ...(footprintName ? { package: footprintName } : {}),
    electrical_compatible: null,
    package_compatible: null,
    temperature_ok: null,
    power_ok: null,
    manufacturing_ok: null,
    price: { status: 'unknown', reason: 'price_not_provided' },
  });
  line.candidates = candidates;
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  return true;
}

function addBomManualCandidate() {
  const message = byId('bom-candidate-manual-message');
  const rawReference = bomCandidateReferenceInput.value;
  const reference = bomCandidateReferenceInput.value.trim();
  const rawPartNumber = bomCandidateManualPartNumberInput.value;
  const partNumber = rawPartNumber.trim();
  if (!reference || rawReference.length > 128 || !partNumber || rawPartNumber.length > 256) {
    message.textContent = '请输入成本草稿中的位号和不超过 256 字符的完整料号；未修改草稿。';
    return;
  }

  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；未添加候选。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.lines)) {
    message.textContent = '成本草稿需要包含 lines 数组；未添加候选。';
    return;
  }
  const lines = input.lines.filter(line => line?.reference === reference);
  if (lines.length !== 1) {
    message.textContent = lines.length ? '位号在成本草稿中重复；未添加候选。' : '成本草稿中没有此位号；未添加候选。';
    return;
  }
  const line = lines[0];
  const candidates = line.candidates;
  if (typeof line.original_part_number !== 'string' || !line.original_part_number.trim() ||
    line.original_part_number.length > 256 || !Array.isArray(candidates) || candidates.length >= 100) {
    message.textContent = '成本草稿该行的原始料号或候选列表无效/已达上限；未添加候选。';
    return;
  }
  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate) ||
      typeof candidate.part_number !== 'string' || !candidate.part_number.trim() || candidate.part_number.length > 256 ||
      candidate.part_number !== candidate.part_number.trim() || seen.has(candidate.part_number)) {
      message.textContent = '成本草稿候选列表格式无效或已有重复料号；未添加候选。';
      return;
    }
    seen.add(candidate.part_number);
  }
  if (line.original_part_number.trim() === partNumber || seen.has(partNumber)) {
    message.textContent = `${partNumber} 已是原始料号或现有候选；未重复添加。`;
    return;
  }

  candidates.push({
    part_number: partNumber,
    package: null,
    electrical_compatible: null,
    package_compatible: null,
    temperature_ok: null,
    power_ok: null,
    manufacturing_ok: null,
    price: { status: 'unknown', reason: 'price_not_provided' },
    stock_quantity: null,
    lead_time_days: null,
    manufacturing_difficulty: null,
  });
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  message.textContent = `已将手动料号 ${partNumber} 加入 ${reference} 的成本草稿；封装、兼容性、价格和供货事实均为 unknown，不代表嘉立创库器件，也未修改原理图。`;
}

function removeBomCostCandidate() {
  const message = byId('bom-candidate-remove-message');
  const reference = bomCandidateReferenceInput.value.trim();
  const partNumber = bomCandidateRemovePartNumberInput.value.trim();
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；候选没有移除。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || !Array.isArray(input.lines) ||
    !reference || !partNumber) {
    message.textContent = '请提供有效成本草稿、位号和候选完整料号；候选没有移除。';
    return;
  }
  const lines = input.lines.filter(line => line?.reference === reference);
  if (lines.length !== 1) {
    message.textContent = lines.length ? '位号在成本草稿中重复；候选没有移除。' : '成本草稿中没有此位号；候选没有移除。';
    return;
  }
  const line = lines[0];
  if (line.original_part_number === partNumber) {
    message.textContent = '不能移除原始料号；原始方案必须保留。';
    return;
  }
  const candidates = Array.isArray(line.candidates) ? line.candidates : [];
  const matches = candidates.filter(candidate => candidate?.part_number === partNumber);
  if (matches.length !== 1) {
    message.textContent = matches.length ? '候选料号重复，无法唯一删除。' : '成本草稿中没有此备选料号。';
    return;
  }
  line.candidates = candidates.filter(candidate => candidate !== matches[0]);
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  updateBomPriceTiersStatus();
  message.textContent = `已从 ${reference} 的成本草稿移除备选 ${partNumber}；原始料号保留，原理图未修改。`;
}

async function compareBomCandidateFootprint(reference, candidateFootprint, snapshot, statusNode) {
  statusNode.textContent = '正在读取原封装与候选封装的 Pad 定义…';
  const components = Array.isArray(snapshot.details?.components) ? snapshot.details.components : [];
  const matches = components.filter(component => component?.designator?.status === 'observed' &&
    component.designator.value === reference);
  const original = matches.length === 1 ? matches[0] : null;
  if (!original || original.footprintUuid?.status !== 'observed' ||
    original.footprintLibraryUuid?.status !== 'observed' ||
    typeof candidateFootprint?.uuid !== 'string' || typeof candidateFootprint?.libraryUuid !== 'string' ||
    typeof globalThis.eda?.lib_Footprint?.getGeometry !== 'function') {
    statusNode.textContent = 'Pad 定义对照 unknown：原封装身份、候选封装身份或几何 API 不可用。';
    return;
  }
  const eda = globalThis.eda;
  const stillMatches = async () => {
    const [project, current] = await Promise.all([
      eda?.dmt_Project?.getCurrentProjectInfo?.(),
      eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
    ]);
    return lastSnapshot === snapshot && project?.uuid === snapshot.project.value.uuid &&
      current?.uuid === snapshot.currentDocument.value.uuid && current?.documentType === 1 &&
      (!current.parentProjectUuid || current.parentProjectUuid === snapshot.project.value.uuid);
  };
  try {
    if (!await stillMatches()) {
      statusNode.textContent = 'Pad 定义对照 unknown：原理图焦点已变化。';
      return;
    }
    const [originalGeometry, candidateGeometry] = await Promise.all([
      eda.lib_Footprint.getGeometry(original.footprintUuid.value, original.footprintLibraryUuid.value),
      eda.lib_Footprint.getGeometry(candidateFootprint.uuid, candidateFootprint.libraryUuid),
    ]);
    if (!await stillMatches()) {
      statusNode.textContent = 'Pad 定义对照 unknown：读取期间原理图焦点已变化。';
      return;
    }
    const report = compareFootprintPadDefinitions({
      uuid: original.footprintUuid.value,
      libraryUuid: original.footprintLibraryUuid.value,
      geometry: originalGeometry,
    }, {
      uuid: candidateFootprint.uuid,
      libraryUuid: candidateFootprint.libraryUuid,
      geometry: candidateGeometry,
    });
    const details = report.pads.filter(row => row.status === 'mismatch')
      .map(row => `${row.padNumber ?? 'Pad 编号未知'}:${row.differingFields.join('/')}`).join('；');
    statusNode.textContent = report.status === 'match'
      ? `Pad 定义 MATCH：${report.comparedPadCount} 个唯一编号的 Pad 字段一致。仅代表已比较的焊盘定义一致，不证明完整封装、电气、温度、功耗或制造兼容。`
      : report.status === 'mismatch'
        ? `Pad 定义 MISMATCH：${details || report.reason || 'Pad 编号集合或几何字段不同'}。不自动设置候选兼容性。`
        : `Pad 定义 UNKNOWN：${report.reason || '存在字段未知或身份无法唯一匹配'}。不自动设置候选兼容性。`;
  } catch (error) {
    const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
    statusNode.textContent = `Pad 定义对照 UNKNOWN：封装库 API 读取失败${code}。`;
  }
}

function applyBomPriceFact() {
  const message = byId('bom-price-message');
  const reference = bomPriceReferenceInput.value.trim();
  const partNumber = bomPricePartNumberInput.value.trim();
  const currency = bomPriceCurrencyInput.value.trim().toUpperCase();
  const tier = Number(bomPriceTierInput.value);
  const unitPrice = bomPriceUnitInput.value.trim();
  const source = bomPriceSourceInput.value.trim();
  const updatedAt = bomPriceUpdatedInput.value.trim();
  const status = bomPriceStatusInput.value;
  const optionalQuantity = value => value === '' ? null : /^\d{1,10}$/.test(value) && Number.isSafeInteger(Number(value)) && Number(value) <= 2_000_000_000
    ? Number(value) : NaN;
  const stock = optionalQuantity(bomSupplyStockInput.value);
  const leadTime = optionalQuantity(bomSupplyLeadTimeInput.value);
  const difficultyValue = bomManufacturingDifficultyInput.value;
  const difficulty = difficultyValue === '' ? null : /^[1-5]$/.test(difficultyValue) ? Number(difficultyValue) : NaN;
  const validPrice = status === 'unknown' || (/^[A-Z]{3}$/.test(currency) && Number.isSafeInteger(tier) && tier > 0 && tier <= 2_000_000_000 &&
    /^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,8})?$/.test(unitPrice) && Boolean(source) && source.length <= 512 &&
    Boolean(updatedAt) && updatedAt.length <= 64);
  if (!reference || !partNumber || !validPrice || Number.isNaN(stock) || Number.isNaN(leadTime) || Number.isNaN(difficulty) ||
    !['observed', 'estimated', 'unknown'].includes(status)) {
    message.textContent = '请核对位号、料号、报价字段、非负整数库存/交期及 1–5 或 unknown 的制造难度。已观测或估算价格必须带币种、阶梯、单价、来源和更新时间。';
    return;
  }
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；报价没有写入。';
    return;
  }
  const lines = Array.isArray(input?.lines) ? input.lines.filter(line => line?.reference === reference) : [];
  if (lines.length !== 1) {
    message.textContent = lines.length ? '位号在成本草稿中重复；报价没有写入。' : '成本草稿中没有该位号；报价没有写入。';
    return;
  }
  const candidates = Array.isArray(lines[0].candidates) ? lines[0].candidates.filter(row => row?.part_number === partNumber) : [];
  if (candidates.length !== 1) {
    message.textContent = candidates.length ? '候选料号重复；报价没有写入。' : '成本草稿中没有该候选料号；报价没有写入。';
    return;
  }
  if (status === 'unknown') {
    candidates[0].price = { status: 'unknown', reason: 'price_not_provided' };
  } else {
    const priceFact = { status, currency, quantity: tier, unit_price: unitPrice, source, updated_at: updatedAt };
    const tiers = Array.isArray(candidates[0].price_tiers) ? candidates[0].price_tiers.slice() : [];
    const existingTierIndex = tiers.findIndex(item => item?.quantity === tier);
    if (!tiers.length && candidates[0].price?.status !== 'unknown' &&
      Number.isSafeInteger(candidates[0].price?.quantity) && candidates[0].price.quantity !== tier) {
      tiers.push(candidates[0].price);
    }
    const currencies = new Set(tiers.filter((item, index) => index !== existingTierIndex &&
      item?.status !== 'unknown' && typeof item?.currency === 'string').map(item => item.currency));
    if ([...currencies].some(existingCurrency => existingCurrency !== currency)) {
      message.textContent = '同一候选的价格阶梯必须使用同一币种；报价未写入。';
      return;
    }
    const upsertIndex = tiers.findIndex(item => item?.quantity === tier);
    if (upsertIndex >= 0) tiers[upsertIndex] = priceFact;
    else tiers.push(priceFact);
    tiers.sort((left, right) => left.quantity - right.quantity);
    candidates[0].price = priceFact;
    candidates[0].price_tiers = tiers;
  }
  if (stock !== null) candidates[0].stock_quantity = stock;
  if (leadTime !== null) candidates[0].lead_time_days = leadTime;
  candidates[0].manufacturing_difficulty = difficulty;
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  updateBomPriceTiersStatus();
  const priceText = status === 'unknown' ? '价格保持 unknown' :
    `${status === 'observed' ? '已观测' : '估算'}价格 ${unitPrice} ${currency} · 阶梯 ${tier} · 来源 ${source} · 更新 ${updatedAt}`;
  message.textContent = `${reference} · ${partNumber}：${priceText}${stock !== null ? ` · 库存 ${stock}` : ''}${leadTime !== null ? ` · 交期 ${leadTime} 天` : ''} · 制造难度（用户评估）${difficulty ?? 'unknown'}。系统未验证来源真实性，也未修改原理图。`;
}

function updateBomPriceTiersStatus() {
  const status = byId('bom-price-tiers-status');
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch { status.textContent = '成本草稿 JSON 无效；数量阶梯未知。'; return; }
  const reference = bomPriceReferenceInput.value.trim();
  const partNumber = bomPricePartNumberInput.value.trim();
  const lines = Array.isArray(input?.lines) ? input.lines.filter(line => line?.reference === reference) : [];
  const candidates = lines.length === 1 && Array.isArray(lines[0].candidates)
    ? lines[0].candidates.filter(candidate => candidate?.part_number === partNumber) : [];
  if (candidates.length !== 1) {
    status.textContent = '当前位号与料号没有唯一匹配的候选，无法显示阶梯。';
    return;
  }
  const candidate = candidates[0];
  const tiers = Array.isArray(candidate.price_tiers) ? candidate.price_tiers
    : candidate.price?.status !== 'unknown' && candidate.price ? [candidate.price] : [];
  const labels = tiers.slice(0, 10).map(item => {
    const quantity = Number.isSafeInteger(item?.quantity) ? `${item.quantity} 件起` : '阶梯数量未知';
    const price = typeof item?.unit_price === 'string' ? `${item.unit_price} ${item?.currency || '币种未知'}`
      : `unknown（${item?.reason || 'price_unknown'}）`;
    return `${quantity} ${price} · ${item?.status || 'unknown'}${item?.source ? ` · ${item.source}` : ''}${item?.updated_at ? ` · ${item.updated_at}` : ''}`;
  });
  status.textContent = tiers.length
    ? `当前候选已记录 ${tiers.length} 个价格阶梯：${labels.join('；')}${tiers.length > labels.length ? '；…' : ''}`
    : '当前候选没有已记录的价格阶梯。';
}

function removeBomPriceTier() {
  const message = byId('bom-price-message');
  const reference = bomPriceReferenceInput.value.trim();
  const partNumber = bomPricePartNumberInput.value.trim();
  const tierText = bomPriceTierInput.value;
  const tier = Number(tierText);
  if (!/^\d{1,10}$/.test(tierText) || !Number.isSafeInteger(tier) || tier < 1 || tier > 2_000_000_000) {
    message.textContent = '请输入有效的正整数采购阶梯；未删除报价。';
    return;
  }

  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；价格阶梯未删除。';
    return;
  }
  const lines = Array.isArray(input?.lines) ? input.lines.filter(line => line?.reference === reference) : [];
  if (lines.length !== 1) {
    message.textContent = lines.length ? '位号在成本草稿中重复；价格阶梯未删除。' : '成本草稿中没有此位号；价格阶梯未删除。';
    return;
  }
  const candidates = Array.isArray(lines[0].candidates)
    ? lines[0].candidates.filter(candidate => candidate?.part_number === partNumber) : [];
  if (candidates.length !== 1) {
    message.textContent = candidates.length ? '候选料号重复；价格阶梯未删除。' : '成本草稿中没有此候选料号；价格阶梯未删除。';
    return;
  }

  const candidate = candidates[0];
  const tiers = Array.isArray(candidate.price_tiers) ? candidate.price_tiers.slice()
    : candidate.price?.status !== 'unknown' && candidate.price ? [candidate.price] : [];
  const matchingIndexes = tiers.flatMap((item, index) => item?.quantity === tier ? [index] : []);
  if (matchingIndexes.length !== 1) {
    message.textContent = matchingIndexes.length
      ? '此候选的相同采购阶梯重复，无法安全删除。'
      : `此候选没有 ${tier} 件起的价格阶梯；未修改成本草稿。`;
    return;
  }

  const remaining = tiers.filter((_item, index) => index !== matchingIndexes[0]);
  if (remaining.length === 0) {
    delete candidate.price_tiers;
    candidate.price = { status: 'unknown', reason: 'price_tier_removed' };
  } else {
    candidate.price_tiers = remaining;
    if (candidate.price?.quantity === tier) candidate.price = remaining[0];
  }
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  updateBomPriceTiersStatus();
  message.textContent = remaining.length
    ? `已删除 ${reference} · ${partNumber} 的 ${tier} 件起价格阶梯；其余阶梯与供货事实已保留，未修改原理图。`
    : `已删除最后一条 ${tier} 件起价格阶梯；候选价格已设为 unknown，未修改原理图。`;
}

function currentBomCostDraftForCsv() {
  try {
    const input = JSON.parse(bomCostInput.value);
    return input && typeof input === 'object' && !Array.isArray(input) &&
      [Object.prototype, null].includes(Object.getPrototypeOf(input)) &&
      Number.isSafeInteger(input.order_quantity) && input.order_quantity > 0 &&
      Array.isArray(input.lines) && input.lines.length > 0
      ? input : null;
  } catch {
    return null;
  }
}

function updateBomCostInputCsvAvailability() {
  const input = currentBomCostDraftForCsv();
  exportBomCostInputCsvButton.disabled = input === null;
  bomCostInputExportStatus.textContent = input
    ? `当前草稿包含 ${input.lines.length} 条 BOM 行；CSV 会保留已有报价、采购阶梯和 unknown。`
    : '请输入有效的 BOM 成本 JSON，包含正整数采购数量和至少一条 BOM 行后即可导出。';
}

function exportBomCostInputCsv() {
  const input = currentBomCostDraftForCsv();
  if (!input) {
    updateBomCostInputCsvAvailability();
    return;
  }
  try {
    const csv = buildBomCostInputCsv(input);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-bom-cost-input.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    bomCostInputExportStatus.textContent = `已导出成本草稿 CSV（${blob.size} 字节，${input.lines.length} 条 BOM 行）；unknown 保持为 unknown。`;
  } catch {
    bomCostInputExportStatus.textContent = '成本草稿 CSV 导出失败；原始 JSON 草稿仍保留在上方。';
  }
}

async function importBomCostInputCsv() {
  const file = bomCostInputCsvFile.files?.[0];
  if (!file || typeof file.text !== 'function') return;
  const draftBeforeRead = bomCostInput.value;
  try {
    if (file.size > 4 * 1024 * 1024) throw new Error('bom_cost_csv_too_large');
    const input = parseBomCostInputCsv(await file.text());
    if (bomCostInput.value !== draftBeforeRead) {
      bomCostInputExportStatus.textContent = '读取文件期间成本草稿已修改；本次未覆盖，请重新导入。';
      return;
    }
    bomCostInput.value = JSON.stringify(input, null, 2);
    bomBudgetCurrencyInput.value = input.budget?.currency || 'CNY';
    bomBudgetAmountInput.value = input.budget?.amount || '';
    bomPreferredBrandsInput.value = Array.isArray(input.preferred_brands) ? input.preferred_brands.join(', ') : '';
    preferredBrandsEdited = true;
    updateBomCostInputCsvAvailability();
    updateBomPriceTiersStatus();
    bomCostInputExportStatus.textContent = `已导入 ${file.name || '成本草稿 CSV'}：${input.lines.length} 条 BOM 行。未修改原理图；导入事实由用户提供，未联网核验，unknown 保持为待补事实。`;
  } catch {
    bomCostInputExportStatus.textContent = '成本草稿 CSV 无法导入；当前成本草稿未修改。请使用 PCB-Agent 导出的 schema /1 CSV。';
  } finally {
    bomCostInputCsvFile.value = '';
  }
}

function applyBomCompatibilityFacts() {
  const message = byId('bom-compat-message');
  const reference = bomCompatibilityReferenceInput.value.trim();
  const partNumber = bomCompatibilityPartNumberInput.value.trim();
  if (!reference || !partNumber) {
    message.textContent = '请输入位号和成本草稿中的候选料号；没有修改草稿。';
    return;
  }
  const facts = Object.fromEntries(Object.entries(bomCompatibilityControls).map(([key, control]) => [
    key, control.value === 'true' ? true : control.value === 'false' ? false : null,
  ]));
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；核实结果没有写入。';
    return;
  }
  const lines = Array.isArray(input?.lines) ? input.lines.filter(line => line?.reference === reference) : [];
  if (lines.length !== 1) {
    message.textContent = lines.length ? '成本草稿中位号重复；核实结果没有写入。' : '成本草稿中没有该位号；核实结果没有写入。';
    return;
  }
  const candidates = Array.isArray(lines[0].candidates) ? lines[0].candidates.filter(candidate => candidate?.part_number === partNumber) : [];
  if (candidates.length !== 1) {
    message.textContent = candidates.length ? '成本草稿中候选料号重复；核实结果没有写入。' : '成本草稿中没有该候选料号；核实结果没有写入。';
    return;
  }
  Object.assign(candidates[0], facts);
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  const passed = Object.values(facts).filter(value => value === true).length;
  const failed = Object.values(facts).filter(value => value === false).length;
  const unknown = Object.values(facts).filter(value => value === null).length;
  message.textContent = `已记录 ${reference} · ${partNumber}：已核实通过 ${passed} 项、不通过 ${failed} 项、unknown ${unknown} 项。只有五项均为 true 时才可参与替换排序；未自动替换原理图。`;
}

function applyBomCandidateBrand() {
  const message = byId('bom-candidate-brand-message');
  const reference = bomCandidateBrandReferenceInput.value.trim();
  const partNumber = bomCandidateBrandPartNumberInput.value.trim();
  const brand = bomCandidateBrandInput.value.trim();
  if (!reference || !partNumber || brand.length > 128) {
    message.textContent = '请输入位号、候选料号和不超过 128 个字符的已核实品牌；没有修改草稿。';
    return;
  }
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    message.textContent = '成本草稿 JSON 无效；品牌没有写入。';
    return;
  }
  const lines = Array.isArray(input?.lines) ? input.lines.filter(line => line?.reference === reference) : [];
  if (lines.length !== 1) {
    message.textContent = lines.length ? '成本草稿中位号重复；品牌没有写入。' : '成本草稿中没有该位号。';
    return;
  }
  const candidates = Array.isArray(lines[0].candidates)
    ? lines[0].candidates.filter(candidate => candidate?.part_number === partNumber) : [];
  if (candidates.length !== 1) {
    message.textContent = candidates.length ? '成本草稿中候选料号重复；品牌没有写入。' : '成本草稿中没有该候选料号。';
    return;
  }
  if (brand) candidates[0].brand = brand;
  else delete candidates[0].brand;
  bomCostInput.value = JSON.stringify(input, null, 2);
  updateBomCostInputCsvAvailability();
  message.textContent = brand
    ? `已为 ${reference} · ${partNumber} 记录品牌“${brand}”；该值来自用户录入，不自动证明品牌身份。`
    : `已清除 ${reference} · ${partNumber} 的品牌记录。`;
}

async function submitBomCostTask() {
  if (refreshButton.getAttribute('aria-busy') === 'true' ||
    lastSnapshot?.currentDocument?.status !== 'observed' || lastSnapshot.currentDocument.value.documentType !== 1) {
    byId('bom-cost-message').textContent = '请先读取当前原理图页。';
    return;
  }
  let input;
  try { input = JSON.parse(bomCostInput.value); }
  catch {
    byId('bom-cost-message').textContent = 'JSON 格式错误；请检查 BOM 成本输入。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    !Number.isSafeInteger(input.order_quantity) || input.order_quantity < 1 ||
    !Array.isArray(input.lines) || input.lines.length === 0) {
    byId('bom-cost-message').textContent = '输入必须包含正整数 order_quantity 和至少一条 lines；不提供价格时应明确标记 unknown。';
    return;
  }
  const budgetAmount = bomBudgetAmountInput.value.trim();
  const budgetCurrency = bomBudgetCurrencyInput.value.trim().toUpperCase();
  if (budgetAmount) {
    if (!/^[A-Z]{3}$/.test(budgetCurrency) ||
      !/^(?:0|[1-9][0-9]{0,17})(?:\.[0-9]{1,8})?$/.test(budgetAmount)) {
      byId('bom-cost-message').textContent = '预算需要有效 ISO 4217 币种和十进制字符串金额；请修正或清空预算。';
      return;
    }
    input.budget = { currency: budgetCurrency, amount: budgetAmount };
  } else {
    delete input.budget;
  }
  const preferredBrands = parsePreferredBrands(bomPreferredBrandsInput.value);
  if (preferredBrands === null) {
    byId('bom-cost-message').textContent = '优先品牌最多 32 项，每项不超过 128 个字符；请修正后再提交。';
    return;
  }
  if (preferredBrands.length) input.preferred_brands = preferredBrands;
  else delete input.preferred_brands;
  byId('bom-cost-message').textContent = '正在重新捕获当前原理图身份并提交 BOM 成本方案…';
  try {
    const task = await modelTasks.submitInput(lastSnapshot, 'bom.cost.optimize', async () => input);
    byId('bom-cost-message').textContent = `BOM 成本任务 ${task.taskId} 已${task.status === 'succeeded' ? '完成' : '接受'}；正在自动读取方案。未修改原理图器件。`;
  } catch (error) {
    byId('bom-cost-message').textContent = error instanceof Error ? error.message : 'BOM 成本任务提交失败。';
  }
}

async function submitManufacturingCostTask() {
  if (refreshButton.getAttribute('aria-busy') === 'true' ||
    lastSnapshot?.currentDocument?.status !== 'observed' || lastSnapshot.currentDocument.value.documentType !== 3) {
    byId('manufacturing-cost-message').textContent = '请先读取当前 PCB 文档；报价比较不会从工程自动推断制造事实。';
    return;
  }
  let input;
  try { input = JSON.parse(manufacturingCostInput.value); }
  catch {
    byId('manufacturing-cost-message').textContent = 'JSON 格式错误；未提交制造报价比较任务。';
    return;
  }
  const asOf = typeof input?.as_of === 'string' ? input.as_of.trim() : '';
  const hasExplicitTimeZone = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(asOf) &&
    Number.isFinite(Date.parse(asOf));
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    !Number.isSafeInteger(input.order_quantity) || input.order_quantity < 1 || input.order_quantity > 1_000_000 ||
    !hasExplicitTimeZone || !Array.isArray(input.scenarios) ||
    input.scenarios.length < 2 || input.scenarios.length > 32 ||
    (input.smt_required !== undefined && typeof input.smt_required !== 'boolean')) {
    byId('manufacturing-cost-message').textContent = '输入需包含 1 至 1,000,000 的 order_quantity、ISO 8601 带时区的 as_of 和 2 至 32 个 scenarios；smt_required 必须为布尔值。';
    return;
  }
  byId('manufacturing-cost-message').textContent = '正在重新捕获当前 PCB 身份并提交纯计算报价比较…';
  byId('manufacturing-cost-result').textContent = '正在等待报价比较结果。';
  try {
    const task = await modelTasks.submitInput(lastSnapshot, 'manufacturing.cost.compare', async (fresh, target) => {
      if (fresh?.currentDocument?.status !== 'observed' || fresh.currentDocument.value.documentType !== 3 ||
        target?.documents?.length !== 1 || target.documents[0]?.kind !== 'pcb') {
        throw new Error('目标已不再是当前 PCB；没有提交制造报价比较任务。');
      }
      return input;
    });
    byId('manufacturing-cost-message').textContent = `制造报价比较任务 ${task.taskId} 已${task.status === 'succeeded' ? '完成' : '接受'}；只计算用户提供的 BoardSpec 与报价，不认证供应商，也没有修改 EDA。`
  } catch (error) {
    byId('manufacturing-cost-message').textContent = error instanceof Error ? error.message : '制造报价比较任务提交失败。';
  }
}

function manufacturingCostStatusText(status) {
  return status === 'observed' ? '已观测报价' : status === 'estimated' ? '用户估价' : 'unknown';
}

function renderManufacturingCostTask(active, result) {
  const message = byId('manufacturing-cost-message');
  const output = byId('manufacturing-cost-result');
  if (!result || typeof result !== 'object' || !Array.isArray(result.scenarios)) {
    message.textContent = active?.error?.code
      ? `制造报价比较失败（${active.error.code}）；没有生成结果，也没有修改 EDA。`
      : `制造报价比较状态：${taskStatusText[active?.status] || '等待操作'}；任务仅进行纯软件计算。`
    output.textContent = active?.error?.code
      ? JSON.stringify({ status: active.status, error: active.error }, null, 2)
      : '当前制造报价比较任务尚无成功结果。';
    return;
  }
  const scenarioLines = result.scenarios.map((scenario, index) => {
    const total = scenario?.total === null || scenario?.total === undefined
      ? `UNKNOWN（${scenario?.reason || '报价不完整或不适用'}）`
      : `${scenario.total} ${scenario.currency || '币种未知'}`;
    const perBoard = scenario?.per_board === null || scenario?.per_board === undefined
      ? '单板成本 UNKNOWN' : `单板 ${scenario.per_board} ${scenario.currency || '币种未知'}`;
    return `${index === 0 ? '基准' : '方案'} ${scenario?.name || '名称未知'}：${total} · ${manufacturingCostStatusText(scenario?.status)} · ${perBoard}`;
  });
  const differenceLines = Object.entries(result.differences_vs_baseline || {}).map(([name, difference]) => {
    const amount = difference?.amount === null || difference?.amount === undefined
      ? `UNKNOWN（${difference?.reason || '成本差额未知'}）`
      : `${difference.amount} ${difference.currency || '币种未知'}（负数表示较基准节省）`;
    return `${name} 相对基准：${amount} · ${manufacturingCostStatusText(difference?.status)}`;
  });
  message.textContent = [
    `已比较 ${result.scenarios.length} 个方案 · 数量 ${result.order_quantity ?? '未知'} · 截止 ${result.as_of || '时间未知'}`,
    ...scenarioLines, ...differenceLines,
    '成本差额约定：负数表示较基准节省；unknown 不作价格排序或制造承诺。',
    '报价和板规均来自用户输入，未认证供应商；没有读取 EDA 尺寸、没有修改候选或写入 EDA。',
  ].join('\n');
  output.textContent = JSON.stringify(result, null, 2);
}

function scheduleTaskAutoRefresh(state) {
  if (taskAutoRefreshTimer !== null) clearTimeout(taskAutoRefreshTimer);
  taskAutoRefreshTimer = null;
  const active = state.active;
  if (active?.taskId !== taskAutoRefreshId) {
    taskAutoRefreshId = active?.taskId ?? null;
    taskAutoRefreshCount = 0;
  }
  const needsFinalResult = active && isFinishedTask(active.status) && active.requestSha256 &&
    active.lastSequence === 0 && !active.result && !active.error;
  const needsRefresh = active && (needsFinalResult ||
    (!isFinishedTask(active.status) && active.status !== 'outcome_unknown'));
  const message = byId('task-auto-refresh-status');
  if (!needsRefresh) {
    message.textContent = active && isFinishedTask(active.status)
      ? '任务已结束，自动刷新已停止。' : '提交任务后自动读取状态；保留手动刷新入口。';
    return;
  }
  if (!kernel?.connected || state.error || state.storageError || !state.storageAvailable) {
    message.textContent = '自动刷新已停止；恢复连接或解决错误后，可手动读取任务状态。';
    return;
  }
  if (taskAutoRefreshCount >= 60) {
    message.textContent = '已完成 60 次自动查询；可继续手动读取任务状态，不会重新提交任务。';
    return;
  }
  message.textContent = '每秒自动读取任务状态，任务结束后停止；最多自动查询 60 次。';
  if (state.busy || !state.ready) return;
  const taskId = active.taskId;
  taskAutoRefreshTimer = setTimeout(() => {
    taskAutoRefreshTimer = null;
    if (modelTasks?.active?.taskId !== taskId || modelTasks.busy || !kernel?.connected) return;
    taskAutoRefreshCount += 1;
    void runTaskAction(() => modelTasks.refresh());
  }, 1000);
}

function renderRoutingIrPreview(container, result) {
  container.textContent = '';
  container.replaceChildren();
  const width = result?.board?.width_cells;
  const height = result?.board?.height_cells;
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 2 || height < 2 ||
      width > 20000 || height > 20000) {
    container.textContent = '没有可绘制的有限 PCB-IR 网格范围。';
    return { routeCount: 0, pointCount: 0 };
  }
  const routes = Array.isArray(result?.routes) ? result.routes.filter(row =>
    row?.status === 'routed' && Array.isArray(row.path)) : [];
  const pointCount = routes.reduce((sum, row) => sum + row.path.length, 0);
  if (!routes.length || !pointCount) {
    container.textContent = '当前候选没有已布网格路径可预览。';
    return { routeCount: 0, pointCount: 0 };
  }
  if (pointCount > 30000) {
    container.textContent = '路径点超过面板预览上限；完整候选仍可在结果 JSON 查看。';
    return { routeCount: 0, pointCount };
  }
  const namespace = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(namespace, 'svg');
  svg.setAttribute('viewBox', '0 0 ' + width + ' ' + height);
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', 'PCB-IR 网格中心线候选；非原生铜线');
  const background = document.createElementNS(namespace, 'rect');
  background.setAttribute('x', '0');
  background.setAttribute('y', '0');
  background.setAttribute('width', String(width));
  background.setAttribute('height', String(height));
  background.setAttribute('fill', '#f8fafc');
  background.setAttribute('stroke', '#64748b');
  background.setAttribute('stroke-width', '0.06');
  svg.append(background);
  const layerColors = new Map([['F.Cu', '#2563eb'], ['B.Cu', '#d97706']]);
  const palette = ['#059669', '#7c3aed', '#db2777', '#0891b2', '#4d7c0f'];
  const colorForLayer = layer => {
    if (layerColors.has(layer)) return layerColors.get(layer);
    const color = palette[layerColors.size % palette.length];
    layerColors.set(layer, color);
    return color;
  };
  for (const route of routes) {
    let layer = null;
    let segment = [];
    const appendSegment = () => {
      if (segment.length < 2) return;
      const line = document.createElementNS(namespace, 'polyline');
      line.setAttribute('points', segment.map(point => point.x + ',' + (height - 1 - point.y)).join(' '));
      line.setAttribute('fill', 'none');
      line.setAttribute('stroke', colorForLayer(layer));
      line.setAttribute('stroke-width', '0.12');
      line.setAttribute('stroke-linecap', 'round');
      line.setAttribute('stroke-linejoin', 'round');
      svg.append(line);
    };
    for (const point of route.path) {
      if (!Number.isSafeInteger(point?.x) || !Number.isSafeInteger(point?.y) ||
          point.x < 0 || point.x >= width || point.y < 0 || point.y >= height ||
          typeof point.layer !== 'string' || !point.layer) {
        segment = [];
        layer = null;
        continue;
      }
      if (point.layer !== layer) {
        appendSegment();
        segment = [];
        layer = point.layer;
      }
      segment.push(point);
    }
    appendSegment();
  }
  container.append(svg);
  return { routeCount: routes.length, pointCount };
}

function routingCopperVerificationState(result) {
  const verification = result?.copper_connectivity_verification;
  const ratlineOnly = result?.routing_scope === 'native_ratline_pairs';
  const expected = ratlineOnly ? result?.ratline_pair_count : verification?.expected_net_count;
  const checked = ratlineOnly ? verification?.checked_pair_count : verification?.checked_net_count;
  const rows = ratlineOnly ? verification?.pairs : verification?.per_net;
  const schema = ratlineOnly
    ? 'pcb-agent-selected-pair-copper-verification/1' : 'pcb-agent-board-copper-verification/1';
  const scope = ratlineOnly
    ? 'selected_ratline_endpoint_pairs_only' : 'all_captured_board_nets';
  const capturedNetCount = lastSnapshot?.statistics?.nets?.status === 'observed'
    ? lastSnapshot.statistics.nets.value?.count : null;
  const pairById = ratlineOnly && Array.isArray(result?.ratline_pair_provenance)
    ? new Map(result.ratline_pair_provenance.map(pair => [pair?.ratline_id, pair])) : null;
  const verifiedPairById = ratlineOnly && Array.isArray(rows)
    ? new Map(rows.map(pair => [pair?.ratline_id, pair])) : null;
  const nativeNetNames = capturedNativeNetNames(lastSnapshot);
  const rowsMatchScope = Array.isArray(rows) && rows.length === expected &&
    (ratlineOnly
      ? verification?.expected_pair_count === expected && pairById?.size === expected &&
        verifiedPairById?.size === expected && [...pairById].every(([ratlineId, pair]) => {
        const row = verifiedPairById.get(ratlineId);
        return row?.status === 'pass' && row.scope === 'selected_ratline_pair' &&
          row.endpoint_connected === true && row.candidate_route_used === true &&
          row.net_id === pair.net_id && row.start_pad_id === pair.start_pad_id &&
          row.end_pad_id === pair.end_pad_id;
      })
      : rows.every(row => row?.status === 'pass' && typeof row.net_id === 'string' && row.net_id.length > 0) &&
        new Set(rows.map(row => row.net_id)).size === expected && nativeNetNames.size === expected &&
        rows.every(row => typeof nativeNetNames.get(row.net_id) === 'string'));
  const passed = verification?.schema === schema && verification?.scope === scope &&
    verification.status === 'pass' && Number.isSafeInteger(expected) && expected > 0 &&
    Number.isSafeInteger(checked) && checked === expected && rowsMatchScope &&
    verification.eda_access === false &&
    verification.design_writes === 0 && (!ratlineOnly
      ? verification.native_drc === 'not_performed' && expected === capturedNetCount
      : verification.native_drc === 'not_performed' && verification.whole_net_connectivity === 'not_proven' &&
        expected === result?.ratline_pair_provenance?.length);
  return { passed, ratlineOnly, status: passed ? 'pass'
    : verification?.status === 'pass' ? 'incomplete' : verification?.status || 'unknown',
    checked: Number.isSafeInteger(checked) ? checked : null,
    expected: Number.isSafeInteger(expected) ? expected : null };
}

function hasVerifiedRoutingRetrySelection(result, ratlineOnly = false) {
  const retryMetadata = result?.grid_retry;
  const pitches = retryMetadata?.candidate_grid_pitch_mm;
  const trials = retryMetadata?.trials;
  const index = retryMetadata?.selected_trial_index;
  const trial = Number.isSafeInteger(index) && Array.isArray(trials) ? trials[index] : null;
  const selected = trial?.result;
  const selectedStatus = ratlineOnly ? 'partial_candidate' : 'candidate';
  const selectionIsVerified = Array.isArray(pitches) && pitches.length > 0 && pitches.length <= 3 &&
    Array.isArray(trials) && trials.length === pitches.length &&
    Number.isSafeInteger(index) && index >= 0 && index < pitches.length &&
    Array.isArray(result?.grid_pitch_mm_candidates) && result.grid_pitch_mm_candidates.length === pitches.length &&
    result.grid_pitch_mm_candidates.every((pitch, pitchIndex) => pitch === pitches[pitchIndex]) &&
    result.selected_trial_index === index && result.selected_grid_pitch_mm === pitches[index] &&
    result.status === selectedStatus && result.candidate_only === true && result.eda_written === false &&
    result.drc_verified === false && result.independent_grid_verification === 'pass' &&
    result.board?.grid_pitch_mm === pitches[index] && result.grid_transform?.pitch_mm === pitches[index] &&
    (ratlineOnly ? result.routing_scope === 'native_ratline_pairs' : result.routing_scope !== 'native_ratline_pairs') &&
    typeof retryMetadata.selected_grid_pitch_mm === 'string' &&
    retryMetadata.selected_grid_pitch_mm === pitches[index] &&
    retryMetadata.selection_status === (ratlineOnly
      ? 'verified_ratline_pair_candidate_selected' : 'verified_candidate_selected') &&
    trial?.trial_index === index && trial.eligible === true &&
    trial.grid_pitch_mm === pitches[index] &&
    trial.fresh_problem === true && trial.fresh_router_state === true &&
    trial.independent_grid_verification === 'pass' && trial.status === selectedStatus &&
    trial.complete === !ratlineOnly && selected?.status === selectedStatus && selected.candidate_only === true &&
    selected.eda_written === false && selected.drc_verified === false &&
    selected.independent_grid_verification === 'pass' && selected.board?.grid_pitch_mm === pitches[index] &&
    selected.grid_transform?.pitch_mm === pitches[index] && Array.isArray(selected.routes) && selected.routes.length > 0 &&
    selected.routes.every(route => route?.status === 'routed');
  if (!selectionIsVerified || !Array.isArray(result.routes) || !Array.isArray(selected.candidate_operations) ||
    !Array.isArray(result.candidate_operations)) return false;
  try {
    if (canonicalJson(selected.routes) !== canonicalJson(result.routes) ||
      canonicalJson(selected.candidate_operations) !== canonicalJson(result.candidate_operations) ||
      canonicalJson(selected.copper_connectivity_verification) !==
        canonicalJson(result.copper_connectivity_verification)) return false;
    if (ratlineOnly && (canonicalJson(selected.ratline_pair_provenance) !==
      canonicalJson(result.ratline_pair_provenance) || canonicalJson(selected.ratline_capture_provenance) !==
      canonicalJson(result.ratline_capture_provenance))) return false;
  } catch {
    return false;
  }
  return true;
}

function routingRetryQualitySummary(retryMetadata) {
  const index = retryMetadata?.selected_trial_index;
  const trial = Number.isSafeInteger(index) && Array.isArray(retryMetadata.trials)
    ? retryMetadata.trials[index] : null;
  const routes = trial?.result?.routes;
  if (trial?.eligible !== true || trial.independent_grid_verification !== 'pass' ||
    !Array.isArray(routes) || routes.length === 0) return null;
  let viaCount = 0;
  let bendCount = 0;
  let lengthMm = 0;
  for (const route of routes) {
    const cost = route?.cost;
    if (route?.status !== 'routed' || !cost ||
      !Number.isSafeInteger(cost.via_count) || cost.via_count < 0 ||
      !Number.isSafeInteger(cost.bend_count) || cost.bend_count < 0 ||
      typeof cost.length_mm_estimate !== 'string' ||
      !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cost.length_mm_estimate)) return null;
    const routeLength = Number(cost.length_mm_estimate);
    if (!Number.isFinite(routeLength) || routeLength < 0) return null;
    viaCount += cost.via_count;
    bendCount += cost.bend_count;
    lengthMm += routeLength;
    if (!Number.isSafeInteger(viaCount) || !Number.isSafeInteger(bendCount) ||
      !Number.isFinite(lengthMm)) return null;
  }
  return '过孔 ' + viaCount + ' · 线长 ' + lengthMm.toFixed(3) + ' mm · 转弯 ' + bendCount;
}

function routingObjectiveQuality(result) {
  const labels = { balanced: '平衡', shorter_planar_path: '短路径优先' };
  const profile = result?.routing_objective?.profile;
  const expectedPlanarCost = profile === 'balanced' ? 1 : profile === 'shorter_planar_path' ? 4 : null;
  if (!expectedPlanarCost || result.routing_objective.planar_cost !== expectedPlanarCost ||
      !Array.isArray(result.routes)) return null;
  let lengthMm = 0;
  let viaCount = 0;
  let measuredCount = 0;
  for (const route of result.routes) {
    if (!['routed', 'congested'].includes(route?.status)) continue;
    const cost = route.cost;
    if (!cost || !Number.isSafeInteger(cost.via_count) || cost.via_count < 0 ||
        typeof cost.length_mm_estimate !== 'string' ||
        !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(cost.length_mm_estimate)) return null;
    const routeLength = Number(cost.length_mm_estimate);
    if (!Number.isFinite(routeLength)) return null;
    lengthMm += routeLength;
    viaCount += cost.via_count;
    measuredCount += 1;
  }
  return { profile, label: labels[profile], lengthMm: lengthMm.toFixed(3), viaCount,
    measuredCount, totalCount: result.routes.length, status: result.status,
    verification: result.independent_grid_verification || 'unknown' };
}

function routingObjectiveQualityText(summary) {
  return summary.label + '：' + summary.lengthMm + ' mm · 估算过孔 ' + summary.viaCount + ' · 路线估算 ' +
    summary.measuredCount + '/' + summary.totalCount + ' 条（' + summary.status +
    ' · 网格复核 ' + summary.verification + '）';
}

export function formatRoutingObjectiveComparison(balanced, shorter, currentProfile) {
  const currentLabel = currentProfile === 'shorter_planar_path' ? '短路径优先' : '平衡';
  if (balanced && shorter) {
    return '同一 PCB 捕获、网格与规则的软件估算：' + routingObjectiveQualityText(balanced) + '；' +
      routingObjectiveQualityText(shorter) + '。当前候选：' + currentLabel +
      '。只有最新任务结果可用于生成写回计划；两种估算都不是原生 DRC/制造结论。';
  }
  const current = currentProfile === 'shorter_planar_path' ? shorter : balanced;
  return current
    ? '当前候选：' + routingObjectiveQualityText(current) +
      '。切换另一策略并重新运行可对比同一输入；写回计划只使用最新候选，且仍需独立验证、授权与原生 DRC。'
    : '当前策略没有可比较的候选估算；修复规则或输入后重新运行，写回计划仍只绑定最新成功候选。';
}

function renderRoutingObjectiveComparison(result, active) {
  const status = byId('routing-ir-objective-summary');
  const summary = routingObjectiveQuality(result);
  const context = routingObjectiveRunContextByTaskId.get(active?.taskId);
  const targetSha = active?.target?.target_sha256;
  if (!summary) {
    status.textContent = '当前候选没有可比较的策略/长度/via 元数据；重新运行策略候选可生成当前捕获摘要。写回计划仍只绑定最新任务。';
    return;
  }
  if (!targetSha || targetSha !== lastSnapshotTarget?.target_sha256) {
    status.textContent = '当前路线估算绑定旧 PCB 捕获，已失效；请重新捕获后再比较策略。';
    return;
  }
  if (!context || context.profile !== summary.profile) {
    status.textContent = '当前任务估算：' + routingObjectiveQualityText(summary) +
      '。此任务没有同一输入的另一策略比较记录；选择策略并重新运行后，计划只使用最新任务候选。';
    return;
  }
  if (routingObjectiveTargetSha !== targetSha) {
    routingObjectiveTargetSha = targetSha;
    routingObjectiveComparisonsByContext.clear();
  }
  const comparison = routingObjectiveComparisonsByContext.get(context.contextSha) || new Map();
  comparison.set(summary.profile, summary);
  routingObjectiveComparisonsByContext.set(context.contextSha, comparison);
  while (routingObjectiveComparisonsByContext.size > 8) {
    routingObjectiveComparisonsByContext.delete(routingObjectiveComparisonsByContext.keys().next().value);
  }
  const balanced = comparison.get('balanced');
  const shorter = comparison.get('shorter_planar_path');
  status.textContent = formatRoutingObjectiveComparison(balanced, shorter, summary.profile);
}

function differentialPairQualitySummary(verification) {
  if (verification?.scope !== 'software_grid_centerline_spacing_only' ||
    !Number.isSafeInteger(verification.pair_count) ||
    !Array.isArray(verification.pairs) || verification.pairs.length !== verification.pair_count ||
    verification.pair_count < 1) return '';
  let maximumSkew = 0;
  let perLegViaTotal = 0;
  let maximumBendsPerLeg = 0;
  let observedPairCount = 0;
  let unknownPairCount = 0;
  let notRoutedPairCount = 0;
  for (const pair of verification.pairs) {
    if (pair?.scope !== 'software_grid_estimate_only') return '';
    if (pair.status === 'unknown') {
      unknownPairCount += 1;
      continue;
    }
    if (pair.status === 'not_routed') {
      notRoutedPairCount += 1;
      continue;
    }
    if (pair.status !== 'observed' ||
      typeof pair.length_skew_mm_estimate !== 'string' ||
      !/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(pair.length_skew_mm_estimate) ||
      !Number.isSafeInteger(pair.via_count_per_leg) || pair.via_count_per_leg < 0 ||
      !Number.isSafeInteger(pair.bend_count_per_leg) || pair.bend_count_per_leg < 0) return '';
    const skew = Number(pair.length_skew_mm_estimate);
    if (!Number.isFinite(skew)) return '';
    maximumSkew = Math.max(maximumSkew, skew);
    perLegViaTotal += pair.via_count_per_leg;
    maximumBendsPerLeg = Math.max(maximumBendsPerLeg, pair.bend_count_per_leg);
    if (!Number.isSafeInteger(perLegViaTotal)) return '';
    observedPairCount += 1;
  }
  const statusSummary = ' · 差分对估算状态：可用 ' + observedPairCount + '/' +
    verification.pair_count + ' 对、未知 ' + unknownPairCount + ' 对、未布通 ' + notRoutedPairCount + ' 对';
  if (observedPairCount === 0) return statusSummary + ' · 无可用软件网格估算';
  return statusSummary + ' · 已观测对中两腿偏斜估算最大≈' + maximumSkew.toFixed(3) +
    ' mm · 已观测对每腿过孔数总和 ' + perLegViaTotal + ' · 每腿最多转弯 ' +
    maximumBendsPerLeg + ' · 非阻抗或原生差分 DRC 结果';
}

function autodesignPreviewMetricText(value, integer = false) {
  if (integer) return Number.isSafeInteger(value) && value >= 0 ? String(value) : '未知';
  return typeof value === 'string' && value.length <= 64 && /^\d+(?:\.\d+)?$/.test(value)
    ? value : typeof value === 'number' && Number.isFinite(value) && value >= 0 ? String(value) : '未知';
}

function updateAutodesignPreviewCandidateSummary(result, candidateId) {
  const candidate = result?.candidates?.find(row => row?.placement_candidate_id === candidateId) ||
    (result?.selected?.placement_candidate_id === candidateId ? result.selected : null);
  if (!candidate || typeof candidateId !== 'string') {
    byId('autodesign-preview-candidate-summary').textContent = '候选检查：当前没有可检查的候选。预览选择不更改写回目标。';
    return;
  }
  const eligible = candidate.eligible === true ? '通过' : candidate.eligible === false ? '未通过' : '未知';
  const verification = candidate.routing?.independent_verification?.status ||
    candidate.independent_verification?.status || 'unknown';
  const verificationText = verification === 'pass' ? '通过' : verification === 'fail' ? '失败' : '未知';
  const role = result?.selection?.policy === 'repair_proposal_preview/1' ? '修复提案只读预览'
    : result?.selection?.policy === 'user_confirmed_repair_preview/1' ? '用户采纳候选'
      : candidateId === result?.selected?.placement_candidate_id ? '算法默认候选' : '备选只读预览';
  const scopeNote = result?.selection?.policy === 'repair_proposal_preview/1'
    ? '修复提案只供查看；当前候选和写回目标未改变。'
    : result?.selection?.policy === 'user_confirmed_repair_preview/1'
      ? '用户已选择为当前软件审核候选；未写入 EDA，不代表原生 DRC。'
      : '只读查看，不替换算法选择或写回目标；不代表原生 DRC。';
  byId('autodesign-preview-candidate-summary').textContent =
    `${role} ${candidateId.slice(0, 12)}… · 资格 ${eligible} · 独立网格复核 ${verificationText} · ` +
    `估算线长 ${autodesignPreviewMetricText(candidate.routing?.summary?.length_mm_estimate)} mm · ` +
    `过孔 ${autodesignPreviewMetricText(candidate.routing?.summary?.via_count, true)} · ` +
    `转弯 ${autodesignPreviewMetricText(candidate.routing?.summary?.bend_count, true)}。` +
    scopeNote;
}

function renderAutodesignCandidatePreview(result) {
  if (result !== autodesignPreviewResult) {
    autodesignPreviewResult = result;
    previewedAutodesignCandidateId = result?.selected?.placement_candidate_id || null;
  }
  updateAutodesignPreviewCandidateSummary(result, previewedAutodesignCandidateId);
  return renderAutodesignPreview(byId('autodesign-preview'), result, candidateId => {
    previewedAutodesignCandidateId = candidateId;
    const candidate = result?.candidates?.find(row => row?.placement_candidate_id === candidateId);
    updateAutodesignPreviewCandidateSummary(result, candidateId);
    const independentlyVerified = candidate?.eligible === true &&
      candidate.routing?.independent_verification?.status === 'pass';
    byId('autodesign-preview-source').textContent = independentlyVerified
      ? `当前只读预览候选 ${candidateId.slice(0, 12)}…；未更改写回候选。可重新计算并复核后再审核。`
      : `当前只读预览候选 ${candidateId.slice(0, 12)}…；未通过独立资格，不能作为重算或写回候选。`;
    byId('autodesign-preview-recompute-status').textContent = independentlyVerified
      ? '将按当前输入与捕获重新运行布局、布线及独立网格复核；只提交重算结果，不提交预览图元。'
      : '该候选未通过独立网格复核；重算入口保持关闭。';
    updateDesignApplyControls();
  });
}

function repairCandidateFor(active, feedback, row) {
  if (row?.result_promoted === true && feedback?.selected_repair_id === row.repair_id) {
    return active?.result?.selected || null;
  }
  return row?.result?.selected || null;
}

function repairCandidateById(result, candidateId) {
  if (!result || typeof candidateId !== 'string') return null;
  const rows = Array.isArray(result.candidates) ? result.candidates : [];
  return rows.find(row => row?.placement_candidate_id === candidateId || row?.candidate_id === candidateId) ||
    ((result.selected?.placement_candidate_id === candidateId || result.selected?.candidate_id === candidateId)
      ? result.selected : null);
}

function repairChangeScope(changes) {
  if (!changes || typeof changes !== 'object' || Array.isArray(changes)) return null;
  const entries = Object.entries(changes);
  if (entries.length !== 1) return null;
  const [field, change] = entries[0];
  if (!change || typeof change !== 'object' || Array.isArray(change)) return null;
  if (field === 'placement.functional_groups' && change.action === 'append' &&
    change.group && typeof change.group === 'object' && Array.isArray(change.group.components) &&
    change.group.components.every(value => typeof value === 'string')) {
    return { field, action: 'append', component_references: [...change.group.components], count: change.group.components.length };
  }
  if (field === 'placement.objectives' && change.action === 'set' &&
    change.weights && typeof change.weights.net_weight === 'string' &&
    typeof change.previous_net_weight === 'string') {
    return { field, action: 'set', previous_net_weight: change.previous_net_weight,
      net_weight: change.weights.net_weight };
  }
  if (field === 'placement.nets' && change.action === 'set_affected_net_weights' && Array.isArray(change.weights) &&
    change.weights.every(row => row && typeof row === 'object' && typeof row.previous_weight === 'string' &&
      typeof row.weight === 'string')) {
    return { field, action: 'set_affected_net_weights', affected_net_count: change.weights.length,
      previous_weights: change.weights.map(row => row.previous_weight), weights: change.weights.map(row => row.weight) };
  }
  return null;
}

function repairCandidateStatus(candidate) {
  const eligible = candidate?.eligible === true ? 'pass' : candidate?.eligible === false ? 'fail' : 'unknown';
  const verification = candidate?.routing?.independent_verification?.status;
  return {
    candidate_id: candidate?.placement_candidate_id || candidate?.candidate_id || null,
    eligibility: eligible,
    independent_grid_verification: ['pass', 'fail', 'unknown'].includes(verification) ? verification : 'unknown',
    estimated_length_mm: candidate?.routing?.summary?.length_mm_estimate ?? null,
    estimated_vias: Number.isSafeInteger(candidate?.routing?.summary?.via_count) ? candidate.routing.summary.via_count : null,
  };
}

const DESIGN_REPAIR_SOFT_PLACEMENT_FIELDS = new Set(['functional_groups', 'objectives', 'nets']);

function validDesignRepairRerunPatch(patch) {
  if (patch?.schema !== 'pcb-agent-design-repair-rerun-patch/1' || patch.status !== 'available' ||
    patch.hard_constraints_preserved !== true || !patch.placement || typeof patch.placement !== 'object' ||
    Array.isArray(patch.placement)) return false;
  const fields = Object.keys(patch.placement).sort();
  return fields.length > 0 && fields.every(field => DESIGN_REPAIR_SOFT_PLACEMENT_FIELDS.has(field)) &&
    Array.isArray(patch.changed_fields) && JSON.stringify(patch.changed_fields) ===
      JSON.stringify(fields.map(field => 'placement.' + field));
}

export function applyDesignRepairRerunPatch(baseInput, patch) {
  if (!baseInput || typeof baseInput !== 'object' || Array.isArray(baseInput) ||
    !baseInput.placement || typeof baseInput.placement !== 'object' || Array.isArray(baseInput.placement) ||
    !validDesignRepairRerunPatch(patch)) return { status: 'unavailable', reason: 'repair_rerun_patch_invalid' };
  const input = JSON.parse(JSON.stringify(baseInput));
  const hardInput = value => {
    const copy = JSON.parse(JSON.stringify(value));
    for (const field of DESIGN_REPAIR_SOFT_PLACEMENT_FIELDS) delete copy.placement?.[field];
    return copy;
  };
  const before = canonicalJson(hardInput(input));
  for (const [field, value] of Object.entries(patch.placement)) input.placement[field] = value;
  if (canonicalJson(hardInput(input)) !== before) {
    return { status: 'unavailable', reason: 'repair_rerun_patch_changed_hard_input' };
  }
  return { status: 'ready', input, changed_fields: [...patch.changed_fields], hard_constraints_preserved: true };
}

export function assessRepairRecomputeOutcome({ context, active, result, currentTarget } = {}) {
  const bindingValid = context?.schema === 'pcb-agent-repair-recompute/1' &&
    context.hardConstraintsPreserved === true && context.resultTaskId === active?.taskId &&
    active?.taskType === 'design.autoplan' && active.status === 'succeeded' &&
    context.targetSha256 === active.target?.target_sha256 && context.targetSha256 === currentTarget?.target_sha256 &&
    typeof context.sourceInputSha256 === 'string' && /^[0-9a-f]{64}$/.test(context.sourceInputSha256) &&
    typeof context.resultInputSha256 === 'string' && /^[0-9a-f]{64}$/.test(context.resultInputSha256) &&
    context.resultInputSha256 === active.inputSha256 &&
    typeof context.patchSha256 === 'string' && /^[0-9a-f]{64}$/.test(context.patchSha256) &&
    typeof context.requestedCandidateId === 'string' && context.requestedCandidateId.length > 0 &&
    Array.isArray(context.changedFields) && context.changedFields.length > 0 &&
    context.changedFields.every(field => ['placement.functional_groups', 'placement.objectives', 'placement.nets'].includes(field));
  if (!bindingValid) return { verified: false, reason: 'repair_recompute_binding_mismatch' };
  const selected = result?.selected;
  if (result?.schema !== 'pcb-agent-autodesign/1' || result.candidate_only !== true || result.eda_written !== false ||
    selected?.eligible !== true || selected.routing?.independent_verification?.status !== 'pass' ||
    result.candidate_reselection?.status !== 'recomputed_verified_candidate_selected' ||
    result.candidate_reselection?.requested_candidate_id !== context.requestedCandidateId ||
    result.candidate_reselection?.selected_candidate_id !== selected?.placement_candidate_id ||
    selected?.placement_candidate_id !== context.requestedCandidateId ||
    result.candidate_reselection?.independent_verification !== 'pass' || result.candidate_reselection?.eda_written !== false) {
    return { verified: false, reason: 'repair_recompute_result_not_verified' };
  }
  return { verified: true, reason: null };
}

export function buildDesignRepairProposalPreview({ active, feedback, repairId, currentTarget,
  sourceInput = autodesignInputsByTaskId.get(active?.taskId)?.input } = {}) {
  if (active?.taskType !== 'design.autoplan' || active.status !== 'succeeded' ||
    typeof active.taskId !== 'string' || !active.taskId ||
    typeof active.target?.target_sha256 !== 'string' ||
    active.target.target_sha256 !== currentTarget?.target_sha256 ||
    !['pcb-agent-autodesign-repair-feedback/1', 'pcb-agent-autodesign-repair-feedback/2'].includes(feedback?.schema) ||
    !Array.isArray(feedback.repairs)) {
    return { status: 'unavailable', reason: 'repair_preview_target_or_result_unavailable' };
  }
  const matchingRows = feedback.repairs.filter(row => row?.repair_id === repairId);
  if (matchingRows.length !== 1) return { status: 'unavailable', reason: 'repair_preview_id_missing_or_ambiguous' };
  const row = matchingRows[0];
  const candidate = repairCandidateFor(active, feedback, row);
  const candidateId = candidate?.placement_candidate_id || candidate?.candidate_id;
  const changeScope = repairChangeScope(row.changes);
  const baselineResult = feedback.baseline && typeof feedback.baseline === 'object' ? feedback.baseline : active.result;
  const beforeCandidate = typeof row.source_candidate_id === 'string'
    ? repairCandidateById(baselineResult, row.source_candidate_id) : baselineResult?.selected || null;
  const before = repairCandidateStatus(beforeCandidate);
  const after = repairCandidateStatus(candidate);
  const rerunPatchAvailable = feedback.schema === 'pcb-agent-autodesign-repair-feedback/2' &&
    validDesignRepairRerunPatch(row.rerun_patch);
  const rerunInput = rerunPatchAvailable ? applyDesignRepairRerunPatch(sourceInput, row.rerun_patch) : null;
  const rerunInputBound = rerunInput?.status === 'ready' && typeof active.inputSha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(active.inputSha256);
  const categories = Array.isArray(row.classification) ? row.classification.filter(value => typeof value === 'string') : [];
  const categoryLabels = {
    unrouted_nets: '未布网络', pad_contact: 'Pad 端点接触/焊盘连接',
    obstacle_clearance: '障碍间距', net_clearance: '网络间距/交叉',
    via_constraint: '过孔/层转换', congestion: '拥塞', route_integrity: '路径完整性',
    no_feasible_route: '无可行路线',
  };
  const summary = {
    status: 'read_only_repair_proposal_preview',
    evidence_scope: 'software_routing_feedback_and_independent_grid_only',
    repair_id: row.repair_id,
    source_candidate_id: row.source_candidate_id || null,
    triggering_issues: categories.map(value => categoryLabels[value] || '未映射问题'),
    affected_net_count: Array.isArray(row.affected_net_ids) ? row.affected_net_ids.length : null,
    movable_component_count: Array.isArray(row.movable_components) ? row.movable_components.length : null,
    strategy: typeof row.strategy === 'string' ? row.strategy : 'unknown',
    strategy_reason: typeof row.strategy_reason === 'string' ? row.strategy_reason : 'unknown',
    change_scope: changeScope || 'unknown_or_unsupported_change_scope',
    rerun_patch_available: rerunPatchAvailable,
    rerun_patch_fields: rerunPatchAvailable ? [...row.rerun_patch.changed_fields] : [],
    rerun_input_bound: rerunInputBound,
    source_input_sha256: rerunInputBound ? active.inputSha256 : null,
    source_candidate_match: typeof row.source_candidate_id === 'string' && before.candidate_id === row.source_candidate_id,
    hard_constraints_preserved: row.hard_constraints_preserved === true,
    before,
    after,
    native_drc: 'not_performed',
    eda_written: false,
  };
  const adoptable = row.accepted === true && row.hard_constraints_preserved === true && Boolean(changeScope) &&
    summary.source_candidate_match && before.independent_grid_verification !== 'unknown' &&
    rerunPatchAvailable && rerunInputBound &&
    typeof candidateId === 'string' && candidate.eligible === true &&
    candidate.routing?.independent_verification?.status === 'pass';
  return { status: 'ready', taskId: active.taskId, targetSha256: active.target.target_sha256,
    repairId: row.repair_id, candidateId: typeof candidateId === 'string' ? candidateId : null,
    candidate, beforeCandidate, rerunPatch: rerunPatchAvailable ? row.rerun_patch : null,
    rerunInputReady: rerunInputBound, rerunInputSha256: rerunInputBound ? active.inputSha256 : null,
    summary, adoptable };
}

export function isDesignRepairProposalPreviewCurrent(preview, active, feedback, currentTarget,
  sourceInput = autodesignInputsByTaskId.get(active?.taskId)?.input) {
  if (!preview || preview.status !== 'ready' || active?.taskType !== 'design.autoplan' ||
    active.status !== 'succeeded' || active.taskId !== preview.taskId ||
    active.target?.target_sha256 !== preview.targetSha256 ||
    currentTarget?.target_sha256 !== preview.targetSha256 ||
    !['pcb-agent-autodesign-repair-feedback/1', 'pcb-agent-autodesign-repair-feedback/2'].includes(feedback?.schema) ||
    !Array.isArray(feedback.repairs)) return false;
  const sourceRecord = autodesignInputsByTaskId.get(active.taskId);
  if (sourceRecord && (sourceRecord.inputSha256 !== active.inputSha256 || canonicalJson(sourceRecord.input) !== canonicalJson(sourceInput))) {
    return false;
  }
  const current = buildDesignRepairProposalPreview({ active, feedback, repairId: preview.repairId, currentTarget, sourceInput });
  return current.status === 'ready' && current.candidateId === preview.candidateId &&
    current.adoptable === preview.adoptable && JSON.stringify(current.summary) === JSON.stringify(preview.summary) &&
    canonicalJson(current.rerunPatch) === canonicalJson(preview.rerunPatch) &&
    current.rerunInputReady === preview.rerunInputReady && current.rerunInputSha256 === preview.rerunInputSha256;
}

export function resultWithAdoptedRepairCandidate(result, preview) {
  if (!result || preview?.status !== 'ready' || preview.adoptable !== true || preview.rerunInputReady !== true ||
    !preview.candidate || (preview.candidate.placement_candidate_id || preview.candidate.candidate_id) !== preview.candidateId) return null;
  const candidate = preview.candidate;
  const candidateById = new Map();
  for (const row of Array.isArray(result.candidates) ? result.candidates : []) {
    const identity = row?.placement_candidate_id || row?.candidate_id;
    if (typeof identity === 'string' && identity !== preview.candidateId) candidateById.set(identity, row);
  }
  if (preview.beforeCandidate) {
    const identity = preview.beforeCandidate.placement_candidate_id || preview.beforeCandidate.candidate_id;
    if (typeof identity === 'string') candidateById.set(identity, preview.beforeCandidate);
  }
  candidateById.set(preview.candidateId, candidate);
  return { ...result, candidates: [...candidateById.values()], selected: candidate, eda_written: false, design_writes: 0, chosen: {
    layout_candidate_id: preview.candidateId,
    routing_status: candidate.routing?.status || 'routed',
    independent_verification_status: candidate.routing?.independent_verification?.status || 'unknown',
  }, selection: {
    policy: 'user_confirmed_repair_preview/1', repair_id: preview.repairId,
    selected_candidate_id: preview.candidateId, source_candidate_id: preview.summary.source_candidate_id,
    source_input_sha256: preview.rerunInputSha256,
    evidence_scope: preview.summary.evidence_scope, rerun_patch_fields: preview.summary.rerun_patch_fields,
    hard_constraints_preserved: preview.summary.hard_constraints_preserved,
    eda_written: false, native_drc: 'not_performed',
  } };
}

function clearDesignRepairPreview(message = '修复预览已清除；请重新选择当前任务的提案。') {
  currentDesignRepairPreview = null;
  acceptDesignRepairPreviewButton.disabled = true;
  designRepairPreviewOutput.textContent = message;
}

function resetDesignRepairProposalState(message = '修复预览：尚未选择提案。预览只检查软件候选，不写入 EDA，也不是原生 DRC 结果。') {
  currentDesignRepairPreview = null;
  currentDesignRepairAdoption = null;
  designRepairProposalSelect.replaceChildren();
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = '尚无当前捕获的修复提案';
  designRepairProposalSelect.append(placeholder);
  designRepairProposalSelect.value = '';
  designRepairProposalSelect.disabled = true;
  retryDesignRepairButton.disabled = true;
  acceptDesignRepairPreviewButton.disabled = true;
  designRepairPreviewOutput.textContent = message;
}

function syncDesignRepairProposalOptions(active, feedback, targetCurrent) {
  const selectedValue = designRepairProposalSelect.value;
  const uniqueIds = new Set();
  const rows = targetCurrent && active?.taskId === currentAutodesignResultTaskId &&
    Array.isArray(feedback?.repairs) ? feedback.repairs.filter(row => {
      if (typeof row?.repair_id !== 'string' || !row.repair_id || uniqueIds.has(row.repair_id)) return false;
      uniqueIds.add(row.repair_id);
      return true;
    }) : [];
  const options = [];
  const placeholder = document.createElement('option');
  placeholder.value = '';
  placeholder.textContent = rows.length ? '选择修复提案' : '尚无当前捕获的修复提案';
  options.push(placeholder);
  for (const row of rows) {
    const candidate = repairCandidateFor(active, feedback, row);
    const verified = candidate?.eligible === true && candidate.routing?.independent_verification?.status === 'pass';
    const option = document.createElement('option');
    option.value = row.repair_id;
    option.textContent = `${row.repair_id} · ${row.strategy || '策略未知'} · ${verified ? '软件复核通过' : '复核未通过/未知'}`;
    options.push(option);
  }
  designRepairProposalSelect.replaceChildren(...options);
  const previousStillAvailable = rows.some(row => row.repair_id === selectedValue);
  designRepairProposalSelect.value = previousStillAvailable ? selectedValue : '';
  if (currentDesignRepairPreview && !isDesignRepairProposalPreviewCurrent(
    currentDesignRepairPreview, active, feedback, lastSnapshotTarget)) {
    clearDesignRepairPreview('当前任务或 PCB 捕获已变化；旧修复预览已作废，请重新预览。');
  }
  designRepairProposalSelect.disabled = rows.length === 0;
  retryDesignRepairButton.disabled = rows.length === 0 || !designRepairProposalSelect.value;
  acceptDesignRepairPreviewButton.disabled = !currentDesignRepairPreview?.adoptable ||
    currentDesignRepairPreview.adopted === true;
}

export function renderTaskState(state) {
  state = {
    ready: modelTasks?.ready ?? false,
    storageAvailable: modelTasks?.storageAvailable ?? false,
    storageError: modelTasks?.storageError ?? null,
    ...state,
  };
  const active = state.active;
  if ((currentDesignRepairAdoption || currentDesignRepairPreview) &&
    (active?.status !== 'succeeded' ||
      active?.taskId !== (currentDesignRepairAdoption?.taskId || currentDesignRepairPreview?.taskId) ||
      active?.target?.target_sha256 !== (currentDesignRepairAdoption?.targetSha256 || currentDesignRepairPreview?.targetSha256) ||
      active?.target?.target_sha256 !== lastSnapshotTarget?.target_sha256)) {
    resetDesignRepairProposalState('当前任务或 PCB 捕获已变化；旧修复预览/采纳已失效，没有写入 EDA。');
  }
  const hostApiReady = currentHostApiHandshake.status !== 'incompatible';
  const status = active?.status || 'idle';
  const badge = byId('task-state');
  badge.textContent = taskStatusText[status] || '等待操作';
  badge.className = `pill ${['failed', 'outcome_unknown'].includes(status) ? 'bad' : 'neutral'}`;
  const storageMessage = state.storageError
    ? `任务存储不可用：${state.storageError}。仍可只读读取工程；任务提交已禁用。`
    : null;
  const targetFreshness = active?.target
    ? !lastSnapshot ? '当前捕获不可用，无法确认任务目标。'
      : !lastSnapshotTarget ? '正在核对任务与当前捕获摘要。'
        : active.target.target_sha256 === lastSnapshotTarget.target_sha256
          ? '结果目标与当前工程捕获一致。'
          : '任务结果对应先前或不同的工程捕获；当前诊断导航已禁用。'
    : null;
  const failureSummary = taskFailureSummary(active);
  const connectionRecovery = taskConnectionRecoveryMessage(active, kernel?.connected === true);
  byId('task-message').textContent = currentHostApiHandshake.status === 'incompatible'
    ? '宿主 API 版本握手未通过；读取、候选与写回操作保持关闭。请运行宿主诊断并按恢复提示处理。'
    : state.error || storageMessage || failureSummary || connectionRecovery || (active
    ? `任务 ${active.taskId} · 输入摘要 ${active.inputSha256 ? `${active.inputSha256.slice(0, 16)}…` : '重启后未保存'} · 事件 ${active.lastSequence}${targetFreshness ? ` · ${targetFreshness}` : ''}`
    : state.ready === false ? '正在恢复本地任务记录…' : '需要先读取工程身份并连接本地计算内核。');
  renderTaskEventTimeline(active);
  const staleAutodesignTask = isAutodesignResultInvalidated(active, invalidatedAutodesignTaskId);
  const result = hostApiReady && !hostApiRecaptureRequired && !staleAutodesignTask && !state.busy && !state.error && active?.status === 'succeeded' && active.result
    ? active.result : null;
  const freeroutingTask = active?.taskType === 'routing.freerouting.candidate';
  const freeroutingTargetCurrent = freeroutingTask &&
    active.target?.target_sha256 === lastSnapshotTarget?.target_sha256;
  const freeroutingCandidate = freeroutingTargetCurrent && active.status === 'succeeded' &&
    result?.schema === 'pcb-agent-freerouting-candidate/1' && result.status === 'candidate_ready' &&
    result.eda_written === false && result.native_drc === 'not_performed' &&
    result.independent_verification === 'not_performed' &&
    Number.isSafeInteger(result.output_bytes) && /^[0-9a-f]{64}$/.test(result.input_dsn_sha256 || '') ? result : null;
  submitFreeroutingCandidateButton.disabled = !hostApiReady || state.busy || modelTasks?.busy === true || !kernel?.connected ||
    lastSnapshot?.currentDocument?.status !== 'observed' ||
    lastSnapshot.currentDocument.value.documentType !== 3 ||
    Boolean(active && !isFinishedTask(active.status));
  downloadFreeroutingCandidateButton.disabled = !hostApiReady || !freeroutingCandidate;
  const importRunMode = currentHostApiHandshake.status === 'incompatible'
    ? { status: 'unknown', mode: 'unknown' } : summarizeRunMode(globalThis.eda);
  const bindingMatchesFreeroutingCandidate = freeroutingCandidate &&
    isTrustedIsolatedCopyBinding(trustedIsolatedBinding) &&
    trustedIsolatedBinding.target?.target_sha256 === active.target.target_sha256 &&
    lastSnapshotTarget?.target_sha256 === active.target.target_sha256;
  const freeroutingImportBlocker = !freeroutingCandidate ? null
    : !bindingMatchesFreeroutingCandidate ? '需要为本次候选重新确认并绑定可信隔离副本。'
      : currentNetlistGate?.canWrite !== true ? (netlistGateMessage(currentNetlistGate) ||
        '当前缺少绑定此 PCB 的原生 DRC 与独立网表写回授权证明。')
        : importRunMode.status !== 'observed' || importRunMode.mode !== 'offline'
          ? 'SES 导入仅在已确认 OFFLINE 模式下可用；当前不会自动切换全局模式。'
          : (designWriteOutcomeUnknown || Boolean(designWriteGuardError))
            ? '已有未决或防重放异常写回记录；请先人工检查隔离副本。' : null;
  applyFreeroutingCandidateButton.disabled = !hostApiReady || !freeroutingCandidate || !bindingMatchesFreeroutingCandidate ||
    (currentDesignApplyReceipt?.candidate_id === 'freerouting-ses-candidate' &&
      currentDesignApplyReceipt?.target_sha256 === active?.target?.target_sha256 &&
      currentDesignApplyReceipt?.status === 'save_requested') ||
    currentNetlistGate?.canWrite !== true || importRunMode.status !== 'observed' || importRunMode.mode !== 'offline' ||
    typeof globalThis.eda?.pcb_Document?.importAutoRouteSesFile !== 'function' ||
    typeof globalThis.eda?.sys_Dialog?.showConfirmationMessage !== 'function' ||
    typeof globalThis.eda?.sys_Storage?.getExtensionUserConfig !== 'function' ||
    typeof globalThis.eda?.sys_Storage?.setExtensionUserConfig !== 'function' ||
    designWriteOutcomeUnknown || Boolean(designWriteGuardError) || freeroutingCandidateApplyInProgress ||
    freeroutingCandidatePreflightPending ||
    isolatedCopyInProgress || nativeRoutingRunning || nativeRoutingJobId !== null ||
    refreshButton.getAttribute('aria-busy') === 'true';
  if (freeroutingTask) {
    if (!freeroutingTargetCurrent) {
      freeroutingCandidateStatus.textContent = '此任务属于不同或未确认的 PCB 捕获；请重新读取并重新生成候选。';
    } else if (freeroutingCandidate) {
      freeroutingCandidateStatus.textContent = `FreeRouting 已生成 SES 候选（${freeroutingCandidate.output_bytes} 字节，输入 DSN 摘要 ${freeroutingCandidate.input_dsn_sha256.slice(0, 12)}…）；候选未写入 EDA，且未对候选几何执行 PCB-Agent 独立复核或原生 DRC。` +
        (freeroutingImportBlocker ? ' 导入禁用：' + freeroutingImportBlocker : '');
    } else if (active.status === 'failed') {
      freeroutingCandidateStatus.textContent = freeroutingCandidateRecovery(active.error?.code);
    } else if (active.status === 'cancelled') {
      freeroutingCandidateStatus.textContent = 'FreeRouting 任务已取消；未生成可下载候选，也未写入 EDA。';
    } else if (active.status === 'outcome_unknown') {
      freeroutingCandidateStatus.textContent = 'FreeRouting 任务结果未知；先刷新同一任务状态，不要重复提交。';
    } else {
      freeroutingCandidateStatus.textContent = `FreeRouting 本地候选任务状态：${taskStatusText[active.status] || active.status}。可刷新或请求取消；不会写入 EDA。`;
    }
  }
  const capturedPairs = lastSnapshot?.statistics?.differentialPairs?.status === 'observed' &&
    Array.isArray(lastSnapshot.details?.differentialPairs) &&
    lastSnapshot.statistics.differentialPairs.value?.count === lastSnapshot.details.differentialPairs.length
    ? lastSnapshot.details.differentialPairs : null;
  const differentialRulesEntered = routingIrDifferentialPairRules.value.trim().length > 0;
  const differentialRulesBound = !differentialRulesEntered ||
    routingIrDifferentialPairRulesBoundSnapshot === lastSnapshot;
  byId('routing-ir-differential-pair-guide').textContent = capturedPairs === null
    ? '当前 PCB 差分对清单未知或不完整；不得将空输入当作无差分对。请刷新 PCB 捕获。'
    : capturedPairs.length
      ? '本次捕获差分对：' + capturedPairs.map((row, index) => 'differential-pair:' + index + ' ' + row.name + '（+' + row.positiveNet + ' / −' + row.negativeNet + '）').join('；') + '。规则必须逐对填写。' +
        (differentialRulesBound ? '' : ' 当前输入来自旧捕获；请重新编辑并确认规则。') +
        '中心距/容差是用户按已确认规则显式提供，Pair/Net 名称不用于推导；仅验证平面网格中心线，不是阻抗/原生 DRC 结论。'
      : '本次捕获确认没有差分对（complete 0/0）；普通网格路由不使用差分间距规则。' +
        (differentialRulesBound ? '' : ' 当前输入来自旧捕获；请清除或重新确认。');
  renderTaskInventory(active, result, state.busy, state.error);
  const taskInventoryButton = byId('export-task-inventory-csv');
  currentTaskInventory = active?.taskType === 'model.validate' && active.status === 'succeeded' &&
    result?.valid === true && result.inventory && typeof result.inventory === 'object' &&
    !Array.isArray(result.inventory) ? active : null;
  taskInventoryButton.disabled = !currentTaskInventory;
  const conclusion = byId('task-conclusion');
  const geometryTask = active?.taskType === 'geometry.evaluate';
  const autodesignTask = active?.taskType === 'design.autoplan';
  const incrementalLockedRouteTask = autodesignTask && (
    active.taskId === incrementalLockedRouteTaskId ||
    result?.incremental_mode === 'locked_native_ratline_routing' ||
    (typeof active?.error?.code === 'string' &&
      active.error.code.startsWith('autodesign_incremental_'))
  );
  const routingIrRetryTask = active?.taskType === 'routing.ir.retry';
  const routingIrTask = active?.taskType === 'routing.ir.plan' || routingIrRetryTask ||
    incrementalLockedRouteTask;
  const routingTaskTargetStale = routingIrTask &&
    Boolean(active?.target?.target_sha256 && lastSnapshotTarget?.target_sha256 &&
      active.target.target_sha256 !== lastSnapshotTarget.target_sha256);
  const activeRoutingObjectiveContext = routingIrTask
    ? routingObjectiveRunContextByTaskId.get(active?.taskId) : null;
  const activeRoutingObjectiveProfile = activeRoutingObjectiveContext?.profile ||
    result?.routing_objective?.profile || (result ? 'balanced' : null);
  const routingTaskObjectiveStale = routingIrTask && activeRoutingObjectiveProfile &&
    activeRoutingObjectiveProfile !== (routingIrObjectiveProfile.value || 'balanced');
  const geometryAreaResult = geometryTask && typeof result?.area === 'string' && typeof result.area_unit === 'string';
  const geometryDistanceResult = geometryTask && typeof result?.distance === 'string' && typeof result.distance_unit === 'string';
  const capturedOutlineAreaResult = geometryAreaResult && currentGeometryRun?.task_id === active.taskId &&
    currentGeometryRun.input_origin?.kind === 'captured_outline_with_user_supplied_unit';
  const bomCostTask = active?.taskType === 'bom.cost.optimize';
  const manufacturingCostTask = active?.taskType === 'manufacturing.cost.compare';
  if (!manufacturingCostTask) {
    byId('manufacturing-cost-message').textContent = '需要先读取当前 PCB 并连接认证的本地内核；BoardSpec 与报价仍由用户输入，未自动从工程推断。';
    byId('manufacturing-cost-result').textContent = '尚无制造报价比较结果。';
  }
  if (autodesignTask && !incrementalLockedRouteTask) {
    renderAutodesignCandidatePreview(result);
    const reselection = result?.candidate_reselection;
    byId('autodesign-preview-source').textContent = staleAutodesignTask
      ? '旧候选因 PCB/规则重新捕获而失效；历史结果不能作为当前候选。'
      : reselection?.status === 'recomputed_verified_candidate_selected'
      ? `来源：当前任务重新计算候选 ${reselection.selected_candidate_id?.slice(0, 12) || '未知'}…；独立网格复核 ${reselection.independent_verification}，未写入 EDA。`
      : '来源：本次内核任务返回的候选；未写入 EDA。';
    byId('autodesign-preview-recompute-status').textContent = staleAutodesignTask
      ? '请用最新捕获生成输入草稿并重新运行；旧候选、审核和写回计划均已关闭。'
      : reselection?.status === 'recomputed_verified_candidate_selected'
      ? `已按候选 ${reselection.requested_candidate_id?.slice(0, 12) || '未知'}… 重算；新任务重新选择并复核，旧写回计划已失效。`
      : '仅对当前捕获、当前内核任务中通过独立网格复核的替代候选开放；重算后重新执行全部算法与审核。';
    currentAutodesignResult = result?.schema === 'pcb-agent-autodesign/1' ? result : null;
    currentAutodesignResultSource = currentAutodesignResult ? 'task_result' : null;
    currentAutodesignResultTaskId = currentAutodesignResult && active.taskId === trustedAutodesignTaskId ? active.taskId : null;
    if (candidateReselectionBaseline && active.taskId !== candidateReselectionBaseline.source_task_id) {
      if (active.status === 'succeeded' && currentAutodesignResultTaskId === active.taskId) {
        currentCandidateReselectionReview = attachRepairRecomputeContext(
          buildCandidateReselectionReview({ baseline: candidateReselectionBaseline,
            active, result: currentAutodesignResult, currentTarget: lastSnapshotTarget, resultTaskId: active.taskId }), active);
      } else if (active.status === 'failed' || active.status === 'cancelled' || active.status === 'outcome_unknown') {
        currentCandidateReselectionReview = attachRepairRecomputeContext(buildCandidateReselectionFailureReview({ baseline: candidateReselectionBaseline,
          active, reason: active.status === 'cancelled' ? 'reselection_task_cancelled'
            : active.status === 'outcome_unknown' ? 'reselection_task_outcome_unknown' : 'reselection_task_failed' }), active);
      } else if (active.status === 'succeeded') {
        currentCandidateReselectionReview = attachRepairRecomputeContext(
          buildCandidateReselectionFailureReview({ baseline: candidateReselectionBaseline,
            active, reason: 'reselection_result_not_trusted' }), active);
      } else if (currentCandidateReselectionReview?.status === 'running') {
        currentCandidateReselectionReview = { ...currentCandidateReselectionReview, result_task_id: active.taskId };
      }
    }
    currentDesignRepairResult = currentAutodesignResult?.repair_feedback || null;
    const repairRows = currentDesignRepairResult?.repairs;
    if (currentDesignRepairAdoption) {
      const adoptionPreview = buildDesignRepairProposalPreview({ active, feedback: currentDesignRepairResult,
        repairId: currentDesignRepairAdoption.repairId, currentTarget: lastSnapshotTarget });
      const adoptionCurrent = isDesignRepairProposalPreviewCurrent(adoptionPreview, active,
        currentDesignRepairResult, lastSnapshotTarget) && adoptionPreview.adoptable &&
        adoptionPreview.candidateId === currentDesignRepairAdoption.candidateId &&
        active.taskId === currentDesignRepairAdoption.taskId &&
        active.target?.target_sha256 === currentDesignRepairAdoption.targetSha256 &&
        adoptionPreview.rerunInputSha256 === currentDesignRepairAdoption.sourceInputSha256;
      if (adoptionCurrent) {
        const adoptedResult = resultWithAdoptedRepairCandidate(active.result, adoptionPreview);
        if (adoptedResult) {
          currentAutodesignResult = adoptedResult;
          currentDesignRepairResult = currentAutodesignResult.repair_feedback;
        } else {
          currentDesignRepairAdoption = null;
          clearDesignRepairPreview('修复候选身份或通过状态改变；采纳记录已作废。');
        }
      } else {
        currentDesignRepairAdoption = null;
        clearDesignRepairPreview('当前任务或 PCB 捕获已变化；先前采纳已失效，尚未发生 EDA 写入。');
      }
    }
    const repairFeasible = Array.isArray(repairRows)
      ? repairRows.filter(row => row.accepted === true || (row.result?.selected?.eligible === true &&
        row.result.selected.routing?.independent_verification?.status === 'pass')).length : 0;
    const problem = currentDesignRepairResult?.problem_classification;
    const categoryLabels = {
      unrouted_nets: '未布网络', pad_contact: 'Pad 端点接触/焊盘连接',
      obstacle_clearance: '障碍间距', net_clearance: '网络间距/交叉',
      via_constraint: '过孔/层转换', congestion: '拥塞', route_integrity: '路径完整性',
      no_feasible_route: '无可行路线',
    };
    const issueSummary = Array.isArray(problem?.categories)
      ? problem.categories.map(category => categoryLabels[category] || '未分类问题').join('、') : '未知';
    const affectedNetCount = Array.isArray(problem?.affected_net_ids) ? problem.affected_net_ids.length : null;
    const repairSelection = currentDesignRepairAdoption
      ? '；用户已明确采纳提案 ' + currentDesignRepairAdoption.repairId + ' 作为当前软件候选（未写入 EDA）' : '';
    const baselinePassed = currentAutodesignResult?.selected?.eligible === true &&
      currentAutodesignResult.selected.routing?.independent_verification?.status === 'pass';
    const repairTargetCurrent = lastSnapshotTarget && active.target?.target_sha256 === lastSnapshotTarget.target_sha256;
    syncDesignRepairProposalOptions(active, currentDesignRepairResult, repairTargetCurrent);
    byId('design-repair-status').textContent = currentAutodesignResult?.candidate_reselection
      ? '用户预览候选已重新运行布局/布线并通过独立网格复核；本次没有把旧预览几何提交给写回，也未执行额外自动修复。'
      : currentDesignRepairResult && baselinePassed &&
      Array.isArray(repairRows) && repairRows.length === 0
      ? '基线候选已通过独立网格复核；无需要修复的问题。未验证原生 DRC、制造或保存重开。'
      : currentDesignRepairResult
      ? '问题分类：' + issueSummary + '；关联网络 ' + (affectedNetCount ?? '未知') +
        ' 个；修复提案 ' + repairRows.length + ' 个，重新计算可行且独立复核通过 ' + repairFeasible + ' 个' +
        repairSelection + '。'
      : '修复反馈不可用；结果不会被标记为已修复。';
    if (!currentAutodesignResult) currentDesignApplyPlan = null;
    updateDesignApplyControls();
    const repairRecomputePending = currentAutodesignResult?.selection?.policy === 'user_confirmed_repair_preview/1' &&
      !(currentDesignRepairAdoption &&
        currentCandidateReselectionReview?.repair_recompute?.repair_id === currentDesignRepairAdoption.repairId &&
        currentCandidateReselectionReview.repair_recompute?.source_task_id === currentDesignRepairAdoption.taskId &&
        currentCandidateReselectionReview.repair_recompute?.requested_candidate_id === currentDesignRepairAdoption.candidateId &&
        candidateReselectionReviewCurrent(currentCandidateReselectionReview, active) &&
        currentCandidateReselectionReview.status === 'accepted');
    byId('export-autodesign-result').disabled = !currentAutodesignResult || repairRecomputePending;
    exportAutodesignReviewButton.disabled = !currentAutodesignResult;
    exportDesignReportButton.disabled = !currentAutodesignResult;
    byId('autodesign-result-export-status').textContent = currentAutodesignResult
      ? '当前有内核自动设计结果，可保存原结果 JSON；不含任务回执或工程身份。'
      : '尚无可保存的自动设计结果。';
  }
  if (currentRepairRecomputeContext?.resultTaskId === active?.taskId &&
    ['failed', 'cancelled', 'outcome_unknown'].includes(active?.status)) {
    const rollback = currentRepairRecomputeContext.rollbackResult;
    if (rollback?.schema === 'pcb-agent-autodesign/1') {
      const rollbackPreview = { ...rollback, selection: { policy: 'failed_repair_recompute_rollback_preview/1' } };
      renderAutodesignCandidatePreview(rollbackPreview);
      byId('autodesign-preview-source').textContent =
        '重算失败或结果未知；原已采纳的软件候选仅作为只读回看保留，不再是当前审核候选。';
      byId('autodesign-result-json').textContent = JSON.stringify(rollbackPreview, null, 2);
      byId('autodesign-result').textContent =
        '修复重算未通过或结果未知；原候选只读保留，采纳态失效。没有恢复写回资格，也没有写入 EDA。';
      byId('export-autodesign-result').disabled = true;
      exportAutodesignReviewButton.disabled = true;
      exportDesignReportButton.disabled = true;
    }
  }
  const retryMetadata = result?.grid_retry;
  const retrySelected = !(routingIrRetryTask || incrementalLockedRouteTask) ||
    hasVerifiedRoutingRetrySelection(result,
      incrementalLockedRouteTask || result?.routing_scope === 'native_ratline_pairs');
  if (routingIrTask && (routingTaskTargetStale || routingTaskObjectiveStale)) {
    currentRoutingIrResult = null;
    currentRoutingIrResultTaskId = null;
    currentDesignApplyPlan = null;
    exportRoutingIrReportButton.disabled = true;
    byId('routing-ir-result').textContent = routingTaskTargetStale
      ? '当前路由任务绑定旧 PCB/规则捕获，结果已失效；写回计划与导出已关闭。请点击“运行 PCB-IR 路由计划”，按当前捕获重新评估。'
      : '路由策略已改变；上一次任务结果不再是当前候选，写回计划与导出已关闭。请重新运行以按所选策略评估。';
    byId('routing-ir-result-json').textContent = '旧捕获结果已清除；重新运行路由计划以生成新结果。';
    byId('routing-ir-objective-summary').textContent = '旧策略比较与候选已失效；需按当前 PCB/规则重新运行。';
    renderRoutingIrPreview(byId('routing-ir-preview'), null);
    byId('routing-ir-preview-note').textContent = '旧捕获路线不可预览或写回；请重新评估当前 PCB/规则。';
    byId('design-apply-plan-json').textContent = '旧捕获的写回计划已作废；需基于新路由候选重新生成。';
    byId('design-apply-status').textContent = '规则/PCB 已重新捕获；旧候选不可使用。';
    updateDesignApplyControls();
  } else if (routingIrTask) {
    const copperCheck = routingCopperVerificationState(result);
    currentRoutingIrResult = result?.schema === 'pcb-agent-routing-ir/1' ? result : null;
    currentRoutingIrResultTaskId = currentRoutingIrResult ? active.taskId : null;
    if (!currentRoutingIrResult) currentDesignApplyPlan = null;
    exportRoutingIrReportButton.disabled = !currentRoutingIrResult;
    if (currentRoutingIrResult) renderRoutingObjectiveComparison(currentRoutingIrResult, active);
    else if (active?.status === 'failed') {
      const selectedProfile = routingIrObjectiveProfile.value || 'balanced';
      byId('routing-ir-objective-summary').textContent =
        (selectedProfile === 'shorter_planar_path' ? '短路径优先' : '平衡') +
        '策略未生成候选；请按规则错误提示修复后重新运行。旧结果不能用于写回。';
    }
    const routeRows = Array.isArray(result?.routes) ? result.routes : [];
    const routedCount = routeRows.filter(row => row?.status === 'routed').length;
    const gridStatus = result?.independent_grid_verification || '未知';
    const complete = result?.status === 'candidate' && gridStatus === 'pass' && retrySelected && copperCheck.passed;
    const operationCount = Array.isArray(result?.candidate_operations) ? result.candidate_operations.length : '未知';
    const coordinateStatus = result?.grid_transform?.coordinate_status || '未知';
    const ratlinePairScoped = result?.routing_scope === 'native_ratline_pairs';
    const ratlineScope = result?.routing_scope === 'native_ratline_pairs'
      ? ' · 仅覆盖原生飞线 ' + (Number.isInteger(result.ratline_pair_count)
        ? result.ratline_pair_count : '未知') + ' 对' : '';
    const routeCountSummary = ratlinePairScoped
      ? ' · 已布 ' + routedCount + '/' + (Number.isInteger(result?.ratline_pair_count)
        ? result.ratline_pair_count : routeRows.length) + ' 条捕获飞线对 · 整板网络未统计'
      : ' · 已布 ' + routedCount + '/' + routeRows.length + ' 条两端网络 · 未处理网络 ' +
        (Array.isArray(result?.omitted_nets) ? result.omitted_nets.length : '未知');
    const viaGeometrySummary = result?.via_geometry?.status === 'unknown'
      ? ' · 过孔几何不完整：缺钻孔值 ' +
        (Number.isSafeInteger(result.via_geometry.unknown_drill_count)
          ? result.via_geometry.unknown_drill_count : '未知') + ' 个' : '';
    const routeErrorCode = active?.error?.code;
    const retryQuality = retrySelected && copperCheck.passed
      ? routingRetryQualitySummary(retryMetadata) : null;
    const unsupportedRoutePrimitive = /^routing_ir_primitive_([a-z0-9_]+)_unsupported$/.exec(routeErrorCode || '');
    const routeErrorGroups = [
      ['routing_ir_arc_', '既有弧形铜线的几何、宽度、网络、坐标框或层事实不完整/不受支持；请重新捕获弧线几何，不会跳过障碍'],
      ['routing_ir_copper_region_', '覆铜区域的外边界、洞区、坐标框、层或 Net 身份不完整/不受支持；请刷新完整覆铜捕获'],
      ['routing_ir_cutout_', '板框开槽/内孔轮廓或洞区事实不完整；请重新捕获完整 Board 机械轮廓'],
      ['routing_ir_keepout_', '禁止布线区域几何或适用铜层不完整；请补齐原生 keepout 外形与层范围'],
      ['routing_ir_logical_pin_', '逻辑 Pin 到物理 Pad/Net 的绑定缺失或冲突；请核对原理图引脚、封装 Pad 与 PCB 网络映射'],
      ['routing_ir_net_member_', '网络成员身份/类型或同源证据不完整；请核对 Net-to-Pad 成员映射'],
      ['routing_ir_net_pad_', 'Net-to-Pad 绑定缺失或成员所有者关系冲突；请重新捕获器件、Pad 与网络交叉关系'],
      ['routing_ir_circle_', '圆形障碍无法正确映射到求解网格或栅格复杂度超限；请核对圆心/半径并调整网格'],
      ['routing_ir_edge_clearance_', '板边距硬规则缺失/无效，或证据未绑定当前 Board；请提供同板且带明确长度单位的边距'],
      ['routing_ir_endpoint_', '路由端点无法映射到合法网格位置；请核对 Pad 坐标、Board frame 与网格精度'],
      ['routing_ir_hole_', '孔/洞区几何未完整观测或不受支持；请补齐真实孔径、偏移及洞区轮廓'],
      ['routing_ir_physical_region_', '实体障碍区域的尺寸、位置、形状或网格映射无效/超限；请核对当前原生障碍几何'],
      ['routing_ir_polygon_', 'Polygon 外环、洞区、坐标框或网格表示不完整/无效；请核对闭合轮廓和障碍范围'],
      ['routing_ir_track_', '已有走线的几何、线宽、层或 Net 身份不完整/不受支持；请刷新现有铜线库存，不会忽略障碍'],
      ['routing_ir_via_', '已有过孔的中心、外径、钻孔、层跨度或 Net 身份不完整/无效；请重新捕获过孔几何'],
      ['routing_ir_board_grid_', '求解网格超出当前板尺寸/资源范围；请检查板框并调整网格间距'],
      ['routing_ir_frame_', '坐标框关系、单位或父链无效；请重新捕获 Board/器件/Pad 变换，不要直接拼接坐标'],
      ['routing_ir_board_', 'Board 身份、证据、方向或坐标框不唯一/不受支持；请刷新当前 Board 捕获'],
      ['routing_ir_primitive_', 'PCB 图元目录/身份对账不完整或图元类型尚无受支持障碍模型；请补齐完整图元清单'],
      ['routing_ir_ratline_', '原生飞线对身份、端点、网络或捕获绑定不完整/冲突；请刷新当前 PCB 飞线后重试'],
      ['routing_ir_trace_hint_', 'tscircuit 路由提示包的 Board/capture 绑定、单位、port→Pad crosswalk 或 waypoint 不符合当前 PCB；请按当前捕获修正适配包'],
      ['routing_ir_layer_', '铜层身份、名称、类型或启用状态不完整；请重新捕获活动铜层映射'],
      ['routing_ir_pad_', 'Pad 几何、层、孔或对象身份事实不完整/冲突；请核对当前封装 Pad 原生数据'],
      ['routing_ir_global_rule_', '全局硬路由规则缺失、数值/单位无效或证据绑定不正确；请补齐当前 Board 的明确规则'],
      ['routing_ir_outline_', 'Board 外框/洞区无法安全栅格化或存在身份/坐标问题；请刷新闭合机械轮廓'],
      ['routing_ir_evidence_', '关键几何/规则证据缺失或不属于当前对象；请从同一 PCB 重新捕获'],
    ];
    const groupedRouteHint = routeErrorGroups.find(([prefix]) => routeErrorCode?.startsWith(prefix))?.[1];
    const routeErrorHint = ({
      routing_ir_pad_hole_facts_conflict: '原生钻孔与结构化孔径事实冲突，请重新捕获并核对 Pad 孔数据',
      routing_ir_pad_hole_state_unknown: 'Pad 钻孔事实不完整，无法安全路由',
      routing_ir_pad_hole_diameter_unknown: 'Pad 钻孔直径未知，无法安全路由',
      routing_ir_pad_plating_unknown: 'Pad 镀层状态未知，无法判断孔的连接语义',
      routing_ir_plated_pad_attachment_unsupported: '只读 PCB-IR 路由不支持镀通孔端点；可用完整自动设计路径评估带完整层跨度的 THT',
      routing_ir_global_rules_incomplete: '当前捕获缺少完整路由规则；不会猜测线宽、间距或过孔规则。请在 EDA 核对同一 PCB 的规则，点击“读取当前文档”后重新运行路由计划。',
      routing_ir_global_rule_evidence_target_mismatch: '路由规则证据不属于当前 PCB；请重新捕获当前 Board 的规则事实',
      routing_ir_rules_invalid: '路由规则 Fact JSON 结构或单位无效；请使用同一 PCB-IR 捕获中的 Quantity Fact',
      routing_ir_request_invalid: '路由请求结构无效；请重新读取当前 PCB 后再提交',
      routing_ir_objective_profile_invalid: '路由搜索策略不受支持；请选择平衡或短路径优先后重新评估',
      routing_ir_document_invalid: 'PCB-IR 文档无法解码；请重新捕获，不要继续使用旧 JSON',
      routing_ir_board_required: '路由请求没有唯一目标 Board；请捕获并指定当前 PCB 的 Board 身份',
      routing_ir_board_identity_ambiguous: 'Board 身份不唯一或已漂移；请刷新当前 PCB 捕获',
      routing_ir_frame_cycle: '坐标框父链存在循环，无法安全转换 Pad/Board 坐标；请重新捕获坐标框库存',
      routing_ir_cutout_geometry_unknown: '板框开槽/内孔几何未完整观测；请刷新完整 Board 轮廓和 cutout 几何',
      routing_ir_logical_pin_binding_missing: '逻辑 Pin 到物理 Pad 的绑定缺失；请补齐同源原理图/Pad 映射后重试',
      routing_ir_track_width_unknown: '已有走线线宽未观测，无法安全建立间距障碍；请重新捕获当前铜线几何',
      routing_ir_via_geometry_unknown: '既有过孔外径/层跨度几何不完整；请重新捕获当前过孔几何与铜层身份',
      routing_ir_frames_coverage_incomplete: '坐标框库存覆盖不完整；请刷新 Board、器件和 Pad 的坐标框捕获',
      routing_ir_components_coverage_incomplete: '器件库存覆盖不完整；请重新捕获完整 PCB 器件清单',
      routing_ir_nets_coverage_incomplete: '网络库存覆盖不完整；请核对完整 Net 与物理 Pad 成员',
      routing_ir_layers_coverage_incomplete: '铜层库存覆盖不完整；请重新捕获活动铜层清单',
      routing_ir_primitives_coverage_incomplete: 'PCB 图元目录覆盖不完整；请重新读取全部图元类别与分页',
      routing_ir_pads_coverage_incomplete: '物理 Pad 清单覆盖不完整；请刷新 Pad 与网络/封装成员映射',
      routing_ir_constraints_coverage_incomplete: 'PCB 约束库存覆盖不完整；请在 EDA 补齐适用规则，再点击“读取当前文档”并重新运行路由计划。路由计划会再次捕获最新 PCB/规则；不要在 JSON 中猜填 unknown。',
      routing_ir_net_membership_incomplete: '网络物理焊盘映射不完整；请刷新捕获并核对网络与 Pad 归属',
      routing_ir_pad_inventory_incomplete: 'Pad 清单覆盖不完整；请刷新捕获并确认分页读取完成',
      routing_ir_grid_pitch_candidates_invalid: '重试网格必须是 1 至 3 个有限正数（mm）；请修正逗号分隔输入',
      routing_ir_retry_request_invalid: '重试请求结构无效；请重新读取当前 PCB 后再提交',
      routing_ir_active_copper_layers_missing: '当前 PCB 未观测到完整活动铜层；请刷新层清单，不能推断默认叠层',
      routing_ir_binding_coverage_incomplete: 'PCB 组件/Pad 绑定覆盖不完整；请重新捕获并完成器件焊盘映射',
      routing_ir_component_pad_coverage_incomplete: '器件关联 Pad 清单覆盖不完整；请重新读取完整封装实例与 Pad 成员',
      routing_ir_design_constraints_unresolved: '存在当前路由无法解释的设计约束；请先核对同板约束字段及适用对象',
      routing_ir_differential_pair_ratline_mode_unsupported: '差分对不能按单条飞线对模式局部布线；请使用完整差分路由输入',
      routing_ir_differential_pair_net_invalid: '差分对正负网络身份不完整或冲突；请重新捕获并核对 Pair/Net 映射',
      routing_ir_annular_pad_terminal_option_invalid: '镀通孔环形铜端点选项不是有效布尔值；请修正固定路由请求参数后重试',
      routing_ir_captured_rules_override_rejected: '请求硬规则与 PCB-IR 同板规则事实/证据不一致；请使用当前捕获值，不能覆盖原生规则',
      routing_ir_duplicate_frame: 'PCB-IR 坐标框 ID 重复，无法唯一组成 Pad 到 Board 变换链；请刷新坐标框库存',
      routing_ir_edge_clearance_unknown: '板边距约束未知；需提供同板捕获且带明确长度单位的板边距',
      routing_ir_edge_clearance_invalid: '板边距约束数值无效；请检查有限值、非负范围与长度单位',
      routing_ir_global_rule_unknown: '至少一项全局硬路由规则仍未知；请在 EDA 核对并补齐同一 PCB 的线宽、间距和过孔规则，点击“读取当前文档”后重新运行路由计划。计划会再次读取规则；unknown 不可手工猜值绕过。',
      routing_ir_global_rule_value_invalid: '全局硬路由规则数值不是合法正/非负长度；请检查输入值',
      routing_ir_global_rule_unit_required: '全局路由规则缺少明确长度单位；请提交有单位的 Quantity Fact',
      routing_ir_global_rule_unit_unsupported: '全局路由规则单位不受支持；请使用 PCB-IR 支持的长度单位',
      routing_ir_grid_pitch_invalid: '求解网格间距不是合法有限正数；请修正网格输入',
      routing_ir_layer_copper_state_unknown: '铜层类型未能确认；请刷新铜层事实，不要把非铜层作为信号层',
      routing_ir_layer_enabled_state_unknown: '铜层启用状态未知；请重新捕获完整层状态',
      routing_ir_layer_identity_ambiguous: '铜层身份不唯一；请刷新并核对层 ID、类型与名称映射',
      routing_ir_layer_name_invalid: '铜层名称为空或无效；请修复层映射后重新捕获',
      routing_ir_no_supported_two_terminal_nets: '当前输入没有受支持的两端可路由网络；请核对 Net-to-Pad 物理端点',
      routing_ir_multi_terminal_option_invalid: '多端网络选项无效；请使用当前路由 API 支持的布尔设置',
      routing_ir_multiple_primitive_kinds_unsupported: '板上有多类图元没有受支持的保守障碍模型；本次没有生成路由候选',
      routing_ir_npth_pad_net_unsupported: 'NPTH Pad 仍绑定了网络；请核对原生孔/焊盘分类与 Net 归属后重捕获',
      routing_ir_npth_pad_net_evidence_invalid: 'NPTH 的网络状态缺少有效同源证据；请核对镀层、孔与 Net 事实',
      routing_ir_outline_evidence_target_mismatch: '板框证据不属于当前 Board；请重新捕获当前板框，不要复用其它 Board 几何',
      routing_ir_outline_frame_mismatch: '板框与 Board 坐标框不一致；请核对原生板框坐标变换',
      routing_ir_outline_geometry_unknown: '板框轮廓或点坐标未知；请重新读取完整闭合外框',
      routing_ir_outline_grid_invalid: '板框无法映射到有效求解网格；请核对板框尺寸、坐标系及网格间距',
      routing_ir_outline_holes_unknown: '板框内孔/开槽清单未知；必须补齐以避免障碍遗漏',
      routing_ir_outline_identity_ambiguous: '板框对象身份不唯一；请重新捕获唯一目标 Board 轮廓',
      routing_ir_outline_obstacle_limit_exceeded: '板框保守网格障碍数量超过上限；请确认轮廓正确后尝试更粗网格或简化边界',
      routing_ir_outline_raster_complexity_exceeded: '板框栅格化复杂度超过上限；请确认边界后使用更粗网格或简化轮廓',
      routing_ir_outline_vertex_limit_exceeded: '板框顶点数超过当前安全处理上限；请检查轮廓异常或降低细节',
      routing_ir_pad_active_copper_layer_missing: 'Pad 所需的活动铜层不存在或未启用；请核对 Pad 跨层与铜层清单',
      routing_ir_pad_dimension_unit_unsupported: 'Pad 尺寸使用不支持的单位；请重新捕获带明确单位的原生几何',
      routing_ir_pad_dimensions_invalid: 'Pad 宽高不是合法正尺寸；请检查原生封装几何',
      routing_ir_pad_dimensions_unknown: 'Pad 宽高未知；请补齐真实封装焊盘尺寸',
      routing_ir_pad_evidence_target_mismatch: 'Pad 几何证据不属于当前 Pad/PCB；请从当前工程重新捕获',
      routing_ir_pad_frame_transform_failed: 'Pad 到 Board 坐标变换无法安全计算；请检查封装/Board frame 与变换单位',
      routing_ir_pad_hole_diameter_evidence_invalid: 'Pad 孔径缺少有效当前对象证据；请重新捕获孔数据',
      routing_ir_pad_hole_diameter_invalid: 'Pad 孔径不是合法正值；请核对原生孔几何',
      routing_ir_pad_hole_frame_mismatch: 'Pad 孔与 Pad 本体坐标框不一致；请重新捕获封装孔几何',
      routing_ir_pad_hole_geometry_unsupported: 'Pad 孔几何超出当前支持范围；不能按圆孔假设继续布线',
      routing_ir_pad_hole_offset_invalid: 'Pad 孔偏移值无效；请核对偏移尺寸及明确单位',
      routing_ir_pad_hole_offset_unsupported: '当前受限路由不支持该 Pad 孔偏移；本次不会生成候选',
      routing_ir_pad_layers_unknown: 'Pad 铜层跨度未知；请补齐 Pad 到活动铜层的明确映射',
      routing_ir_pad_outside_grid: 'Pad 端点落在求解板界之外；请核对板框、Pad 坐标和网格间距',
      routing_ir_pad_plating_evidence_target_mismatch: 'Pad 镀层证据未绑定到当前 Pad；请从当前 PCB 重新捕获',
      routing_ir_pad_position_unknown: 'Pad 位置未知；请补齐封装局部到 Board 坐标的位置变换',
      routing_ir_pad_shape_unknown: 'Pad 形状未知；不会默认按圆形估算障碍',
      routing_ir_physical_region_bounds_invalid: '物理障碍区域边界无效；请核对区域几何坐标',
      routing_ir_physical_region_center_unknown: '物理障碍区域中心未知；请重新捕获区域位置',
      routing_ir_physical_region_frame_mismatch: '物理障碍区域与 Board 坐标框不一致；请刷新变换关系',
      routing_ir_physical_region_geometry_unsupported: '物理障碍区域形状不受当前路由支持；不能跳过该障碍',
      routing_ir_physical_region_grid_bounds_invalid: '物理障碍区域无法落入求解网格；请核对边界与网格单位',
      routing_ir_physical_region_obstacle_limit_exceeded: '物理障碍区域数量/栅格规模超过安全上限；请核对区域并简化求解范围',
      routing_ir_physical_region_radius_invalid: '物理圆形障碍半径不是合法正数；请检查几何',
      routing_ir_physical_region_radius_unknown: '物理圆形障碍半径未知；请重新捕获完整图元尺寸',
      routing_ir_physical_region_raster_empty: '障碍区域未覆盖任何求解格点；请减小网格间距并核对坐标',
      routing_ir_plated_pad_without_hole: '镀通孔 Pad 缺少有效钻孔事实；请补齐原生孔径和镀层数据',
      routing_ir_polygon_frame_mismatch: 'Polygon 与 Board 坐标框不一致；请核对外环和坐标变换',
      routing_ir_polygon_grid_invalid: 'Polygon 无法映射至求解网格；请核对单位、坐标系和网格间距',
      routing_ir_polygon_outline_invalid: 'Polygon 外环无效或未闭合；请检查当前 PCB 图元几何',
      routing_ir_polygon_outline_required: 'Polygon 缺少外边界；不能忽略该障碍继续路由',
      routing_ir_polygon_raster_complexity_exceeded: 'Polygon 栅格化复杂度超过上限；请核对几何并选择更粗网格',
      routing_ir_polygon_vertex_limit_exceeded: 'Polygon 顶点数超出安全上限；请检查异常轮廓或简化几何',
      routing_ir_primitive_identity_ambiguous: 'PCB 图元身份不唯一；请重新捕获并完成对象 ID 对账',
      routing_ir_track_frame_mismatch: '既有走线不属于 Board 坐标框；请刷新铜几何及坐标映射',
      routing_ir_track_frame_unknown: '既有走线坐标框未知；请补齐当前 Board frame',
      routing_ir_track_geometry_unknown: '既有走线几何未完整观测；请重新捕获线段与弧形',
      routing_ir_track_geometry_unsupported: '已有走线几何不在当前受支持范围；不能跳过未建模障碍',
      routing_ir_track_grid_invalid: '已有走线无法映射到求解网格；请核对线宽、坐标单位和网格',
      routing_ir_track_layer_unknown: '已有走线铜层未知；请核对层身份映射',
      routing_ir_track_layers_unknown: '既有铜线跨度/层身份不完整；请重新捕获所有走线层',
      routing_ir_track_net_invalid: '既有走线网络身份无效；请核对 PCB Net 映射',
      routing_ir_track_raster_complexity_exceeded: '已有走线栅格化复杂度超过上限；请核对几何并选择可接受的更粗网格',
      routing_ir_track_width_invalid: '已有走线宽度不是合法正数；请核对原生走线尺寸',
      routing_ir_via_center_unknown: '既有过孔中心位置未知；请重新读取过孔坐标和 Board frame',
      routing_ir_via_drill_evidence_target_mismatch: '过孔钻孔值证据未绑定当前 PCB/过孔对象；请重新捕获',
      routing_ir_via_drill_unit_required: '过孔钻孔尺寸缺少明确单位；请提供同源的长度 Quantity Fact',
      routing_ir_via_drill_unit_unsupported: '过孔钻孔尺寸单位不受支持；请使用明确且受支持的长度单位',
      routing_ir_via_drill_unknown: '过孔钻孔尺寸未知；缺失规则不会被猜测',
      routing_ir_via_drill_value_invalid: '过孔钻孔直径不是有效正数；请检查制造规则数值',
      routing_ir_via_frame_mismatch: '既有过孔与 Board 坐标框不一致；请刷新过孔/板框坐标映射',
      routing_ir_via_geometry_unsupported: '既有过孔几何超出当前模型；请补齐受支持的外径与层跨度事实',
      routing_ir_via_net_invalid: '既有过孔网络身份无效；请核对当前 PCB Net 事实',
      routing_ir_via_radius_invalid: '既有过孔外径/半径不是合法正值；请核对原生几何',
      routing_ir_via_radius_unknown: '既有过孔外径/半径未观测；请补齐完整过孔尺寸',
      routing_ir_ratline_pairs_invalid: '原生飞线列表格式无效；本批路由已整体拒绝',
      routing_ir_ratline_pair_count_invalid: '原生飞线数量超出受限批处理范围；请缩小列表后重试',
      routing_ir_ratline_pair_schema_invalid: '原生飞线缺少 Pad/Net 身份或字段无效；本批已拒绝',
      routing_ir_ratline_id_duplicate: '原生飞线标识重复；请刷新当前 PCB 捕获后重试',
      routing_ir_ratline_endpoints_not_distinct: '原生飞线两端没有不同 Pad 身份；本批已拒绝',
      routing_ir_ratline_net_not_observed: '原生飞线 Net 名称未在当前 PCB-IR 唯一观测到；请核对捕获',
      routing_ir_ratline_net_name_ambiguous: '原生 Net 名称不唯一；请重新读取并核对 Net 映射',
      routing_ir_ratline_net_name_evidence_missing: '原生 Net 名称缺少同源证据；请重读 PCB 捕获',
      routing_ir_ratline_capture_invalid: '原生飞线捕获摘要结构无效；请重新读取当前 PCB',
      routing_ir_ratline_capture_binding_missing: 'PCB 捕获版本缺失；本批飞线不会生成路由候选',
      routing_ir_ratline_capture_binding_mismatch: '飞线与 PCB-IR 捕获版本不同；请重新读取当前 PCB',
      routing_ir_ratline_capture_digest_invalid: '飞线对摘要格式无效；请重新读取当前 PCB',
      routing_ir_ratline_capture_digest_mismatch: '飞线对摘要与本次请求不匹配；本批已拒绝',
      routing_ir_ratline_capture_source_mismatch: 'Net/Pad 证据未绑定到同一 PCB 内容捕获；本批已拒绝',
      routing_ir_ratline_net_identity_invalid: '原生 Net 身份无效；请重新读取当前 PCB',
      routing_ir_ratline_net_identity_ambiguous: '原生 Net 身份不唯一；本批路由已拒绝',
      routing_ir_ratline_pad_missing: '飞线端点 Pad 不在当前物理 Pad 清单；本批已拒绝',
      routing_ir_ratline_pad_identity_ambiguous: '飞线端点 Pad 身份不唯一；本批已拒绝',
      routing_ir_ratline_pad_net_mismatch: '飞线端点 Pad 的 observed Net 与网络成员冲突',
      routing_ir_ratline_plated_pad_layer_span_incomplete: '镀通孔 Pad 未观测到完整有效铜层跨度；本批飞线路由已拒绝',
      routing_ir_differential_pair_unsupported: 'PCB-IR 含已观测差分对类，但该 Pin 级差分事实尚未完成安全配对映射；不会猜测为普通独立走线',
      routing_ir_differential_pair_inventory_incomplete: '差分对清单未完整捕获或无法与当前 Net 唯一对账；已拒绝普通独立走线候选，请刷新 PCB 捕获',
      routing_ir_differential_pair_rules_required: 'PCB 含差分对；请按当前 PCB-IR pair_id 明确填写每对中心距与容差，未给间距前不会生成普通候选',
      routing_ir_differential_pair_rules_invalid: '差分对中心距规则输入无效；需为每个 pair_id 提供正中心距和非负容差',
      routing_ir_differential_pair_two_terminal_support_required: '当前差分对首版只支持正负 Net 各有两个物理端点；该对拓扑超出范围，未生成完整候选',
      routing_ir_differential_pair_spacing_below_trace_clearance: '输入差分间距小于线宽与净空所需值；按该规则无法安全布线',
      routing_ir_differential_pair_endpoint_spacing_mismatch: '当前正负焊盘端点间距与输入差分中心距不符；未生成候选',
      routing_ir_differential_pair_endpoint_alignment_unsupported: '当前正负焊盘两端不能以恒定偏移对应；超出成对平移布线范围',
      routing_ir_differential_pair_via_alignment_invalid: '差分对两腿的同步换层信息不一致；未生成可用候选',
      routing_ir_differential_pair_spacing_violation: '成对布线未能满足输入中心距；该结果未通过差分对网格复核',
    })[routeErrorCode] || (unsupportedRoutePrimitive
      ? 'PCB 图元类型 ' + unsupportedRoutePrimitive[1] +
        ' 尚无受支持的保守障碍模型；本次没有生成候选'
      : groupedRouteHint || '当前 PCB-IR、规则或图元不满足只读路由范围');
    const retrySummary = (routingIrRetryTask || incrementalLockedRouteTask) && retryMetadata
      ? ' · 重试 ' + (Array.isArray(retryMetadata.candidate_grid_pitch_mm)
        ? retryMetadata.candidate_grid_pitch_mm.length : '未知') + ' 个网格 · 选择 ' +
        (retrySelected ? retryMetadata.selected_grid_pitch_mm : '无通过候选') +
        (retryQuality ? ' · 选中估算 ' + retryQuality : '') : '';
    const differentialPairSummary = result?.differential_pair_verification
      ? ' · 差分对中心距网格复核 ' + result.differential_pair_verification.status +
        ' · Pair ' + result.differential_pair_verification.pair_count +
        differentialPairQualitySummary(result.differential_pair_verification) +
        ' · 阻抗/原生差分 DRC 未执行' : '';
    const traceHintUsage = result?.trace_hint_usage;
    const traceHintRows = routeRows.map(row => row?.trace_hint).filter(Boolean);
    const traceHintAppliedCount = traceHintRows.filter(row => row.status === 'applied').length;
    const traceHintFallbackCount = traceHintRows.filter(row => row.status === 'baseline_fallback').length;
    const traceHintSummary = traceHintUsage?.schema === 'pcb-agent-tscircuit-trace-hints/1' &&
      Number.isSafeInteger(traceHintUsage.hint_count) && traceHintUsage.hint_count > 0 &&
      traceHintUsage.hint_count === traceHintRows.length &&
      traceHintUsage.applied_count === traceHintAppliedCount &&
      traceHintUsage.fallback_count === traceHintFallbackCount &&
      traceHintAppliedCount + traceHintFallbackCount === traceHintUsage.hint_count &&
      traceHintUsage.status === (traceHintAppliedCount > 0 ? 'applied' : 'baseline_fallback')
      ? ' · tscircuit 软提示应用 ' + traceHintAppliedCount + '/' + traceHintUsage.hint_count +
        (traceHintFallbackCount > 0 ? '，基线回退 ' + traceHintFallbackCount : '')
      : '';
    const copperSummary = copperCheck.ratlineOnly
      ? ' · 选定飞线对铜接触复核 ' + copperCheck.status + ' ' +
        (copperCheck.checked ?? '未知') + '/' + (copperCheck.expected ?? '未知') + ' · 整网连通未证明'
      : ' · 全板铜接触复核 ' + copperCheck.status + ' ' +
        (copperCheck.checked ?? '未知') + '/' + (copperCheck.expected ?? '未知');
    byId('routing-ir-result').textContent = result
      ? 'PCB-IR 软件候选：' + (ratlinePairScoped && gridStatus === 'pass' && copperCheck.passed
        ? '限定飞线对已复核（不代表整板完成）'
        : complete ? '支持范围内完整' : '部分或失败') +
        routeCountSummary + viaGeometrySummary +
        ' · 候选操作 ' + operationCount + ' 条 · 坐标 ' + coordinateStatus +
        ' · 独立网格复核 ' + gridStatus + copperSummary + differentialPairSummary + traceHintSummary + retrySummary + ratlineScope +
        '。未写入 EDA，未运行原生 DRC。'
      : routeErrorCode ? routeErrorHint + '（' + routeErrorCode + '）；未生成候选，也未写入 EDA。'
        : '路由任务状态：' + (taskStatusText[status] || '等待操作') + '；没有 EDA 写入。';
    byId('routing-ir-result-json').textContent = result ? JSON.stringify(result, null, 2)
      : active?.error?.code ? JSON.stringify({ status: active.status, error: active.error }, null, 2)
        : '尚无 PCB-IR 路由候选。';
    const preview = renderRoutingIrPreview(byId('routing-ir-preview'), result);
    byId('routing-ir-preview-note').textContent = result
      ? '仅绘制网格中心线：' + preview.routeCount + ' 条路径、' + preview.pointCount +
        ' 个网格点；不显示真实板形、焊盘、障碍、线宽或电气连接。'
      : '当前没有可预览路线；任何网格预览都不是原生铜线或 DRC 结果。';
    updateDesignApplyControls();
  } else {
    byId('routing-ir-result').textContent = '按当前捕获 PCB 规则运行两端网络路由；不支持或不完整网络会保留为部分结果，不写入 EDA，也不代替 DRC。';
    byId('routing-ir-result-json').textContent = '尚无 PCB-IR 路由候选。';
    renderRoutingIrPreview(byId('routing-ir-preview'), null);
    byId('routing-ir-preview-note').textContent = '预览仅显示网格中心线和层颜色；不显示真实板形、焊盘、障碍、线宽或电气连接。';
  }
  if (geometryTask && currentGeometryRun?.task_id === active.taskId) {
    currentGeometryRun.status = active.status;
    currentGeometryRun.result = active.status === 'succeeded' ? active.result ?? null : null;
    currentGeometryRun.error = active.status === 'failed' ? active.error ?? null : null;
  }
  byId('export-geometry-result').disabled = state.busy ||
    !(currentGeometryRun?.result || currentGeometryRun?.error);
  currentBomCostResult = bomCostTask ? result : null;
  if (manufacturingCostTask) {
    currentManufacturingCostResult = result;
    currentManufacturingCostTaskId = result ? active.taskId : null;
  }
  if (geometryAreaResult) {
    conclusion.textContent = `区域几何面积：${result.area} ${result.area_unit}`;
    conclusion.className = 'pill neutral';
    byId('geometry-result').textContent = JSON.stringify(result, null, 2);
  } else if (geometryDistanceResult) {
    conclusion.textContent = `两点几何距离：${result.distance} ${result.distance_unit}`;
    conclusion.className = 'pill neutral';
    byId('geometry-result').textContent = JSON.stringify(result, null, 2);
  } else if (geometryTask && result && typeof result.relation === 'string') {
    conclusion.textContent = `几何关系：${result.relation}`;
    conclusion.className = 'pill neutral';
    byId('geometry-result').textContent = JSON.stringify(result, null, 2);
  } else if (geometryTask) {
    conclusion.textContent = '等待几何结果';
    conclusion.className = 'pill neutral';
    byId('geometry-result').textContent = active?.error?.code
      ? `任务失败：${active.error.code}` : `任务状态：${taskStatusText[status] || '等待操作'}`;
  } else if (bomCostTask) {
    conclusion.textContent = result ? 'BOM 成本方案已生成' : '等待 BOM 成本方案';
    conclusion.className = result ? 'pill good' : 'pill neutral';
    renderBomCostTask(active, result);
  } else if (manufacturingCostTask) {
    const hasComparison = Array.isArray(result?.scenarios);
    conclusion.textContent = hasComparison ? '制造报价方案已比较' : active?.error?.code ? '制造报价比较失败' : '等待制造报价比较';
    conclusion.className = hasComparison ? 'pill neutral' : active?.error?.code ? 'pill bad' : 'pill neutral';
    renderManufacturingCostTask(active, result);
  } else if (autodesignTask && !incrementalLockedRouteTask) {
    const selected = result?.selected;
    const routingStatus = result?.chosen?.routing_status ?? selected?.routing?.status ?? '未知';
    const verificationStatus = selected?.routing?.independent_verification?.status ??
      selected?.independent_verification?.status ?? result?.chosen?.independent_verification_status ?? '未知';
    const verified = verificationStatus === 'pass';
    const routeSummary = selected?.routing?.summary;
    const differentialPairVerification = selected?.routing?.differential_pair_verification;
    const differentialPairText = Array.isArray(differentialPairVerification) && differentialPairVerification.length
      ? ' · 差分对网格复核 ' +
        (differentialPairVerification.every(row => row?.status === 'pass') ? 'pass' : 'fail') +
        ' (' + differentialPairVerification.length + ')' +
        differentialPairQualitySummary({
          scope: 'software_grid_centerline_spacing_only',
          pair_count: differentialPairVerification.length,
          pairs: differentialPairVerification.map(row => row?.software_grid_estimate),
        }) : '';
    const selectedPairOrderTrials = selected?.routing?.differential_pair_routing_order_trials;
    const pairOrderTrials = Array.isArray(selectedPairOrderTrials) ? selectedPairOrderTrials :
      Array.isArray(result?.candidates) ? result.candidates.flatMap(candidate =>
        Array.isArray(candidate?.routing?.differential_pair_routing_order_trials)
          ? candidate.routing.differential_pair_routing_order_trials : []) : [];
    const pairOrder = selected?.routing?.selected_differential_pair_routing_order;
    const differentialPairOrderText = Array.isArray(pairOrderTrials) && pairOrderTrials.length
      ? selected
        ? ' · Pair 顺序 ' + (typeof pairOrder === 'string' ? pairOrder : '无完整通过试验') +
          ' · 试验 ' + pairOrderTrials.length + ' 次 · 不通过 ' +
          pairOrderTrials.filter(row => row?.eligible !== true || row?.status !== 'pass').length + ' 次'
        : ' · Pair 顺序试验 ' + pairOrderTrials.length + ' 次 · 联合复核通过 ' +
          pairOrderTrials.filter(row => row?.eligible === true && row?.status === 'pass').length +
          ' 次 · 不通过 ' + pairOrderTrials.filter(row => row?.eligible !== true || row?.status !== 'pass').length + ' 次'
      : '';
    const placementObjectives = selected?.placement_objectives;
    const metricText = (value) => (typeof value === 'string' && value.trim()) ||
      (typeof value === 'number' && Number.isFinite(value)) ? String(value) : '未知';
    const paretoCount = Array.isArray(result?.pareto_candidate_ids)
      ? result.pareto_candidate_ids.length : '未知';
    const layoutCandidateCount = result?.layout_candidate_count ?? result?.candidate_count ?? '未知';
    conclusion.textContent = staleAutodesignTask ? '旧候选因 PCB/规则重新捕获而失效' : result
      ? (verified ? '设计候选已通过独立网格复核' : '设计候选已生成，独立复核未通过或未知')
      : '等待布局与布线候选';
    conclusion.className = staleAutodesignTask ? 'pill neutral' : verified ? 'pill good' : result ? 'pill bad' : 'pill neutral';
    byId('autodesign-result-json').textContent = staleAutodesignTask
      ? '旧任务结果已失效；请重新运行当前 PCB/规则捕获。' : result
      ? JSON.stringify(result, null, 2)
      : active?.error?.code ? `任务失败：${active.error.code}` : `任务状态：${taskStatusText[status] || '等待操作'}`;
    byId('autodesign-result').textContent = staleAutodesignTask
      ? 'PCB/规则已重新捕获；旧候选未被接受、导出或用于写回，请重新生成。' : result
      ? `软件候选估算：布局候选 ${layoutCandidateCount} 个 · 可行 ${result.eligible_candidate_count ?? '未知'} 个 · Pareto 前沿 ${paretoCount} 个 · 布线状态 ${routingStatus} · 预计走线 ${metricText(routeSummary?.length_mm_estimate)} mm · 过孔 ${metricText(routeSummary?.via_count)} 个 · 转弯 ${metricText(routeSummary?.bend_count)} 次 · 拥塞搜索代价 ${metricText(routeSummary?.negotiated_congestion_penalty)} · HPWL ${metricText(placementObjectives?.hpwl)} mm · 功能组跨度 ${metricText(placementObjectives?.functional_group_spread)} mm · 位姿移动 ${metricText(placementObjectives?.movement_from_current)} mm · 布局分散 ${metricText(placementObjectives?.placement_spread)}${differentialPairText}。独立网格复核 ${verificationStatus}。没有写入 EDA，未执行原生 DRC 或制造验证。`
      : '任务运行中；自动读取完成状态。';
    if (result && differentialPairOrderText) {
      byId('autodesign-result').textContent = byId('autodesign-result').textContent.replace(
        '。独立网格复核', differentialPairOrderText + '。独立网格复核');
    }
  } else if (routingIrTask) {
    const complete = result?.status === 'candidate' &&
      result?.independent_grid_verification === 'pass' && retrySelected &&
      routingCopperVerificationState(result).passed;
    const ratlinePairPass = result?.routing_scope === 'native_ratline_pairs' &&
      result?.independent_grid_verification === 'pass' && retrySelected &&
      routingCopperVerificationState(result).passed;
    conclusion.textContent = result
      ? (ratlinePairPass ? '受限原生飞线对候选已通过独立网格复核（不是整板完成）'
        : complete ? 'PCB-IR 路由候选已通过独立网格复核' : 'PCB-IR 路由候选部分完成或未通过复核')
      : active?.error?.code ? 'PCB-IR 路由候选未生成' : '等待 PCB-IR 路由候选';
    conclusion.className = complete || ratlinePairPass ? 'pill good' : result || active?.error ? 'pill bad' : 'pill neutral';
  } else if (result?.valid === true) {
    conclusion.textContent = '结构/语义校验通过';
    conclusion.className = 'pill good';
  } else if (result?.valid === false) {
    conclusion.textContent = '存在结构/语义错误';
    conclusion.className = 'pill bad';
  } else {
    conclusion.textContent = '尚无可判定结果';
    conclusion.className = 'pill neutral';
  }
  byId('task-conclusion-note').textContent = autodesignTask && !incrementalLockedRouteTask
    ? '候选由确定性布局/布线内核根据本次提交的显式 JSON 事实生成；独立网格复核只覆盖模型内障碍与间距约束，不认证这些事实来自当前工程，也不替代嘉立创 EDA DRC、电气连通、制造验证或工程写入。'
    : routingIrTask
      ? '路由结果是使用本次重新捕获 PCB-IR 与其已观测规则计算的软件候选；仅支持的两端网络可能被路由，多端网络与不支持实体会明确列入部分结果。独立网格复核不是原生 DRC、电气连通、制造或宿主验收；不修改 EDA。'
    : geometryTask
    ? geometryAreaResult
      ? capturedOutlineAreaResult
        ? `面积按单个捕获轮廓的原始坐标计算；单位 ${currentGeometryRun.input_origin.unit} 由用户指定，未经 EDA 验证。未合并其他轮廓或推断洞区，也不代表可制造板面积、DRC、电气或制造验证。`
        : '面积仅为所提交单个 polygon 外环扣除洞区的几何面积，不是可制造板面积或多个轮廓的并集面积；不表示来自当前工程，也不代表 DRC、电气或制造验证。'
      : geometryDistanceResult
        ? '仅计算提交的两个端点/中心之间的几何距离，不是 Pad 边缘间距、DRC、电气安全距离或制造验证；不执行 EDA 修改。'
        : '几何关系只描述提交形状之间的确定性关系，不表示形状来自当前工程，也不代表 DRC、铜连通、制造或功能通过。'
    : bomCostTask
      ? '成本方案仅按提交的 BOM、兼容性与价格事实计算；unknown 硬约束不通过。它不会修改原理图，所有替换都须用户确认。'
      : '模型通过仅表示当前 PCB-IR 结构/语义校验；目标相符仅表示输入声明一致，不认证当前 EDA 会话、焦点文档或工程路径，也不代表 SCH/PCB 连接一致、DRC、制造或功能通过。诊断码按原值显示。';
  renderDiagnosticSummary(geometryTask || bomCostTask || autodesignTask || routingIrTask ? null : result, active?.target);

  const eventReceipt = Array.isArray(active?.events) ? active.events.map(event => ({
    sequence: Number.isSafeInteger(event?.sequence) && event.sequence > 0 ? event.sequence : null,
    event_type: typeof event?.event_type === 'string' && /^[a-z0-9_]{1,64}$/.test(event.event_type)
      ? event.event_type : null,
    occurred_at: typeof event?.occurred_at === 'string' && !Number.isNaN(Date.parse(event.occurred_at))
      ? event.occurred_at.slice(0, 64) : null,
  })) : [];
  const errorCode = typeof active?.error?.code === 'string' && /^[a-z0-9_]{1,64}$/.test(active.error.code)
    ? active.error.code : null;
  const failureRecovery = errorCode && active?.status === 'failed' && active.taskType === 'design.autoplan'
    ? taskFailureSummary(active) : null;
  const receipt = active && (result || errorCode || eventReceipt.length) ? {
    schema: 'pcb-agent-task-receipt/1',
    task_id: typeof active.taskId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(active.taskId)
      ? active.taskId : null,
    task_type: ['model.validate', 'geometry.evaluate', 'bom.cost.optimize', 'manufacturing.cost.compare', 'design.autoplan', 'routing.ir.plan', 'routing.ir.retry', 'routing.freerouting.candidate'].includes(active.taskType)
      ? active.taskType : null,
    status: ['accepted', 'running', 'cancel_requested', 'succeeded', 'failed', 'cancelled', 'outcome_unknown']
      .includes(active.status) ? active.status : 'unknown',
    input_sha256: /^[a-f0-9]{64}$/.test(active.inputSha256 || '') ? active.inputSha256 : null,
    target_sha256: /^[a-f0-9]{64}$/.test(active.target?.target_sha256 || '')
      ? active.target.target_sha256 : null,
    result_sha256: result && /^[a-f0-9]{64}$/.test(active.resultSha256 || '') ? active.resultSha256 : null,
    events: eventReceipt,
    ...(result ? { result } : {}),
    ...(errorCode ? { error: { code: errorCode, retryable: active.error.retryable === true,
      ...(failureRecovery ? { recovery: failureRecovery } : {}) } } : {}),
  } : null;
  currentTaskReceipt = receipt;
  byId('export-task-result').disabled = !receipt;
  byId('task-result').textContent = receipt ? JSON.stringify(receipt, null, 2) : '尚无任务结果。';
  const designInputReady = currentDesignInputPreflight?.ready === true;
  byId('submit-ir').disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    Boolean(active && !isFinishedTask(active.status));
  submitGeometryButton.disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 3 || Boolean(active && !isFinishedTask(active.status));
  const autodesignUnavailable = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 3 || !autodesignInput.value.trim() ||
    currentNetlistGate?.canGenerateCandidate === false ||
    Boolean(active && !isFinishedTask(active.status));
  submitAutodesignButton.disabled = autodesignUnavailable || !designInputReady;
  submitIncrementalRouteButton.disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable ||
    !kernel?.connected || refreshButton.getAttribute('aria-busy') === 'true' ||
    !snapshotIdentityIsObserved(lastSnapshot) || lastSnapshot?.currentDocument?.value?.documentType !== 3 ||
    currentNetlistGate?.canGenerateCandidate === false ||
    Boolean(active && !isFinishedTask(active.status)) || !designInputReady;
  submitRoutingIrButton.disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 3 ||
    currentNetlistGate?.canGenerateCandidate === false ||
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(routingIrGridPitch.value.trim()) ||
    Number(routingIrGridPitch.value) <= 0 || Boolean(active && !isFinishedTask(active.status)) || !designInputReady;
  const retryPitches = routingIrRetryPitches.value.split(',').map(value => value.trim()).filter(Boolean);
  submitRoutingIrRetryButton.disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 3 || currentNetlistGate?.canGenerateCandidate === false || retryPitches.length < 1 || retryPitches.length > 3 ||
    retryPitches.some(value => !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value) || Number(value) <= 0) ||
    Boolean(active && !isFinishedTask(active.status)) || !designInputReady;
  submitBomCostButton.disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 1 || Boolean(active && !isFinishedTask(active.status));
  let manufacturingCostInputValid = false;
  try {
    const input = JSON.parse(manufacturingCostInput.value);
    const asOf = typeof input?.as_of === 'string' ? input.as_of.trim() : '';
    manufacturingCostInputValid = input && typeof input === 'object' && !Array.isArray(input) &&
      Number.isSafeInteger(input.order_quantity) && input.order_quantity >= 1 && input.order_quantity <= 1_000_000 &&
      /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/.test(asOf) &&
      Number.isFinite(Date.parse(asOf)) &&
      Array.isArray(input.scenarios) && input.scenarios.length >= 2 && input.scenarios.length <= 32 &&
      (input.smt_required === undefined || typeof input.smt_required === 'boolean');
  } catch {
    manufacturingCostInputValid = false;
  }
  submitManufacturingCostButton.disabled = !hostApiReady || state.busy || state.ready === false || !state.storageAvailable || !kernel?.connected ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 3 || !manufacturingCostInputValid ||
    Boolean(active && !isFinishedTask(active.status));
  captureBomCostInputButton.disabled = state.busy || refreshButton.getAttribute('aria-busy') === 'true' ||
    !snapshotIdentityIsObserved(lastSnapshot) || lastSnapshot?.currentDocument?.value?.documentType !== 1;
  exportBomCostCsvButton.disabled = !currentBomCostResult;
  searchBomCandidateButton.disabled = bomCandidateSearchRunning || state.busy ||
    refreshButton.getAttribute('aria-busy') === 'true' || !snapshotIdentityIsObserved(lastSnapshot) ||
    lastSnapshot?.currentDocument?.value?.documentType !== 1 ||
    (typeof globalThis.eda?.lib_Device?.getByLcscIds !== 'function' &&
      typeof globalThis.eda?.lib_Device?.batchSearchDevices !== 'function');
  byId('refresh-task').disabled = state.busy || !kernel?.connected || !active;
  byId('cancel-task').disabled = state.busy || !kernel?.connected || !active || isFinishedTask(active.status) || active.status === 'outcome_unknown' || active.status === 'cancel_requested';
  scheduleTaskAutoRefresh(state);
  updateDesignWorkflowSummary(active);
}

function exportCurrentTaskResult() {
  if (!currentTaskReceipt) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentTaskReceipt, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-task-result.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('task-result-export-message').textContent = '已导出版本化任务回执，包含结果与精简事件时间线；事件 payload 和工程身份未包含。';
}

function exportRoutingIrReport() {
  if (!currentRoutingIrResult) return;
  const task = currentRoutingIrResultTaskId && currentTaskReceipt?.task_id === currentRoutingIrResultTaskId
    ? {
      task_id: currentTaskReceipt.task_id, task_type: currentTaskReceipt.task_type,
      status: currentTaskReceipt.status, input_sha256: currentTaskReceipt.input_sha256,
      target_sha256: currentTaskReceipt.target_sha256, result_sha256: currentTaskReceipt.result_sha256,
    } : null;
  const report = {
    schema: 'pcb-agent-routing-review/1',
    generated_at: new Date().toISOString(),
    source: task?.task_type || 'unknown',
    task,
    candidate_result: currentRoutingIrResult,
    evidence: {
      candidate_only: currentRoutingIrResult.candidate_only === true,
      independent_grid_verification: currentRoutingIrResult.independent_grid_verification || 'unknown',
      routing_scope: currentRoutingIrResult.routing_scope || 'unknown',
      eda_access: false, design_writes: 0, native_drc: 'not_performed',
      electrical_connectivity: 'not_performed', manufacturing_validation: 'not_performed',
      save_reopen: 'not_performed',
    },
    limitations: [
      '这是 PCB-Agent 软件路由候选审核报告，不是嘉立创 EDA 原生布线或 DRC 报告。',
      '候选没有写入 EDA；未证明整网铜导通、原生 DRC、电气连通、制造验证、保存或独立会话重开。',
      '原生飞线限定模式只覆盖本次稳定捕获的端点对；整板网络未统计。',
    ],
  };
  try {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-routing-review.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('routing-ir-result').textContent = '已导出飞线候选审核报告；仅包含软件候选与未完成原生验收边界，未写入 EDA。';
  } catch {
    byId('routing-ir-result').textContent = '飞线候选审核报告导出失败；当前候选仍保留。';
  }
}

function exportCurrentTaskInventory() {
  if (!currentTaskInventory) return;
  try {
    const csv = buildTaskInventoryCsv(currentTaskInventory);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-model-task-inventory.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('task-inventory-export-message').textContent = `已导出内核提交模型清单 CSV（${blob.size} 字节）；未知数量保留 UNKNOWN，不代表 DRC 或工程验收。`;
  } catch {
    byId('task-inventory-export-message').textContent = '内核模型清单 CSV 导出失败；当前任务结果仍可下载 JSON 回执。';
  }
}

function exportGeometryResult() {
  if (!currentGeometryRun?.result && !currentGeometryRun?.error) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentGeometryRun, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-geometry-result.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('geometry-result-export-status').textContent = '已导出最近一次几何试算的实际输入、任务结果或内核错误及捕获时间；文件不是 DRC、电气或制造验证报告。';
}

function exportBomCostScenarios() {
  if (!currentBomCostResult) return;
  try {
    const csv = buildBomCostCsv(currentBomCostResult);
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-bom-cost-scenarios.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    bomCostExportMessage.textContent = `已导出 CSV（${blob.size} 字节）；包含三个方案及用户提供的价格来源。`;
  } catch {
    bomCostExportMessage.textContent = '成本方案 CSV 导出失败；原始任务结果仍可单独下载。';
  }
}

function initializeModelTasks() {
  if (modelTasks) return;
  let store;
  try {
    store = createStorageModelTaskStore(globalThis.eda?.sys_Storage);
  } catch (error) {
    modelTasks = new ModelValidationTasks({ capture: async () => { throw error; }, getKernel: () => kernel, onUpdate: renderTaskState });
    modelTasks.storageError = error instanceof Error ? error.message : 'task_store_storage_api_unavailable';
    modelTasks.ready = true;
    modelTasks.publish();
    return;
  }
  modelTasks = new ModelValidationTasks({
    capture: async () => {
      const api = globalThis.eda;
      if (!api) throw new Error('此 IFrame 未发现嘉立创 EDA API。');
      const snapshot = await captureWithPreflight(api);
      if (snapshot.status !== 'observed') throw new Error(snapshot.diagnostics[0] || '当前工程数据不可用。');
      return snapshot;
    },
    getKernel: () => kernel,
    store,
    onCapture: renderSnapshot,
    onModelSubmitted: (model, fresh) => {
      if (lastSnapshot !== fresh) return;
      renderLocalPcbIr(model, '本次校验任务已接受；预览、PCB-IR JSON 和工程分析报告均复用实际提交的模型，没有重新读取或重建。unknown 与 partial 覆盖按提交模型保留；这不是 DRC 结果。');
    },
    onUpdate: renderTaskState,
  });
  void modelTasks.initialize();
}

async function runTaskAction(action) {
  try {
    await action();
  } catch (error) {
    const state = {
      busy: false,
      active: modelTasks?.active ?? null,
      error: error instanceof Error ? error.message : '任务请求失败。',
    };
    renderTaskState(state);
  }
}

let activeDocumentRead = null;
let activeDocumentReadTimedOut = false;

async function captureWithPreflight(api) {
  if (currentHostApiHandshake.status === 'incompatible') {
    throw new Error(currentHostApiHandshake.reason || 'host_api_handshake_unavailable');
  }
  const updateProgress = message => showMessage(message);
  const preflight = await preflightCurrentScope(api, updateProgress);
  if (preflight.status !== 'observed') {
    throw new Error(preflight.diagnostics?.[0] || '当前工程数据不可用。');
  }
  return captureCurrentScope(api, preflight, updateProgress);
}

function completeActiveDocumentRead(operation) {
  if (activeDocumentRead !== operation) return;
  activeDocumentRead = null;
  if (!activeDocumentReadTimedOut) return;
  activeDocumentReadTimedOut = false;
  refreshButton.removeAttribute('aria-busy');
  refreshButton.disabled = currentHostApiHandshake.status === 'incompatible';
  refreshButton.textContent = '读取当前文档';
  refreshButton.setAttribute('aria-label', '上次宿主读取已结束；可重新读取当前文档');
  updateDesignApplyControls();
  updateDrcButton();
  updateRatlineButton();
  updateNetNameComparisonButton();
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  showMessage('上次宿主读取已结束；迟到结果已丢弃。确认当前文档后可以重新读取。');
}

async function awaitDocumentReadOperation(operation, timeoutMs, timeoutMessage) {
  activeDocumentRead = operation;
  activeDocumentReadTimedOut = false;
  operation.then(
    () => completeActiveDocumentRead(operation),
    () => completeActiveDocumentRead(operation),
  ).catch(() => {});
  let timeoutHandle;
  const timeout = new Promise((_, reject) => {
    timeoutHandle = setTimeout(() => {
      if (activeDocumentRead === operation) activeDocumentReadTimedOut = true;
      reject(new Error(timeoutMessage));
    }, timeoutMs);
  });
  try {
    return await Promise.race([timeout, operation]);
  } finally {
    clearTimeout(timeoutHandle);
  }
}

async function readCurrentDocument() {
  if (refreshButton.getAttribute('aria-busy') === 'true' || activeDocumentRead) return;
  if (currentHostApiHandshake.status === 'incompatible') {
    showMessage('宿主 API 版本握手未通过；读取保持关闭。请运行宿主诊断，兼容恢复后面板会自动重新读取规则。', 'bad');
    updateHostApiControls();
    return;
  }
  const refreshLabel = refreshButton.textContent;
  const readStartedAt = Date.now();
  refreshButton.setAttribute('aria-busy', 'true');
  refreshButton.textContent = '读取中…';
  refreshButton.setAttribute('aria-label', '正在读取当前 EDA 文档');
  const readAttempt = Number(refreshButton.getAttribute('data-read-attempt') || 0) + 1;
  refreshButton.setAttribute('data-read-attempt', String(readAttempt));
  trustedIsolatedBinding = null;
  updateDesignApplyControls();
  resetRatlineResult('正在重新读取工程；旧飞线结果已清除。');
  resetDrcResult('正在重新读取工程；旧 DRC 结果已清除。', '尚未检查');
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  pcbPreview.clear('正在重新读取当前文档…');
  renderCopperPrimitiveInventory(undefined, null);
  byId('copper-primitive-count').textContent = '正在重新读取当前文档…';
  clearIrPreview('正在刷新工程数据；旧 PCB-IR 预览已清除。');
  showMessage('读取当前 EDA 工程、焦点文档和支持的数据对象…');
  try {
    const api = globalThis.eda;
    if (!api) throw new Error('此 IFrame 未发现 globalThis.eda；iframe 到 EDA API 的宿主桥接尚未验证。');
    let snapshot;
    const updateProgress = message => showMessage(message);
    const preflightOperation = Promise.resolve().then(() => preflightCurrentScope(api, updateProgress));
    const preflight = await awaitDocumentReadOperation(preflightOperation, 5000,
      '读取预检超时（5 秒）；EDA 请求仍在后台等待，已锁定读取按钮，避免重复调用。');
    if (preflight.status !== 'observed') {
      throw new Error(preflight.diagnostics?.[0] || '当前工程数据不可用。');
    }
    const documentLabel = preflight.currentDocument.documentType === 3 ? 'PCB' : '原理图';
    showMessage('已定位当前' + documentLabel + '；正在读取工程对象和设计规则…');
    const captureOperation = Promise.resolve().then(() => captureCurrentScope(api, preflight, updateProgress));
    snapshot = await awaitDocumentReadOperation(captureOperation, 15000,
      '读取当前文档超时（15 秒）；EDA 请求仍在后台等待，已锁定读取按钮，避免重复调用。');
    if (snapshot.status !== 'observed') throw new Error(snapshot.diagnostics[0] || '当前工程数据不可用。');
    renderSnapshot(snapshot);
    if (!kernel) {
      kernel = new KernelConnection(api, kernelStateChanged);
      initializeModelTasks();
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : '读取失败，错误详情未知。';
    invalidateHostBoundState('读取失败；旧工程捕获、候选、审核和写回计划已失效。');
    const guidance = {
      current_project_unavailable: '请先在嘉立创 EDA 中打开工程，再点击“读取当前文档”重试。',
      current_document_unavailable: '请先在嘉立创 EDA 中选中原理图或 PCB 文档，再点击“读取当前文档”重试。',
      current_document_type_not_supported: '当前焦点不是原理图或 PCB；请在工程树打开 Schematic 或 PCB 文档后重试。',
      current_document_project_mismatch: '当前文档与工程焦点不一致；请重新选中同一工程下的原理图或 PCB 后重试。',
      pcb_document_empty: '当前 PCB 为空，没有器件、网络或板框；请先导入真实原理图或创建布局 Board。',
      component_inventory_invalid: 'EDA 返回了无效的 PCB 器件清单；本次捕获已停止，没有继续读取其他对象。请确认当前文档后重试。',
      component_inventory_read_failed: 'EDA 未能读取 PCB 器件清单；本次捕获已停止，没有重复调用。请先确认客户端正常响应，再重试。',
    };
    showMessage(guidance[message] || message, 'bad');
  } finally {
    refreshButton.removeAttribute('aria-busy');
    refreshButton.textContent = refreshLabel || '读取当前文档';
    if (activeDocumentRead && activeDocumentReadTimedOut) {
      refreshButton.setAttribute('aria-busy', 'true');
      refreshButton.disabled = true;
      refreshButton.textContent = '等待 EDA 返回…';
      refreshButton.setAttribute('aria-label', '读取超时但宿主请求仍在运行；请勿重复点击');
    } else {
      activeDocumentRead = null;
      activeDocumentReadTimedOut = false;
      refreshButton.disabled = currentHostApiHandshake.status === 'incompatible';
      refreshButton.setAttribute('aria-label', '读取当前文档（最近尝试 ' + (Date.now() - readStartedAt) + ' ms）');
    }
    updateDrcButton();
    updateRatlineButton();
    updateNetNameComparisonButton();
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  }
}

async function previewLocalPcbIr() {
  const button = byId('preview-ir');
  if (refreshButton.getAttribute('aria-busy') === 'true') {
    byId('ir-preview-message').textContent = '工程正在读取；读取结束后可生成预览。';
    return;
  }
  refreshButton.setAttribute('aria-busy', 'true');
  button.disabled = true;
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  clearIrPreview('正在只读捕获当前文档并生成 PCB-IR…');
  let capturedFreshSnapshot = false;
  try {
    const api = globalThis.eda;
    if (!api) throw new Error('当前 IFrame 未发现嘉立创 EDA API。');
    const snapshot = await captureWithPreflight(api);
    if (snapshot.status !== 'observed') throw new Error(snapshot.diagnostics[0] || '当前工程数据不可用。');
    renderSnapshot(snapshot);
    capturedFreshSnapshot = true;
    const target = await targetForSnapshot(snapshot);
    const model = await buildCapturePcbIrV1(snapshot, target);
    renderLocalPcbIr(model, '本地 PCB-IR V1 已生成；unknown 与 partial 覆盖按捕获事实保留。没有连接内核或修改 EDA。');
  } catch (error) {
    if (!capturedFreshSnapshot) clearCapturedSnapshot('预览读取失败；旧工程预览和统计已清除。');
    byId('ir-preview-json').textContent = '预览生成失败。';
    byId('ir-preview-message').textContent = error instanceof Error ? error.message : '本地 PCB-IR 生成失败。';
  } finally {
    button.disabled = currentHostApiHandshake.status === 'incompatible';
    refreshButton.removeAttribute('aria-busy');
    updateDrcButton();
    updateRatlineButton();
    updateNetNameComparisonButton();
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  }
}

function renderLocalPcbIr(model, message) {
  currentPcbIr = model;
  currentPcbIrTargetSha256 = lastSnapshotTarget?.target_sha256 || null;
  renderCapturedGeometryTrackOptions(model);
  renderPcbIrCoverage(model);
  exportIrButton.disabled = false;
  exportAnalysisReportButton.disabled = false;
  byId('ir-preview-json').textContent = JSON.stringify(model, null, 2);
  byId('ir-preview-details').open = true;
  byId('ir-preview-message').textContent = message;
}

function updateDesignWorkflowSummary(active = modelTasks?.active) {
  const documentType = lastSnapshot?.currentDocument?.status === 'observed'
    ? lastSnapshot.currentDocument.value.documentType === 3 ? 'pcb'
      : lastSnapshot.currentDocument.value.documentType === 1 ? 'schematic' : 'unknown'
    : 'unknown';
  const summary = buildDesignWorkflowSummary({
    capture: { status: lastSnapshot?.status === 'observed' ? 'observed' : 'unknown', document_type: documentType },
    currentTargetSha256: lastSnapshotTarget?.target_sha256 || null,
    pcbIr: currentPcbIr,
    pcbIrTargetSha256: currentPcbIrTargetSha256,
    task: active,
    taskResult: currentAutodesignResult,
    resultTaskId: currentAutodesignResultTaskId,
  });
  byId('design-workflow-summary').textContent = formatDesignWorkflowSummary(summary);
}

async function submitGeometryTask() {
  if (refreshButton.getAttribute('aria-busy') === 'true') return;
  if (lastSnapshot?.currentDocument?.status !== 'observed' || lastSnapshot.currentDocument.value.documentType !== 3) {
    byId('geometry-result').textContent = '请先读取当前 PCB 文档。';
    return;
  }
  let input;
  try {
    input = JSON.parse(byId('geometry-input').value);
  } catch {
    byId('geometry-result').textContent = 'JSON 格式错误；请检查几何试算输入。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
    !input.context || typeof input.context !== 'object' || Array.isArray(input.context)) {
    byId('geometry-result').textContent = '几何 JSON 顶层及 context 必须是对象。';
    return;
  }
  if (input.operation !== 'area' && geometryModeSelect.value && input.operation !== geometryModeSelect.value) {
    byId('geometry-result').textContent = '试算模式与 JSON 不一致；请载入当前选择，或手动编辑匹配的输入。';
    return;
  }
  geometryPreview.render(input);
  const outlineSelection = input.operation === 'area' ? capturedOutlineAreaSelection : null;
  const capturedSelection = input.operation === 'area' ? null : capturedGeometryTrackSelection;
  if (capturedSelection && capturedGeometrySelectionDirty) {
    byId('geometry-result').textContent = '捕获对象或测量端点选择已变化；请先载入新选择后再提交。';
    return;
  }
  const previousTask = modelTasks.active;
  let submittedInput;
  let capturedAt;
  byId('geometry-result').textContent = '正在重新捕获当前 PCB 身份并提交几何试算…';
  try {
    const task = await modelTasks.submitInput(lastSnapshot, 'geometry.evaluate', async (fresh, target) => {
      const taskInput = { ...input, context: { ...input.context, board_id: target.board.native_id } };
      submittedInput = taskInput;
      capturedAt = lastSnapshotCapturedAt;
      if (outlineSelection) {
        if (outlineSelection.boardId !== target.board.native_id ||
            outlineSelection.documentId !== fresh.currentDocument?.value?.uuid) {
          throw new Error('载入轮廓所属 Board 或 PCB 已变化；请重新选择轮廓。');
        }
        const report = buildCapturedBoardOutlineAreaInputs(fresh, { unit: outlineSelection.unit });
        const matches = report.rows.filter(row => row.primitiveId === outlineSelection.primitiveId);
        if (matches.length !== 1) throw new Error('所选轮廓已不可用或不再唯一；请重新读取。');
        submittedInput = matches[0].request;
        byId('geometry-input').value = JSON.stringify(submittedInput, null, 2);
        geometryPreview.render(submittedInput);
        return submittedInput;
      }
      if (!capturedSelection) return taskInput;
      if (capturedSelection.boardId !== target.board.native_id) {
        throw new Error('载入几何对象所属 Board 已变化；请重新生成预览并载入对象。');
      }
      const freshIr = await buildCapturePcbIrV1(fresh, target);
      const tracks = capturedGeometryObjects(freshIr);
      const selected = [capturedSelection.a, capturedSelection.b].map(id =>
        tracks.filter(track => track.primitiveId === id));
      if (selected.some(matches => matches.length !== 1) || selected[0][0].primitiveId === selected[1][0].primitiveId) {
        throw new Error('载入的 PCB 几何对象已变化或不再唯一；请重新生成预览并选择对象。');
      }
      const [a, b] = selected.map(matches => matches[0]);
      if (a.frameId !== b.frameId || a.unit !== b.unit) {
        throw new Error('最新 PCB 几何对象的坐标框架或单位不同，无法比较。');
      }
      if (capturedSelection.operation === 'point_distance') {
        if (input.operation !== 'point_distance' || a.frameId !== capturedSelection.frameId || a.unit !== capturedSelection.unit) {
          throw new Error('载入端点的试算模式、坐标框架或单位已变化；请重新载入。');
        }
        submittedInput = capturedPointDistanceInput(target.board.native_id, a, b,
          capturedSelection.aEndpoint, capturedSelection.bEndpoint);
        byId('geometry-input').value = JSON.stringify(submittedInput, null, 2);
        geometryPreview.render(submittedInput);
        return submittedInput;
      }
      if (input.operation !== 'relation') {
        throw new Error('载入的关系图元对应 JSON 模式已变化；请重新载入或手动编辑。');
      }
      taskInput.context.frame_id = a.frameId;
      taskInput.context.unit = a.unit;
      taskInput.a = a.shape;
      taskInput.b = b.shape;
      byId('geometry-input').value = JSON.stringify(taskInput, null, 2);
      geometryPreview.render(taskInput);
      return taskInput;
    });
    byId('geometry-result').textContent = `几何试算任务 ${task.taskId} 已${task.status === 'succeeded' ? '完成' : '接受'}；正在自动读取结果。`;
  } catch (error) {
    byId('geometry-result').textContent = error instanceof Error ? error.message : '几何试算提交失败。';
  } finally {
    if (submittedInput && modelTasks.active !== previousTask && modelTasks.active?.taskType === 'geometry.evaluate') {
      currentGeometryRun = {
        schema_version: 'pcb-agent-geometry-result/1',
        task_id: modelTasks.active.taskId,
        status: modelTasks.active.status,
        input: JSON.parse(JSON.stringify(submittedInput)),
        captured_at: capturedAt ?? null,
        result: null,
        error: null,
        scope: 'geometry_only_not_drc',
        ...(outlineSelection ? { input_origin: { kind: 'captured_outline_with_user_supplied_unit',
          primitive_id: outlineSelection.primitiveId, unit: outlineSelection.unit,
          physical_unit_verified: false, separate_outlines_combined: false } } : {}),
        ...(capturedSelection?.operation === 'point_distance' ? { input_origin: {
          kind: 'captured_primitive_endpoints', frame_id: submittedInput.context.frame_id,
          unit: submittedInput.context.unit, refreshed_before_submission: true,
          points: [{ primitive_id: capturedSelection.a, endpoint: capturedSelection.aEndpoint },
            { primitive_id: capturedSelection.b, endpoint: capturedSelection.bEndpoint }],
        } } : {}),
      };
      renderTaskState({ busy: modelTasks.busy, active: modelTasks.active, error: modelTasks.error });
    }
  }
}

function traceHintBundleMatchesTarget(bundle, target) {
  return bundle?.schema === 'tscircuit-pcb-trace-hint-bundle/1' &&
    bundle.board_id === target?.board?.native_id &&
    bundle.pcb_capture_sha256 === target?.documents?.[0]?.capture_sha256 &&
    target?.documents?.length === 1 && target.documents[0].kind === 'pcb';
}

function normalizeTraceHintCoordinate(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'string' && value.length <= 128 &&
    /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value) && Number.isFinite(Number(value))) return value;
  throw new Error('trace_hint_coordinate_invalid');
}

function normalizeTraceHintBundleForIpc(bundle) {
  const transform = bundle?.coordinate_transform;
  if (!transform || typeof transform !== 'object' || Array.isArray(transform) ||
    !Array.isArray(transform.matrix) || transform.matrix.length !== 4 ||
    !transform.offset_mm || typeof transform.offset_mm !== 'object' || Array.isArray(transform.offset_mm)) {
    throw new Error('trace_hint_transform_invalid');
  }
  if (!Array.isArray(bundle.hints)) throw new Error('trace_hint_records_invalid');
  return {
    ...bundle,
    coordinate_transform: {
      ...transform,
      matrix: transform.matrix.map(normalizeTraceHintCoordinate),
      offset_mm: {
        ...transform.offset_mm,
        x: normalizeTraceHintCoordinate(transform.offset_mm.x),
        y: normalizeTraceHintCoordinate(transform.offset_mm.y),
      },
    },
    hints: bundle.hints.map(hint => ({
      ...hint,
      route: Array.isArray(hint?.route) ? hint.route.map(point => ({
        ...point, x: normalizeTraceHintCoordinate(point?.x), y: normalizeTraceHintCoordinate(point?.y),
      })) : hint?.route,
    })),
  };
}

async function loadRoutingIrTraceHintBundle(file) {
  const status = byId('routing-ir-trace-hint-status');
  routingIrTraceHintBundle = null;
  routingIrTraceHintBundleSha256 = null;
  if (!file) {
    status.textContent = '未选择提示包；路由使用 PCB-Agent 默认寻路。';
    return;
  }
  if (!Number.isSafeInteger(file.size) || file.size < 2 || file.size > 1_000_000) {
    status.textContent = '提示包大小无效或超过 1 MB；没有载入任何路线提示。';
    return;
  }
  try {
    const importedBundle = JSON.parse(await file.text());
    if (!importedBundle || typeof importedBundle !== 'object' || Array.isArray(importedBundle) || !Array.isArray(importedBundle.hints) ||
      !Array.isArray(importedBundle.port_crosswalk) || !Array.isArray(importedBundle.coordinate_transform?.matrix) ||
      !lastSnapshot || lastSnapshot.currentDocument?.status !== 'observed' ||
      lastSnapshot.currentDocument.value.documentType !== 3) {
      throw new Error('bundle_shape_or_pcb_capture_required');
    }
    const unsupportedRouteDirective = importedBundle.hints.some(hint => hint && typeof hint === 'object' &&
      !Array.isArray(hint) && (Object.hasOwn(hint, 'subcircuit_id') ||
        (Array.isArray(hint.route) && hint.route.some(point => point && typeof point === 'object' &&
          !Array.isArray(point) && (Object.hasOwn(point, 'to_layer') || Object.hasOwn(point, 'trace_width') ||
            (Object.hasOwn(point, 'via') && point.via !== false) ||
            Object.keys(point).some(key => !['x', 'y', 'via'].includes(key)))))));
    if (unsupportedRouteDirective) throw new Error('trace_hint_unsupported_route');
    const bundle = normalizeTraceHintBundleForIpc(importedBundle);
    const target = lastSnapshotTarget || await targetForSnapshot(lastSnapshot);
    if (!traceHintBundleMatchesTarget(bundle, target)) throw new Error('bundle_target_mismatch');
    const digest = await sha256Hex(canonicalJson(bundle));
    routingIrTraceHintBundle = bundle;
    routingIrTraceHintBundleSha256 = digest;
    status.textContent = '已载入 ' + bundle.hints.length + ' 条 tscircuit 提示并绑定当前 PCB 捕获；仍须启用“仅路由原生飞线”，提示只作软 waypoint，失败时回退 PCB-Agent 默认路由。';
  } catch (error) {
    status.textContent = error?.message === 'bundle_target_mismatch'
      ? '提示包的 Board/capture 身份与当前 PCB 不一致；未载入。'
      : error?.message === 'trace_hint_unsupported_route'
        ? '当前适配只接受 route 的 x/y 软 waypoint；via、to_layer、trace_width 与 subcircuit 指令不支持，未载入。'
      : '提示包 JSON、字段或当前 PCB 捕获不符合要求；未载入。';
  }
}

async function buildStableRatlineRoutingInput(api, fresh, target) {
  const before = await readDrcTarget(api);
  if (!drcTargetMatchesSnapshot(before, fresh)) {
    throw new Error('读取飞线前 PCB 工程或焦点已变化；未提交候选。');
  }
  const ratlinesBefore = await readPcbRatlines(api);
  const pairResultBefore = buildRatlineRoutingPairs(ratlinesBefore, fresh?.details?.pads);
  if (pairResultBefore.status !== 'observed') {
    throw new Error('当前飞线批次不能安全用于增量路由（' + pairResultBefore.reason + '）；整批已取消。');
  }
  const middleSnapshot = await captureWithPreflight(api);
  if (middleSnapshot?.status !== 'observed') {
    throw new Error('无法在飞线读取期间重读当前 PCB 内容；本批路由已取消。');
  }
  const middleTarget = await targetForSnapshot(middleSnapshot);
  const ratlinesAfter = await readPcbRatlines(api);
  const pairResultAfter = buildRatlineRoutingPairs(ratlinesAfter, middleSnapshot?.details?.pads);
  const afterSnapshot = await captureWithPreflight(api);
  if (afterSnapshot?.status !== 'observed') {
    throw new Error('无法在飞线重读后确认 PCB 内容；本批路由已取消。');
  }
  const afterTarget = await targetForSnapshot(afterSnapshot);
  const after = await readDrcTarget(api);
  if (!sameDrcTarget(before, after) || !drcTargetMatchesSnapshot(after, afterSnapshot) ||
    middleTarget.target_sha256 !== target.target_sha256 ||
    afterTarget.target_sha256 !== target.target_sha256) {
    throw new Error('飞线读取期间 PCB 内容或目标身份发生变化；本次结果已丢弃。');
  }
  if (pairResultAfter.status !== 'observed' ||
    ratlineRowsSignature(ratlinesBefore.rows) === null ||
    ratlineRowsSignature(ratlinesBefore.rows) !== ratlineRowsSignature(ratlinesAfter.rows) ||
    canonicalJson(pairResultBefore.pairs) !== canonicalJson(pairResultAfter.pairs)) {
    throw new Error('前后两次原生飞线捕获不一致或不完整；本批路由已取消。');
  }
  return {
    ratline_pairs: pairResultAfter.pairs,
    ratline_capture: {
      pcb_capture_sha256: target.documents[0].capture_sha256,
      pair_set_sha256: await sha256Hex(canonicalJson(pairResultAfter.pairs)),
    },
  };
}

async function submitRoutingIrTask() {
  if (refreshButton.getAttribute('aria-busy') === 'true') return;
  if (currentNetlistGate?.canGenerateCandidate === false) {
    byId('routing-ir-result').textContent = netlistGateMessage(currentNetlistGate) || '当前网表比较已发现 mismatch；没有提交路由任务。';
    return;
  }
  if (lastSnapshot?.currentDocument?.status !== 'observed' || lastSnapshot.currentDocument.value.documentType !== 3) {
    byId('routing-ir-result').textContent = '请先读取当前 PCB 文档。';
    return;
  }
  const submittedSnapshot = lastSnapshot;
  const submittedTraceHintBundle = routingIrTraceHintBundle;
  const submittedTraceHintBundleSha256 = routingIrTraceHintBundleSha256;
  const pitch = routingIrGridPitch.value.trim();
  const objectiveProfile = routingIrObjectiveProfile.value || 'balanced';
  if (!['balanced', 'shorter_planar_path'].includes(objectiveProfile)) {
    byId('routing-ir-result').textContent = '路由策略无效；请选择平衡或短路径优先后重试。';
    return;
  }
  const currentPairStatistic = submittedSnapshot?.statistics?.differentialPairs;
  const capturedPairs = currentPairStatistic?.status === 'observed' &&
    Array.isArray(submittedSnapshot?.details?.differentialPairs) &&
    currentPairStatistic.value?.count === submittedSnapshot.details.differentialPairs.length
    ? submittedSnapshot.details.differentialPairs : null;
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(pitch) || Number(pitch) <= 0) {
    byId('routing-ir-result').textContent = '请输入正数网格间距（mm）；未提交路由任务。';
    return;
  }
  let rules;
  try {
    rules = JSON.parse(routingIrRules.value || '{}');
  } catch {
    byId('routing-ir-result').textContent = '路由规则 JSON 格式错误；未提交路由任务。';
    return;
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    byId('routing-ir-result').textContent = '路由规则必须是 JSON 对象；未提交路由任务。';
    return;
  }
  let differentialPairRules;
  try {
    differentialPairRules = JSON.parse(routingIrDifferentialPairRules.value || '{}');
  } catch {
    byId('routing-ir-result').textContent = '差分对中心距 JSON 格式错误；未提交路由任务。';
    return;
  }
  if (!differentialPairRules || typeof differentialPairRules !== 'object' || Array.isArray(differentialPairRules)) {
    byId('routing-ir-result').textContent = '差分对中心距规则必须是 JSON 对象；未提交路由任务。';
    return;
  }
  const hasDifferentialPairRules = Object.keys(differentialPairRules).length > 0;
  if (hasDifferentialPairRules && routingIrDifferentialPairRulesBoundSnapshot !== submittedSnapshot) {
    byId('routing-ir-result').textContent = '差分规则来自旧 PCB 捕获或尚未由本次捕获确认；请重新编辑规则后提交，未提交路由任务。';
    return;
  }
  if (capturedPairs === null) {
    byId('routing-ir-result').textContent = '当前 PCB 差分对清单未知或不完整；请刷新捕获后再提交，未提交路由任务。';
    return;
  }
  if (capturedPairs.length > 0 && !hasDifferentialPairRules) {
    byId('routing-ir-result').textContent = '当前 PCB 已观测到差分对；请为每一对填写中心距和容差，未提交路由任务。';
    return;
  }
  const pairSetDigest = (rows) => canonicalJson(rows.map(row => ({
    name: row.name, positiveNet: row.positiveNet, negativeNet: row.negativeNet,
  })));
  const pairInventoryDigest = async (statistic, rows, valid) => sha256Hex(canonicalJson({
    status: statistic?.status || 'unknown', count: statistic?.value?.count ?? null,
    rows: valid ? pairSetDigest(rows) : null,
  }));
  const submittedPairDigest = await pairInventoryDigest(currentPairStatistic, capturedPairs, true);
  if (lastSnapshot !== submittedSnapshot) {
    byId('routing-ir-result').textContent = 'PCB 捕获在路由输入校验期间已刷新；请核对新捕获并重新确认规则，未提交任务。';
    return;
  }
  if (hasDifferentialPairRules) {
    if (!capturedPairs.length) {
      byId('routing-ir-result').textContent = '当前捕获没有可配置的完整差分对清单；已拒绝差分规则，未提交路由。';
      return;
    }
    const expectedPairIds = capturedPairs.map((_row, index) => 'differential-pair:' + index).sort();
    const validRules = JSON.stringify(Object.keys(differentialPairRules).sort()) === JSON.stringify(expectedPairIds) &&
      Object.values(differentialPairRules).every(rule => {
        if (!rule || typeof rule !== 'object' || Array.isArray(rule) ||
          Object.keys(rule).length !== 2 ||
          typeof rule.pair_spacing_mm !== 'string' || typeof rule.pair_spacing_tolerance_mm !== 'string' ||
          !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(rule.pair_spacing_mm) ||
          !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(rule.pair_spacing_tolerance_mm)) return false;
        const spacing = Number(rule.pair_spacing_mm);
        const tolerance = Number(rule.pair_spacing_tolerance_mm);
        return Number.isFinite(spacing) && Number.isFinite(tolerance) && spacing > 0 &&
          tolerance >= 0 && tolerance < spacing;
      });
    if (!validRules) {
      byId('routing-ir-result').textContent = '差分规则必须逐对提供当前 pair_id、正中心距字符串与小于中心距的非负容差；未提交路由。';
      return;
    }
  }
  const useRatlinePairs = routingIrRatlineOnly.checked;
  if (submittedTraceHintBundle && !useRatlinePairs) {
    byId('routing-ir-result').textContent = 'tscircuit 提示仅支持显式原生飞线端点模式；请勾选“仅路由本 PCB 当前完整原生飞线”，未提交任务。';
    return;
  }
  if (submittedTraceHintBundle) {
    const hintTarget = lastSnapshotTarget || await targetForSnapshot(submittedSnapshot);
    if (!traceHintBundleMatchesTarget(submittedTraceHintBundle, hintTarget)) {
      byId('routing-ir-trace-hint-status').textContent = '提示包已与当前捕获失配；请按当前 Board/capture 重新加载。';
      byId('routing-ir-result').textContent = 'tscircuit 提示包与当前 PCB 捕获身份不一致；没有提交路由任务。';
      return;
    }
  }
  if (hasDifferentialPairRules && useRatlinePairs) {
    byId('routing-ir-result').textContent = '首版差分对联动路由暂不与独立飞线模式组合；请关闭“仅路由飞线”或先执行普通双腿差分候选。';
    return;
  }
  if (useRatlinePairs && (!ratlineCaptureMatchesCurrentPcb() ||
    currentRatlineExport?.result?.complete !== true || currentRatlineExport.result.truncated !== false ||
    !Array.isArray(currentRatlineExport.result.rows) || currentRatlineExport.result.rows.length === 0)) {
    byId('routing-ir-result').textContent = '增量路由需要先完整读取当前 PCB 原生飞线；飞线为空、截断、失效或跨捕获时不会提交。';
    return;
  }
  byId('routing-ir-result').textContent = useRatlinePairs
    ? '正在重新捕获 PCB 与原生飞线端点；仅提交当前完整飞线对。规则/端点不完整时会拒绝候选…'
    : '正在重新捕获 PCB 身份、焊盘、网络、现有铜和规则；将按最新事实评估候选，不会猜测 unknown…';
  byId('routing-ir-result-json').textContent = '正在等待 PCB-IR 路由候选。';
  currentDesignApplyPlan = null;
  currentRoutingIrResult = null;
  currentRoutingIrResultTaskId = null;
  exportRoutingIrReportButton.disabled = true;
  byId('routing-ir-objective-summary').textContent = '正在按所选策略重新评估；旧候选不能再生成写回计划。';
  byId('design-apply-plan-json').textContent = '正在生成新路由候选，旧写回计划已作废。';
  let objectiveContextSha = null;
  try {
    const task = await modelTasks.submitInput(submittedSnapshot, 'routing.ir.plan', async (fresh, target) => {
      const freshPairs = fresh?.statistics?.differentialPairs?.status === 'observed' &&
        Array.isArray(fresh.details?.differentialPairs) &&
        fresh.statistics.differentialPairs.value?.count === fresh.details.differentialPairs.length
        ? fresh.details.differentialPairs : null;
      if (await pairInventoryDigest(fresh?.statistics?.differentialPairs, freshPairs || [], freshPairs !== null) !== submittedPairDigest) {
        throw new Error('PCB 差分对清单在规则输入后发生变化或读取不完整；请刷新清单并重新填写中心距，旧规则不会套用新捕获。');
      }
      const input = {
        pcb_ir: await buildCapturePcbIrV1(fresh, target),
        board_id: target.board.native_id,
        grid_pitch_mm: pitch,
        rules,
        routing_objective_profile: objectiveProfile,
      };
      if (Object.keys(differentialPairRules).length) {
        input.differential_pair_rules = differentialPairRules;
        routingIrDifferentialPairRulesBoundSnapshot = fresh;
      }
      if (useRatlinePairs) {
        Object.assign(input, await buildStableRatlineRoutingInput(globalThis.eda, fresh, target));
      }
      if (submittedTraceHintBundle) {
        if (!useRatlinePairs || !traceHintBundleMatchesTarget(submittedTraceHintBundle, target)) {
          throw new Error('tscircuit 提示包与重新读取的 PCB/捕获不匹配；未提交提示路线。');
        }
        input.trace_hint_bundle = submittedTraceHintBundle;
        input.trace_hint_bundle_sha256 = submittedTraceHintBundleSha256;
      }
      const ratlineInputSha = useRatlinePairs ? await sha256Hex(canonicalJson({
        ratline_pairs: input.ratline_pairs || null, ratline_capture: input.ratline_capture || null,
      })) : null;
      objectiveContextSha = await sha256Hex(canonicalJson({
        target_sha256: target.target_sha256, grid_pitch_mm: pitch, rules,
        differential_pair_rules: differentialPairRules, ratline_only: useRatlinePairs,
        ratline_input_sha256: ratlineInputSha,
        trace_hint_bundle_sha256: submittedTraceHintBundleSha256 || null,
      }));
      return input;
    });
    if (task?.taskId && objectiveContextSha) {
      routingObjectiveRunContextByTaskId.set(task.taskId, { contextSha: objectiveContextSha, profile: objectiveProfile });
      while (routingObjectiveRunContextByTaskId.size > 24) {
        routingObjectiveRunContextByTaskId.delete(routingObjectiveRunContextByTaskId.keys().next().value);
      }
      renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? task,
        error: modelTasks?.error ?? null });
    }
    byId('routing-ir-result').textContent = 'PCB-IR 路由任务 ' + task.taskId + ' 已' +
      (task.status === 'succeeded' ? '完成' : '接受') + '；正在自动读取结果。';
  } catch (error) {
    byId('routing-ir-result').textContent = error instanceof Error ? error.message : 'PCB-IR 路由任务提交失败。';
  }
}

function freeroutingCandidateRecovery(code) {
  const messages = {
    freerouting_candidate_executable_unavailable: '本机未找到 FreeRouting CLI。安装官方独立 CLI，或设置 PCB_AGENT_FREEROUTING_EXECUTABLE 指向本地程序；PCB-Agent 不会下载或捆绑该引擎。',
    freerouting_candidate_input_limit_exceeded: 'EDA 导出的 DSN 超出当前 IPC 安全上限（650 KB）；没有提交路由任务。',
    freerouting_candidate_input_invalid: 'EDA 导出的 DSN 结构无效；没有启动 FreeRouting。',
    freerouting_candidate_input_unavailable: '无法读取 EDA 导出的 DSN 文件；没有启动 FreeRouting。',
    freerouting_candidate_target_changed: 'DSN 导出期间当前工程或 PCB 文档发生变化；已丢弃输入，没有启动 FreeRouting。请重新读取后重试。',
    freerouting_candidate_staging_failed: '无法在临时目录暂存 DSN；没有写入 EDA。请检查本机临时目录可用性。',
    freerouting_candidate_payload_limit_exceeded: 'FreeRouting 输出超出当前 IPC 安全上限（650 KB）；没有导出候选。',
    freerouting_candidate_timeout: 'FreeRouting 运行超过 2 小时后已停止；没有导出候选。',
    freerouting_candidate_engine_failed: 'FreeRouting CLI 未正常完成或没有生成 SES 文件；请检查本地安装版本。',
    freerouting_candidate_output_invalid: 'FreeRouting 输出不是完整 SES 会话；候选已拒绝。',
    freerouting_dsn_export_unavailable: '当前 EDA API 未提供 DSN 导出；请确认打开的是 PCB 文档和当前 Pro API 版本。',
    freerouting_candidate_result_invalid: 'SES 回执摘要或文件内容无效；没有下载。',
    freerouting_candidate_download_unavailable: '当前面板不能下载 SES 文件。',
    freerouting_candidate_target_changed_before_import: '导入前检测到 PCB 目标变化；已取消 SES 导入，没有开始工程写入。请重新读取并生成候选。',
    freerouting_candidate_preflight_timeout: '导入前 EDA 读取超过 30 秒；已取消本次操作，没有派发 SES 写入。请确认宿主响应后重新读取。',
    freerouting_candidate_preflight_pending: '上一次导入前读取仍在等待宿主返回；为避免并发读取，当前 SES 导入保持禁用。',
    freerouting_candidate_import_unknown: 'SES 导入结果未知；防重放门禁已锁定，禁止再次导入。请检查当前隔离副本。',
    freerouting_candidate_save_unknown: '导入后保存或防重放记录结果未知；已禁止重试，请检查隔离副本。',
    freerouting_candidate_readback_unknown: '保存后 PCB 读回未确认；禁止再次导入，请检查隔离副本。',
    freerouting_candidate_readback_inventory_incomplete: 'SES 导入后图元目录不完整；无法证明非路由对象未改变，已禁止重试，请检查隔离副本。',
    freerouting_candidate_readback_nonrouting_changed: 'SES 导入后检测到器件、焊盘、网络、板框或其他非路由图元变化；已禁止重试，请检查隔离副本。',
    freerouting_candidate_postcheck_incomplete: 'SES 已导入、保存且当前 PCB 身份读回已确认；飞线或原生 DRC 后检查未完成。候选已锁定防重放，请重新运行对应检查。',
    freerouting_candidate_target_changed_after_import: 'SES 导入期间目标发生变化；写入结果未知且已锁定，请检查隔离副本，不要重试。',
  };
  return messages[code] || 'FreeRouting 候选任务失败；未写入 EDA。';
}

async function submitFreeroutingCandidateTask() {
  if (refreshButton.getAttribute('aria-busy') === 'true') {
    freeroutingCandidateStatus.textContent = 'EDA 正在读取文档；请等待读取结束后再生成 FreeRouting 候选。';
    return;
  }
  if (lastSnapshot?.currentDocument?.status !== 'observed' ||
      lastSnapshot.currentDocument.value.documentType !== 3) {
    freeroutingCandidateStatus.textContent = '请先读取当前 PCB 文档；没有启动 FreeRouting。';
    return;
  }
  const maxPassesText = byId('freerouting-max-passes').value.trim();
  if (!/^(?:[1-9][0-9]{0,3})$/.test(maxPassesText) || Number(maxPassesText) > 2000) {
    freeroutingCandidateStatus.textContent = '最大迭代轮数必须是 1–2000 的整数；没有启动 FreeRouting。';
    return;
  }
  initializeModelTasks();
  const submittedSnapshot = lastSnapshot;
  freeroutingCandidateStatus.textContent = '正在从当前 PCB 导出 DSN 并提交本地 FreeRouting 候选任务；不会导入或修改 EDA。';
  downloadFreeroutingCandidateButton.disabled = true;
  try {
    const task = await modelTasks.submitInput(
      submittedSnapshot,
      'routing.freerouting.candidate',
      async (fresh, target) => {
        if (lastSnapshot !== fresh) throw new Error('当前 PCB 捕获已变化；没有导出 DSN。');
        const api = globalThis.eda;
        const owner = api?.pcb_ManufactureData;
        if (typeof owner?.getDsnFile !== 'function') throw new Error('freerouting_dsn_export_unavailable');
        let file;
        try {
          file = await owner.getDsnFile('pcb-agent-candidate.dsn');
        } catch {
          throw new Error('freerouting_dsn_export_unavailable');
        }
        if (lastSnapshot !== fresh) throw new Error('freerouting_candidate_target_changed');
        try {
          const exportedSnapshot = await captureWithPreflight(api);
          const exportedTarget = await targetForSnapshot(exportedSnapshot);
          if (exportedTarget.target_sha256 !== target.target_sha256 || lastSnapshot !== fresh) {
            throw new Error('freerouting_candidate_target_changed');
          }
        } catch {
          throw new Error('freerouting_candidate_target_changed');
        }
        return { dsn_base64: await encodeDsnFile(file), max_passes: Number(maxPassesText) };
      },
    );
    freeroutingCandidateStatus.textContent = 'FreeRouting 本地候选任务 ' + task.taskId + ' 已' +
      (task.status === 'succeeded' ? '完成' : '提交') + '；可用“刷新任务状态”读取结果，完成后再下载 SES。';
  } catch (error) {
    const code = error instanceof Error ? error.message : 'freerouting_candidate_engine_failed';
    freeroutingCandidateStatus.textContent = freeroutingCandidateRecovery(code);
    throw error;
  }
}

async function downloadCurrentFreeroutingCandidate() {
  const active = modelTasks?.active;
  if (active?.taskType !== 'routing.freerouting.candidate' || active.status !== 'succeeded' ||
      active.target?.target_sha256 !== lastSnapshotTarget?.target_sha256 ||
      active.result?.schema !== 'pcb-agent-freerouting-candidate/1') {
    freeroutingCandidateStatus.textContent = 'SES 候选不属于当前已读取 PCB 或尚未完成；请重新核对任务状态。';
    return;
  }
  try {
    await downloadCandidateSes(active.result);
    freeroutingCandidateStatus.textContent = `已下载本地 FreeRouting SES 候选（${active.result.output_bytes} 字节）。未独立复核、未运行原生 DRC、未写入 EDA；不得作为制造通过证明。`;
  } catch (error) {
    freeroutingCandidateStatus.textContent = freeroutingCandidateRecovery(
      error instanceof Error ? error.message : 'freerouting_candidate_result_invalid',
    );
  }
}

function awaitFreeroutingOperation(operation, timeoutMs, timeoutCode) {
  let timeoutHandle;
  const timeout = new Promise((resolve, reject) => {
    timeoutHandle = setTimeout(() => reject(new Error(timeoutCode)), timeoutMs);
  });
  return Promise.race([Promise.resolve().then(operation), timeout]).finally(() => clearTimeout(timeoutHandle));
}

async function captureFreeroutingImportPreflight(api) {
  if (freeroutingCandidatePreflightPending) throw new Error('freerouting_candidate_preflight_pending');
  freeroutingCandidatePreflightPending = true;
  updateDesignApplyControls();
  const operation = Promise.resolve().then(() => captureWithPreflight(api));
  const release = () => {
    freeroutingCandidatePreflightPending = false;
    updateDesignApplyControls();
  };
  operation.then(release, release);
  return awaitFreeroutingOperation(() => operation, 30000, 'freerouting_candidate_preflight_timeout');
}

async function applyFreeroutingCandidateToIsolatedCopy() {
  if (currentHostApiHandshake.status !== 'compatible') {
    freeroutingCandidateStatus.textContent = 'SES 导入已拒绝：宿主 API 版本握手未通过；未写入 EDA。';
    return;
  }
  const active = modelTasks?.active;
  const binding = trustedIsolatedBinding;
  const api = globalThis.eda;
  const sourceTarget = active?.target;
  if (freeroutingCandidateApplyInProgress) return;
  if (active?.taskType !== 'routing.freerouting.candidate' || active.status !== 'succeeded' ||
      active.result?.schema !== 'pcb-agent-freerouting-candidate/1' ||
      sourceTarget?.target_sha256 !== lastSnapshotTarget?.target_sha256 ||
      !isTrustedIsolatedCopyBinding(binding) || binding.target?.target_sha256 !== sourceTarget?.target_sha256 ||
      currentNetlistGate?.canWrite !== true || isolatedCopyInProgress || designWriteOutcomeUnknown ||
      Boolean(designWriteGuardError) || nativeRoutingRunning || nativeRoutingJobId !== null) {
    freeroutingCandidateStatus.textContent = 'SES 导入已拒绝：候选、可信隔离副本或通过的网表门禁与当前 PCB 不匹配；未写入 EDA。';
    return;
  }
  if (summarizeRunMode(api).mode !== 'offline' || summarizeRunMode(api).status !== 'observed') {
    freeroutingCandidateStatus.textContent = 'SES 导入只允许已确认的 EDA 离线模式；当前模式不满足，未写入 EDA。';
    return;
  }
  if (typeof api?.pcb_Document?.importAutoRouteSesFile !== 'function' ||
      typeof api?.sys_Dialog?.showConfirmationMessage !== 'function') {
    freeroutingCandidateStatus.textContent = '当前宿主缺少官方 SES 导入或原生确认 API；未写入 EDA。';
    return;
  }

  freeroutingCandidateApplyInProgress = true;
  applyFreeroutingCandidateButton.disabled = true;
  let guardHandle = null;
  let importDispatched = false;
  let saveConfirmed = false;
  let readbackConfirmed = false;
  let writebackGuard;
  let importPlan;
  let importReadback;
  try {
    const sesBytes = await decodeCandidateSes(active.result);
    importPlan = await buildFreeroutingImportGuardPlan(sourceTarget, active.result);
    writebackGuard = createNativeWritebackGuard(api.sys_Storage);
    await writebackGuard.inspect(sourceTarget, importPlan);
    const host = createOfficialEdaWriteHost(api, () => trustedIsolatedBinding);
    if (await host.assertTarget(sourceTarget) !== true) {
      throw new Error('freerouting_candidate_target_changed_before_import');
    }
    const approved = await requestEdaConfirmation({
      api,
      message: `即将把本地 FreeRouting SES 候选（${active.result.output_bytes} 字节）导入当前已绑定的离线隔离 PCB，并请求原生保存。该候选尚未由 PCB-Agent 独立复核；原始工程不会写入。继续？`,
      title: 'PCB-Agent 导入 FreeRouting 候选',
      confirmLabel: '授权导入隔离副本',
      cancelLabel: '取消',
    });
    if (approved !== true) {
      freeroutingCandidateStatus.textContent = '用户取消 SES 导入；没有创建写入 attempt，也没有修改 EDA。';
      return;
    }
    const freshSnapshot = await captureFreeroutingImportPreflight(api);
    const freshTarget = await targetForSnapshot(freshSnapshot);
    if (freshTarget.target_sha256 !== sourceTarget.target_sha256 || lastSnapshotTarget?.target_sha256 !== sourceTarget.target_sha256 ||
        currentNetlistGate?.canWrite !== true || !isTrustedIsolatedCopyBinding(trustedIsolatedBinding) ||
        trustedIsolatedBinding.target?.target_sha256 !== sourceTarget.target_sha256 ||
        summarizeRunMode(api).status !== 'observed' || summarizeRunMode(api).mode !== 'offline' ||
        await host.assertTarget(sourceTarget) !== true) {
      throw new Error('freerouting_candidate_target_changed_before_import');
    }
    const authorizedFreshDrc = await runAuthorizedFreshNetlistDrc(api, sourceTarget);
    guardHandle = await writebackGuard.begin(sourceTarget, importPlan);
    const dispatchSnapshot = await captureFreeroutingImportPreflight(api);
    const dispatchTarget = await targetForSnapshot(dispatchSnapshot);
    if (dispatchTarget.target_sha256 !== sourceTarget.target_sha256 || currentNetlistGate?.canWrite !== true ||
        currentDrcSnapshot !== lastSnapshot || currentDrcResult !== authorizedFreshDrc.result ||
        currentDrcSequence !== authorizedFreshDrc.sequence || currentNativeNetlistComparison !== authorizedFreshDrc.comparison ||
        !isTrustedIsolatedCopyBinding(trustedIsolatedBinding) ||
        trustedIsolatedBinding.target?.target_sha256 !== sourceTarget.target_sha256 ||
        summarizeRunMode(api).status !== 'observed' || summarizeRunMode(api).mode !== 'offline' ||
        await host.assertTarget(sourceTarget) !== true) throw new Error('freerouting_candidate_target_changed_before_import');
    const sesFile = new File([sesBytes], 'pcb-agent-freerouting-candidate.ses',
      { type: 'application/octet-stream' });
    importDispatched = true;
    const imported = await awaitFreeroutingOperation(
      () => api.pcb_Document.importAutoRouteSesFile(sesFile), 60000, 'freerouting_candidate_import_unknown',
    );
    if (imported !== true) throw new Error('freerouting_candidate_import_unknown');
    const postImportSnapshot = await awaitFreeroutingOperation(
      () => captureWithPreflight(api), 30000, 'freerouting_candidate_readback_unknown',
    );
    importReadback = verifyFreeroutingImportReadback(dispatchSnapshot, postImportSnapshot);
    if (importReadback.status === 'unknown') throw new Error('freerouting_candidate_readback_inventory_incomplete');
    if (importReadback.status !== 'pass') throw new Error('freerouting_candidate_readback_nonrouting_changed');
    const postImportTarget = await targetForSnapshot(postImportSnapshot);
    if (!sameNativeRoutingTargetIdentity(sourceTarget, postImportTarget) ||
        await host.assertTarget(sourceTarget) !== true) {
      throw new Error('freerouting_candidate_target_changed_after_import');
    }
    const saveResult = await awaitFreeroutingOperation(
      () => api.pcb_Document.save(), 30000, 'freerouting_candidate_save_unknown',
    );
    if (saveResult !== true || await host.assertTarget(sourceTarget) !== true) {
      throw new Error('freerouting_candidate_save_unknown');
    }
    const savedHandle = guardHandle;
    try {
      await writebackGuard.settle(savedHandle, { status: 'save_requested' });
      guardHandle = null;
      saveConfirmed = true;
    } catch {
      designWriteOutcomeUnknown = true;
      throw new Error('freerouting_candidate_save_unknown');
    }
    currentDesignApplyPlan = null;
    designWriteGuardError = null;
    designWriteGuardProbeKey = null;
    designWriteGuardProbeState = 'idle';
    designWriteOutcomeUnknown = false;
    const pendingReopen = createPendingReopenReceipt({
      writebackReceipt: { status: 'save_requested', attempt_id: savedHandle.attempt_id,
        plan_sha256: importPlan.plan_sha256, operation_count: 1 },
      target: sourceTarget,
    });
    currentIndependentReopenReceipt = safeReopenSummary(pendingReopen);
    try { await persistPendingReopenReceipt(api.sys_Storage, pendingReopen); } catch { }
    currentDesignApplyReceipt = {
      schema: 'pcb-agent-native-writeback-receipt/1',
      candidate_id: 'freerouting-ses-candidate',
      task_id: active.taskId,
      attempt_id: savedHandle.attempt_id,
      plan_sha256: importPlan.plan_sha256,
      target_sha256: sourceTarget.target_sha256,
      status: 'save_requested',
      operation_count: 1,
      readback_status: 'pending',
      nonrouting_readback: importReadback,
      persistence: 'not_independently_verified',
      independent_reopen: currentIndependentReopenReceipt,
      replay_guard_status: 'save_requested',
      native_ratlines: { status: 'pending', complete: false, total: null },
      native_drc: { status: 'pending', state: 'unknown' },
      netlist_gate: { status: 'pending', can_write: null },
    };
    freeroutingCandidateStatus.textContent = 'SES 已导入且 save() 返回 true；正在从当前隔离副本重新读取、运行原生 DRC 并检查飞线。独立会话重开尚未验证。';
    await readCurrentDocument();
    if (!isCapturedPcbTarget(lastSnapshot)) throw new Error('freerouting_candidate_readback_unknown');
    const readbackTarget = await targetForSnapshot(lastSnapshot);
    if (!sameNativeRoutingTargetIdentity(sourceTarget, readbackTarget) || !trustedIsolatedCopy) {
      throw new Error('freerouting_candidate_target_changed_after_import');
    }
    lastSnapshotTarget = readbackTarget;
    trustedIsolatedBinding = bindIsolatedCopyToTarget(trustedIsolatedCopy, readbackTarget);
    if (!nativeRoutingBindingMatchesSnapshot(lastSnapshot)) throw new Error('freerouting_candidate_readback_unknown');
    readbackConfirmed = true;
    currentDesignApplyReceipt.readback_status = 'capture_target_identity_confirmed';
    try { await persistWritebackSummary(api.sys_Storage, currentDesignApplyReceipt); } catch { }
    await runCurrentPcbDrc();
    await readCurrentPcbRatlines();
    const ratlineResult = currentRatlineSnapshot === lastSnapshot ? currentRatlineExport?.result : null;
    const drcResult = currentDrcSnapshot === lastSnapshot ? currentDrcResult : null;
    currentDesignApplyReceipt = {
      ...currentDesignApplyReceipt,
      readback_status: 'capture_target_identity_confirmed',
      nonrouting_readback: importReadback,
      native_ratlines: ratlineResult?.status === 'observed'
        ? { status: 'observed', complete: ratlineResult.complete === true && ratlineResult.truncated !== true,
          total: ratlineResult.complete === true && ratlineResult.truncated !== true ? ratlineResult.total : null }
        : { status: 'unknown', complete: false, total: null },
      native_drc: drcResult
        ? { status: 'observed', state: drcResult.state }
        : { status: 'unknown', state: 'unknown' },
      netlist_gate: currentNetlistGate
        ? { status: currentNetlistGate.status, can_write: currentNetlistGate.canWrite === true }
        : { status: 'unknown', can_write: false },
    };
    try { await persistWritebackSummary(api.sys_Storage, currentDesignApplyReceipt); } catch { }
    freeroutingCandidateStatus.textContent = `SES 已导入隔离副本并请求保存；非路由图元读回 ${currentDesignApplyReceipt.nonrouting_readback?.status === 'pass' ? '通过' : '未知'}；当前读回：飞线 ${currentDesignApplyReceipt.native_ratlines.complete
      ? currentDesignApplyReceipt.native_ratlines.total + ' 条' : '未知/不完整'}，原生 DRC ${currentDesignApplyReceipt.native_drc.state}。这是第三方候选，不是独立 PCB-Agent 布线复核；独立会话重开和制造仍未验证。`;
  } catch (error) {
    if (guardHandle) {
      const errorCode = error instanceof Error && [
        'freerouting_candidate_import_unknown',
        'freerouting_candidate_save_unknown',
        'freerouting_candidate_readback_unknown',
        'freerouting_candidate_readback_inventory_incomplete',
        'freerouting_candidate_readback_nonrouting_changed',
        'freerouting_candidate_target_changed_after_import',
      ].includes(error.message) ? error.message : 'freerouting_candidate_import_unknown';
      try {
        await writebackGuard.settle(guardHandle, {
          status: importDispatched ? 'outcome_unknown' : 'not_started',
          errorCode: importDispatched ? errorCode : null,
        });
      } catch { }
    }
    if (saveConfirmed && readbackConfirmed && currentDesignApplyReceipt) {
      currentDesignApplyReceipt = {
        ...currentDesignApplyReceipt,
        native_ratlines: { status: 'unknown', complete: false, total: null },
        native_drc: { status: 'unknown', state: 'unknown' },
      };
      try { await persistWritebackSummary(api.sys_Storage, currentDesignApplyReceipt); } catch { }
    }
    if (importDispatched && (!saveConfirmed || !readbackConfirmed)) designWriteOutcomeUnknown = true;
    const recoveryCode = importDispatched
      ? (saveConfirmed && readbackConfirmed ? 'freerouting_candidate_postcheck_incomplete' : error instanceof Error && [
        'freerouting_candidate_import_unknown',
        'freerouting_candidate_save_unknown',
        'freerouting_candidate_readback_unknown',
        'freerouting_candidate_readback_inventory_incomplete',
        'freerouting_candidate_readback_nonrouting_changed',
        'freerouting_candidate_target_changed_after_import',
      ].includes(error.message) ? error.message : 'freerouting_candidate_import_unknown')
      : (error instanceof Error ? error.message : 'freerouting_candidate_import_unknown');
    freeroutingCandidateStatus.textContent = freeroutingCandidateRecovery(
      recoveryCode,
    );
  } finally {
    freeroutingCandidateApplyInProgress = false;
    updateDesignApplyControls();
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null,
      error: modelTasks?.error ?? null });
  }
}

async function submitRoutingIrRetryTask() {
  if (refreshButton.getAttribute('aria-busy') === 'true') return;
  const objectiveProfile = routingIrObjectiveProfile.value || 'balanced';
  if (!['balanced', 'shorter_planar_path'].includes(objectiveProfile)) {
    byId('routing-ir-result').textContent = '路由策略无效；请选择平衡或短路径优先后重试。';
    return;
  }
  if (currentNetlistGate?.canGenerateCandidate === false) {
    byId('routing-ir-result').textContent = netlistGateMessage(currentNetlistGate) || '当前网表比较已发现 mismatch；没有提交路由重试任务。';
    return;
  }
  if (lastSnapshot?.currentDocument?.status !== 'observed' || lastSnapshot.currentDocument.value.documentType !== 3) {
    byId('routing-ir-result').textContent = '请先读取当前 PCB 文档。';
    return;
  }
  let differentialPairRules = null;
  let submittedPairDigest;
  try {
    const parsed = parseDifferentialPairRulesForSnapshot(lastSnapshot);
    differentialPairRules = parsed.rules;
    submittedPairDigest = await hashDifferentialPairInventory(parsed.inventory);
  } catch (error) {
    byId('routing-ir-result').textContent = error instanceof Error
      ? error.message : '差分对规则或库存校验失败；未提交重试任务。';
    return;
  }
  const useRatlinePairs = routingIrRatlineOnly.checked;
  if (differentialPairRules && useRatlinePairs) {
    byId('routing-ir-result').textContent = '差分对有界重试暂不与独立飞线模式组合；请关闭“仅路由飞线”后重试。';
    return;
  }
  if (useRatlinePairs && (!ratlineCaptureMatchesCurrentPcb() ||
    currentRatlineExport?.result?.complete !== true || currentRatlineExport.result.truncated !== false ||
    !Array.isArray(currentRatlineExport.result.rows) || currentRatlineExport.result.rows.length === 0)) {
    byId('routing-ir-result').textContent = '增量路由重试需要先完整读取当前 PCB 原生飞线；飞线为空、截断、失效或跨捕获时不会提交。';
    return;
  }
  const pitches = routingIrRetryPitches.value.split(',').map(value => value.trim()).filter(Boolean);
  if (pitches.length < 1 || pitches.length > 3 || pitches.some(value =>
    !/^(?:0|[1-9][0-9]*)(?:[.][0-9]+)?$/.test(value) || Number(value) <= 0)) {
    byId('routing-ir-result').textContent = '请输入 1 至 3 个正数网格间距（mm），用逗号分隔；未提交重试任务。';
    return;
  }
  let rules;
  try {
    rules = JSON.parse(routingIrRules.value || '{}');
  } catch {
    byId('routing-ir-result').textContent = '路由规则 JSON 格式错误；未提交重试任务。';
    return;
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    byId('routing-ir-result').textContent = '路由规则必须是 JSON 对象；未提交重试任务。';
    return;
  }
  const retryRules = { ...rules };
  delete retryRules.differential_pair_rules;
  if (differentialPairRules) retryRules.differential_pair_rules = differentialPairRules;
  byId('routing-ir-result').textContent = useRatlinePairs
    ? '正在核对 PCB 内容与原生飞线稳定性，并对当前完整飞线对运行有界网格重试…'
    : '正在重新捕获 PCB 身份、焊盘、网络、现有铜和规则并运行有界网格重试…';
  byId('routing-ir-result-json').textContent = '正在等待 PCB-IR 路由重试候选。';
  currentDesignApplyPlan = null;
  currentRoutingIrResult = null;
  currentRoutingIrResultTaskId = null;
  exportRoutingIrReportButton.disabled = true;
  byId('routing-ir-objective-summary').textContent = '正在按所选策略重试当前候选；旧结果不能再生成写回计划。';
  byId('design-apply-plan-json').textContent = '正在生成新路由候选，旧写回计划已作废。';
  let objectiveContextSha = null;
  try {
    const task = await modelTasks.submitInput(lastSnapshot, 'routing.ir.retry', async (fresh, target) => {
      const freshInventory = capturedDifferentialPairInventory(fresh);
      const freshPairDigest = freshInventory
        ? await hashDifferentialPairInventory(freshInventory) : null;
      if (freshPairDigest !== submittedPairDigest) {
        throw new Error('PCB 差分对清单在重试提交前发生变化或读取不完整；请刷新清单并重新确认规则。');
      }
      const input = {
        pcb_ir: await buildCapturePcbIrV1(fresh, target),
        board_id: target.board.native_id,
        grid_pitch_mm_candidates: pitches,
        rules: retryRules,
        routing_objective_profile: objectiveProfile,
      };
      if (differentialPairRules) routingIrDifferentialPairRulesBoundSnapshot = fresh;
      if (useRatlinePairs) {
        Object.assign(input, await buildStableRatlineRoutingInput(globalThis.eda, fresh, target));
      }
      const ratlineInputSha = useRatlinePairs ? await sha256Hex(canonicalJson({
        ratline_pairs: input.ratline_pairs || null, ratline_capture: input.ratline_capture || null,
      })) : null;
      objectiveContextSha = await sha256Hex(canonicalJson({
        target_sha256: target.target_sha256, grid_pitch_mm_candidates: pitches, rules: retryRules,
        differential_pair_rules: differentialPairRules, ratline_only: useRatlinePairs,
        ratline_input_sha256: ratlineInputSha,
      }));
      return input;
    });
    if (task?.taskId && objectiveContextSha) {
      routingObjectiveRunContextByTaskId.set(task.taskId, { contextSha: objectiveContextSha, profile: objectiveProfile });
      while (routingObjectiveRunContextByTaskId.size > 24) {
        routingObjectiveRunContextByTaskId.delete(routingObjectiveRunContextByTaskId.keys().next().value);
      }
      renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? task,
        error: modelTasks?.error ?? null });
    }
    byId('routing-ir-result').textContent = 'PCB-IR 路由重试任务 ' + task.taskId + ' 已' +
      (task.status === 'succeeded' ? '完成' : '接受') + '；正在自动读取结果。';
  } catch (error) {
    byId('routing-ir-result').textContent = error instanceof Error ? error.message : 'PCB-IR 路由重试任务提交失败。';
  }
}

function capturedDifferentialPairInventory(snapshot) {
  const statistic = snapshot?.statistics?.differentialPairs;
  const rows = snapshot?.details?.differentialPairs;
  if (statistic?.status !== 'observed' || !Array.isArray(rows) ||
      statistic.value?.count !== rows.length) return null;
  return { statistic, rows };
}

async function hashDifferentialPairInventory(inventory) {
  return sha256Hex(canonicalJson({
    status: inventory.statistic.status, count: inventory.statistic.value?.count ?? null,
    rows: canonicalJson(inventory.rows.map(row => ({
      name: row.name, positiveNet: row.positiveNet, negativeNet: row.negativeNet,
    }))),
  }));
}

function parseDifferentialPairRulesForSnapshot(snapshot) {
  const inventory = capturedDifferentialPairInventory(snapshot);
  if (!inventory) throw new Error('当前 PCB 差分对清单未知或不完整；自动设计未提交，请刷新捕获。');
  let rules;
  try {
    rules = JSON.parse(routingIrDifferentialPairRules.value || '{}');
  } catch {
    throw new Error('差分对中心距 JSON 格式错误；自动设计未提交。');
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    throw new Error('差分对中心距规则必须是 JSON 对象；自动设计未提交。');
  }
  const hasRules = Object.keys(rules).length > 0;
  if (hasRules && routingIrDifferentialPairRulesBoundSnapshot !== snapshot) {
    throw new Error('差分规则来自旧 PCB 捕获或尚未由本次捕获确认；请重新编辑规则后提交自动设计。');
  }
  const expectedPairIds = inventory.rows.map((_row, index) => 'differential-pair:' + index).sort();
  if (JSON.stringify(Object.keys(rules).sort()) !== JSON.stringify(expectedPairIds)) {
    throw new Error(inventory.rows.length
      ? '请为当前 PCB 捕获的每个差分对填写一组中心距与容差；自动设计未提交。'
      : '当前捕获没有差分对，但输入仍含差分规则；请清除旧规则后重试。');
  }
  for (const rule of Object.values(rules)) {
    if (!rule || typeof rule !== 'object' || Array.isArray(rule) || Object.keys(rule).length !== 2 ||
        typeof rule.pair_spacing_mm !== 'string' || typeof rule.pair_spacing_tolerance_mm !== 'string' ||
        !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(rule.pair_spacing_mm) ||
        !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(rule.pair_spacing_tolerance_mm)) {
      throw new Error('差分对中心距规则无效；需要正中心距和非负容差，自动设计未提交。');
    }
    const spacing = Number(rule.pair_spacing_mm);
    const tolerance = Number(rule.pair_spacing_tolerance_mm);
    if (!Number.isFinite(spacing) || !Number.isFinite(tolerance) || spacing <= 0 ||
        tolerance < 0 || tolerance >= spacing) {
      throw new Error('差分对中心距规则无效；需要正中心距和小于中心距的容差，自动设计未提交。');
    }
  }
  return { inventory, rules: hasRules ? rules : null };
}

async function submitAutodesignTask(inputOverride) {
  if (refreshButton.getAttribute('aria-busy') === 'true') return;
  if (currentNetlistGate?.canGenerateCandidate === false) {
    byId('autodesign-result').textContent = netlistGateMessage(currentNetlistGate) || '当前网表比较已发现 mismatch；没有提交自动设计任务。';
    return;
  }
  if (currentDesignInputPreflight?.ready !== true) {
    byId('autodesign-result').textContent = designInputPreflightMessage(currentDesignInputPreflight);
    return;
  }
  if (lastSnapshot?.currentDocument?.status !== 'observed' || lastSnapshot.currentDocument.value.documentType !== 3) {
    byId('autodesign-result').textContent = '请先读取当前 PCB 文档。';
    return;
  }
  let input;
  try { input = inputOverride === undefined ? JSON.parse(autodesignInput.value) : inputOverride; }
  catch {
    byId('autodesign-result').textContent = 'JSON 格式错误；没有提交自动设计任务。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    byId('autodesign-result').textContent = '自动设计输入必须是 JSON 对象。';
    return;
  }
  const requestedCandidatePresent = Object.hasOwn(input, 'requested_candidate_id');
  if (currentRepairRecomputeContext && (!requestedCandidatePresent ||
      currentRepairRecomputeContext.requestedCandidateId !== input.requested_candidate_id)) {
    currentRepairRecomputeContext = null;
  }
  if (requestedCandidatePresent && (!candidateReselectionBaseline ||
      candidateReselectionBaseline.requested_candidate_id !== input.requested_candidate_id ||
      currentCandidateReselectionReview?.status !== 'running')) {
    byId('autodesign-result').textContent = '候选重算请求没有绑定当前只读预览审核；请从当前候选比较表重新选择。';
    return;
  }
  if (!requestedCandidatePresent) {
    candidateReselectionBaseline = null;
    currentCandidateReselectionReview = null;
  }
  const usesIncrementalLockedRoute = input.mode === 'incremental_locked_route';
  if (input.mode !== undefined && !usesIncrementalLockedRoute) {
    byId('autodesign-result').textContent = '自动设计 mode 不受支持；没有提交任务。';
    return;
  }
  if (usesIncrementalLockedRoute) {
    const expectedKeys = ['grid_pitch_mm_candidates', 'mode', 'rules'];
    const actualKeys = Object.keys(input).sort();
    if (JSON.stringify(actualKeys) !== JSON.stringify(expectedKeys) ||
        !Array.isArray(input.grid_pitch_mm_candidates) || input.grid_pitch_mm_candidates.length < 1 ||
        input.grid_pitch_mm_candidates.length > 3 || input.grid_pitch_mm_candidates.some(value =>
          typeof value !== 'string' || !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) || Number(value) <= 0) ||
        !input.rules || typeof input.rules !== 'object' || Array.isArray(input.rules)) {
      byId('autodesign-result').textContent = '增量路由输入需严格包含 1–3 个正网格间距和 rules 对象；没有提交任务。';
      return;
    }
  }
  const usesFreshCapturedPcbIr = Object.hasOwn(input, 'pcb_ir');
  const submittedSnapshot = lastSnapshot;
  let submittedAutodesignPayload = null;
  let pairBinding = null;
  if (usesIncrementalLockedRoute) {
    const inventory = capturedDifferentialPairInventory(submittedSnapshot);
    if (!inventory || inventory.rows.length) {
      byId('autodesign-result').textContent = inventory
        ? '首版增量飞线路由暂不支持 PCB 差分对；本次没有提交。'
        : '差分对清单未知或不完整；增量飞线路由未提交。';
      return;
    }
  }
  if (usesFreshCapturedPcbIr) {
    try {
      const parsed = parseDifferentialPairRulesForSnapshot(submittedSnapshot);
      pairBinding = { inventorySha256: await hashDifferentialPairInventory(parsed.inventory),
        rules: parsed.rules };
      if (lastSnapshot !== submittedSnapshot) {
        throw new Error('PCB 捕获在自动设计输入校验期间已刷新；请核对新清单后重试。');
      }
    } catch (error) {
      byId('autodesign-result').textContent = error instanceof Error
        ? error.message : '差分对输入校验失败；自动设计未提交。';
      return;
    }
  }
  byId('autodesign-result').textContent = '正在重新捕获当前 PCB 身份并提交布局/布线任务…';
  if (requestedCandidatePresent && candidateReselectionBaseline) {
    const sourceTaskId = candidateReselectionBaseline.source_task_id;
    pendingAutodesignResubmission = {
      baseline: candidateReselectionBaseline,
      review: currentCandidateReselectionReview,
      repairContext: currentRepairRecomputeContext,
      targetSha256: candidateReselectionBaseline.target_sha256,
      sourceTaskId,
      sourceInputRecord: autodesignInputsByTaskId.get(sourceTaskId) || null,
    };
  } else {
    pendingAutodesignResubmission = null;
  }
  incrementalLockedRouteTaskId = null;
  currentDesignApplyPlan = null;
  currentAutodesignResultTaskId = null;
  trustedAutodesignTaskId = null;
  currentAutodesignResult = null;
  currentAutodesignResultSource = null;
  autodesignPreviewResult = null;
  previewedAutodesignCandidateId = null;
  renderAutodesignCandidatePreview(null);
  byId('autodesign-preview-source').textContent = '旧预览已失效；等待当前任务重新生成候选。';
  byId('autodesign-preview-recompute-status').textContent = '正在重新运行算法；旧候选与写回计划均不能复用。';
  byId('export-autodesign-result').disabled = true;
  exportAutodesignReviewButton.disabled = true;
  exportDesignReportButton.disabled = true;
  byId('autodesign-result-export-status').textContent = '重新运行候选时，旧结果已失效；等待当前任务的新审核回执。';
  byId('design-apply-plan-json').textContent = '正在生成新候选，旧写回计划已作废。';
  currentDesignRepairResult = null;
  resetDesignRepairProposalState('正在生成新任务；旧修复预览和采纳状态已作废，未写入 EDA。');
  if (usesIncrementalLockedRoute) {
    currentRoutingIrResult = null;
    currentRoutingIrResultTaskId = null;
  }
  retryDesignRepairButton.disabled = true;
  byId('design-repair-status').textContent = '正在运行自主布局与布线；完成后内核会根据失败网络生成并评估修复候选。';
  updateDesignApplyControls();
  try {
    const task = await modelTasks.submitInput(submittedSnapshot, 'design.autoplan', async (fresh, target) => {
      if (requestedCandidatePresent && target.target_sha256 !== candidateReselectionBaseline?.target_sha256) {
        throw new Error('重算任务捕获与原候选目标不一致；未提交。请基于当前 PCB 重新运行候选。');
      }
      const submitted = JSON.parse(JSON.stringify(input));
      if (usesIncrementalLockedRoute) {
        const freshInventory = capturedDifferentialPairInventory(fresh);
        if (!freshInventory || freshInventory.rows.length) {
          throw new Error('PCB 差分对清单在增量路由提交前发生变化或不完整；请重新捕获，本次未提交。');
        }
        const ratlineInput = await buildStableRatlineRoutingInput(globalThis.eda, fresh, target);
        submittedAutodesignPayload = JSON.parse(JSON.stringify({
          ...submitted,
          board_id: target.board.native_id,
          pcb_ir: await buildCapturePcbIrV1(fresh, target),
          ...ratlineInput,
        }));
        return submittedAutodesignPayload;
      }
      if (Object.hasOwn(submitted, 'pcb_ir')) {
        const freshInventory = capturedDifferentialPairInventory(fresh);
        if (!freshInventory || await hashDifferentialPairInventory(freshInventory) !== pairBinding.inventorySha256) {
          throw new Error('PCB 差分对清单在自动设计提交前发生变化或读取不完整；旧规则不会套用新捕获。');
        }
        submitted.board_id = target.board.native_id;
        submitted.pcb_ir = await buildCapturePcbIrV1(fresh, target);
        if (pairBinding.rules) {
          if (!submitted.rules || typeof submitted.rules !== 'object' || Array.isArray(submitted.rules)) {
            throw new Error('自动设计 JSON 缺少 rules 对象；差分规则无法安全绑定，未提交任务。');
          }
          submitted.rules.differential_pair_rules = pairBinding.rules;
          routingIrDifferentialPairRulesBoundSnapshot = fresh;
        }
        submittedAutodesignPayload = JSON.parse(JSON.stringify(submitted));
        return submittedAutodesignPayload;
      }
      if (!submitted.placement || typeof submitted.placement !== 'object' || Array.isArray(submitted.placement) ||
          !submitted.placement.board || typeof submitted.placement.board !== 'object' || Array.isArray(submitted.placement.board)) {
        throw new Error('自动设计输入缺少 placement.board，未提交任务。');
      }
      submitted.placement.board.board_id = target.board.native_id;
      submittedAutodesignPayload = JSON.parse(JSON.stringify(submitted));
      return submittedAutodesignPayload;
    });
    if (submittedAutodesignPayload && typeof task?.taskId === 'string') {
      autodesignInputsByTaskId.set(task.taskId, { input: submittedAutodesignPayload,
        inputSha256: task.inputSha256 || null });
      while (autodesignInputsByTaskId.size > 4) {
        autodesignInputsByTaskId.delete(autodesignInputsByTaskId.keys().next().value);
      }
    }
    if (requestedCandidatePresent && currentRepairRecomputeContext?.requestedCandidateId === input.requested_candidate_id) {
      currentRepairRecomputeContext.resultTaskId = task.taskId;
      currentRepairRecomputeContext.resultInputSha256 = task.inputSha256 || null;
      if (['succeeded', 'failed', 'cancelled', 'outcome_unknown'].includes(task.status)) {
        currentCandidateReselectionReview = attachRepairRecomputeContext(currentCandidateReselectionReview, task);
        renderTaskState({ busy: modelTasks?.busy ?? false, active: task, error: modelTasks?.error ?? null });
      } else if (currentCandidateReselectionReview?.status === 'running') {
        currentCandidateReselectionReview = { ...currentCandidateReselectionReview,
          repair_recompute: repairRecomputeReviewContext(currentRepairRecomputeContext, task) };
        renderCandidateReselectionReviewStatus();
      }
    }
    if (task.taskId !== invalidatedAutodesignTaskId) invalidatedAutodesignTaskId = null;
    incrementalLockedRouteTaskId = usesIncrementalLockedRoute ? task.taskId : null;
    trustedAutodesignTaskId = usesFreshCapturedPcbIr ? task.taskId : null;
    byId('autodesign-result').textContent = `自动设计任务 ${task.taskId} 已${task.status === 'succeeded' ? '完成' : '接受'}；正在自动读取结果。`;
  } catch (error) {
    pendingAutodesignResubmission = null;
    byId('autodesign-result').textContent = error instanceof Error ? error.message : '自动设计任务提交失败。';
    if (requestedCandidatePresent && currentCandidateReselectionReview?.status === 'running') {
      currentCandidateReselectionReview = { ...currentCandidateReselectionReview, status: 'failed', verified: false,
        reasons: ['reselection_task_submission_failed'], result_task_id: modelTasks?.active?.taskId || null };
      currentCandidateReselectionReview = attachRepairRecomputeContext(currentCandidateReselectionReview,
        modelTasks?.active || null);
      renderCandidateReselectionReviewStatus();
      updateDesignApplyControls();
    }
  }
}

function repairRecomputeReviewContext(context, active = null) {
  if (!context) return null;
  return {
    schema: 'pcb-agent-repair-recompute/1',
    repair_id: context.repairId,
    source_task_id: context.sourceTaskId,
    result_task_id: context.resultTaskId || active?.taskId || null,
    target_sha256: context.targetSha256,
    source_input_sha256: context.sourceInputSha256,
    result_input_sha256: context.resultInputSha256 || active?.inputSha256 || null,
    patch_sha256: context.patchSha256,
    requested_candidate_id: context.requestedCandidateId,
    previous_candidate_id: context.previousCandidateId,
    hard_constraints_preserved: context.hardConstraintsPreserved === true,
    before_independent_grid_verification: ['pass', 'fail', 'unknown'].includes(context.beforeGridVerification)
      ? context.beforeGridVerification : 'unknown',
    changed_fields: Array.isArray(context.changedFields) ? [...context.changedFields] : [],
  };
}

function attachRepairRecomputeContext(review, active) {
  const context = currentRepairRecomputeContext;
  if (!context || context.resultTaskId !== active?.taskId) return review;
  const repairRecompute = repairRecomputeReviewContext(context, active);
  const outcome = review.status === 'pending_review'
    ? assessRepairRecomputeOutcome({ context, active, result: currentAutodesignResult,
      currentTarget: lastSnapshotTarget }) : { verified: true };
  return outcome.verified ? { ...review, repair_recompute: repairRecompute }
    : { ...review, status: 'unverified', verified: false,
      reasons: [...(Array.isArray(review.reasons) ? review.reasons : []), outcome.reason], repair_recompute: repairRecompute };
}

async function recomputePreviewedAutodesignCandidate() {
  if (recomputeAutodesignPreviewCandidateButton.disabled) return;
  const active = modelTasks?.active;
  const candidateId = previewedAutodesignCandidateId;
  const repairAdoption = currentDesignRepairAdoption;
  const repairPreview = currentDesignRepairPreview;
  const isRepairRecompute = Boolean(repairAdoption && repairPreview?.adopted === true &&
    repairAdoption.taskId === active?.taskId && repairAdoption.candidateId === candidateId &&
    isDesignRepairProposalPreviewCurrent(repairPreview, active, currentDesignRepairResult, lastSnapshotTarget));
  const candidate = currentAutodesignResult?.candidates?.find(row => row?.placement_candidate_id === candidateId) ||
    (isRepairRecompute && currentAutodesignResult?.selected?.placement_candidate_id === candidateId
      ? currentAutodesignResult.selected : null);
  if (currentAutodesignResultSource !== 'task_result' || active?.taskId !== currentAutodesignResultTaskId ||
      active?.target?.target_sha256 !== lastSnapshotTarget?.target_sha256 || candidate?.eligible !== true ||
      candidate.routing?.independent_verification?.status !== 'pass' ||
      (!isRepairRecompute && candidateId === currentAutodesignResult?.selected?.placement_candidate_id)) {
    byId('autodesign-preview-recompute-status').textContent =
      '当前候选、任务或 PCB 捕获已变化；未提交重算任务。请刷新并重新生成当前候选。';
    updateDesignApplyControls();
    return;
  }
  if (currentNetlistGate?.canGenerateCandidate !== true || currentDesignInputPreflight?.ready !== true) {
    byId('autodesign-preview-recompute-status').textContent =
      '当前网表或设计输入预检未通过；候选未提交重算。请先按预检恢复后再试。';
    return;
  }
  let input;
  let patchSha256 = null;
  if (isRepairRecompute) {
    const sourceRecord = autodesignInputsByTaskId.get(active.taskId);
    const sourceInput = sourceRecord?.input;
    const patched = applyDesignRepairRerunPatch(sourceInput, repairPreview.rerunPatch);
    if (sourceRecord?.inputSha256 !== active.inputSha256 ||
        active.inputSha256 !== repairAdoption.sourceInputSha256 || patched.status !== 'ready' ||
        repairPreview.rerunInputSha256 !== active.inputSha256) {
      byId('autodesign-preview-recompute-status').textContent =
        '已采纳提案的原任务输入或补丁无法重新绑定；候选未重算，未提交任务。请基于最新捕获重新生成。';
      currentDesignRepairAdoption = null;
      updateDesignApplyControls();
      return;
    }
    input = patched.input;
    patchSha256 = await sha256Hex(canonicalJson(repairPreview.rerunPatch));
  } else {
    try {
      input = JSON.parse(autodesignInput.value);
    } catch {
      byId('autodesign-preview-recompute-status').textContent =
        '当前自动设计输入不是有效 JSON；未提交重算任务。请恢复或重新生成与当前 PCB 对应的输入。';
      return;
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.mode !== undefined) {
    byId('autodesign-preview-recompute-status').textContent =
      '仅支持全板自动设计输入的候选重算；增量路线未提交。';
    return;
  }
  const baselineResult = isRepairRecompute
    ? { ...currentAutodesignResult, selected: repairPreview.beforeCandidate }
    : currentAutodesignResult;
  const baseline = buildCandidateReselectionBaseline({ active, result: baselineResult,
    currentTarget: lastSnapshotTarget, resultTaskId: currentAutodesignResultTaskId,
    requestedCandidateId: candidateId, allowSameCandidate: isRepairRecompute });
  if (!baseline) {
    byId('autodesign-preview-recompute-status').textContent =
      '当前基线候选审核或捕获绑定已变化；没有提交重算。请刷新当前任务后重新选择。';
    return;
  }
  candidateReselectionBaseline = baseline;
  if (isRepairRecompute) {
    currentRepairRecomputeContext = {
      schema: 'pcb-agent-repair-recompute/1',
      repairId: repairAdoption.repairId, sourceTaskId: active.taskId, resultTaskId: null,
      targetSha256: active.target.target_sha256, sourceInputSha256: active.inputSha256,
      resultInputSha256: null, patchSha256, requestedCandidateId: candidateId,
      previousCandidateId: baseline.previous_candidate_id, changedFields: [...repairPreview.rerunPatch.changed_fields],
      hardConstraintsPreserved: true, rollbackResult: currentAutodesignResult,
      beforeGridVerification: repairPreview.summary.before.independent_grid_verification,
    };
  } else {
    currentRepairRecomputeContext = null;
  }
  const emptyMetrics = Object.fromEntries(Object.keys(baseline.metrics_before).map(key => [key, null]));
  currentCandidateReselectionReview = {
    schema: 'pcb-agent/candidate-reselection-review/1', status: 'running', verified: false, reasons: [],
    source_task_id: baseline.source_task_id, result_task_id: null, target_sha256: baseline.target_sha256,
    requested_candidate_id: baseline.requested_candidate_id, previous_candidate_id: baseline.previous_candidate_id,
    selected_candidate_id: null, independent_grid_verification: 'not_run',
    metrics_before: baseline.metrics_before, metrics_after: emptyMetrics, deltas: emptyMetrics,
    ...(isRepairRecompute ? { repair_recompute: repairRecomputeReviewContext(currentRepairRecomputeContext) } : {}),
  };
  input.requested_candidate_id = candidateId;
  byId('autodesign-preview-recompute-status').textContent = isRepairRecompute
    ? '正在使用已采纳提案的软布局补丁重跑；硬输入绑定到来源任务和当前 PCB 捕获，预览几何本身不会提交。'
    : '正在重新捕获并完整重跑该候选；不会直接提交预览坐标或走线。';
  renderCandidateReselectionReviewStatus();
  try {
    await runTaskAction(() => submitAutodesignTask(input));
  } finally {
    const activeAfter = modelTasks?.active || active;
    if (currentRepairRecomputeContext?.resultTaskId === activeAfter?.taskId &&
        activeAfter?.taskId !== baseline.source_task_id) {
      renderTaskState({ busy: modelTasks?.busy ?? false, active: activeAfter, error: modelTasks?.error ?? null });
    }
    if (currentCandidateReselectionReview?.status === 'running' &&
        activeAfter?.taskId === baseline.source_task_id) {
      currentCandidateReselectionReview = { ...buildCandidateReselectionFailureReview({ baseline, active: activeAfter,
        reason: 'reselection_task_not_submitted' }),
        ...(isRepairRecompute ? { repair_recompute: repairRecomputeReviewContext(currentRepairRecomputeContext) } : {}) };
      byId('autodesign-preview-recompute-status').textContent =
        '重算任务未被接受；原修复候选保留为只读回看，采纳态已失效。请检查失败原因后基于当前捕获重跑。';
      renderCandidateReselectionReviewStatus();
      updateDesignApplyControls();
    }
  }
}

const AUTODESIGN_CAPTURED_RULE_KEYS = Object.freeze([
  'trace_width_mm', 'clearance_mm', 'via_diameter_mm', 'via_clearance_mm', 'via_drill_mm', 'edge_clearance_mm',
]);

function capturedAutodesignRuleValues(snapshot) {
  const facts = snapshot?.statistics?.routingRuleFacts;
  if (facts?.status !== 'observed' || !facts.value || typeof facts.value !== 'object' || Array.isArray(facts.value)) {
    return {};
  }
  return Object.fromEntries(AUTODESIGN_CAPTURED_RULE_KEYS.flatMap(key => {
    const fact = facts.value[key];
    return fact?.status === 'observed' && typeof fact.value?.value === 'string' &&
      fact.value.unit === 'mm' && /^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(fact.value.value)
      ? [[key, fact.value.value]] : [];
  }));
}

export function reconcileAutodesignRulesWithCapture(rules, previousCapturedValues, snapshot) {
  const nextRules = rules && typeof rules === 'object' && !Array.isArray(rules) ? { ...rules } : {};
  const capturedValues = capturedAutodesignRuleValues(snapshot);
  const clearedFields = [];
  for (const key of AUTODESIGN_CAPTURED_RULE_KEYS) {
    const previousValue = previousCapturedValues?.[key];
    if (typeof previousValue !== 'string' || !Object.hasOwn(nextRules, key)) continue;
    const parsedOverride = typeof nextRules[key] === 'string' || typeof nextRules[key] === 'number'
      ? Number(nextRules[key]) : NaN;
    const parsedPrevious = Number(previousValue);
    const parsedCurrentCapture = capturedValues[key] === undefined ? NaN : Number(capturedValues[key]);
    if (Number.isFinite(parsedOverride) && Number.isFinite(parsedPrevious) && parsedOverride === parsedPrevious &&
        (!Number.isFinite(parsedCurrentCapture) || parsedCurrentCapture !== parsedPrevious)) {
      delete nextRules[key];
      clearedFields.push(key);
    }
  }
  return { rules: nextRules, capturedValues, clearedFields };
}

function prepareAutodesignInputDraft() {
  const status = byId('autodesign-input-helper-status');
  const snapshot = lastSnapshot;
  let previousDraft = {};
  if (autodesignInput.value.trim()) {
    try {
      previousDraft = JSON.parse(autodesignInput.value);
    } catch {
      status.textContent = '现有自动设计 JSON 格式错误；为避免覆盖手工输入，请先修复或清空再生成草稿。';
      return;
    }
    if (!previousDraft || typeof previousDraft !== 'object' || Array.isArray(previousDraft) ||
        previousDraft.mode !== undefined ||
        previousDraft.rules !== undefined && (!previousDraft.rules || typeof previousDraft.rules !== 'object' ||
          Array.isArray(previousDraft.rules))) {
      status.textContent = '现有输入不是全板自动设计规则对象；未覆盖草稿。请另存策略后再生成。';
      return;
    }
  }
  if (currentDesignInputPreflight?.ready !== true || !snapshot ||
      snapshot.statistics?.nets?.status !== 'observed' ||
      snapshot.statistics.nets.value?.count !== snapshot.details?.nets?.length ||
      snapshot.statistics?.copperLayers?.status !== 'observed') {
    status.textContent = '当前网络/PCB 捕获不完整；未生成或覆盖输入草稿。';
    return;
  }
  const selectedLayers = Array.from(autodesignAllowedLayers.children || [])
    .filter(option => option.selected).map(option => option.value);
  const capturedLayerNames = Array.from(autodesignAllowedLayers.children || [], option => option.value);
  const capturedAvailableLayers = new Set(capturedLayerNames);
  if (capturedAvailableLayers.size !== capturedLayerNames.length ||
      capturedLayerNames.length !== snapshot.statistics.copperLayers.value?.count) {
    status.textContent = '当前铜层名称重复或与已捕获数量不一致；未生成草稿。';
    return;
  }
  if (new Set(selectedLayers).size !== selectedLayers.length ||
      selectedLayers.some(layer => !capturedAvailableLayers.has(layer))) {
    status.textContent = '所选可路由铜层重复或不在当前捕获中；未生成或覆盖输入草稿。';
    return;
  }
  const pitch = autodesignGridPitch.value.trim();
  const viaBudgetText = autodesignViaBudget.value.trim();
  const viaBudget = Number(viaBudgetText);
  if (!/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(pitch) || Number(pitch) <= 0 || Number(pitch) > 2 ||
      !/^(?:0|[1-9][0-9]*)$/.test(viaBudgetText) || !Number.isSafeInteger(viaBudget) ||
      viaBudget < 0 || viaBudget > 32) {
    status.textContent = '求解网格须为 (0, 2] mm，过孔搜索上限须为 0–32；未生成或覆盖输入草稿。';
    return;
  }
  const netNames = capturedNativeNetNames(snapshot);
  if (netNames.size !== snapshot.statistics.nets.value.count) {
    status.textContent = '捕获 Net 名称不能唯一映射至原生 Net ID；未生成输入草稿。';
    return;
  }
  const allowedLayers = [...new Set(selectedLayers)];
  let rules = previousDraft.rules ? { ...previousDraft.rules } : {};
  if (Object.hasOwn(rules, 'allowed_layers_by_net') &&
      (!rules.allowed_layers_by_net || typeof rules.allowed_layers_by_net !== 'object' ||
        Array.isArray(rules.allowed_layers_by_net)) ||
      Object.hasOwn(rules, 'max_vias_by_net') &&
      (!rules.max_vias_by_net || typeof rules.max_vias_by_net !== 'object' ||
        Array.isArray(rules.max_vias_by_net))) {
    status.textContent = '现有逐网层或过孔策略格式无效；为保留手工输入，未覆盖草稿。';
    return;
  }
  const allowedLayersByNet = rules.allowed_layers_by_net && typeof rules.allowed_layers_by_net === 'object' &&
    !Array.isArray(rules.allowed_layers_by_net) ? { ...rules.allowed_layers_by_net } : {};
  const maxViasByNet = rules.max_vias_by_net && typeof rules.max_vias_by_net === 'object' &&
    !Array.isArray(rules.max_vias_by_net) ? { ...rules.max_vias_by_net } : {};
  const nativeNetIds = new Set(netNames.keys());
  if (Object.keys(allowedLayersByNet).some(netId => !nativeNetIds.has(netId)) ||
      Object.keys(maxViasByNet).some(netId => !nativeNetIds.has(netId))) {
    status.textContent = '现有逐网策略包含当前捕获中不存在的 Net ID；未覆盖草稿，请清理陈旧策略或刷新 PCB。';
    return;
  }
  const netsMissingLayerPolicy = [...nativeNetIds].filter(netId => allowedLayersByNet[netId] === undefined);
  if (netsMissingLayerPolicy.length && !selectedLayers.length) {
    status.textContent = '尚有 ' + netsMissingLayerPolicy.length + ' 个网络缺少层策略；请选择至少一个当前可用铜层，未生成草稿。';
    return;
  }
  const refreshedRules = reconcileAutodesignRulesWithCapture(rules, lastAutodesignDraftRuleFacts, snapshot);
  rules = refreshedRules.rules;
  for (const netId of netNames.keys()) {
    if (allowedLayersByNet[netId] === undefined) allowedLayersByNet[netId] = [...allowedLayers];
    if (maxViasByNet[netId] === undefined) maxViasByNet[netId] = viaBudget;
    if (!Array.isArray(allowedLayersByNet[netId]) || !allowedLayersByNet[netId].length ||
        new Set(allowedLayersByNet[netId]).size !== allowedLayersByNet[netId].length ||
        allowedLayersByNet[netId].some(layer => typeof layer !== 'string' || !capturedAvailableLayers.has(layer)) ||
        !Number.isSafeInteger(maxViasByNet[netId]) || maxViasByNet[netId] < 0 || maxViasByNet[netId] > 32) {
      status.textContent = '现有逐网策略格式或铜层选择无效；未覆盖草稿。';
      return;
    }
  }
  rules.allowed_layers_by_net = allowedLayersByNet;
  rules.max_vias_by_net = maxViasByNet;
  const draft = { ...previousDraft, pcb_ir: {}, grid_pitch_mm: pitch, rules };
  const footprintGeometry = new Map();
  for (const footprint of Array.isArray(snapshot.details?.footprints) ? snapshot.details.footprints : []) {
    const uuid = footprint?.uuid;
    const libraryUuid = footprint?.libraryUuid;
    if (uuid?.status !== 'observed' || typeof uuid.value !== 'string' ||
        libraryUuid?.status !== 'observed' || typeof libraryUuid.value !== 'string') continue;
    footprintGeometry.set(JSON.stringify([libraryUuid.value, uuid.value]), footprint.geometry);
  }
  const missingEnvelopeReferences = [];
  const seenFootprints = new Set();
  for (const component of Array.isArray(snapshot.details?.components) ? snapshot.details.components : []) {
    const uuid = component?.footprintUuid;
    const libraryUuid = component?.footprintLibraryUuid;
    const reference = component?.designator?.status === 'observed' ? component.designator.value : null;
    const footprintKey = uuid?.status === 'observed' && libraryUuid?.status === 'observed'
      ? JSON.stringify([libraryUuid.value, uuid.value]) : null;
    if (footprintKey) seenFootprints.add(footprintKey);
    const geometry = footprintKey ? footprintGeometry.get(footprintKey) : null;
    if (geometry?.status !== 'observed' || geometry.value?.fullBBox?.status !== 'observed') {
      missingEnvelopeReferences.push(typeof reference === 'string' && reference ? reference : '位号未知');
    }
  }
  const observedEnvelopeCount = [...seenFootprints].filter(key =>
    footprintGeometry.get(key)?.status === 'observed' &&
    footprintGeometry.get(key)?.value?.fullBBox?.status === 'observed').length;
  const edgeFact = draft.rules.edge_clearance_mm;
  const edgeClearanceReady = edgeFact?.status === 'observed' &&
    edgeFact.value && typeof edgeFact.value.value === 'string' &&
    ['mm', 'mil', 'um', 'inch'].includes(edgeFact.value.unit) &&
    edgeFact.evidence_refs?.length > 0;
  autodesignInput.value = JSON.stringify(draft, null, 2);
  lastAutodesignDraftRuleFacts = refreshedRules.capturedValues;
  if (typeof autodesignInput.dispatchEvent === 'function') {
    autodesignInput.dispatchEvent(new Event('input', { bubbles: true }));
  } else {
    autodesignInput.listeners?.get('input')?.();
  }
  const missingReferences = [...new Set(missingEnvelopeReferences)];
  status.textContent = `草稿已生成：逐网层/过孔策略与未变化的手工规则保留，只补缺失项；${refreshedRules.clearedFields.length
    ? '已清除与旧捕获匹配但现已过期的规则项：' + refreshedRules.clearedFields.join('、') + '。'
    : '未检测到可确认的旧捕获规则覆盖。'} ${observedEnvelopeCount} 个唯一封装可从 fullBBox 自动生成包络。` +
    (missingReferences.length ? `缺少封装边界的位号：${missingReferences.slice(0, 12).join('、')}${missingReferences.length > 12 ? '等' : ''}；请提供同源 footprint_envelopes，候选否则会被拒绝。`
      : '封装 fullBBox 可在内核侧绑定。') + '尚未提交任务。';
  if (!edgeClearanceReady) {
    status.textContent += ' 板边距 edge_clearance_mm 仍需用户提供带来源的硬规则；不能用走线净空代替。';
  }
}

function capturedNativeNetNames(snapshot) {
  const counts = new Map();
  for (const row of Array.isArray(snapshot?.details?.nets) ? snapshot.details.nets : []) {
    const name = row?.name;
    if (name?.status === 'observed' && typeof name.value === 'string' && name.value.length > 0) {
      counts.set(name.value, (counts.get(name.value) || 0) + 1);
    }
  }
  const names = new Map();
  for (const [name, count] of counts) if (count === 1) names.set('net:' + name, name);
  return names;
}

function capturedNativeCopperLayerIds(snapshot) {
  const counts = new Map();
  for (const layer of Array.isArray(snapshot?.details?.layers) ? snapshot.details.layers : []) {
    if (layer?.name?.status !== 'observed' || typeof layer.name.value !== 'string' ||
      layer.id?.status !== 'observed' || !Number.isSafeInteger(layer.id.value) ||
      layer.type?.status !== 'observed' || !['SIGNAL', 'PLANE'].includes(layer.type.value) ||
      layer.layerStatus?.status !== 'observed' || layer.layerStatus.value === 0) continue;
    const ids = counts.get(layer.name.value) || [];
    ids.push(layer.id.value);
    counts.set(layer.name.value, ids);
  }
  return new Map(Array.from(counts).filter(([, ids]) => ids.length === 1).map(([name, ids]) => [name, ids[0]]));
}

function updateIsolatedCopyControls() {
  const api = globalThis.eda;
  checkIsolatedCopyButton.disabled = !api || currentHostApiHandshake.status !== 'compatible';
  const available = typeof api?.sys_Environment?.isOfflineMode === 'function' &&
    typeof api?.sys_FileManager?.importProjectByProjectFile === 'function' &&
    typeof api?.sys_Dialog?.showConfirmationMessage === 'function';
  const runMode = currentHostApiHandshake.status === 'incompatible'
    ? { status: 'unknown', mode: 'unknown' } : summarizeRunMode(api);
  const offlineReady = runMode.status === 'observed' && runMode.mode === 'offline';
  prepareIsolatedCopyButton.disabled = currentHostApiHandshake.status !== 'compatible' || !available || !offlineReady || isolatedCopyInProgress || isolatedCopyOutcomeUnknown ||
    Boolean(trustedIsolatedCopy) || Boolean(modelTasks?.busy) || refreshButton.getAttribute('aria-busy') === 'true';
  const schematicFocused = lastSnapshot?.status === 'observed' && lastSnapshot.currentDocument?.status === 'observed' &&
    lastSnapshot.currentDocument.value?.documentType === 1;
  createLayoutBoardButton.disabled = !trustedIsolatedCopy || !isolatedCopyRegistrationReady || !schematicFocused ||
    layoutBoardInProgress || isolatedCopyOutcomeUnknown || Boolean(modelTasks?.busy) ||
    refreshButton.getAttribute('aria-busy') === 'true';
  if (!isolatedCopyInProgress && !isolatedCopyOutcomeUnknown && !trustedIsolatedCopy && !offlineReady) {
    const modeText = runMode.status === 'observed'
      ? ({ online: '在线', half_offline: '半离线' })[runMode.mode] || '未知'
      : '未知';
    const recovery = runMode.status === 'observed' && runMode.mode === 'online'
      ? '当前在线会话无法使用本地导入；请由用户另行提供以离线模式启动的 Pro 环境，当前会话保持不变。'
      : '本地隔离副本导入只允许离线模式；请先确认用户所用 EDA 是否能进入离线环境。';
    byId('isolated-copy-status').textContent = '当前 EDA 模式为' + modeText + '；' + recovery +
      '插件不会切换全局模式，按钮保持关闭。';
  }
}

function renderIsolatedCopyPreflight(result) {
  if (!result || result.schema !== 'pcb-agent/isolated-copy/preflight/v1') {
    byId('isolated-copy-status').textContent = '导入前置检查返回格式无效；写回保持关闭。';
    return;
  }
  const steps = Array.isArray(result.next_steps) ? result.next_steps.join(' ') : '';
  byId('isolated-copy-status').textContent = result.status === 'ready'
    ? '导入前置检查通过：当前为离线 Pro 空白会话，可以选择 epro2 源文件和新的目标父目录。' + steps
    : result.status === 'unknown'
      ? '导入前置检查无法确认宿主条件；没有读取归档，也没有导入或写回。' + steps
      : '导入前置检查未通过（' + (Array.isArray(result.blockers) ? result.blockers.join('、') : 'unknown') + '）；没有读取归档，也没有导入或写回。' + steps;
}

async function checkIsolatedCopyReadiness() {
  if (currentHostApiHandshake.status === 'incompatible') {
    byId('isolated-copy-status').textContent = '隔离副本检查已拒绝：宿主 API 版本不兼容；未读取工程或执行写回。';
    return;
  }
  if (!globalThis.eda) {
    byId('isolated-copy-status').textContent = '当前没有可用 EDA 宿主 API；没有读取归档或执行写回。';
    return;
  }
  checkIsolatedCopyButton.disabled = true;
  byId('isolated-copy-status').textContent = '正在只读检查 Pro 版本、运行模式和当前工程是否为空；不会打开文件选择器。';
  try {
    renderIsolatedCopyPreflight(await inspectIsolatedCopyPreflight(globalThis.eda));
  } catch {
    byId('isolated-copy-status').textContent = '导入前置检查失败；没有读取归档或执行写回，请重新打开面板后再检查。';
  } finally {
    updateIsolatedCopyControls();
  }
}

function probeDesignWriteGuard(plan, key) {
  const generation = ++designWriteGuardProbeGeneration;
  designWriteGuardProbeKey = key;
  designWriteGuardProbeState = 'checking';
  designWriteGuardError = null;
  void (async () => {
    try {
      const guard = createNativeWritebackGuard(globalThis.eda?.sys_Storage);
      await guard.inspect(plan.target, plan);
      if (generation !== designWriteGuardProbeGeneration || designWriteGuardProbeKey !== key) return;
      designWriteGuardProbeState = 'ready';
    } catch (error) {
      if (generation !== designWriteGuardProbeGeneration || designWriteGuardProbeKey !== key) return;
      designWriteGuardError = error?.code || 'design_apply_guard_unavailable';
      designWriteGuardProbeState = 'blocked';
    }
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null,
      error: modelTasks?.error ?? null });
  })();
}

export function isolatedCopyErrorMessage(error) {
  const runMode = currentHostApiHandshake.status === 'incompatible'
    ? { status: 'unknown', mode: 'unknown' } : summarizeRunMode(globalThis.eda);
  if (error?.retry_allowed === false) {
    return '导入结果不确定，目标副本可能已创建；不要重试或覆盖。请在刚选择的目标父目录下检查该副本和当前项目，再重新打开面板。';
  }
  if (error?.code === 'isolated_copy_source_type_invalid') {
    const recovery = buildSourceFormatRecoveryState(error);
    return recovery.title + '。' + recovery.next_step +
      ' 安全摘要：文件读取=未执行，上传=未执行，源文件修改=未执行。';
  }
  const messages = {
    isolated_copy_api_unavailable: '当前 EDA API 不完整；请检查嘉立创 EDA Pro 版本和扩展外部交互权限。',
    isolated_copy_pro_desktop_required: '此导入只支持嘉立创 EDA Pro 桌面版。',
    isolated_copy_requires_offline_mode: runMode.status === 'observed' && runMode.mode === 'online'
      ? '当前 Pro 会话是在线模式，本地导入未执行；需用户另行提供以离线模式启动的 Pro 环境。插件不会切换当前全局模式。'
      : '本地副本导入只支持 EDA 离线模式；请先由用户确认可用的离线启动环境，插件不会自动切换模式。',
    isolated_copy_eda_mode_unknown: '无法确认 EDA 在线模式；没有导入任何文件。',
    isolated_copy_requires_blank_session: '请先在空白 EDA 会话中运行导入；当前工程不会被覆盖。',
    isolated_copy_cancelled: '已取消；没有导入副本。',
    isolated_copy_target_already_exists: '目标目录已存在；请改选一个新的目标父目录，不会覆盖旧内容。',
    isolated_copy_project_tree_incomplete: '导入后未能确认完整工程/Board 树；可能已创建副本，请先手动检查，勿再次导入。',
    isolated_copy_registration_unavailable: '无法使用扩展存储登记隔离副本；写回保持关闭。',
    isolated_copy_registration_write_failed: '隔离副本登记写入失败；副本可能已打开，但写回保持关闭。',
    isolated_copy_registration_readback_failed: '隔离副本登记读回不一致；写回保持关闭，请重新核对副本。',
    isolated_copy_registration_invalid: '发现无效的隔离副本登记；未恢复写回绑定。',
    isolated_copy_registration_target_mismatch: '隔离副本登记与当前工程或 Board 树不一致；未恢复写回绑定。',
    isolated_copy_confirmation_unavailable: '无法显示导入确认框；没有发出导入请求。',
  };
  const code = typeof error?.code === 'string' ? error.code : '';
  return Object.prototype.hasOwnProperty.call(messages, code) ? messages[code]
    : '本地副本导入未完成；错误详情已隐藏以保护本地路径和文件名，未确认前不要继续写回。';
}

export function renderIsolatedCopyRecoveryState(state) {
  const status = byId('isolated-copy-status');
  isolatedCopyRecoveryState = normalizeImportRecoveryState(state);
  const value = isolatedCopyRecoveryState;
  for (const [name, field] of [
    ['data-recovery-schema', 'schema'], ['data-recovery-state', 'status'],
    ['data-source-format', 'source_format'], ['data-recovery-reason', 'reason'],
  ]) status.setAttribute(name, value[field] ?? 'unknown');
  for (const [name, field] of [
    ['data-source-read', 'read_performed'], ['data-source-upload', 'upload_performed'],
    ['data-source-modified', 'source_modified'],
  ]) status.setAttribute(name, value[field] === null ? 'unknown' : String(value[field]));
  byId('isolated-copy-diagnostic-summary').textContent = buildIsolatedCopyDiagnosticSummary(value);
  return value;
}

function renderIsolatedCopyIdleDiagnostic() {
  byId('isolated-copy-diagnostic-summary').textContent = buildIsolatedCopyDiagnosticSummary(null);
}

export function buildIsolatedCopyDiagnosticSummary(state) {
  const diagnosticExport = buildIsolatedCopyDiagnosticExport(state);
  const receipt = diagnosticExport.receipt;
  const compatibilityAudit = diagnosticExport.compatibility_audit;
  const statusLabels = { not_started: '尚未开始', checking: '检查中', accepted: '已接受', rejected: '已拒绝',
    unverified: '未验证', unknown: '未知' };
  const sourceLabels = { epro2: '嘉立创 EDA 归档', eprj2: '旧版工程目录', eprj3: '工程目录',
    eagle: 'Eagle 来源', kicad: 'KiCad 来源', unknown: '未知' };
  const reasonLabels = {
    eagle_conversion_required: 'Eagle 来源需先转换',
    kicad_conversion_required: 'KiCad 来源需先转换',
    eprj2_requires_project_directory_handling: '旧版工程需使用项目目录转换流程',
    eprj3_requires_project_directory_handling: '工程目录需使用受支持的转换流程',
    source_extension_unsupported: '输入格式不受支持',
    source_path_missing: '来源类型无法确认',
    isolated_copy_confirmation_unavailable: '宿主确认功能不可用',
    isolated_copy_preflight_unavailable: '导入前检查无法完成',
    isolated_copy_preflight_blocked: '导入前置条件未满足',
    invalid_state_transition: '状态顺序无效',
    import_outcome_unverified: '导入结果无法验证',
  };
  const transitionLabels = {
    check_started: '开始检查', source_rejected: '来源已拒绝', copy_accepted: '隔离副本已接受',
    confirmation_unavailable: '缺少宿主确认', preflight_unavailable: '前置检查不可用',
    preflight_blocked: '前置条件未满足', outcome_unverified: '结果无法验证', invalid_transition: '无效迁移',
  };
  const factLabel = fact => fact === true ? '已执行' : fact === false ? '未执行' : '未知';
  const reason = Object.prototype.hasOwnProperty.call(reasonLabels, receipt.reason)
    ? reasonLabels[receipt.reason] : '导入结果无法验证';
  const lastTransition = receipt.transition_audit.at(-1);
  const transitionText = lastTransition
    ? (statusLabels[lastTransition.from_status] || '未知') + '→' +
      (statusLabels[lastTransition.to_status] || '未知') + '（' +
      (transitionLabels[lastTransition.event_code] || '未知迁移') + '）'
    : '无';
  const compatibilityLabels = {
    current: '当前版本', legacy_read_only: '旧版只读', degraded_unverified: '降级未验证', unsupported: '不支持',
  };
  const compatibilityText = compatibilityLabels[compatibilityAudit.compatibility_status] || '未知';
  return '隔离导入：' + statusLabels[receipt.status] + '；来源类型：' +
    (Object.prototype.hasOwnProperty.call(sourceLabels, receipt.source_format)
      ? sourceLabels[receipt.source_format] : '未知') + '；读取：' + factLabel(receipt.read_performed) +
    '；上传：' + factLabel(receipt.upload_performed) + '；源文件修改：' +
    factLabel(receipt.source_modified) + (receipt.reason ? '；原因：' + reason : '') +
    '；最近迁移：' + transitionText + '；运行时模块契约：' + receipt.runtime_module_contract +
    '；兼容审计：' + compatibilityText + '，当前状态只读保留。摘要不显示源文件名或路径，且不代表独立重开、DRC 或制造验收。';
}

export function buildIsolatedCopyDiagnosticExport(state) {
  const receipt = buildImportRecoveryDiagnosticReceipt(state);
  const compatibilityAudit = inspectImportRecoveryDiagnosticReceipt(receipt, state);
  return Object.freeze({
    schema: IMPORT_RECOVERY_PANEL_EXPORT_SCHEMA,
    receipt,
    compatibility_audit: compatibilityAudit,
  });
}

export function inspectIsolatedCopyDiagnosticCompatibility(receipt) {
  return inspectImportRecoveryDiagnosticReceipt(receipt, isolatedCopyRecoveryState);
}

export function inspectIsolatedCopyDiagnosticExport(exported) {
  return inspectImportRecoveryDiagnosticExport(exported, isolatedCopyRecoveryState);
}

export function buildImportedDiagnosticAuditSummary(audit) {
  const compatibilityLabels = {
    current: '当前版本有效', legacy_read_only: '旧版本只读', stale_read_only: '旧快照只读',
    degraded_unverified: '降级为未验证', unsupported: '版本不支持',
  };
  const stateLabels = { not_started: '尚未开始', checking: '检查中', accepted: '已接受',
    rejected: '已拒绝', unverified: '未验证', unknown: '未知' };
  const eventLabels = {
    check_started: '开始检查', source_rejected: '来源已拒绝', copy_accepted: '隔离副本已接受',
    confirmation_unavailable: '缺少宿主确认', preflight_unavailable: '前置检查不可用',
    preflight_blocked: '前置条件未满足', outcome_unverified: '结果无法验证', invalid_transition: '无效迁移',
  };
  const lastTransition = audit?.transition_audit?.at(-1);
  const transitionText = lastTransition
    ? (stateLabels[lastTransition.from_status] || '未知') + '→' +
      (stateLabels[lastTransition.to_status] || '未知') + '（' +
      (eventLabels[lastTransition.event_code] || '未知迁移') + '）' : '无';
  const compatibility = compatibilityLabels[audit?.compatibility_status] || '版本不支持';
  const receiptStatus = stateLabels[audit?.receipt_status] || '未知';
  const currentStatus = stateLabels[audit?.current_state_status] || '未知';
  return '只读审计：' + compatibility + '；输入回执：' + receiptStatus +
    '；当前面板：' + currentStatus + '；最近迁移：' + transitionText +
    '；当前状态写入：未执行。未读取/恢复工程，未上传输入，不显示文件名或路径。';
}

export async function inspectImportedIsolatedCopyDiagnosticFile(file) {
  const status = byId('inspect-isolated-copy-diagnostic-status');
  if (!file || typeof file.text !== 'function' || !Number.isSafeInteger(file.size) ||
      file.size < 0 || file.size > 65536) {
    status.textContent = '只读检查未执行；仅接受不超过 64 KiB 的 JSON 诊断文件，当前工程未读取或修改。';
    return null;
  }
  try {
    const text = await file.text();
    if (typeof text !== 'string' || text.length > 65536) throw new Error('invalid_json_size');
    const audit = inspectIsolatedCopyDiagnosticExport(JSON.parse(text));
    status.textContent = buildImportedDiagnosticAuditSummary(audit);
    return audit;
  } catch {
    status.textContent = '只读检查失败；JSON 无法解析或回执无效。原始文件未上传，当前面板状态和工程未修改。';
    return null;
  }
}

export function exportIsolatedCopyDiagnosticReceipt() {
  const status = byId('isolated-copy-diagnostic-export-status');
  const diagnosticExport = buildIsolatedCopyDiagnosticExport(isolatedCopyRecoveryState);
  try {
    const blob = new Blob([JSON.stringify(diagnosticExport, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-isolated-copy-diagnostic.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '已导出脱敏迁移审计包；当前状态不会被旧回执覆盖，不含源文件名、路径、工程 ID 或归档哈希。';
    return diagnosticExport;
  } catch {
    status.textContent = '诊断回执导出失败；当前面板摘要仍可查看，源文件与工程均未读取或修改。';
    return null;
  }
}

async function prepareIsolatedCopy() {
  if (currentHostApiHandshake.status !== 'compatible') {
    byId('isolated-copy-status').textContent = '隔离副本准备已拒绝：宿主 API 版本握手未通过；没有打开文件选择器或写入 EDA。';
    return;
  }
  if (isolatedCopyInProgress || isolatedCopyOutcomeUnknown || trustedIsolatedCopy) return;
  isolatedCopyRecoveryState = transitionImportRecovery(isolatedCopyRecoveryState, { type: 'begin' });
  renderIsolatedCopyRecoveryState(isolatedCopyRecoveryState);
  byId('isolated-copy-status').textContent =
    '正在检查本地导入前置条件；尚未选择或读取源文件。';
  const api = globalThis.eda;
  if (!api || typeof api.sys_Dialog?.showConfirmationMessage !== 'function') {
    isolatedCopyRecoveryState = transitionImportRecovery(isolatedCopyRecoveryState, {
      type: 'failed', code: 'isolated_copy_confirmation_unavailable',
    });
    renderIsolatedCopyRecoveryState(isolatedCopyRecoveryState);
    byId('isolated-copy-status').textContent = '当前 EDA 未提供原生确认对话框；没有导入任何文件。';
    return;
  }
  let preflight;
  try {
    preflight = await inspectIsolatedCopyPreflight(api);
  } catch {
    isolatedCopyRecoveryState = transitionImportRecovery(isolatedCopyRecoveryState, {
      type: 'failed', code: 'isolated_copy_preflight_unavailable',
    });
    renderIsolatedCopyRecoveryState(isolatedCopyRecoveryState);
    byId('isolated-copy-status').textContent =
      '导入前检查未能确认宿主条件；没有读取或导入文件，也没有写回。';
    return;
  }
  if (preflight.status !== 'ready' || preflight.can_import !== true) {
    isolatedCopyRecoveryState = transitionImportRecovery(isolatedCopyRecoveryState, {
      type: 'failed', code: 'isolated_copy_preflight_blocked',
    });
    renderIsolatedCopyRecoveryState(isolatedCopyRecoveryState);
    renderIsolatedCopyPreflight(preflight);
    return;
  }
  isolatedCopyInProgress = true;
  trustedIsolatedBinding = null;
  currentDesignApplyPlan = null;
  currentAutodesignResultTaskId = null;
  currentRoutingIrResultTaskId = null;
  byId('design-apply-plan-json').textContent = '导入隔离副本后需基于副本重新生成候选。';
  byId('isolated-copy-status').textContent = '等待选择本地归档和新目标目录；确认前不会导入。';
  updateIsolatedCopyControls();
  try {
    const copy = await createIsolatedLocalCopy({
      api,
      confirm: details => requestEdaConfirmation({ api,
        message: '将本地归档「' + details.archive_name + '」导入到新的目标目录「' +
          details.destination_name + '」。仅限离线本地导入，不覆盖、不上传、不修改源归档。继续吗？',
        title: '本地隔离副本导入确认', confirmLabel: '导入副本', cancelLabel: '取消',
      }),
    });
    trustedIsolatedCopy = copy;
    await registerIsolatedCopy(globalThis.eda?.sys_Storage, copy);
    isolatedCopyRegistrationReady = true;
    isolatedCopyRecoveryState = transitionImportRecovery(isolatedCopyRecoveryState, { type: 'accepted', copy });
    renderIsolatedCopyRecoveryState(isolatedCopyRecoveryState);
    byId('isolated-copy-status').textContent = '副本已导入并打开；正在只读捕获当前 PCB。候选必须在这个副本内重新生成。';
    await readCurrentDocument();
    if (lastSnapshot?.status === 'observed') {
      const target = await targetForSnapshot(lastSnapshot);
      trustedIsolatedBinding = bindIsolatedCopyToTarget(copy, target);
    }
    if (trustedIsolatedBinding && isTrustedIsolatedCopyBinding(trustedIsolatedBinding)) {
      byId('isolated-copy-status').textContent = '本次导入副本已绑定到当前 PCB；请重新生成候选。原始归档保持未写入，保存/同会话读回仍不等于独立重开或 DRC。';
    } else {
      byId('isolated-copy-status').textContent = '副本已打开，但当前焦点文档未能绑定为该副本中的 PCB；请在 EDA 打开副本 PCB 后点击“读取当前文档”。';
    }
  } catch (error) {
    if (error?.retry_allowed === false) isolatedCopyOutcomeUnknown = true;
    isolatedCopyRecoveryState = error?.code === 'isolated_copy_source_type_invalid'
      ? transitionImportRecovery(isolatedCopyRecoveryState, { type: 'source_rejected', error })
      : transitionImportRecovery(isolatedCopyRecoveryState, { type: 'failed', code: error?.code });
    renderIsolatedCopyRecoveryState(isolatedCopyRecoveryState);
    byId('isolated-copy-status').textContent = isolatedCopyErrorMessage(error);
  } finally {
    isolatedCopyInProgress = false;
    updateIsolatedCopyControls();
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null,
      error: modelTasks?.error ?? null });
  }
}

async function restoreRegisteredIsolatedCopy() {
  isolatedCopyRegistrationReady = false;
  try {
    const copy = await restoreIsolatedCopyFromRegistration({
      api: globalThis.eda, storage: globalThis.eda?.sys_Storage,
    });
    if (!copy) return false;
    trustedIsolatedCopy = copy;
    isolatedCopyRegistrationReady = true;
    byId('isolated-copy-status').textContent = '已从扩展存储恢复隔离副本登记；正在重新读取当前 PCB 并重新核验目标，核验完成前写回保持关闭。';
    return true;
  } catch (error) {
    trustedIsolatedCopy = null;
    trustedIsolatedBinding = null;
    byId('isolated-copy-status').textContent = isolatedCopyErrorMessage(error);
    return false;
  } finally {
    updateIsolatedCopyControls();
  }
}

async function createLayoutBoardFromSchematic() {
  if (currentHostApiHandshake.status !== 'compatible') {
    byId('isolated-copy-status').textContent = '布局板创建已拒绝：宿主 API 版本握手未通过；未写入 EDA。';
    return;
  }
  if (createLayoutBoardButton.disabled || !trustedIsolatedCopy) return;
  const snapshot = lastSnapshot;
  const componentCount = snapshot?.statistics?.components?.status === 'observed'
    ? snapshot.statistics.components.value?.count : null;
  const pinCount = snapshot?.statistics?.logicalPins?.status === 'observed'
    ? snapshot.statistics.logicalPins.value?.count : null;
  if (!Number.isSafeInteger(componentCount) || componentCount < 1 || !Number.isSafeInteger(pinCount) || pinCount < 1) {
    byId('isolated-copy-status').textContent = '当前原理图器件或引脚数量不完整；未创建布局 Board。';
    return;
  }
  layoutBoardInProgress = true;
  createLayoutBoardButton.disabled = true;
  byId('isolated-copy-status').textContent = '正在隔离副本内复制原理图、创建新 Board/PCB 并导入器件；源 Board 保持不变。';
  try {
    const result = await createSchematicLayoutBoard({ api: globalThis.eda, isolatedCopy: trustedIsolatedCopy,
      expectedComponentCount: componentCount, expectedPinCount: pinCount });
    await readCurrentDocument();
    if (lastSnapshot?.status === 'observed') {
      const target = await targetForSnapshot(lastSnapshot);
      trustedIsolatedBinding = bindIsolatedCopyToTarget(trustedIsolatedCopy, target);
    }
    byId('isolated-copy-status').textContent = trustedIsolatedBinding && isTrustedIsolatedCopyBinding(trustedIsolatedBinding)
      ? `已创建布局 Board「${result.board_name}」并绑定新 PCB；器件已从原理图导入，铜线/过孔/板框仍为空。请先生成候选再审核。`
      : '新布局 Board 已创建，但当前 PCB 捕获未能绑定到隔离副本；请重新读取当前 PCB，写回保持关闭。';
  } catch (error) {
    const suffix = error?.retry_allowed === false ? ' 结果不确定，禁止重试；请先检查工程树。' : '';
    byId('isolated-copy-status').textContent = `从原理图创建布局 Board 失败（${error?.code || 'unknown_error'}）：${error?.message || '未完成'}。${suffix}`;
  } finally {
    layoutBoardInProgress = false;
    updateIsolatedCopyControls();
    renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  }
}

export function candidateAuditStatusMessage(audit, routingRuleFacts = null, currentCaptureSha256 = null) {
  const strategyLabels = { balanced: '平衡', shorter_planar_path: '短路径优先' };
  const coverage = audit.constraint_coverage;
  const capture = audit.capture_sha256 ? audit.capture_sha256.slice(0, 12) + '…' : '未知';
  const strategy = strategyLabels[audit.routing_strategy] || audit.routing_strategy || '未知';
  const facts = '来源捕获 ' + capture + ' · 策略 ' + strategy + ' · 约束 ' + coverage.status + ' ' +
    (coverage.observed ?? '未知') + '/' + (coverage.expected ?? '未知') +
    ' · 独立网格复核 ' + audit.independent_grid_verification;
  const reasons = {
    candidate_task_failed: '任务失败',
    candidate_task_outcome_unknown: '任务结果未能确认',
    candidate_not_latest_successful_task: '不是当前最新成功任务结果',
    candidate_capture_mismatch: '候选来源捕获与当前 PCB 不一致',
    candidate_capture_version_unknown: '来源 PCB 捕获版本未知',
    constraint_coverage_incomplete: '约束覆盖不是完整且数量一致',
    candidate_trace_width_rules_incomplete: '存在网络的最小线宽事实不完整',
    candidate_trace_width_rules_inconsistent: 'Track 操作宽度与合并后的逐网规则不一致',
    independent_grid_verification_failed: '独立网格复核失败',
    independent_grid_verification_unverified: '独立网格复核未通过',
    candidate_partial: '候选为 partial，禁止进入写回确认',
    candidate_not_complete: '候选不是完整 candidate',
    candidate_not_independently_eligible: '候选资格或候选操作未通过独立门禁',
    candidate_copper_verification_unverified: '铜连通范围复核未通过',
    candidate_reselection_review_not_accepted: '重算候选尚未由用户接受；写回计划保持关闭',
  };
  const traceWidthRejected = audit.reasons.includes('candidate_trace_width_rules_incomplete') ||
    audit.reasons.includes('candidate_trace_width_rules_inconsistent');
  const widthFact = audit.capture_sha256 === currentCaptureSha256 && routingRuleFacts?.status === 'observed'
    ? routingRuleFacts.value?.trace_width_mm : null;
  const widthSelectionText = widthFact?.status === 'observed' &&
    typeof widthFact.value?.value === 'string' && widthFact.value.unit === 'mm'
    ? widthFact.value.selection === 'maximum_layer_default_within_all_layer_bounds'
      ? ` · 当前捕获共用线宽 ${widthFact.value.value} mm：跨层最大默认值，已核对全部层 min/max`
      : widthFact.value.selection === 'configured_default_common_to_all_layers'
        ? ` · 当前捕获共用线宽 ${widthFact.value.value} mm：活动铜层默认值一致`
        : ` · 当前捕获线宽 ${widthFact.value.value} mm：选择依据未提供`
    : '';
  byId('design-apply-candidate-audit').textContent = audit.eligible
    ? '候选审核通过：' + facts + '。仍需隔离副本、用户授权和原生 DRC。'
    : '候选审核拒绝：' + facts + ' · ' + (audit.reasons.map(code => reasons[code] || '拒绝码 ' + code).join('；') || '没有可确认候选') +
      (audit.error_code ? ' · 内核错误码 ' + audit.error_code : '') +
      (traceWidthRejected
        ? '。恢复：仅在隔离副本核对/修正规则；然后点击“读取当前文档”→“生成自动设计输入草稿”→重新运行。新候选仍须逐网线宽全部合规。'
        : '') + widthSelectionText;
  byId('design-apply-candidate-audit').className = 'message ' + (audit.eligible ? 'good' : 'bad');
  const widthReview = audit.trace_width_review;
  const widthStatus = { observed: '已观测且各网一致', not_observed: '未观测到独立最小线宽事实（不代表无规则）',
    incomplete: '规则事实不完整，候选拒绝', inconsistent: '规则与采用值不一致，候选拒绝',
    unknown: '未知' }[widthReview?.status] || '未知';
  const widthReasons = { minimum_rule: '按最小规则抬升', requested_width: '采用请求值',
    raised_to_captured_minimum: '抬升到已捕获下限', within_captured_minimum: '请求值满足已捕获下限',
    unknown: '原因未知' };
  const widthLines = Array.isArray(widthReview?.nets) ? widthReview.nets.map(row =>
    `${row.net_ref}：请求 ${row.requested_mm ?? '未知'} / 最小 ${row.minimum_mm ?? '未知'} → 采用 ${row.adopted_mm ?? '未知'} mm（${widthReasons[row.reason] || '原因未知'}）`) : [];
  byId('design-apply-trace-widths').textContent = [
    `每网线宽（请求 / 最小值 → 采用值，mm）：${widthStatus}`,
    ...(widthLines.length ? widthLines : ['没有可显示的逐网线宽事实。']),
    ...(widthReview?.truncated ? ['列表已截断；当前候选审核保持关闭。'] : []),
  ].join('\n');
}

function candidateReselectionReviewTaskBound(review, active = modelTasks?.active) {
  return review?.schema === 'pcb-agent/candidate-reselection-review/1' &&
    typeof review.result_task_id === 'string' && review.result_task_id === active?.taskId &&
    active?.taskType === 'design.autoplan' &&
    review.target_sha256 === active.target?.target_sha256 &&
    review.target_sha256 === lastSnapshotTarget?.target_sha256;
}

function candidateReselectionReviewCurrent(review, active = modelTasks?.active) {
  const repair = review?.repair_recompute;
  const repairBound = repair === undefined || Boolean(repair?.schema === 'pcb-agent-repair-recompute/1' &&
    repair.hard_constraints_preserved === true && repair.result_task_id === active?.taskId &&
    repair.source_task_id === review.source_task_id && repair.target_sha256 === review.target_sha256 &&
    repair.result_input_sha256 === active?.inputSha256 && /^[0-9a-f]{64}$/.test(repair.source_input_sha256 || '') &&
    /^[0-9a-f]{64}$/.test(repair.patch_sha256 || '') && repair.requested_candidate_id === review.requested_candidate_id &&
    repair.previous_candidate_id === review.previous_candidate_id && Array.isArray(repair.changed_fields) &&
    repair.changed_fields.length > 0 && repair.changed_fields.every(field =>
      ['placement.functional_groups', 'placement.objectives', 'placement.nets'].includes(field)) &&
    currentRepairRecomputeContext?.resultTaskId === active?.taskId &&
    currentRepairRecomputeContext?.patchSha256 === repair.patch_sha256 &&
    currentRepairRecomputeContext?.targetSha256 === repair.target_sha256);
  return repairBound && candidateReselectionReviewTaskBound(review, active) && review.verified === true &&
    active?.status === 'succeeded' && currentAutodesignResultTaskId === active.taskId &&
    currentAutodesignResult?.candidate_reselection?.requested_candidate_id === review.requested_candidate_id &&
    currentAutodesignResult?.selected?.placement_candidate_id === review.selected_candidate_id;
}

function renderCandidateReselectionReviewStatus() {
  const review = currentCandidateReselectionReview;
  const statusNode = byId('candidate-reselection-review-status');
  const diffNode = byId('candidate-reselection-review-diff');
  if (!review) {
    statusNode.textContent = '尚无重算候选需要决策；普通候选仍须通过来源绑定、完整约束和独立网格审核。';
    diffNode.textContent = '尚无可比较的新旧候选指标。';
    acceptCandidateReselectionButton.disabled = true;
    rejectCandidateReselectionButton.disabled = true;
    exportCandidateReselectionReviewButton.disabled = true;
    exportRepairCandidatePackageButton.disabled = true;
    rerunDefaultAfterReselectionButton.disabled = true;
    return;
  }
  const active = modelTasks?.active;
  const current = candidateReselectionReviewCurrent(review, active);
  const bound = candidateReselectionReviewTaskBound(review, active);
  const statusText = {
    running: '正在重算；旧候选和旧写回计划已失效，当前没有可接受候选。',
    unverified: '重算回执未能绑定到当前成功任务/PCB，禁止写回；可以恢复默认策略重新运行。',
    failed: '候选重算任务失败；旧结果不会自动恢复，可以恢复默认策略重新运行。',
    pending_review: '新任务已独立复核通过，等待用户决定；接受后才可生成新写回计划。',
    accepted: '新任务的候选与审核回执已接受；可基于本任务生成新的写回计划。',
    rejected: '用户已拒绝本次重算；写回保持关闭，可恢复默认策略重新运行。',
  }[review.status] || '重算审核状态未知；写回保持关闭。';
  statusNode.textContent = current || (review.status === 'running' || (bound && ['failed', 'unverified'].includes(review.status)))
    ? statusText : '重算审核已失效：任务或 PCB 捕获发生变化，不能接受或写回；请重新运行当前候选。';
  const labels = [
    ['route_length_mm', '估算走线长度（mm）'], ['via_count', '过孔数'],
    ['bend_count', '转弯数'], ['congestion_penalty', '拥塞搜索代价'],
    ['hpwl_mm', 'HPWL（mm）'], ['functional_group_spread_mm', '功能组跨度（mm）'],
    ['movement_from_current_mm', '位姿移动（mm）'], ['placement_spread_mm', '布局分散（mm）'],
  ];
  const reviewReasonLabels = {
    candidate_trace_width_rules_incomplete: '逐网最小线宽事实不完整，不能接受候选',
    candidate_trace_width_rules_inconsistent: 'Track 操作宽度未满足合并后的逐网规则，不能接受候选',
  };
  const repairBinding = review.repair_recompute;
  const repairBindingLines = repairBinding?.schema === 'pcb-agent-repair-recompute/1' ? [
    '修复重算绑定：提案 ' + (repairBinding.repair_id || '未知') + ' · 来源输入 ' +
      (repairBinding.source_input_sha256?.slice(0, 12) || '未知') + '… → 重算输入 ' +
      (repairBinding.result_input_sha256?.slice(0, 12) || '未知') + '…',
    '硬约束保持 ' + (repairBinding.hard_constraints_preserved ? '是' : '未知') +
      ' · 软字段 ' + (repairBinding.changed_fields?.join(', ') || '未知') +
      ' · 补丁摘要 ' + (repairBinding.patch_sha256?.slice(0, 12) || '未知') + '…',
  ] : [];
  diffNode.textContent = [
    '来源任务 ' + (review.source_task_id?.slice(0, 12) || '未知') + '… → 新任务 ' +
      (review.result_task_id?.slice(0, 12) || '未知') + '… · 捕获 ' +
      (review.target_sha256?.slice(0, 12) || '未知') + '…',
    '原候选 ' + (review.previous_candidate_id?.slice(0, 12) || '未知') + '… → 请求 ' +
      (review.requested_candidate_id?.slice(0, 12) || '未知') + '… → 新选中 ' +
      (review.selected_candidate_id?.slice(0, 12) || '未知') + '…',
    '审核原因：' + (Array.isArray(review.reasons) && review.reasons.length
      ? review.reasons.map(reason => reviewReasonLabels[reason] || reason).join('；') : '无'),
    '指标（新−旧；估算值，不是 DRC）：',
    ...labels.map(([key, label]) => {
      const before = review.metrics_before?.[key];
      const after = review.metrics_after?.[key];
      const delta = review.deltas?.[key];
      const unit = key.endsWith('_mm') || key === 'route_length_mm' ? ' mm' : '';
      return label + '：' + (before ?? '未知') + ' → ' + (after ?? '未知') + unit +
        '（Δ ' + (delta ?? '未知') + (unit ? ' mm' : '') + '）';
    }),
    '独立网格复核：' + (review.independent_grid_verification || '未知') +
      ' · 原生 DRC/保存重开/制造：未验证',
    ...repairBindingLines,
  ].join('\n');
  acceptCandidateReselectionButton.disabled = !current || review.status !== 'pending_review';
  rejectCandidateReselectionButton.disabled = !current || review.status !== 'pending_review';
  exportCandidateReselectionReviewButton.disabled = !current ||
    !['pending_review', 'accepted', 'rejected'].includes(review.status);
  exportRepairCandidatePackageButton.disabled = !current || review.status !== 'accepted' ||
    review.repair_recompute?.schema !== 'pcb-agent-repair-recompute/1' ||
    !currentRepairCandidatePackageBinding();
  rerunDefaultAfterReselectionButton.disabled = !bound ||
    !['rejected', 'failed', 'unverified'].includes(review.status) || Boolean(modelTasks?.busy);
}

function acceptCandidateReselection() {
  const review = currentCandidateReselectionReview;
  if (!candidateReselectionReviewCurrent(review) || review.status !== 'pending_review') {
    byId('candidate-reselection-review-status').textContent =
      '审核确认被拒绝：重算结果不是当前成功任务绑定；重新读取后再运行。';
    updateDesignApplyControls();
    return;
  }
  currentCandidateReselectionReview = { ...review, status: 'accepted' };
  renderCandidateReselectionReviewStatus();
  updateDesignApplyControls();
}

function rejectCandidateReselection() {
  const review = currentCandidateReselectionReview;
  if (!candidateReselectionReviewCurrent(review) || review.status !== 'pending_review') {
    byId('candidate-reselection-review-status').textContent =
      '拒绝操作未绑定当前成功任务；不会改变或接受任何候选。';
    updateDesignApplyControls();
    return;
  }
  currentCandidateReselectionReview = { ...review, status: 'rejected' };
  currentDesignApplyPlan = null;
  byId('design-apply-plan-json').textContent = '重算候选已拒绝；没有写回计划。可恢复默认策略重新运行。';
  renderCandidateReselectionReviewStatus();
  updateDesignApplyControls();
}

function exportCandidateReselectionReview() {
  const review = currentCandidateReselectionReview;
  if (!candidateReselectionReviewCurrent(review)) return;
  const receipt = candidateReselectionReviewReceipt(review);
  if (!receipt) return;
  try {
    const url = URL.createObjectURL(new Blob([JSON.stringify(receipt, null, 2)], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-candidate-reselection-review.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('candidate-reselection-review-status').textContent =
      '已导出当前新旧指标差异审核回执；仅含任务/候选/捕获前缀、估算差值和未验证边界，不含路径或坐标。';
  } catch {
    byId('candidate-reselection-review-status').textContent = '差异审核 JSON 导出失败；当前审核状态保持不变。';
  }
}

async function rerunDefaultAfterCandidateReselection() {
  if (rerunDefaultAfterReselectionButton.disabled) return;
  let input;
  try {
    input = JSON.parse(autodesignInput.value);
  } catch {
    byId('candidate-reselection-review-status').textContent = '输入 JSON 无效；默认候选未提交，旧重算回执仍可查看。';
    return;
  }
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    byId('candidate-reselection-review-status').textContent = '输入不是自动设计 JSON 对象；默认候选未提交。';
    return;
  }
  delete input.requested_candidate_id;
  await runTaskAction(() => submitAutodesignTask(input));
}

function currentCandidateReviewAudit(active = modelTasks?.active) {
  const resultTaskId = active?.taskType === 'design.autoplan'
    ? currentAutodesignResultTaskId || (active.taskId === incrementalLockedRouteTaskId ? currentRoutingIrResultTaskId : null)
    : currentRoutingIrResultTaskId;
  const result = active?.taskType === 'design.autoplan'
    ? resolveCurrentAutodesignResult(active, { invalidatedTaskId: invalidatedAutodesignTaskId,
      currentTaskId: currentAutodesignResultTaskId, currentResult: currentAutodesignResult })
    : active?.taskType === 'routing.ir.plan' || active?.taskType === 'routing.ir.retry'
      ? currentRoutingIrResult || active?.result
      : active?.result;
  return buildCandidateReviewAudit({ active, result, currentTarget: lastSnapshotTarget, resultTaskId,
    reselectionReview: currentCandidateReselectionReview });
}

export function isAutodesignResultInvalidated(active, invalidatedTaskId) {
  return active?.taskType === 'design.autoplan' && typeof active.taskId === 'string' &&
    active.taskId.length > 0 && active.taskId === invalidatedTaskId;
}

export function resolveCurrentAutodesignResult(active, { invalidatedTaskId, currentTaskId, currentResult } = {}) {
  if (isAutodesignResultInvalidated(active, invalidatedTaskId)) return null;
  if (active?.taskType !== 'design.autoplan') return null;
  return active.taskId === currentTaskId ? currentResult : active?.result || null;
}

function updateDesignApplyControls() {
  const hostApiReady = currentHostApiHandshake.status !== 'incompatible';
  const active = modelTasks?.active;
  renderCandidateReselectionReviewStatus();
  const candidateAudit = currentCandidateReviewAudit(active);
  const currentPcbCaptureSha256 = lastSnapshotTarget?.documents?.find(document => document?.kind === 'pcb')?.capture_sha256 || null;
  candidateAuditStatusMessage(candidateAudit, lastSnapshot?.statistics?.routingRuleFacts, currentPcbCaptureSha256);
  const currentPlanMatchesCandidate = currentDesignApplyPlan?.candidate_audit &&
    canonicalJson(currentDesignApplyPlan.candidate_audit) === canonicalJson(candidateAudit);
  if (currentDesignApplyPlan && !currentPlanMatchesCandidate) {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '当前候选任务或捕获已变化；旧写回计划已作废，请重新审核。';
  }
  const repairRecomputeMustRun = currentAutodesignResult?.selection?.policy === 'user_confirmed_repair_preview/1' &&
    !(currentDesignRepairAdoption &&
      currentCandidateReselectionReview?.repair_recompute?.repair_id === currentDesignRepairAdoption.repairId &&
      currentCandidateReselectionReview.repair_recompute?.source_task_id === currentDesignRepairAdoption.taskId &&
      currentCandidateReselectionReview.repair_recompute?.requested_candidate_id === currentDesignRepairAdoption.candidateId &&
      candidateReselectionReviewCurrent(currentCandidateReselectionReview, active) &&
      currentCandidateReselectionReview.status === 'accepted');
  const currentTaskResult = active?.taskType === 'design.autoplan' && active.status === 'succeeded' &&
    currentAutodesignResult?.schema === 'pcb-agent-autodesign/1' && lastSnapshotTarget &&
    active.taskId === currentAutodesignResultTaskId &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 && candidateAudit.eligible && !repairRecomputeMustRun;
  const previewedCandidate = currentAutodesignResult?.candidates?.find(candidate =>
    candidate?.placement_candidate_id === previewedAutodesignCandidateId);
  const previewedCandidateVerified = previewedCandidate?.eligible === true &&
    previewedCandidate.routing?.independent_verification?.status === 'pass';
  const adoptedRepairMatches = Boolean(currentDesignRepairAdoption && currentDesignRepairPreview?.adopted === true &&
    currentDesignRepairAdoption.taskId === active?.taskId &&
    currentDesignRepairAdoption.candidateId === previewedAutodesignCandidateId &&
    isDesignRepairProposalPreviewCurrent(currentDesignRepairPreview, active, currentDesignRepairResult, lastSnapshotTarget));
  recomputeAutodesignPreviewCandidateButton.disabled = !currentTaskResult ||
    currentAutodesignResultSource !== 'task_result' || !previewedCandidateVerified ||
    (previewedAutodesignCandidateId === currentAutodesignResult?.selected?.placement_candidate_id && !adoptedRepairMatches) ||
    currentNetlistGate?.canGenerateCandidate !== true || currentDesignInputPreflight?.ready !== true ||
    Boolean(modelTasks?.busy);
  const reselectionNeedsAcceptance = Boolean(currentAutodesignResult?.candidate_reselection);
  const reselectionAccepted = !reselectionNeedsAcceptance ||
    (candidateReselectionReviewCurrent(currentCandidateReselectionReview, active) &&
      currentCandidateReselectionReview.status === 'accepted');
  exportAutodesignReviewButton.disabled = !currentAutodesignResult || !reselectionAccepted || repairRecomputeMustRun;
  exportDesignReportButton.disabled = !currentAutodesignResult || !reselectionAccepted || repairRecomputeMustRun;
  const currentRoutingCopperReady = routingCopperVerificationState(currentRoutingIrResult).passed;
  const currentRoutingTaskResult = active?.taskType === 'routing.ir.plan' && active.status === 'succeeded' &&
    currentRoutingIrResult?.schema === 'pcb-agent-routing-ir/1' && lastSnapshotTarget &&
    active.taskId === currentRoutingIrResultTaskId &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 &&
    candidateAudit.eligible &&
    currentRoutingIrResult.status === 'candidate' &&
    currentRoutingIrResult.independent_grid_verification === 'pass' && currentRoutingCopperReady;
  const currentRoutingRetryTaskResult = active?.taskType === 'routing.ir.retry' && active.status === 'succeeded' &&
    currentRoutingIrResult?.schema === 'pcb-agent-routing-ir/1' && lastSnapshotTarget &&
    active.taskId === currentRoutingIrResultTaskId &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 &&
    candidateAudit.eligible &&
    currentRoutingIrResult.status === 'candidate' &&
    hasVerifiedRoutingRetrySelection(currentRoutingIrResult) &&
    currentRoutingIrResult.independent_grid_verification === 'pass' && currentRoutingCopperReady;
  const currentIncrementalRatlineTaskResult = active?.taskType === 'design.autoplan' && active.status === 'succeeded' &&
    active.taskId === incrementalLockedRouteTaskId && active.taskId === currentRoutingIrResultTaskId &&
    currentRoutingIrResult?.schema === 'pcb-agent-routing-ir/1' && lastSnapshotTarget &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 &&
    currentRoutingIrResult.status === 'partial_candidate' &&
    currentRoutingIrResult.incremental_mode === 'locked_native_ratline_routing' &&
    hasVerifiedRoutingRetrySelection(currentRoutingIrResult, true) &&
    currentRoutingIrResult.independent_grid_verification === 'pass' && currentRoutingCopperReady;
  const currentCandidateOperations = currentRoutingTaskResult || currentRoutingRetryTaskResult ||
    currentIncrementalRatlineTaskResult ? currentRoutingIrResult?.candidate_operations
      : currentTaskResult ? currentAutodesignResult?.selected?.operations : null;
  const currentCandidateViaDrillUnknown = Array.isArray(currentCandidateOperations) &&
    currentCandidateOperations.some(operation => operation?.type === 'via.candidate' &&
      (operation.drill_mm === null || operation.drill_mm === undefined));
  retryDesignRepairButton.disabled = !currentTaskResult || !Array.isArray(currentDesignRepairResult?.repairs) ||
    currentDesignRepairResult.repairs.length === 0 || Boolean(modelTasks?.busy);
  buildDesignApplyPlanButton.disabled = !hostApiReady || !(currentTaskResult || currentRoutingTaskResult || currentRoutingRetryTaskResult ||
    currentIncrementalRatlineTaskResult) || !candidateAudit.eligible || currentCandidateViaDrillUnknown ||
    currentNetlistGate?.canPrepareReviewPlan !== true || Boolean(modelTasks?.busy) ||
    nativeRoutingJobId !== null;
  exportDesignApplyPlanButton.disabled = !hostApiReady || !currentDesignApplyPlan ||
    currentNetlistGate?.canPrepareReviewPlan !== true || Boolean(modelTasks?.busy);
  const bindingReady = isTrustedIsolatedCopyBinding(trustedIsolatedBinding) && lastSnapshotTarget &&
    isolatedCopyRegistrationReady && trustedIsolatedBinding.target.target_sha256 === lastSnapshotTarget.target_sha256;
  const planMatchesBinding = currentDesignApplyPlan && bindingReady &&
    currentDesignApplyPlan.target?.target_sha256 === trustedIsolatedBinding.target.target_sha256;
  const confirmationAvailable = typeof globalThis.eda?.sys_Dialog?.showConfirmationMessage === 'function';
  const boardIdentityAvailable = typeof globalThis.eda?.dmt_Board?.getCurrentBoardInfo === 'function';
  const writebackGuardAvailable = typeof globalThis.eda?.sys_Storage?.getExtensionUserConfig === 'function' &&
    typeof globalThis.eda?.sys_Storage?.setExtensionUserConfig === 'function';
  const runMode = currentHostApiHandshake.status === 'incompatible'
    ? { status: 'unknown', mode: 'unknown' } : summarizeRunMode(globalThis.eda);
  const offlineReady = runMode.status === 'observed' && runMode.mode === 'offline';
  const guardProbeKey = planMatchesBinding
    ? currentDesignApplyPlan.plan_sha256 + ':' + currentDesignApplyPlan.target.target_sha256 : null;
  if (guardProbeKey && guardProbeKey !== designWriteGuardProbeKey) {
    probeDesignWriteGuard(currentDesignApplyPlan, guardProbeKey);
  } else if (!guardProbeKey && designWriteGuardProbeKey !== null) {
    designWriteGuardProbeGeneration += 1;
    designWriteGuardProbeKey = null;
    designWriteGuardProbeState = 'idle';
  }
  const guardReady = Boolean(guardProbeKey) && designWriteGuardProbeKey === guardProbeKey &&
    designWriteGuardProbeState === 'ready';
  applyDesignCandidateButton.disabled = currentHostApiHandshake.status !== 'compatible' || !planMatchesBinding || Boolean(modelTasks?.busy) ||
    !candidateAudit.eligible || !currentPlanMatchesCandidate ||
    nativeRoutingJobId !== null ||
    currentNetlistGate?.canWrite !== true ||
    isolatedCopyInProgress || refreshButton.getAttribute('aria-busy') === 'true' ||
    !confirmationAvailable || !boardIdentityAvailable || !writebackGuardAvailable || !offlineReady ||
    designWriteOutcomeUnknown || Boolean(designWriteGuardError) || !guardReady;
  updateIsolatedCopyControls();
  const productionGate = buildProductionGate({
    candidateEligible: currentAutodesignResult?.selected?.eligible === true || currentRoutingIrResult?.eligible === true,
    softwareVerification: currentAutodesignResult?.selected?.routing?.independent_verification?.status ||
      currentAutodesignResult?.selected?.independent_verification?.status ||
      currentRoutingIrResult?.independent_grid_verification || 'not_performed',
    isolatedTargetBound: Boolean(bindingReady),
    nativeWriteback: currentDesignApplyReceipt,
    nativeDrc: currentDesignApplyReceipt?.native_drc,
    electricalConnectivity: 'not_performed',
    manufacturingValidation: 'not_performed',
    savePersistence: currentDesignApplyReceipt?.persistence,
    independentReopen: currentDesignApplyReceipt?.independent_reopen || currentIndependentReopenReceipt,
  });
  const firstBlocker = productionGate.gates.find(item => item.status !== 'pass');
  byId('production-gate-status').textContent = productionGate.ready_for_production
    ? '生产门槛：全部通过；仍需按项目流程确认板厂、功能和样板测试。'
    : '生产门槛：' + productionGate.passed_gates + '/' + productionGate.total_gates +
      ' 项通过，当前不可宣布可生产。' +
      (firstBlocker ? ' 下一项：' + firstBlocker.label + '（' + firstBlocker.reason + '）' : '');
  if (currentNetlistGate?.status === 'blocked') byId('design-apply-status').textContent = currentNetlistGate.title + '。候选生成、写回计划和写回已锁定；请按上方恢复步骤修复同一 Board 的网表关系后重新读取。';
  else if (currentNetlistGate?.status === 'unknown') byId('design-apply-status').textContent = currentNetlistGate.title + '。软件候选仍可离线计算；写回计划和写回保持关闭，直到完整 DRC 明细重新读取。';
  else if (currentNetlistGate?.status === 'not_verified' && currentDesignApplyPlan) byId('design-apply-status').textContent = currentNetlistGate.title + '。当前计划仅供审查，不允许执行写回。';
  else if (active?.status === 'succeeded' && currentRoutingIrResult?.schema === 'pcb-agent-routing-ir/1' &&
    active.taskId === currentRoutingIrResultTaskId && lastSnapshotTarget &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 &&
    (active.taskType === 'routing.ir.retry' || active.taskId === incrementalLockedRouteTaskId) &&
    !hasVerifiedRoutingRetrySelection(currentRoutingIrResult,
      active.taskId === incrementalLockedRouteTaskId ||
      currentRoutingIrResult.routing_scope === 'native_ratline_pairs')) {
    byId('design-apply-status').textContent = '写回计划关闭：重试没有返回独立网格复核通过的选中试验回执；未验证的基线结果不能代替择优候选。';
  }
  else if (active?.status === 'succeeded' && currentRoutingIrResult?.schema === 'pcb-agent-routing-ir/1' &&
    active.taskId === currentRoutingIrResultTaskId && lastSnapshotTarget &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 && !currentRoutingCopperReady) {
    const copperCheck = routingCopperVerificationState(currentRoutingIrResult);
    byId('design-apply-status').textContent = '写回计划关闭：当前候选铜接触复核 ' + copperCheck.status + ' ' +
      (copperCheck.checked ?? '未知') + '/' + (copperCheck.expected ?? '未知') +
      '，完整覆盖前不会生成计划。请重新捕获并重算受支持候选；该软件复核不替代原生 DRC。';
  }
  else if (currentCandidateViaDrillUnknown && !currentDesignApplyPlan) {
    byId('design-apply-status').textContent = '写回计划关闭：当前候选包含过孔，但没有同一 PCB 的已观测钻孔尺寸；请重新读取完整规则并重新生成候选。当前不会创建过孔或写入 EDA。';
  }
  else if (repairRecomputeMustRun) byId('design-apply-status').textContent =
    '修复提案已采纳为本地软件候选；须先点击“重算并复核当前预览候选”，再接受新的完整重算审核。当前写回计划和候选导出保持关闭，未写入 EDA。';
  else if (!currentTaskResult && !currentRoutingTaskResult && !currentRoutingRetryTaskResult && !currentIncrementalRatlineTaskResult) byId('design-apply-status').textContent = '只有当前任务返回的候选可进入写回计划；导入 JSON 或旧任务结果不会获得写回资格。';
  else if (currentIncrementalRatlineTaskResult && !currentDesignApplyPlan) byId('design-apply-status').textContent = '当前原生飞线对候选通过独立网格与指定端点铜接触复核；可生成仅追加审核计划，不代表整网、整板或原生 DRC 完成。';
  else if (!currentDesignApplyPlan) byId('design-apply-status').textContent = '候选需通过独立网格与铜接触复核；生成计划前还会重新核对当前目标和原生 Net 名称映射。铜接触复核不等于原生 DRC 或整网电气验收。';
  else {
    const retryPlan = currentDesignApplyPlan.routing_retry;
    const incrementalPlan = currentDesignApplyPlan.incremental_ratline_route;
    const retryNote = retryPlan
      ? `；重试择优 ${retryPlan.selected_grid_pitch_mm} mm（${retryPlan.selected_trial_index + 1}/${retryPlan.trials.length}）`
      : '';
    const scopeNote = incrementalPlan ? `；仅追加 ${incrementalPlan.pair_count} 对当前原生飞线，不代表整板完成` : '';
    const bindingNote = designWriteOutcomeUnknown ? '之前写回结果不确定，禁止重复执行'
      : designWriteGuardError === 'design_apply_duplicate_attempt' ? '此计划已有成功 attempt，拒绝重复写回'
        : designWriteGuardError === 'design_apply_recovery_required' ? '发现未解决 attempt，防重放门禁已锁定'
          : designWriteGuardError ? '持久化防重放门禁不可用或记录无效，写入关闭'
            : !boardIdentityAvailable ? '执行关闭：宿主没有可用的当前 Board 身份读取 API'
              : !confirmationAvailable ? '执行关闭：宿主没有可用的原生用户确认对话框'
                : !writebackGuardAvailable ? '执行关闭：持久化防重放存储不可用'
              : !offlineReady ? '执行关闭：本地隔离工程只允许离线模式写入'
            : designWriteGuardProbeState === 'checking' ? '正在检查本地防重放状态，完成前保持禁用'
              : designWriteGuardError ? '防重放检查未通过：' + designWriteGuardError
                : !guardReady ? '写入关闭：尚未确认当前计划可安全执行'
                  : bindingReady ? '当前目标绑定到本插件导入的隔离副本，执行仍需用户明确授权'
                    : '执行关闭：需在隔离副本内重新捕获 PCB';
    byId('design-apply-status').textContent = '写回计划已生成：' + currentDesignApplyPlan.operation_count +
      ' 条操作' + scopeNote + retryNote + '，计划摘要 ' + currentDesignApplyPlan.plan_sha256.slice(0, 16) +
      '…；' + bindingNote + '。';
  }
  if (currentIndependentReopenReceipt?.status === 'pending') {
    byId('design-apply-status').textContent += ' 存在待独立重开回执；请关闭写入会话，在不同 EDA 会话中重新打开同一隔离副本并由可信适配器回传核验，当前不能视为生产通过。';
  }
  updateNativeRoutingControls();
}

async function applyCurrentDesignCandidate() {
  if (currentHostApiHandshake.status !== 'compatible') {
    byId('design-apply-status').textContent = '写回已拒绝：宿主 API 版本握手未通过；未写入 EDA。';
    return;
  }
  const plan = currentDesignApplyPlan;
  const binding = trustedIsolatedBinding;
  const applyTaskId = modelTasks?.active?.taskId || null;
  const liveCandidateAudit = currentCandidateReviewAudit();
  if (plan && (!liveCandidateAudit.eligible || !plan.candidate_audit ||
      canonicalJson(plan.candidate_audit) !== canonicalJson(liveCandidateAudit))) {
    byId('design-apply-status').textContent = '写回已拒绝：计划审核回执已不对应当前任务或捕获；旧计划已作废，请重新审核。';
    currentDesignApplyPlan = null;
    updateDesignApplyControls();
    return;
  }
  if (!plan || currentNetlistGate?.canWrite !== true || !isTrustedIsolatedCopyBinding(binding) ||
    plan.target?.target_sha256 !== binding.target.target_sha256 ||
    plan.target?.target_sha256 !== lastSnapshotTarget?.target_sha256 || isolatedCopyInProgress ||
    refreshButton.getAttribute('aria-busy') === 'true' || designWriteOutcomeUnknown || Boolean(designWriteGuardError)) {
    byId('design-apply-status').textContent = currentNetlistGate?.canWrite !== true
      ? (netlistGateMessage(currentNetlistGate) || '写回已拒绝：缺少通过的独立 SCH↔PCB 声明网表比较。未执行任何操作。')
      : '写回已拒绝：当前计划与本插件导入的隔离 PCB 绑定不一致，未执行任何操作。';
    return;
  }
  let host;
  let writebackGuard;
  try {
    writebackGuard = createNativeWritebackGuard(globalThis.eda?.sys_Storage);
    await writebackGuard.inspect(plan.target, plan);
  } catch (error) {
    designWriteGuardError = error?.code || 'design_apply_guard_unavailable';
    if (error?.code === 'design_apply_recovery_required') designWriteOutcomeUnknown = true;
    const message = error?.code === 'design_apply_recovery_required'
      ? '检测到同一 Board 有未解决的写入 attempt；防重放门禁已锁定，不能自动重试。请核实隔离工程状态后再从干净副本恢复。'
      : error?.code === 'design_apply_duplicate_attempt'
        ? '同一计划已有成功 attempt；已拒绝重复写入。'
        : '持久化防重放门禁不可用或记录无效；写入保持关闭（' + (error?.code || 'unknown_error') + '）。';
    byId('design-apply-status').textContent = message;
    updateDesignApplyControls();
    return;
  }
  designWriteGuardError = null;
  try {
    host = createOfficialEdaWriteHost(globalThis.eda, () => trustedIsolatedBinding);
  } catch (error) {
    byId('design-apply-status').textContent = '当前 EDA 缺少所需的原生写回 API（' +
      (error?.code || 'unknown_error') + '）；计划未执行。';
    return;
  }
  applyDesignCandidateButton.disabled = true;
  let writebackGuardHandle = null;
  let writebackGuardStatus = 'not_started';
  let authorizedFreshDrc = null;
  let finalMessage = '写回未执行。';
  byId('design-apply-status').textContent = '正在重新捕获并核对 PCB 身份；尚未请求写入。';
  try {
    const controller = createDesignApplyController({
      host,
      getSnapshot: () => captureWithPreflight(globalThis.eda),
      authorize: async pending => {
        const approved = await requestEdaConfirmation({ api: globalThis.eda,
          message: '即将向本地隔离 PCB 写入 ' + pending.operation_count + ' 条原生操作，候选「' + pending.candidate_id +
            '」。来源捕获 ' + (pending.candidate_audit?.capture_sha256?.slice(0, 12) || '未知') +
            '… · 策略 ' + (pending.candidate_audit?.routing_strategy || '未知') +
            ' · 约束 ' + (pending.candidate_audit?.constraint_coverage?.status || '未知') + ' ' +
            (pending.candidate_audit?.constraint_coverage?.observed ?? '未知') + '/' +
            (pending.candidate_audit?.constraint_coverage?.expected ?? '未知') +
            ' · 独立网格复核 ' + (pending.candidate_audit?.independent_grid_verification || '未知') +
            ' · 计划摘要 ' + pending.plan_sha256.slice(0, 16) + '。原始工程不会写入。确认执行？',
          title: 'PCB-Agent 原生写回确认', confirmLabel: '授权并写回', cancelLabel: '取消',
        });
        if (approved !== true) return false;
        byId('design-apply-status').textContent = '授权已收到；正在重捕获当前 PCB 并重跑完整原生 DRC，尚未创建写入 attempt。';
        authorizedFreshDrc = await runAuthorizedFreshNetlistDrc(globalThis.eda, plan.target);
        writebackGuardHandle = await writebackGuard.begin(plan.target, plan);
        writebackGuardStatus = 'pending';
        return true;
      },
      validateBeforeWrite: pending => {
        const mode = summarizeRunMode(globalThis.eda);
        const liveAudit = currentCandidateReviewAudit(modelTasks?.active);
        return Boolean(authorizedFreshDrc && pending.target?.target_sha256 === plan.target.target_sha256 &&
          liveAudit.eligible && canonicalJson(pending.candidate_audit) === canonicalJson(liveAudit) &&
          !drcRunning && currentNetlistGate?.canWrite === true && currentDrcResult === authorizedFreshDrc.result &&
          currentDrcSequence === authorizedFreshDrc.sequence && currentNativeNetlistComparison === authorizedFreshDrc.comparison &&
          currentDrcSnapshot === lastSnapshot && lastSnapshotTarget?.target_sha256 === authorizedFreshDrc.target.target_sha256 &&
          isTrustedIsolatedCopyBinding(trustedIsolatedBinding) &&
          trustedIsolatedBinding.target?.target_sha256 === pending.target.target_sha256 &&
          mode.status === 'observed' && mode.mode === 'offline');
      },
    });
    const result = await controller.apply(plan);
    try {
      await writebackGuard.settle(writebackGuardHandle, {
        status: 'save_requested', nativeAttemptId: result.attempt_id,
      });
      writebackGuardStatus = 'save_requested';
      designWriteGuardProbeKey = null;
      designWriteGuardProbeState = 'idle';
    } catch {
      const error = new Error('design_apply_guard_settlement_failed');
      error.code = 'design_apply_guard_settlement_failed';
      error.status = 'outcome_unknown';
      error.attempt_id = result.attempt_id;
      error.created = result.created;
      throw error;
    }
    let independentReopen = null;
    try {
      const pendingReopen = createPendingReopenReceipt({ writebackReceipt: result, target: plan.target });
      independentReopen = safeReopenSummary(pendingReopen);
      currentIndependentReopenReceipt = independentReopen;
      try {
        await persistPendingReopenReceipt(globalThis.eda?.sys_Storage, pendingReopen);
      } catch {
        independentReopen = { ...independentReopen, reason: 'pending_receipt_persistence_failed' };
        currentIndependentReopenReceipt = independentReopen;
      }
    } catch {
      independentReopen = { schema: 'pcb-agent-independent-reopen/1', status: 'unknown',
        target_sha256: plan.target.target_sha256, reopened_capture_sha256: null,
        operation_count: result.created.length, independent_session: 'unknown',
        reason: 'pending_receipt_generation_failed' };
      currentIndependentReopenReceipt = independentReopen;
    }
    currentDesignApplyReceipt = {
      schema: 'pcb-agent-native-writeback-receipt/1', candidate_id: plan.candidate_id,
      task_id: applyTaskId, attempt_id: result.attempt_id, plan_sha256: result.plan_sha256,
      target_sha256: plan.target.target_sha256,
      status: result.status, operation_count: result.created.length,
      readback_status: result.readback.status, persistence: result.persistence,
      independent_reopen: independentReopen,
      replay_guard_status: writebackGuardStatus,
      native_ratlines: { status: 'pending', complete: false, total: null },
      native_drc: { status: 'pending', state: 'unknown' },
    };
    await readCurrentDocument();
    let drcMessage = '写后 PCB 捕获不可用，原生 DRC 状态未知；请勿重复应用。';
    let drcReceipt = { status: 'unknown', state: 'unknown', total_count: null, failed_items: null };
    let ratlineMessage = '写后原生飞线状态未知。';
    let ratlineReceipt = { status: 'unknown', complete: false, total: null };
    if (lastSnapshot?.status === 'observed' && isCapturedPcbTarget(lastSnapshot)) {
      await readCurrentPcbRatlines();
      const ratlineCapture = currentRatlineSnapshot === lastSnapshot ? currentRatlineExport?.result : null;
      ratlineReceipt = ratlineCapture?.status === 'observed'
        ? { status: 'observed', complete: ratlineCapture.complete === true,
          total: ratlineCapture.complete === true && ratlineCapture.truncated !== true
            ? ratlineCapture.total : null }
        : ratlineReceipt;
      ratlineMessage = ratlineCapture?.status === 'observed' && ratlineCapture.complete === true &&
        ratlineCapture.truncated !== true
        ? ratlineCapture.total === 0
          ? '原生 API 完整读取并报告 0 条未连飞线（不代表原生 DRC/电气/制造通过）。'
          : '原生 API 完整读取并报告 ' + ratlineCapture.total + ' 条未连飞线。'
        : '原生飞线读取不完整或未知，不能得出零飞线结论。';
      await runCurrentPcbDrc();
      const drc = currentDrcSnapshot === lastSnapshot ? currentDrcResult : null;
      drcReceipt = drc
        ? { status: 'observed', state: drc.state, total_count: drc.totalCount,
          failed_items: drc.failedItems, checked_at: drc.checkedAt ?? null }
        : drcReceipt;
      drcMessage = drc?.state === 'passed'
        ? '写后原生 DRC 报告通过（' + drc.totalCount + ' 项）。'
        : drc?.state === 'failed'
          ? '写后原生 DRC 报告存在违规（' + drc.failedItems + '/' + drc.totalCount + '）；请查看明细。'
          : drc?.state === 'incomplete'
            ? '写后原生 DRC 检查不完整（' + drc.failedItems + '/' + drc.totalCount + ' 项未能完整判定）。'
            : '写后原生 DRC 未得到可确认结果，状态未知。';
    }
    currentDesignApplyReceipt = { ...currentDesignApplyReceipt,
      native_ratlines: ratlineReceipt, native_drc: drcReceipt };
    let writebackSummaryPersistence = 'stored';
    try {
      await persistWritebackSummary(globalThis.eda?.sys_Storage, currentDesignApplyReceipt);
    } catch {
      writebackSummaryPersistence = 'failed';
    }
    finalMessage = '写入、保存与同会话原生读回已通过；' + ratlineMessage + drcMessage +
      '独立会话重开回执已建立为 pending，但尚未执行；也未完成电气、CAM/DFM 或实物验证，不能据此宣布可生产。';
    if (writebackSummaryPersistence !== 'stored') {
      finalMessage += '本地写回事务摘要未能持久化，当前页面仍保留回执；请勿据此重试。';
    }
    if (result.persistence !== 'not_independently_verified') {
      finalMessage = '原生 API 未提供预期的持久化状态；不得据本次写回认定生产就绪。';
    }
  } catch (error) {
    if (error?.status === 'outcome_unknown') designWriteOutcomeUnknown = true;
    if (typeof error?.code === 'string' && error.code.startsWith('design_apply_guard_')) {
      designWriteGuardError = error.code;
      designWriteGuardProbeState = 'blocked';
    }
    if (writebackGuardHandle) {
      const guardStatus = error?.status === 'rolled_back' ? 'rolled_back'
        : error?.status === 'outcome_unknown' ? 'outcome_unknown' : 'not_started';
      try {
        await writebackGuard.settle(writebackGuardHandle, {
          status: guardStatus,
          nativeAttemptId: typeof error?.attempt_id === 'string' ? error.attempt_id : null,
          errorCode: typeof error?.code === 'string' ? error.code : null,
        });
        writebackGuardStatus = guardStatus;
      } catch {
        designWriteOutcomeUnknown = true;
        writebackGuardStatus = 'unresolved';
      }
    }
    currentDesignApplyReceipt = {
      schema: 'pcb-agent-native-writeback-receipt/1', candidate_id: plan.candidate_id,
      task_id: applyTaskId, attempt_id: error?.attempt_id || null, plan_sha256: plan.plan_sha256,
      status: error?.status || 'failed_before_write', operation_count: Array.isArray(error?.created)
        ? error.created.length : 0, error_code: error?.code || 'unknown_error',
      rollback: error?.rollback || 'not_reported', replay_guard_status: writebackGuardStatus,
      native_ratlines: { status: 'not_run', complete: false, total: null },
      native_drc: { status: 'not_run', state: 'unknown' },
    };
    finalMessage = error?.status === 'rolled_back'
      ? '原生操作已回滚并读回确认；请重新捕获后再评估。'
      : error?.status === 'outcome_unknown'
        ? '写回结果不确定；不要重试，先手动检查隔离工程。'
        : '安全门禁拒绝写入；没有确认可提交的写入结果。';
    finalMessage += '（' + (error?.code || 'unknown_error') + '）';
  } finally {
    updateDesignApplyControls();
    byId('design-apply-status').textContent = finalMessage;
  }
}

function dryRunReasonLabel(reason) {
  const labels = {
    plan_invalid: '计划结构不完整',
    task_binding_mismatch: '任务不是当前成功结果',
    capture_binding_mismatch: 'PCB 捕获已变化或不匹配',
    candidate_review_mismatch: '候选审核回执不再对应当前任务',
    candidate_trace_width_rules_incomplete: '逐网最小线宽事实不完整，候选不能闭合',
    candidate_trace_width_rules_inconsistent: 'Track 操作宽度与合并后的逐网规则不一致，候选不能闭合',
    candidate_binding_mismatch: '选中候选与计划不一致',
    current_drc_gate_unavailable: '当前 DRC 准备门禁不可用',
    reselection_review_not_currently_accepted: '重算候选未被当前任务明确接受',
    plan_digest_mismatch: '计划摘要校验失败',
    plan_digest_unverifiable: '无法核验计划摘要',
    candidate_review_unverifiable: '无法核验候选审核摘要',
    binding_changed_during_export: '导出过程中任务或捕获发生变化',
    dry_run_file_too_large: '文件超过 2 MiB 上限',
    dry_run_json_invalid: '文件不是有效 JSON',
    dry_run_schema_or_authority_invalid: '格式或无写入权限声明不匹配',
    dry_run_plan_binding_invalid: '包内计划、任务或捕获绑定不一致',
    dry_run_plan_digest_mismatch: '包内写回计划摘要不匹配',
    dry_run_candidate_review_invalid: '候选差异审核摘要无效',
    dry_run_reselection_review_invalid: '重算审核回执不匹配',
    dry_run_integrity_check_failed: '包完整性检查失败',
    current_task_mismatch: '文件来源任务不是当前任务',
    current_capture_mismatch: '文件来源捕获不是当前 PCB 捕获',
  };
  return labels[reason] || '检查未通过：' + String(reason).slice(0, 64);
}

function formatDryRunReasons(reasons) {
  return (Array.isArray(reasons) ? reasons : []).map(reason => dryRunReasonLabel(reason) + '（' + reason + '）').join('；') || '原因未知';
}

async function exportDesignApplyPlan() {
  const plan = currentDesignApplyPlan;
  const active = modelTasks?.active;
  const resultTaskId = active?.taskType === 'design.autoplan'
    ? currentAutodesignResultTaskId : currentRoutingIrResultTaskId;
  const selectedCandidateId = active?.taskType === 'design.autoplan'
    ? currentAutodesignResult?.selected?.placement_candidate_id
    : currentRoutingIrResult?.status === 'candidate' ? 'routing-ir-candidate' : null;
  const candidateAudit = currentCandidateReviewAudit(active);
  const getCurrentState = () => {
    const liveActive = modelTasks?.active;
    return {
      plan: currentDesignApplyPlan,
      active: liveActive,
      currentTarget: lastSnapshotTarget,
      resultTaskId: liveActive?.taskType === 'design.autoplan'
        ? currentAutodesignResultTaskId : currentRoutingIrResultTaskId,
      selectedCandidateId: liveActive?.taskType === 'design.autoplan'
        ? currentAutodesignResult?.selected?.placement_candidate_id
        : currentRoutingIrResult?.status === 'candidate' ? 'routing-ir-candidate' : null,
      candidateAudit: currentCandidateReviewAudit(liveActive),
      reselectionReview: currentCandidateReselectionReview,
      netlistGateReady: currentNetlistGate?.canPrepareReviewPlan === true,
    };
  };
  const validation = await serializeDesignApplyPlanDryRun({ plan, active, currentTarget: lastSnapshotTarget,
    resultTaskId, selectedCandidateId, candidateAudit, reselectionReview: currentCandidateReselectionReview,
    netlistGateReady: currentNetlistGate?.canPrepareReviewPlan === true, getCurrentState });
  if (validation.status !== 'ready' || typeof validation.json !== 'string') {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent =
      '离线 dry-run 导出已拒绝；未生成任何写回内容。请重新审核当前候选后再导出。';
    updateDesignApplyControls();
    byId('design-apply-status').textContent = '计划导出未通过即时复核：' +
      formatDryRunReasons(validation.reason_codes || ['dry_run_plan_invalid']) + '。没有创建下载文件或写入 EDA。';
    return;
  }
  try {
    const blob = new Blob([validation.json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-design-apply-dry-run.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('design-apply-status').textContent = '已导出离线 dry-run 审核包（' + plan.operation_count +
      ' 条候选操作，摘要 ' + plan.plan_sha256.slice(0, 16) + '…）；执行权限为 none，未写入 EDA。';
  } catch {
    byId('design-apply-status').textContent = '写回计划 JSON 下载失败；当前计划仍保留在页面中，未写入 EDA。';
  }
}

async function inspectDesignApplyDryRunFile() {
  const statusNode = byId('design-apply-dry-run-status');
  const summaryNode = byId('design-apply-dry-run-summary');
  const file = designApplyDryRunFileInput.files?.[0];
  summaryNode.textContent = '尚未载入 dry-run 包。';
  if (!file) {
    statusNode.textContent = '请先选择本地 dry-run JSON；文件只在本面板读取，不会上传或恢复写回计划。';
    return;
  }
  if (Number.isFinite(file.size) && file.size > 2 * 1024 * 1024) {
    designApplyDryRunFileInput.value = '';
    statusNode.textContent = '审核包超过 2 MiB 上限；未读取内容、未导入计划。';
    summaryNode.textContent = '拒绝原因：dry_run_file_too_large';
    return;
  }
  statusNode.textContent = '正在本地检查 JSON 结构、计划摘要和当前任务/捕获绑定…';
  try {
    const result = await inspectDesignApplyDryRunPackage({ rawText: await file.text(),
      currentTaskId: typeof modelTasks?.active?.taskId === 'string' ? modelTasks.active.taskId : null,
      currentTargetSha256: lastSnapshotTarget?.target_sha256 || null });
    if (result.status !== 'ready' || !result.summary) {
      statusNode.textContent = '本地 dry-run 包被拒绝；未载入计划、未创建可写回内容。修复后可重新选择文件。';
      summaryNode.textContent = '拒绝原因：' + formatDryRunReasons(result.reason_codes || ['dry_run_package_invalid']);
      return;
    }
    const summary = result.summary;
    const candidateReview = summary.candidate_review;
    const reselection = candidateReview.reselection;
    const candidateReviewStatus = candidateReview.status === 'legacy_summary_unavailable'
      ? '旧版审核包（无新旧差异摘要）' : candidateReview.status;
    const widthReview = candidateReview.trace_width_review;
    const widthStatus = { observed: '已观测且一致', not_observed: '未观测（不代表无规则）',
      incomplete: '不完整', inconsistent: '不一致', unknown: '未知' }[widthReview?.status] || '未知';
    const widthReasons = { minimum_rule: '按最小规则抬升', requested_width: '采用请求值',
      raised_to_captured_minimum: '抬升到已捕获下限', within_captured_minimum: '请求值满足已捕获下限',
      unknown: '原因未知' };
    const widthLines = Array.isArray(widthReview?.nets) && widthReview.nets.length
      ? widthReview.nets.map(row => `${row.net_ref}：请求 ${row.requested_mm ?? '未知'} / 最小 ${row.minimum_mm ?? '未知'} → 采用 ${row.adopted_mm ?? '未知'} mm（${widthReasons[row.reason] || '原因未知'}）`)
      : ['没有可显示的逐网线宽事实。'];
    const metricLabels = [
      ['route_length_mm', '估算走线长度（mm）'], ['via_count', '过孔数'],
      ['bend_count', '转弯数'], ['congestion_penalty', '拥塞搜索代价'],
      ['hpwl_mm', 'HPWL（mm）'], ['functional_group_spread_mm', '功能组跨度（mm）'],
      ['movement_from_current_mm', '位姿移动（mm）'], ['placement_spread_mm', '布局分散（mm）'],
    ];
    const metricLines = reselection ? metricLabels.map(([key, label]) => {
      const unit = key.endsWith('_mm') ? ' mm' : '';
      return label + '：' + (reselection.metrics_before?.[key] ?? '未知') + ' → ' +
        (reselection.metrics_after?.[key] ?? '未知') + unit + '（Δ ' +
        (reselection.deltas?.[key] ?? '未知') + (unit ? ' mm' : '') + '）';
    }) : ['没有重算前基线；此包不含候选差异数据。'];
    const operationTypes = Object.entries(summary.operation_types || {})
      .map(([type, count]) => type + ': ' + count).join(' · ') || '无';
    summaryNode.textContent = [
      '只读回看 · 不恢复任务、不启用写回、不重跑 EDA/DRC。',
      '任务 ' + summary.task_ref + '… · 捕获 ' + summary.target_ref + '… · 候选 ' + summary.candidate_ref + '…',
      '计划摘要 ' + summary.plan_sha256 + ' · 操作数 ' + summary.operation_count + ' · ' + operationTypes,
      '路由策略 ' + (candidateReview.routing_strategy || '未知') + ' · 约束 ' +
        candidateReview.constraint_coverage.observed + '/' + candidateReview.constraint_coverage.expected +
        '（' + candidateReview.constraint_coverage.status + '） · 独立网格复核 ' + candidateReview.independent_grid_verification,
      '逐网线宽审核 ' + widthStatus + (widthReview?.truncated ? '（列表截断）' : ''),
      ...widthLines,
      '候选审核 ' + candidateReviewStatus + ' · 拒绝原因 ' +
        (candidateReview.rejection_reasons.length ? formatDryRunReasons(candidateReview.rejection_reasons) : '无'),
      ...(reselection ? [
        '重算审核 ' + reselection.status + ' · 来源 ' + (reselection.source_task_ref || '未知') + '… · 原候选 ' +
          (reselection.previous_candidate_ref || '未知') + '… · 请求候选 ' +
          (reselection.requested_candidate_ref || '未知') + '…', ...metricLines,
      ] : metricLines),
      result.binding_warnings.length
        ? '当前绑定警告：' + formatDryRunReasons(result.binding_warnings) + '。只可查看；如需当前计划，请重新生成候选并导出。'
        : '当前任务/捕获绑定匹配（若未读取当前 PCB，则仅完成包内一致性检查）。',
      '校验说明：摘要用于检测意外损坏，不是数字签名或来源认证。',
    ].join('\n');
    statusNode.textContent = 'dry-run 包已通过本地结构与摘要核对；仅显示脱敏摘要，原计划没有载入当前写回状态。';
  } catch {
    statusNode.textContent = '读取或校验失败；没有载入计划或联系 EDA。可重新选择有效的 dry-run JSON。';
    summaryNode.textContent = '拒绝原因：dry_run_read_failed';
  } finally {
    designApplyDryRunFileInput.value = '';
  }
}

async function buildCurrentDesignApplyPlan() {
  if (currentNetlistGate?.canPrepareReviewPlan !== true) {
    byId('design-apply-status').textContent = netlistGateMessage(currentNetlistGate) ||
      '审核计划需要先完成当前 PCB 的原生 DRC，并确认违规明细未截断。';
    return;
  }
  const active = modelTasks?.active;
  const isAutodesign = active?.taskType === 'design.autoplan' && active.status === 'succeeded' &&
    active.taskId === trustedAutodesignTaskId && active.taskId === currentAutodesignResultTaskId &&
    Boolean(currentAutodesignResult);
  const isRouting = (active?.taskType === 'routing.ir.plan' || active?.taskType === 'routing.ir.retry') && active.status === 'succeeded' &&
    active.taskId === currentRoutingIrResultTaskId && Boolean(currentRoutingIrResult);
  const isIncrementalRatline = active?.taskType === 'design.autoplan' && active.status === 'succeeded' &&
    active.taskId === incrementalLockedRouteTaskId && active.taskId === currentRoutingIrResultTaskId &&
    currentRoutingIrResult?.schema === 'pcb-agent-routing-ir/1' && lastSnapshotTarget &&
    active.target?.target_sha256 === lastSnapshotTarget.target_sha256 &&
    currentRoutingIrResult.incremental_mode === 'locked_native_ratline_routing';
  if (!active || (!isAutodesign && !isRouting && !isIncrementalRatline)) {
    byId('design-apply-status').textContent = '当前没有可审查的本次自动设计任务结果。';
    return;
  }
  const candidateResult = isIncrementalRatline || isRouting ? currentRoutingIrResult : currentAutodesignResult;
  const candidateResultTaskId = isIncrementalRatline || isRouting
    ? currentRoutingIrResultTaskId : currentAutodesignResultTaskId;
  const candidateAudit = buildCandidateReviewAudit({ active, result: candidateResult,
    currentTarget: lastSnapshotTarget, resultTaskId: candidateResultTaskId,
    reselectionReview: currentCandidateReselectionReview });
  if (!candidateAudit.eligible) {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '候选审核未通过；没有生成写回计划。';
    byId('design-apply-candidate-audit').textContent = '候选审核拒绝；生成计划入口已关闭。' +
      candidateAudit.reasons.join('、');
    byId('design-apply-status').textContent = '写回计划未生成：候选来源、完整约束、完整 candidate 状态或独立网格复核未全部通过。';
    updateDesignApplyControls();
    return;
  }
  let capturedIr;
  try {
    capturedIr = await buildCapturePcbIrV1(lastSnapshot, active.target);
  } catch {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '无法重建当前 PCB-IR 约束覆盖；未生成写回计划。';
    byId('design-apply-candidate-audit').textContent = '候选审核拒绝：当前捕获的约束覆盖不能重新核对。';
    byId('design-apply-status').textContent = '写回计划未生成；重新读取当前 PCB/规则后重新运行候选。';
    return;
  }
  const capturedBoards = capturedIr?.project?.boards?.filter(board =>
    board?.identity?.native_id === active.target?.board?.native_id) || [];
  const capturedCoverage = capturedBoards.length === 1 ? capturedBoards[0].coverage?.constraints : null;
  if (capturedCoverage?.status !== 'complete' || !Number.isSafeInteger(capturedCoverage.expected) ||
      capturedCoverage.expected < 0 || capturedCoverage.observed !== capturedCoverage.expected ||
      candidateAudit.constraint_coverage.status !== capturedCoverage.status ||
      candidateAudit.constraint_coverage.expected !== capturedCoverage.expected ||
      candidateAudit.constraint_coverage.observed !== capturedCoverage.observed) {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '当前捕获的规则覆盖与候选审核回执不一致；未生成计划。';
    byId('design-apply-candidate-audit').textContent = '候选审核拒绝：当前 PCB 约束覆盖不完整或与候选生成时不一致。';
    byId('design-apply-status').textContent = '写回计划未生成；请重新读取完整规则并重新运行候选。';
    return;
  }
  designWriteGuardProbeGeneration += 1;
  designWriteGuardProbeKey = null;
  designWriteGuardProbeState = 'idle';
  designWriteGuardError = null;
  buildDesignApplyPlanButton.disabled = true;
  byId('design-apply-status').textContent = '正在重新核对当前目标、Net 身份和候选操作…';
  try {
    currentDesignApplyPlan = isIncrementalRatline
      ? await buildIncrementalRatlineApplyPlan({ result: currentRoutingIrResult, target: active.target, snapshot: lastSnapshot,
        netNames: capturedNativeNetNames(lastSnapshot), layerIds: capturedNativeCopperLayerIds(lastSnapshot) })
      : isRouting ? await buildRoutingApplyPlan({ result: currentRoutingIrResult, target: active.target, snapshot: lastSnapshot,
        netNames: capturedNativeNetNames(lastSnapshot), layerIds: capturedNativeCopperLayerIds(lastSnapshot), candidateAudit })
      : await buildDesignApplyPlan({ result: currentAutodesignResult, target: active.target, snapshot: lastSnapshot,
        netNames: capturedNativeNetNames(lastSnapshot), layerIds: capturedNativeCopperLayerIds(lastSnapshot),
        planMetadata: { candidate_audit: candidateAudit } });
    byId('design-apply-plan-json').textContent = JSON.stringify(currentDesignApplyPlan, null, 2);
    const retryPlan = currentDesignApplyPlan.routing_retry;
    const retryNote = retryPlan
      ? `；重试择优 ${retryPlan.selected_grid_pitch_mm} mm（${retryPlan.selected_trial_index + 1}/${retryPlan.trials.length}）`
      : '';
    const incrementalPlan = currentDesignApplyPlan.incremental_ratline_route;
    const scopeNote = incrementalPlan ? `；仅追加 ${incrementalPlan.pair_count} 对当前原生飞线（不是整板完成）` : '';
    byId('design-apply-status').textContent = `写回计划已生成：${currentDesignApplyPlan.operation_count} 条操作${scopeNote}${retryNote}；执行仍需可信隔离工程绑定和用户授权。`;
  } catch (error) {
    currentDesignApplyPlan = null;
    byId('design-apply-plan-json').textContent = '没有生成计划。';
    const errorCode = typeof error?.code === 'string' && /^[a-z0-9_-]{1,64}$/i.test(error.code)
      ? error.code : 'unknown_error';
    const recoveryMessage = {
      design_apply_constraint_coverage_incomplete: '候选规则覆盖不是 complete 或 observed/expected 不相等；请重新捕获完整约束后重新运行候选。',
      design_apply_candidate_review_rejected: '候选来源捕获、策略、约束覆盖或独立网格复核与当前审核回执不一致；没有写入。',
      design_apply_candidate_partial: '这是 partial 候选；按当前门禁不能进入写回确认。请补齐未完成网络后重新生成完整候选。',
      design_apply_via_drill_unknown: '候选包含过孔，但当前目标没有已观测的钻孔尺寸；请先重新读取完整规则并重新生成候选。',
      design_apply_via_geometry_invalid: '候选过孔外径与钻孔尺寸关系无效；请核对同一 PCB 的过孔规则后重新生成候选。',
    }[errorCode];
    byId('design-apply-status').textContent = recoveryMessage
      ? '写回计划未生成：' + recoveryMessage + ' 候选未写入 EDA。'
      : '写回计划未生成（' + errorCode + '）；候选未写入 EDA。';
  } finally {
    updateDesignApplyControls();
  }
}

function previewSelectedDesignRepairCandidate() {
  const active = modelTasks?.active;
  const feedback = currentDesignRepairResult;
  const preview = buildDesignRepairProposalPreview({ active, feedback,
    repairId: designRepairProposalSelect.value, currentTarget: lastSnapshotTarget });
  if (preview.status !== 'ready' || active?.taskId !== currentAutodesignResultTaskId ||
    active?.taskId !== trustedAutodesignTaskId) {
    clearDesignRepairPreview('没有与当前已信任任务和 PCB 捕获匹配的修复提案；旧预览不可复用。');
    byId('design-repair-status').textContent = '修复提案未通过当前任务/捕获绑定；未改变候选，也未写入 EDA。';
    return;
  }
  currentDesignRepairPreview = preview;
  currentDesignApplyPlan = null;
  const previewResult = { ...currentAutodesignResult, selected: preview.candidate,
    candidates: [preview.candidate], selection: { policy: 'repair_proposal_preview/1' } };
  renderAutodesignCandidatePreview(previewResult);
  byId('design-apply-plan-json').textContent = '正在查看只读修复提案几何；当前软件候选尚未改变，写回计划已清除。';
  updateDesignApplyControls();
  acceptDesignRepairPreviewButton.disabled = !preview.adoptable;
  designRepairPreviewOutput.textContent = JSON.stringify(preview.summary, null, 2);
  byId('design-repair-status').textContent = preview.adoptable
    ? '只读修复预览已就绪：请检查触发问题、变更范围及前后独立网格复核；确认后才能采纳为当前软件候选。没有写入 EDA，未运行原生 DRC。'
    : '只读预览显示该提案缺少完整变更范围或独立网格复核未通过；采纳操作保持禁用。';
}

function adoptDesignRepairPreview() {
  const active = modelTasks?.active;
  const feedback = currentDesignRepairResult;
  const preview = currentDesignRepairPreview;
  const current = isDesignRepairProposalPreviewCurrent(preview, active, feedback, lastSnapshotTarget) &&
    active?.taskId === currentAutodesignResultTaskId && active?.taskId === trustedAutodesignTaskId;
  if (!current || !preview.adoptable) {
    clearDesignRepairPreview('任务、捕获或修复结果已变化，预览已失效；请重新选择并预览。');
    byId('design-repair-status').textContent = '未采纳：修复预览当前无效或复核未通过；没有 EDA 写入。';
    return;
  }
  currentDesignRepairAdoption = { taskId: preview.taskId, targetSha256: preview.targetSha256,
    repairId: preview.repairId, candidateId: preview.candidateId,
    sourceInputSha256: preview.rerunInputSha256,
    previousCandidateId: preview.beforeCandidate?.placement_candidate_id || null,
    previousCandidate: preview.beforeCandidate };
  currentAutodesignResult = resultWithAdoptedRepairCandidate(active.result, preview);
  if (!currentAutodesignResult) {
    currentDesignRepairAdoption = null;
    clearDesignRepairPreview('修复候选身份或通过状态改变；没有采纳候选，也没有写入 EDA。');
    return;
  }
  currentDesignApplyPlan = null;
  currentDesignRepairPreview = { ...preview, adopted: true };
  acceptDesignRepairPreviewButton.disabled = true;
  byId('design-apply-plan-json').textContent = '软件候选已由用户明确选择；旧写回计划已清除。重新审核前不会生成或执行 EDA 写入。';
  renderAutodesignCandidatePreview(currentAutodesignResult);
  byId('autodesign-result-json').textContent = JSON.stringify(currentAutodesignResult, null, 2);
  byId('autodesign-result').textContent = '用户已选择修复候选 ' + preview.candidateId +
    ' 作为当前软件审核候选；独立网格复核通过。未写入 EDA，未运行原生 DRC、保存重开或制造验证。';
  byId('autodesign-preview-recompute-status').textContent =
    '提案已采纳；点击“重算并复核当前预览候选”会从原任务输入重放仅含软布局字段的补丁，重新捕获 PCB-IR 并运行完整布局/布线与独立网格复核。重算成功后仍须接受新审核。';
  byId('design-repair-status').textContent = '已明确采纳本地修复预览为当前软件候选；这不会写入 EDA，也不代表原生 DRC 通过。';
  updateDesignApplyControls();
}

function currentRepairCandidatePackageBinding() {
  const active = modelTasks?.active;
  const review = currentCandidateReselectionReview;
  const repair = review?.repair_recompute;
  if (!candidateReselectionReviewCurrent(review, active) || review.status !== 'accepted' ||
      repair?.schema !== 'pcb-agent-repair-recompute/1' || currentAutodesignResultSource !== 'task_result' ||
      active?.resultSha256 !== currentTaskReceipt?.result_sha256) return null;
  return {
    authenticated: true,
    status: 'accepted',
    taskId: active.taskId,
    taskInputSha256: active.inputSha256,
    resultSha256: active.resultSha256,
    targetSha256: active.target?.target_sha256,
    captureSha256: active.target?.documents?.length === 1 ? active.target.documents[0].capture_sha256 : null,
    candidateId: currentAutodesignResult?.selected?.placement_candidate_id,
    repairId: repair.repair_id,
    patchSha256: repair.patch_sha256,
  };
}

async function exportRepairCandidatePackage() {
  const button = exportRepairCandidatePackageButton;
  const status = byId('repair-candidate-package-status');
  button.disabled = true;
  try {
    const packageValue = await buildRepairCandidateReviewPackage({ active: modelTasks?.active,
      currentTarget: lastSnapshotTarget, review: currentCandidateReselectionReview,
      result: currentAutodesignResult });
    if (!packageValue || !currentRepairCandidatePackageBinding()) {
      status.textContent = '导出拒绝：当前任务、捕获或已接受修复候选不再匹配；没有生成审核包。';
      return;
    }
    const blob = new Blob([JSON.stringify(packageValue, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-repair-candidate-review.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '已导出目标绑定的本地修复候选审核包。它是未认证的只读软件记录，不能恢复当前候选或取得 EDA 写回资格。';
  } catch {
    status.textContent = '审核包导出失败；当前候选与 EDA 状态未改变。';
  } finally {
    renderCandidateReselectionReviewStatus();
  }
}

async function inspectImportedRepairCandidatePackage(file) {
  if (!file || typeof file.text !== 'function') return false;
  if (file.size > 8 * 1024 * 1024) {
    byId('repair-candidate-package-status').textContent =
      '审核文件超过 8 MB，未载入；当前任务、候选与 EDA 状态保持不变。';
    return true;
  }
  let value;
  try {
    value = JSON.parse(await file.text());
  } catch {
    return false;
  }
  if (value?.schema !== 'pcb-agent-repair-candidate-review/1') return false;
  const inspected = await inspectRepairCandidateReviewPackage(value, currentRepairCandidatePackageBinding());
  const status = byId('repair-candidate-package-status');
  if (inspected.status !== 'valid_read_only_package') {
    status.textContent = '审核包拒绝只读检查（' + inspected.reason + '）；没有载入候选、任务或写回授权。';
  } else {
    const review = inspected.package.review;
    const formatMetric = value => typeof value === 'number' && Number.isFinite(value)
      ? String(value) : typeof value === 'string' && value.length <= 48 &&
        /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value) ? value : '未知';
    const before = review.metrics_before || {};
    const after = review.metrics_after || {};
    const comparisons = [
      '线长 ' + formatMetric(before.route_length_mm) + '→' + formatMetric(after.route_length_mm) + ' mm',
      '过孔 ' + formatMetric(before.via_count) + '→' + formatMetric(after.via_count),
      '转弯 ' + formatMetric(before.route_bend_count) + '→' + formatMetric(after.route_bend_count),
    ];
    const changedFields = inspected.package.binding.changed_fields.join('、');
    status.textContent = '审核包有效但未认证；绑定状态：' +
      (inspected.binding_status === 'matches_current_receipt_untrusted' ? '与当前回执摘要匹配（仍不可信）' : '过期或无当前绑定') +
      '。前→后差异：' + comparisons.join('；') + '；网格复核 ' +
      review.before_independent_grid_verification + '→' + review.after_independent_grid_verification +
      '；修复范围 ' + changedFields + '。未恢复当前候选，未产生写回资格。';
  }
  return true;
}

async function importAutodesignResult() {
  const file = autodesignResultFile.files?.[0];
  if (!file || typeof file.text !== 'function') return;
  try {
    if (await inspectImportedRepairCandidatePackage(file)) {
      autodesignResultFile.value = '';
      return;
    }
  } catch {
    byId('repair-candidate-package-status').textContent = '审核包无法检查；当前任务、候选和 EDA 状态保持不变。';
    autodesignResultFile.value = '';
    return;
  }
  const source = byId('autodesign-preview-source');
  currentAutodesignResult = null;
  currentAutodesignResultSource = null;
  currentDesignApplyPlan = null;
  currentAutodesignResultTaskId = null;
  trustedAutodesignTaskId = null;
  currentDesignRepairResult = null;
  currentRepairRecomputeContext = null;
  pendingAutodesignResubmission = null;
  autodesignInputsByTaskId.clear();
  resetDesignRepairProposalState('本地导入的结果不绑定当前 PCB 捕获；修复预览与采纳保持关闭。');
  byId('design-apply-plan-json').textContent = '导入文件仅供预览，不能生成写回计划。';
  byId('export-autodesign-result').disabled = true;
  exportAutodesignReviewButton.disabled = true;
  exportDesignReportButton.disabled = true;
  byId('autodesign-result-export-status').textContent = '正在读取自动设计结果…';
  renderAutodesignCandidatePreview(null);
  try {
    if (file.size > 8 * 1024 * 1024) throw new Error('候选文件超过 8 MB，请选择单次自动设计回执。');
    const value = JSON.parse(await file.text());
    const result = value?.schema_version === 'pcb-agent-autodesign-receipt/1' ||
      (value?.schema === 'pcb-agent-task-receipt/1' && value.task_type === 'design.autoplan')
      ? value.result : value;
    if (result?.schema !== 'pcb-agent-autodesign/1') throw new Error('请选择自动设计结果或 autodesign/autodesign-ir 生成的 JSON 回执。');
    const preview = renderAutodesignCandidatePreview(result);
    currentAutodesignResult = result;
    currentAutodesignResultSource = 'imported_result';
    byId('export-autodesign-result').disabled = false;
    exportAutodesignReviewButton.disabled = false;
    exportDesignReportButton.disabled = false;
    byId('autodesign-result-export-status').textContent =
      '已载入自动设计结果原文；可保存为本页可重新打开的 JSON，不含外层任务回执或工程身份。';
    source.textContent = preview.status === 'rendered'
      ? `来源：本地导入文件（未经认证），${preview.componentCount} 个器件包络、${preview.branchCount} 条已布分支。未提交任务、未读取或修改当前工程。`
      : '来源：本地导入文件（未经认证），当前结果没有可显示的毫米坐标候选。';
  } catch (error) {
    currentAutodesignResult = null;
    currentAutodesignResultSource = null;
    byId('export-autodesign-result').disabled = true;
    exportAutodesignReviewButton.disabled = true;
    exportDesignReportButton.disabled = true;
    byId('autodesign-result-export-status').textContent = '文件无法作为自动设计结果使用；当前没有可保存结果。';
    source.textContent = error instanceof SyntaxError ? 'JSON 格式错误，旧预览已清除。'
      : error instanceof Error ? error.message : '候选文件读取失败，旧预览已清除。';
  } finally {
    autodesignResultFile.value = '';
    updateDesignApplyControls();
  }
}

function exportAutodesignResult() {
  if (!currentAutodesignResult) return;
  try {
    const blob = new Blob([JSON.stringify(currentAutodesignResult, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-autodesign-result.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('autodesign-result-export-status').textContent =
      '已保存当前自动设计结果原 JSON，可通过“打开已有自动设计结果 JSON”重新预览；未附加工程身份或伪造评分。';
  } catch {
    byId('autodesign-result-export-status').textContent = '自动设计结果 JSON 保存失败；当前预览仍保留。';
  }
}

function exportAutodesignReview() {
  const review = buildAutodesignReview(currentAutodesignResult, currentAutodesignResultSource);
  if (!review) return;
  try {
    const blob = new Blob([JSON.stringify(review, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-autodesign-review.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('autodesign-result-export-status').textContent =
      '已导出脱敏候选审核包；包含八项目标、独立复核和未完成门槛，不含任务/工程身份、网络名或几何。';
  } catch {
    byId('autodesign-result-export-status').textContent = '候选审核包导出失败；当前自动设计结果仍保留。';
  }
}

function exportDesignReport() {
  if (!currentAutodesignResult) return;
  const active = modelTasks?.active;
  const receipt = currentAutodesignResultSource === 'task_result' && currentTaskReceipt && active?.taskType === 'design.autoplan'
    ? {
      task_id: currentTaskReceipt.task_id, task_type: currentTaskReceipt.task_type,
      status: currentTaskReceipt.status, input_sha256: currentTaskReceipt.input_sha256,
      target_sha256: currentTaskReceipt.target_sha256, result_sha256: currentTaskReceipt.result_sha256,
    } : null;
  const selected = currentAutodesignResult.selected;
  const verification = selected?.routing?.independent_verification?.status ||
    selected?.independent_verification?.status || currentAutodesignResult.chosen?.independent_verification_status || 'unknown';
  const nativeWriteback = currentDesignApplyReceipt && receipt &&
    currentDesignApplyReceipt.task_id === receipt.task_id &&
    currentDesignApplyReceipt.candidate_id === selected?.placement_candidate_id
    ? currentDesignApplyReceipt : null;
  const productionGate = buildProductionGate({
    candidateEligible: selected?.eligible === true,
    softwareVerification: verification,
    isolatedTargetBound: isTrustedIsolatedCopyBinding(trustedIsolatedBinding) &&
      trustedIsolatedBinding.target?.target_sha256 === lastSnapshotTarget?.target_sha256,
    nativeWriteback,
    nativeDrc: nativeWriteback?.native_drc,
    electricalConnectivity: 'not_performed',
    manufacturingValidation: 'not_performed',
    savePersistence: nativeWriteback?.persistence,
    independentReopen: nativeWriteback?.independent_reopen || currentIndependentReopenReceipt,
  });
  const report = {
    schema: 'pcb-agent-design-report/1',
    generated_at: new Date().toISOString(),
    source: currentAutodesignResultSource || 'unknown',
    task: receipt,
    candidate_result: currentAutodesignResult,
    manufacturing_cost_comparison: currentManufacturingCostResult && currentManufacturingCostTaskId
      ? { task_id: currentManufacturingCostTaskId, result: currentManufacturingCostResult } : null,
    native_writeback: nativeWriteback,
    production_gate: productionGate,
    evidence: {
      software_independent_verification: verification,
      eda_access: Boolean(nativeWriteback?.attempt_id),
      design_writes: nativeWriteback?.status === 'save_requested' ? nativeWriteback.operation_count
        : nativeWriteback?.status === 'outcome_unknown' ? null : 0,
      design_write_attempts: nativeWriteback?.operation_count ?? 0,
      design_write_status: nativeWriteback?.status || 'not_performed',
      native_ratlines: nativeWriteback?.native_ratlines || { status: 'not_performed', complete: false, total: null },
      native_drc: nativeWriteback?.native_drc?.state || 'not_performed',
      electrical_connectivity: 'not_performed', manufacturing_validation: 'not_performed',
      save_reopen: nativeWriteback?.persistence || 'not_performed',
    },
    limitations: [
      '这是 PCB-Agent 软件候选报告，不是嘉立创 EDA 原生验收报告。',
      ...(nativeWriteback
        ? ['写回回执仅表示当前宿主事务和同会话读回；未证明独立会话重开、电气连通或制造验证。']
        : ['候选没有写入 EDA；未执行原生 DRC、电气连通、制造验证、保存或独立会话重开。']),
      '制造报价比较只使用用户提供的 BoardSpec/报价，未认证供应商；unknown 不参与价格承诺。',
      '真实工程身份绑定、隔离副本授权和宿主回调仍需独立验证。',
    ],
  };
  try {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-design-report.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('autodesign-result-export-status').textContent =
      (nativeWriteback ? '已导出候选与原生写回/DRC 摘要；' : '已导出候选设计报告；') +
      '报告仍明确保留未完成的独立重开、电气和制造验收边界。';
  } catch {
    byId('autodesign-result-export-status').textContent = '候选设计报告导出失败；当前自动设计结果仍保留。';
  }
}

autodesignResultFile.addEventListener('change', importAutodesignResult);
exportRoutingIrReportButton.addEventListener('click', exportRoutingIrReport);
exportAutodesignReviewButton.addEventListener('click', exportAutodesignReview);
exportRepairCandidatePackageButton.addEventListener('click', exportRepairCandidatePackage);
exportDesignReportButton.addEventListener('click', exportDesignReport);

submitBomCostButton.addEventListener('click', () => runTaskAction(submitBomCostTask));
captureBomCostInputButton.addEventListener('click', captureBomCostDraft);
exportBomCostInputCsvButton.addEventListener('click', exportBomCostInputCsv);
importBomCostInputCsvButton.addEventListener('click', () => bomCostInputCsvFile.click());
bomCostInputCsvFile.addEventListener('change', importBomCostInputCsv);
searchBomCandidateButton.addEventListener('click', () => runTaskAction(searchBomLibraryCandidate));
loadMoreBomCandidateButton.addEventListener('click', () => runTaskAction(loadMoreBomLibraryCandidates));
addBomManualCandidateButton.addEventListener('click', addBomManualCandidate);
removeBomCandidateButton.addEventListener('click', removeBomCostCandidate);
applyBomPriceButton.addEventListener('click', applyBomPriceFact);
removeBomPriceTierButton.addEventListener('click', removeBomPriceTier);
bomPriceReferenceInput.addEventListener('input', updateBomPriceTiersStatus);
bomPricePartNumberInput.addEventListener('input', updateBomPriceTiersStatus);
bomCostInput.addEventListener('input', () => {
  updateBomPriceTiersStatus();
  updateBomCostInputCsvAvailability();
});
updateBomCostInputCsvAvailability();
bomPreferredBrandsInput.addEventListener('input', () => { preferredBrandsEdited = true; });
applyBomCompatibilityButton.addEventListener('click', applyBomCompatibilityFacts);
applyBomCandidateBrandButton.addEventListener('click', applyBomCandidateBrand);

byId('geometry-input').addEventListener('input', () => {
  capturedGeometryTrackSelection = null;
  capturedGeometrySelectionDirty = false;
  capturedOutlineAreaSelection = null;
  try {
    geometryPreview.render(JSON.parse(byId('geometry-input').value));
  } catch {
    geometryPreview.clear('JSON 格式错误；请检查几何输入。');
  }
});
for (const select of [geometryModeSelect, geometryTrackASelect, geometryTrackBSelect, geometryPointASelect, geometryPointBSelect]) {
  select.addEventListener('change', () => {
    if (capturedGeometryTrackSelection) capturedGeometrySelectionDirty = true;
    updateCapturedGeometryTracksButton();
    if (capturedGeometrySelectionDirty) {
      byId('geometry-captured-tracks-status').textContent = '所选图元/端点已变化；请载入当前选择后再提交，或继续使用未绑定的 JSON。';
    }
  });
}
loadCapturedTracksButton.addEventListener('click', loadCapturedTracksIntoGeometryInput);
outlineAreaUnit.addEventListener('change', () => renderOutlineAreaOptions(lastSnapshot));
outlineAreaSource.addEventListener('change', () => {
  loadOutlineAreaButton.disabled = !outlineAreaSource.value;
});
loadOutlineAreaButton.addEventListener('click', () => {
  const report = buildCapturedBoardOutlineAreaInputs(lastSnapshot, { unit: outlineAreaUnit.value });
  const matches = report.rows.filter(row => row.primitiveId === outlineAreaSource.value);
  if (matches.length !== 1) {
    byId('outline-area-status').textContent = '轮廓选择无效；请重新读取并指定单位。';
    return;
  }
  const row = matches[0];
  byId('geometry-input').value = JSON.stringify(row.request, null, 2);
  capturedGeometryTrackSelection = null;
  capturedOutlineAreaSelection = { boardId: row.request.context.board_id,
    documentId: lastSnapshot.currentDocument.value.uuid, primitiveId: row.primitiveId,
    unit: outlineAreaUnit.value };
  geometryPreview.render(row.request);
  byId('geometry-input-details').open = true;
  byId('geometry-input').scrollIntoView?.({ block: 'center' });
  byId('outline-area-status').textContent = `单个轮廓已载入面积试算，单位 ${outlineAreaUnit.value} 由用户指定，未经 EDA 验证。提交前会重新读取；未合并其他轮廓或识别孔洞。`;
});
queueMicrotask(() => {
  try { geometryPreview.render(JSON.parse(byId('geometry-input').value)); }
  catch { geometryPreview.clear('JSON 格式错误；请检查几何输入。'); }
});

function exportLocalPcbIr() {
  if (!currentPcbIr) return;
  const provenance = pcbIrExportProvenance(currentPcbIr);
  const filename = provenance
    ? `pcb-agent-project-ir-v1-${provenance.documentType}-${provenance.documentId.replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64)}-${provenance.captureSha256.slice(0, 12)}.json`
    : 'pcb-agent-project-ir-v1.json';
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentPcbIr, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  const sourceText = provenance
    ? `来源 ${provenance.documentType} / ${provenance.documentId} · 捕获 SHA-256 ${provenance.captureSha256.slice(0, 12)}…`
    : '来源文档或捕获摘要不唯一，使用通用文件名';
  byId('ir-preview-message').textContent =
    `已触发 PCB-IR JSON 本地下载（${sourceText}）。这是有界 API 捕获，不是原生工程文件字节；unknown 与 partial 覆盖按事实保留，不修改 EDA。`;
}

function exportAnalysisReport() {
  if (!currentPcbIr) return;
  const project = currentPcbIr.project || {};
  const boards = Array.isArray(project.boards) ? project.boards : [];
  const board = boards.length === 1 ? boards[0] : null;
  const report = {
    schema_version: 'pcb-agent-analysis-report/1', generated_at: new Date().toISOString(),
    scope: 'current_plugin_capture', read_only: true, design_writes: 0, eda_access: true,
    summary: {
      board_count: boards.length, component_count: board?.components?.length ?? null,
      net_count: board?.nets?.length ?? null, primitive_count: board?.primitives?.length ?? null,
      pad_count: board?.coverage?.pads?.observed ?? null,
      explicit_nc_count: board?.no_connects?.length ?? null, coverage: project.coverage || {},
    },
    limitations: [
      '报告来自当前插件 API 捕获，不是原生工程文件字节。',
      'unknown、partial 和未读取对象保持原状，不推断为完整工程数量。',
      '报告不证明电气连通、DRC、制造、功能或写入保存成功。',
    ],
    pcb_ir: currentPcbIr,
  };
  const url = URL.createObjectURL(new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url; link.download = 'pcb-agent-analysis-report.json';
  document.body.append(link); link.click(); link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('ir-preview-message').textContent = '已导出工程分析报告 JSON；报告保留 PCB-IR、覆盖状态和 unknown 限制，不修改 EDA。';
}

function pcbIrExportProvenance(model) {
  const refs = model?.project?.evidence_refs;
  if (!Array.isArray(refs) || !refs.length) return null;
  const first = refs[0];
  const nativeDocument = first?.native_document;
  if (first?.adapter_id !== 'lceda' || !/^[0-9a-f]{64}$/.test(first.artifact_sha256 || '') ||
    !['pcb', 'schematic_page'].includes(nativeDocument?.document_type) ||
    typeof nativeDocument.native_id !== 'string' || !nativeDocument.native_id || nativeDocument.native_id.length > 512) {
    return null;
  }
  const sameSource = refs.every(ref => ref?.adapter_id === first.adapter_id &&
    ref.artifact_sha256 === first.artifact_sha256 &&
    ref.native_document?.document_type === nativeDocument.document_type &&
    ref.native_document?.native_id === nativeDocument.native_id);
  if (!sameSource) return null;
  return {
    documentType: nativeDocument.document_type,
    documentId: nativeDocument.native_id,
    captureSha256: first.artifact_sha256,
  };
}

function exportCapturedDrc() {
  if (!currentDrcResult) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentDrcResult, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-captured-drc.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('drc-export-message').textContent = '已导出插件捕获的原始 DRC JSON（不受搜索筛选影响）；若有截断，文件不含全部违规明细。';
}

function exportCapturedDrcCsv() {
  const result = currentDrcResult;
  const snapshot = lastSnapshot;
  if (!result || !isCapturedPcbTarget(snapshot)) return;
  const violations = result.violations;
  const groups = Array.isArray(result.groups) ? result.groups : [];
  const truncated = result.violationsTruncated || result.totalCount > violations.length || result.state === 'incomplete';
  const checkedAtDate = Number.isSafeInteger(result.checkedAt) && result.checkedAt >= 0
    ? new Date(result.checkedAt) : null;
  const checkedAt = checkedAtDate && Number.isFinite(checkedAtDate.getTime())
    ? checkedAtDate.toISOString() : 'UNKNOWN:not_returned';
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'pcb_uuid', 'drc_capture_status',
    'drc_state', 'total_count', 'failed_items', 'checked_at', 'position_unit',
    'group_inventory_status', 'reported_group_count', 'groups_truncated',
    'captured_violation_count', 'reported_violation_count', 'violations_truncated',
    'group_name', 'group_count', 'rule_name', 'error_type', 'global_index', 'layer_ids',
    'x_mil', 'y_mil', 'obj1', 'obj1_type', 'obj2', 'obj2_type',
    'min_distance', 'clearance', 'explanation',
  ];
  const metadata = [
    'pcb-agent-drc-capture/1', null, snapshot.project.value.uuid,
    snapshot.board.value.identity?.value || 'UNKNOWN:board_identity_unavailable',
    snapshot.currentDocument.value.uuid, truncated ? 'partial' : 'captured', result.state,
    result.totalCount, result.failedItems, checkedAt, 'mil',
    Array.isArray(result.groups) ? 'observed' : 'UNKNOWN:not_returned',
    result.reportedGroupCount ?? (Array.isArray(result.groups) ? result.groups.length : 'UNKNOWN:not_returned'),
    Boolean(result.groupsTruncated), violations.length,
    result.reportedViolationCount ?? 'UNKNOWN:not_returned', Boolean(truncated),
  ];
  const rows = [
    [...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')],
    ...groups.map(group => [
      ...metadata.slice(0, 1), 'group', ...metadata.slice(2),
      group.name, group.count, ...Array(columns.length - metadata.length - 2).fill(''),
    ]),
    ...violations.map(violation => [
      ...metadata.slice(0, 1), 'violation', ...metadata.slice(2),
      '', '', violation.ruleName, violation.errorType, violation.globalIndex,
      violation.layerIds.length ? violation.layerIds.join(';') : '',
      violation.position.x, violation.position.y, violation.obj1, violation.obj1Type,
      violation.obj2 === undefined ? 'UNKNOWN:not_returned' : violation.obj2,
      violation.obj2Type === undefined ? 'UNKNOWN:not_returned' : violation.obj2Type,
      violation.minDistance === undefined ? 'UNKNOWN:not_returned' : violation.minDistance,
      violation.clearance === undefined ? 'UNKNOWN:not_returned' : violation.clearance,
      violation.explanation,
    ]),
  ];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-captured-drc.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('drc-export-message').textContent = truncated
    ? `已导出本次捕获的 ${violations.length} 条 DRC 明细 CSV（总数 ${result.totalCount}）；文件保留部分捕获状态，不受搜索筛选影响。`
    : `已导出本次完整捕获的 ${violations.length} 条 DRC 明细 CSV；不受搜索筛选影响。`;
}

function exportFilteredDrcCsv() {
  const result = currentDrcResult;
  const snapshot = currentDrcSnapshot;
  if (!result || !snapshot || snapshot !== lastSnapshot || !isCapturedPcbTarget(snapshot)) return;
  const violations = filteredDrcViolations(result);
  if (!violations.length) return;
  const truncated = result.violationsTruncated || result.totalCount > result.violations.length || result.state === 'incomplete';
  const checkedAtDate = Number.isSafeInteger(result.checkedAt) && result.checkedAt >= 0
    ? new Date(result.checkedAt) : null;
  const checkedAt = checkedAtDate && Number.isFinite(checkedAtDate.getTime())
    ? checkedAtDate.toISOString() : 'UNKNOWN:not_returned';
  const columns = [
    'schema_id', 'row_type', 'export_scope', 'project_uuid', 'board_identity', 'pcb_uuid',
    'drc_capture_status', 'drc_state', 'total_count', 'failed_items', 'checked_at', 'position_unit',
    'captured_violation_count', 'exported_violation_count', 'filter_text', 'selected_rule',
    'rule_name', 'error_type', 'global_index', 'layer_ids', 'x_mil', 'y_mil',
    'obj1', 'obj1_type', 'obj2', 'obj2_type', 'min_distance', 'clearance', 'explanation',
  ];
  const metadata = [
    'pcb-agent-drc-filtered-capture/1', null, 'filtered', snapshot.project.value.uuid,
    snapshot.board.value.identity?.value || 'UNKNOWN:board_identity_unavailable',
    snapshot.currentDocument.value.uuid, truncated ? 'partial' : 'captured', result.state,
    result.totalCount, result.failedItems, checkedAt, 'mil', result.violations.length,
    violations.length, drcFilter.value.trim() || '', selectedDrcRule || '',
  ];
  const rows = [
    [metadata[0], 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')],
    ...violations.map(violation => [
      'pcb-agent-drc-filtered-capture/1', 'violation', ...metadata.slice(2),
      violation.ruleName, violation.errorType, violation.globalIndex, violation.layerIds.join(';'),
      violation.position.x, violation.position.y, violation.obj1, violation.obj1Type,
      violation.obj2 === undefined ? 'UNKNOWN:not_returned' : violation.obj2,
      violation.obj2Type === undefined ? 'UNKNOWN:not_returned' : violation.obj2Type,
      violation.minDistance === undefined ? 'UNKNOWN:not_returned' : violation.minDistance,
      violation.clearance === undefined ? 'UNKNOWN:not_returned' : violation.clearance,
      violation.explanation,
    ]),
  ];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-filtered-drc.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('drc-export-message').textContent = `已导出筛选后的 ${violations.length}/${result.violations.length} 条已捕获 DRC 明细；原生总数 ${result.totalCount}，当前捕获${truncated ? '不完整' : '完整'}，文件保留筛选条件与捕获范围。`;
}

function exportCapturedRatlines() {
  if (!currentRatlineExport) return;
  const url = URL.createObjectURL(new Blob([JSON.stringify(currentRatlineExport, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-captured-ratlines.json';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('ratline-export-message').textContent = currentRatlineExport.result.complete && !currentRatlineExport.result.truncated
    ? '已导出本次完整读取的飞线 JSON；数据来自当前捕获，不修改 EDA。'
    : '已导出当前不完整飞线捕获；文件明确保留 truncated 状态，不可据此判断零飞线。';
}

function exportCapturedRatlinesCsv() {
  const capture = currentRatlineExport;
  const result = capture?.result;
  if (!result || !Array.isArray(result.rows)) return;
  const complete = result.complete === true && result.truncated !== true;
  const rows = result.rows;
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'pcb_uuid', 'captured_at',
    'capture_status', 'complete', 'truncated', 'capture_reason', 'total_count', 'reported_total',
    'captured_count', 'coordinate_unit', 'net', 'ratline_id', 'start_id', 'start_x_raw',
    'start_y_raw', 'end_id', 'end_x_raw', 'end_y_raw', 'length_raw', 'locked',
  ];
  const metadata = [
    capture.schema_id, null,
    capture.target?.project_uuid ?? 'UNKNOWN:project_uuid_unavailable',
    capture.target?.board_identity ?? 'UNKNOWN:board_identity_unavailable',
    capture.target?.pcb_uuid ?? 'UNKNOWN:pcb_uuid_unavailable',
    capture.captured_at ?? 'UNKNOWN:capture_time_unavailable',
    complete ? 'complete' : 'partial', complete, result.truncated === true,
    result.reason ?? '', result.total ?? 'UNKNOWN:total_unavailable',
    result.reported_total ?? 'UNKNOWN:not_reported', rows.length,
    'UNKNOWN:coordinate_unit_not_verified',
  ];
  const outputRows = [
    [...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')],
    ...rows.map(row => [
      ...metadata.slice(0, 1), 'ratline', ...metadata.slice(2),
      row.net, row.primitiveId, row.startId, row.start.x, row.start.y,
      row.endId, row.end.x, row.end.y, row.length, row.locked,
    ]),
  ];
  const csv = `\uFEFF${[columns, ...outputRows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-captured-ratlines.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('ratline-export-message').textContent = complete
    ? `已导出本次完整捕获的 ${rows.length} 条飞线 CSV；包含 API 原始坐标（单位未知），不受筛选影响。`
    : `已导出本次部分捕获的 ${rows.length} 条飞线 CSV（报告总数 ${result.reported_total ?? '未知'}）；不受筛选影响，不能据此判断零飞线。`;
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function csvFact(fact) {
  if (fact?.status !== 'observed') return `UNKNOWN:${fact?.reason || 'not_observed'}`;
  return fact.value === null || fact.value === undefined ? '' : String(fact.value);
}

function csvJsonFact(fact) {
  if (fact?.status !== 'observed') return `UNKNOWN:${fact?.reason || 'not_observed'}`;
  try {
    return JSON.stringify(fact.value) ?? 'UNKNOWN:serialization_failed';
  } catch {
    return 'UNKNOWN:serialization_failed';
  }
}

function csvCount(fact) {
  return fact?.status === 'observed' && Number.isSafeInteger(fact.value?.count)
    ? String(fact.value.count) : `UNKNOWN:${fact?.reason || 'inventory_count_unavailable'}`;
}

function exportCapturedComponentSnapshotDiffCsv() {
  if (!currentComponentSnapshotDiff || !currentComponentSnapshotDiffMetadata ||
      currentComponentSnapshotDiff.status !== 'compared') return;
  const csv = buildComponentSnapshotDiffCsv(currentComponentSnapshotDiff, currentComponentSnapshotDiffMetadata);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-component-snapshot-diff.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('component-change-export-status').textContent =
    '已导出本次连续捕获对照；变化仅表示 API 捕获差异，不证明 PCB-Agent 执行、工程增删、保存或独立重开。';
}

function exportCapturedComponentInventoryCsv() {
  if (exportComponentInventoryCsvButton.disabled || !lastSnapshot) return;
  const components = Array.isArray(lastSnapshot.details?.components) ? lastSnapshot.details.components : [];
  const csv = buildComponentInventoryCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-component-inventory.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('component-inventory-export-message').textContent =
    `已导出本次捕获的 ${components.length} 条器件记录；导出不受搜索筛选影响，不包含推测的料号或价格。`;
}

function exportCapturedFootprintPadCsv() {
  if (exportFootprintPadCsvButton.disabled || !lastSnapshot) return;
  const footprints = Array.isArray(lastSnapshot.details?.footprints) ? lastSnapshot.details.footprints : [];
  const padCount = footprints.reduce((count, footprint) => {
    const pads = footprint?.geometry?.status === 'observed' ? footprint.geometry.value?.pads : null;
    return count + (pads?.status === 'observed' && Array.isArray(pads.value) ? pads.value.length : 0);
  }, 0);
  const csv = buildFootprintPadCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-footprint-pad-geometry.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('footprint-pad-export-message').textContent =
    `已导出 ${padCount} 条已观察的封装库 Pad 几何；坐标为封装局部 mil，unknown 原因保留，不表示 PCB 实例坐标或电气绑定。`;
}

function exportCapturedFootprintPadMatchesCsv() {
  if (exportFootprintPadMatchesCsvButton.disabled || !lastSnapshot) return;
  const csv = buildFootprintPadMatchCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-footprint-pad-number-matches.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('footprint-pad-match-export-message').textContent =
    '已导出本次捕获的 PCB 实例与封装库 Pad 编号对照；编号相同不证明 Pin→Pad 电气绑定或坐标等价。';
}

function exportCapturedComponentRollupCsv() {
  if (exportComponentRollupCsvButton.disabled || !lastSnapshot) return;
  const csv = buildComponentRollupCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-component-rollup.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('component-rollup-export-message').textContent =
    '已导出当前捕获器件的数量汇总；不含实时价格、库存或兼容性结论。';
}

function exportCapturedSchematicPinNetCsv() {
  if (exportSchematicPinNetCsvButton.disabled || !lastSnapshot) return;
  const pins = Array.isArray(lastSnapshot.details?.pins) ? lastSnapshot.details.pins : [];
  const csv = buildSchematicPinNetCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-schematic-pin-net.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('schematic-pin-net-export-message').textContent =
    `已导出本次原理图页捕获的 ${pins.length} 条逻辑 Pin 记录；Pin—Pad 映射未知。`;
}

function exportCapturedSchematicNcCsv() {
  if (exportSchematicNcCsvButton.disabled || !lastSnapshot) return;
  const explicitNcCount = Array.isArray(lastSnapshot.details?.pins)
    ? lastSnapshot.details.pins.filter(pin => pin?.noConnect?.status === 'observed' && pin.noConnect.value === true).length
    : 0;
  const csv = buildSchematicNcCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-schematic-explicit-nc.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('schematic-nc-export-message').textContent =
    `已导出本次原理图页捕获的 ${explicitNcCount} 条 API 明确 NC Pin；unknown 和 false 未列为 NC。`;
}

function canExportSchematicPageBom(snapshot = lastSnapshot) {
  return !schematicBomExportRunning && snapshot?.status === 'observed' &&
    snapshot.project?.status === 'observed' && snapshot.currentDocument?.status === 'observed' &&
    snapshot.currentDocument.value?.documentType === 1 &&
    typeof globalThis.eda?.sch_ManufactureData?.getBomFile === 'function' &&
    ['csv', 'xlsx'].includes(schematicBomFormat.value);
}

async function exportSchematicPageBom() {
  if (!canExportSchematicPageBom()) return;
  const snapshot = lastSnapshot;
  const expectedProjectUuid = snapshot.project.value.uuid;
  const expectedDocumentUuid = snapshot.currentDocument.value.uuid;
  const fileType = schematicBomFormat.value;
  const status = byId('schematic-bom-export-message');
  const targetStillMatches = async eda => {
    const [project, current] = await Promise.all([
      eda?.dmt_Project?.getCurrentProjectInfo?.(),
      eda?.dmt_SelectControl?.getCurrentDocumentInfo?.(),
    ]);
    return project?.uuid === expectedProjectUuid && current?.uuid === expectedDocumentUuid &&
      current?.documentType === 1 &&
      (!current.parentProjectUuid || current.parentProjectUuid === expectedProjectUuid);
  };

  schematicBomExportRunning = true;
  exportSchematicBomButton.disabled = true;
  schematicBomFormat.disabled = true;
  exportSchematicBomButton.setAttribute('aria-busy', 'true');
  status.textContent = '正在导出当前原理图页 BOM…';
  try {
    const eda = globalThis.eda;
    if (lastSnapshot !== snapshot || !await targetStillMatches(eda)) {
      status.textContent = '当前工程或原理图页已变化；未导出，请重新读取后操作。';
      return;
    }
    const pageFileId = expectedDocumentUuid.replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 96);
    const file = await eda.sch_ManufactureData.getBomFile(
      `pcb-agent-schematic-page-${pageFileId}`, fileType, undefined,
      [{ property: 'Add into BOM', includeValue: 'yes' }]);
    if (lastSnapshot !== snapshot || !await targetStillMatches(eda)) {
      status.textContent = 'BOM 已返回，但工程或原理图页在导出期间变化；文件未下载。';
      return;
    }
    const downloaded = downloadSchematicBom(file, { fileType });
    status.textContent = `已下载当前原理图页的 EDA BOM（${downloaded.bytes} 字节）。不代表多页工程完整 BOM，且不提供已验证的价格或库存。`;
  } catch (error) {
    const code = typeof error?.code === 'string' ? `（${error.code}）` : '';
    status.textContent = `原理图页 BOM 导出失败${code}；结果未知。`;
  } finally {
    schematicBomExportRunning = false;
    exportSchematicBomButton.removeAttribute('aria-busy');
    exportSchematicBomButton.disabled = !canExportSchematicPageBom();
    schematicBomFormat.disabled = !canExportSchematicPageBom();
  }
}

function exportCapturedPadNetCsv() {
  const snapshot = lastSnapshot;
  if (!isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.pads)) return;
  const padCoverage = snapshot.statistics?.physicalPads;
  const netCoverage = snapshot.statistics?.nets;
  const pads = snapshot.details.pads;
  const components = Array.isArray(snapshot.details.components) ? snapshot.details.components : [];
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'document_uuid', 'board_uuid', 'captured_at',
    'pad_inventory_status', 'pad_inventory_reason', 'pad_count_reported',
    'net_inventory_status', 'net_inventory_reason', 'net_count_reported',
    'pad_primitive_id', 'component_primitive_id', 'parent_component_primitive_id', 'owner_resolution_status',
    'owner_resolution_reason', 'component_designator',
    'pad_number', 'net_name', 'layer', 'x', 'y', 'rotation', 'pad_type_raw', 'hole_offset_x_raw',
    'hole_offset_y_raw', 'hole_rotation_raw', 'metallization', 'shape_json', 'hole_json', 'primitive_lock',
  ];
  const metadata = [
    'pcb-agent-pad-net-capture/3', null, snapshot.project.value.uuid, snapshot.currentDocument.value.uuid,
    csvFact(snapshot.board.value.pcbUuid), lastSnapshotCapturedAt || 'UNKNOWN:capture_time_unavailable',
    padCoverage?.status || 'unknown', padCoverage?.reason || '', csvCount(padCoverage),
    netCoverage?.status || 'unknown', netCoverage?.reason || '', csvCount(netCoverage),
  ];
  const padRows = pads.length ? pads : [null];
  const rows = padRows.map(pad => {
    if (!pad) return [...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')];
    const owner = capturedPadOwnerResolution(pad, components);
    const designator = owner.componentPrimitiveId
      ? components.find(component => observedComponentId(component?.primitiveId).id === owner.componentPrimitiveId)?.designator
      : null;
    return [
      ...metadata.slice(0, 1), 'pad', ...metadata.slice(2),
      csvFact(pad.primitiveId), owner.componentPrimitiveId || 'UNKNOWN:component_owner_unresolved',
      csvFact(pad.parentComponentPrimitiveId), owner.status, owner.reason,
      designator ? csvFact(designator) : 'UNKNOWN:component_designator_unavailable',
      csvFact(pad.number), csvFact(pad.net), csvFact(pad.layer), csvFact(pad.x), csvFact(pad.y), csvFact(pad.rotation),
      csvFact(pad.padType), csvFact(pad.holeOffsetX), csvFact(pad.holeOffsetY), csvFact(pad.holeRotation),
      csvFact(pad.metallization), csvJsonFact(pad.shape), csvJsonFact(pad.hole), csvFact(pad.primitiveLock),
    ];
  });
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-pad-net-capture.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('pad-net-export-message').textContent = `已导出本次捕获的 ${pads.length} 条 Pad 记录；归属状态只根据已捕获证据判断，保留覆盖状态和未知字段，不受搜索筛选影响，也不表示 Pin→Pad 映射或电气连通。`;
}

function exportCapturedNetInventoryCsv() {
  const snapshot = lastSnapshot;
  if (!isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.nets)) return;
  const nets = snapshot.details.nets;
  const coverage = snapshot.statistics?.nets;
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'schematic_uuid', 'pcb_uuid', 'captured_at',
    'net_inventory_status', 'net_inventory_reason', 'net_count_reported', 'net_rows_captured',
    'net_name', 'net_length_json', 'net_length_unit',
  ];
  const metadata = [
    'pcb-agent-net-inventory-capture/2', null, snapshot.project.value.uuid,
    csvFact(snapshot.board.value.identity), csvFact(snapshot.board.value.schematicUuid),
    csvFact(snapshot.board.value.pcbUuid), lastSnapshotCapturedAt || 'UNKNOWN:capture_time_unavailable',
    coverage?.status || 'unknown', coverage?.reason || '', csvCount(coverage), nets.length,
  ];
  const rows = nets.length ? nets.map(net => [
    ...metadata.slice(0, 1), 'net', ...metadata.slice(2),
    csvFact(net?.name), csvJsonFact(net?.length), 'UNKNOWN:unit_not_verified',
  ]) : [[...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(3).fill('')]];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-net-inventory.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('net-inventory-export-message').textContent =
    `已导出本次捕获的 ${nets.length} 条 PCB Net；长度保留 API 原值、单位未知，不表示物理连通。`;
}

function exportCapturedLayerInventoryCsv() {
  const snapshot = lastSnapshot;
  if (!isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.layers)) return;
  const layers = snapshot.details.layers;
  const coverage = snapshot.statistics?.copperLayers;
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'schematic_uuid', 'pcb_uuid', 'captured_at',
    'layer_count_coverage_status', 'layer_count_coverage_reason', 'layer_rows_captured', 'copper_layer_count',
    'layer_id', 'layer_name', 'layer_type', 'layer_status_raw',
  ];
  const metadata = [
    'pcb-agent-layer-inventory-capture/1', null, snapshot.project.value.uuid,
    csvFact(snapshot.board.value.identity), csvFact(snapshot.board.value.schematicUuid),
    csvFact(snapshot.board.value.pcbUuid), lastSnapshotCapturedAt || 'UNKNOWN:capture_time_unavailable',
    coverage?.status || 'unknown', coverage?.reason || '', layers.length, csvCount(coverage),
  ];
  const rows = layers.length ? layers.map(layer => [
    ...metadata.slice(0, 1), 'layer', ...metadata.slice(2),
    csvFact(layer?.id), csvFact(layer?.name), csvFact(layer?.type), csvFact(layer?.layerStatus),
  ]) : [[...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(4).fill('')]];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-layer-inventory.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('layer-inventory-export-message').textContent =
    `已导出本次捕获的 ${layers.length} 条图层记录；保留原始 ID、名称、类型、状态及 unknown 字段，不触发新的 EDA 读取。`;
}

function exportCapturedBoardInventoryCsv() {
  if (exportBoardInventoryCsvButton.disabled || !lastSnapshot) return;
  const inventory = lastSnapshot.details?.boardInventory;
  const boardCount = inventory?.status === 'observed' && Array.isArray(inventory.value) ? inventory.value.length : 0;
  const csv = buildBoardInventoryCsv(lastSnapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-board-inventory.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('board-inventory-export-message').textContent =
    `已导出本次 ${boardCount} 条 Board 关系元数据；其他 Board 的器件、Pin、Pad、Net、图层和铜对象未读取。`;
}

function exportCapturedPhysicalStackupCsv() {
  const snapshot = lastSnapshot;
  if (exportPhysicalStackupCsvButton.disabled || !isCapturedPcbTarget(snapshot)) return;
  const stackupFact = snapshot.details?.stackup;
  const stackup = stackupFact?.status === 'observed' && stackupFact.value && typeof stackupFact.value === 'object'
    ? stackupFact.value : null;
  const layers = stackup?.layers?.status === 'observed' && Array.isArray(stackup.layers.value)
    ? stackup.layers.value : null;
  const coverage = snapshot.statistics?.physicalStackup;
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'pcb_uuid', 'captured_at',
    'physical_stackup_status', 'physical_stackup_reason', 'stackup_status', 'stackup_reason',
    'total_thickness_status', 'total_thickness_reason', 'total_thickness_type', 'total_thickness_raw',
    'unit_status', 'unit_reason', 'unit_type', 'unit_raw',
    'layer_inventory_status', 'layer_inventory_reason', 'layer_count_reported', 'layer_rows_captured',
    'return_index', 'layer_id_status', 'layer_id_reason', 'layer_id_type', 'layer_id_raw',
    'layer_name_status', 'layer_name_reason', 'layer_name_type', 'layer_name_raw',
    'layer_type_status', 'layer_type_reason', 'layer_type_type', 'layer_type_raw',
    'kind_status', 'kind_reason', 'kind_type', 'kind_raw',
    'material_status', 'material_reason', 'material_type', 'material_raw',
    'thickness_status', 'thickness_reason', 'thickness_type', 'thickness_raw',
    'permittivity_status', 'permittivity_reason', 'permittivity_type', 'permittivity_raw',
    'loss_tangent_status', 'loss_tangent_reason', 'loss_tangent_type', 'loss_tangent_raw',
    'is_keep_island_status', 'is_keep_island_reason', 'is_keep_island_type', 'is_keep_island_raw',
    'z_index_status', 'z_index_reason', 'z_index_type', 'z_index_raw',
  ];
  const factCells = fact => {
    const observed = fact?.status === 'observed';
    const value = observed ? fact.value : null;
    return [fact?.status || 'unknown', fact?.reason || '', observed ? typeof value : '',
      observed ? value === null || value === undefined ? '' : typeof value === 'object' ? csvJsonFact(fact) : value : ''];
  };
  const metadata = [
    'pcb-agent-physical-stackup-capture/1', null, snapshot.project.value.uuid,
    csvFact(snapshot.board.value.identity), csvFact(snapshot.board.value.pcbUuid),
    lastSnapshotCapturedAt || 'UNKNOWN:capture_time_unavailable',
    coverage?.status || 'unknown', coverage?.reason || '', stackupFact?.status || 'unknown', stackupFact?.reason || '',
    ...factCells(stackup?.totalThickness || { status: 'unknown', reason: stackupFact?.reason || 'stackup_not_observed' }),
    ...factCells(stackup?.unit || { status: 'unknown', reason: stackupFact?.reason || 'stackup_not_observed' }),
    stackup?.layers?.status || 'unknown', stackup?.layers?.reason || stackupFact?.reason || '',
    csvCount(coverage), layers ? layers.length : '',
  ];
  const layerFields = [
    ['layerId', 'layer_id'], ['layerName', 'layer_name'], ['layerType', 'layer_type'], ['kind', 'kind'],
    ['material', 'material'], ['thickness', 'thickness'], ['permittivity', 'permittivity'],
    ['lossTangent', 'loss_tangent'], ['isKeepIsland', 'is_keep_island'], ['zIndex', 'z_index'],
  ];
  const rows = layers?.length ? layers.map((layer, index) => [
    ...metadata.slice(0, 1), 'layer', ...metadata.slice(2), index + 1,
    ...layerFields.flatMap(([field]) => factCells(layer?.[field])),
  ]) : [[...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')]];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-physical-stackup.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('physical-stackup-export-message').textContent =
    `已导出本次物理叠层状态与 ${layers?.length ?? 0} 条原始图层记录，保留 API 原值与 unknown；不证明板厂叠层、阻抗或制造合规。`;
}

function exportCapturedStackupLayerCrosswalkCsv() {
  const snapshot = lastSnapshot;
  if (exportStackupLayerCrosswalkCsvButton.disabled || !isCapturedPcbTarget(snapshot)) return;
  const report = buildStackupLayerCrosswalk(snapshot);
  const csv = buildStackupLayerCrosswalkCsv(snapshot, lastSnapshotCapturedAt);
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-stackup-layer-crosswalk.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('stackup-layer-crosswalk-export-status').textContent =
    `已导出 ${report.rows.length} 条物理叠层对照记录；摘要保留匹配、未映射、歧义与 unknown。`;
}

function exportCapturedCopperPrimitivesCsv() {
  const snapshot = lastSnapshot;
  if (!isCapturedPcbTarget(snapshot) || !Array.isArray(snapshot.details?.copperPrimitives)) return;
  const primitives = snapshot.details.copperPrimitives;
  const statistics = snapshot.statistics || {};
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'schematic_uuid', 'pcb_uuid', 'captured_at',
    'primitive_rows_captured',
    'track_inventory_status', 'track_inventory_reason', 'track_count_reported',
    'via_inventory_status', 'via_inventory_reason', 'via_count_reported',
    'board_outline_inventory_status', 'board_outline_inventory_reason', 'board_outline_count_reported',
    'copper_pour_inventory_status', 'copper_pour_inventory_reason', 'copper_pour_count_reported',
    'coordinate_unit', 'width_unit', 'primitive_kind', 'primitive_id', 'net', 'layer',
    'start_x_raw', 'start_y_raw', 'end_x_raw', 'end_y_raw', 'x_raw', 'y_raw',
    'line_width_raw', 'arc_angle_raw', 'hole_diameter_raw', 'diameter_raw', 'via_type',
    'blind_via_rule', 'pour_fill_method', 'pour_name', 'polygon_source_json', 'complex_polygon_source_json',
    'primitive_lock_raw',
  ];
  const coverage = key => {
    const fact = statistics[key];
    return [fact?.status || 'unknown', fact?.reason || '', csvCount(fact)];
  };
  const metadata = [
    'pcb-agent-copper-primitive-capture/2', null, snapshot.project.value.uuid,
    csvFact(snapshot.board.value.identity), csvFact(snapshot.board.value.schematicUuid),
    csvFact(snapshot.board.value.pcbUuid), lastSnapshotCapturedAt || 'UNKNOWN:capture_time_unavailable',
    primitives.length,
    ...coverage('trackPrimitives'), ...coverage('vias'),
    ...coverage('boardOutlines'), ...coverage('copperPours'),
    'UNKNOWN:coordinate_unit_not_verified', 'UNKNOWN:width_unit_not_verified',
  ];
  const fieldFor = (primitive, key, applicable) => applicable.includes(key) ? csvFact(primitive?.[key]) : '';
  const scalarFields = [
    ['net', 'net'], ['layer', 'layer'], ['startX', 'start_x_raw'], ['startY', 'start_y_raw'],
    ['endX', 'end_x_raw'], ['endY', 'end_y_raw'], ['x', 'x_raw'], ['y', 'y_raw'],
    ['lineWidth', 'line_width_raw'], ['arcAngle', 'arc_angle_raw'],
    ['holeDiameter', 'hole_diameter_raw'], ['diameter', 'diameter_raw'],
    ['viaType', 'via_type'], ['blindViaRule', 'blind_via_rule'],
    ['pourFillMethod', 'pour_fill_method'], ['pourName', 'pour_name'],
  ];
  const applicableFields = {
    line: ['net', 'layer', 'startX', 'startY', 'endX', 'endY', 'lineWidth'],
    arc: ['net', 'layer', 'startX', 'startY', 'endX', 'endY', 'lineWidth', 'arcAngle'],
    via: ['net', 'layer', 'x', 'y', 'holeDiameter', 'diameter', 'viaType', 'blindViaRule'],
    board_outline: ['net', 'layer', 'lineWidth'],
    copper_pour: ['net', 'layer', 'lineWidth', 'pourFillMethod', 'pourName'],
  };
  const rows = primitives.length ? primitives.map(primitive => {
    const kind = primitive?.kind;
    const applicable = applicableFields[kind] || [];
    const fields = scalarFields.map(([key]) => fieldFor(primitive, key, applicable));
    fields.push(
      kind === 'board_outline' ? csvJsonFact(primitive?.polygonSource) : '',
      kind === 'copper_pour' ? csvJsonFact(primitive?.complexPolygonSource) : '',
      applicableFields[kind] ? csvFact(primitive?.primitiveLock) : '',
    );
    return [...metadata.slice(0, 1), 'primitive', ...metadata.slice(2),
      kind || 'UNKNOWN:primitive_kind_unavailable', csvFact(primitive?.primitiveId), ...fields];
  }) : [[...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')]];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-copper-primitives.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('copper-primitive-export-message').textContent =
    `已导出当前快照中的 ${primitives.length} 条铜图元；保留原始值和 unknown，不受筛选或显示上限影响，坐标及尺寸单位未知。`;
}

function exportCapturedConstraintRegionsCsv() {
  const snapshot = lastSnapshot;
  if (exportConstraintRegionsCsvButton.disabled || !isCapturedPcbTarget(snapshot)) return;
  const regions = snapshot.details.constraintRegions;
  if (!Array.isArray(regions)) return;
  const coverage = snapshot.statistics?.constraintRegions;
  const columns = [
    'schema_id', 'row_type', 'project_uuid', 'board_identity', 'schematic_uuid', 'pcb_uuid', 'captured_at',
    'region_inventory_status', 'region_inventory_reason', 'region_count_reported', 'region_rows_captured',
    'primitive_id', 'layer_raw', 'rule_type_raw', 'region_name', 'line_width_raw', 'primitive_lock_raw',
    'polygon_source_json',
  ];
  const metadata = [
    'pcb-agent-constraint-region-capture/1', null, snapshot.project.value.uuid,
    csvFact(snapshot.board.value.identity), csvFact(snapshot.board.value.schematicUuid),
    csvFact(snapshot.board.value.pcbUuid), lastSnapshotCapturedAt || 'UNKNOWN:capture_time_unavailable',
    coverage?.status || 'unknown', coverage?.reason || '', csvCount(coverage), regions.length,
  ];
  const rows = regions.length ? regions.map(region => [
    ...metadata.slice(0, 1), 'region', ...metadata.slice(2),
    csvFact(region?.primitiveId), csvFact(region?.layer), csvFact(region?.ruleType),
    csvFact(region?.regionName), csvFact(region?.lineWidth), csvFact(region?.primitiveLock),
    csvJsonFact(region?.polygonSource),
  ]) : [[...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(columns.length - metadata.length).fill('')]];
  const csv = `\uFEFF${[columns, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
  const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = 'pcb-agent-constraint-region-capture.csv';
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  byId('constraint-region-export-message').textContent =
    `已导出本次捕获的 ${regions.length} 条区域原始记录，保留 unknown，不受筛选或显示上限影响；不表示 DRC 或制造合规。`;
}

async function connectKernel() {
  if (kernelState !== 'disconnected') return;
  const api = globalThis.eda;
  const tokenInput = byId('pairing-token');
  const token = tokenInput.value;
  if (typeof token !== 'string' || token.length < 32) {
    setKernelState('disconnected', '配对口令至少需要 32 个字符；已保留当前输入，请检查后重试。');
    return;
  }
  if (!api) {
    kernel?.disconnect();
    setKernelState('disconnected', 'IFrame 未发现 globalThis.eda，当前环境无法访问官方 WebSocket API。');
    return;
  }
  const websocket = api.sys_WebSocket;
  if (typeof websocket?.register !== 'function' || typeof websocket?.send !== 'function' ||
    typeof websocket?.close !== 'function') {
    kernel?.disconnect();
    setKernelState('disconnected', '当前嘉立创 EDA 未提供 WebSocket 扩展 API；请检查客户端版本和外部交互权限。');
    return;
  }
  // Pairing and CLI diagnostics don't require a project; task submission still does.
  if (!kernel) {
    kernel = new KernelConnection(api, kernelStateChanged);
    initializeModelTasks();
  }
  tokenInput.value = '';
  try {
    await kernel.connect(token, {
      extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810',
      extensionVersion: extensionManifest.version,
      coreVersion: '0.1.0',
    });
    renderTaskState({ busy: false, active: modelTasks.active, error: null });
  } catch {
    // Detailed status is presented by the client callback; do not log pairing material.
  }
}

async function probeKernel() {
  if (kernelState !== 'disconnected') return;
  const api = globalThis.eda;
  if (!api) {
    setKernelState('disconnected', 'IFrame 未发现 globalThis.eda，无法探测本机内核。');
    return;
  }
  if (!kernel) {
    kernel = new KernelConnection(api, kernelStateChanged);
    initializeModelTasks();
  }
  try {
    await kernel.probe({
      extensionUuid: 'fc2772281b9343f9ad5a1fdcf366c810',
      extensionVersion: extensionManifest.version,
      coreVersion: '0.1.0',
    });
  } catch (error) {
    setKernelState('disconnected', error instanceof Error ? error.message : '内核可达性检查失败。');
  }
}

function renderEdaCliStatus(status) {
  const connected = byId('eda-cli-connected');
  connected.textContent = status.connected ? '已连接' : '未连接';
  connected.className = `pill ${status.connected ? 'good' : 'bad'}`;
  const versionMatch = byId('eda-cli-version-match');
  versionMatch.textContent = status.version_match ? '匹配' : '不匹配';
  versionMatch.className = `pill ${status.version_match ? 'good' : 'bad'}`;
  byId('eda-cli-client-version').textContent = status.client_version || '未知';
  byId('eda-cli-bridge-version').textContent = status.bridge_version || '未知';
  byId('eda-cli-mode').textContent = ({ online: '在线', half_offline: '半离线', offline: '离线', unknown: '未知' })[status.mode];
  byId('eda-cli-status-message').textContent = !status.connected
    ? 'EDA CLI 未连接，宿主版本握手不可用；只读 IFrame 探测可以单独检查，隔离写入保持关闭。恢复 Debug/CLI 连接后重新诊断。'
    : !status.version_match
      ? '扩展与 EDA API 版本不匹配；面板读取、候选和写回保持关闭。对齐扩展/桥接版本后重新运行诊断。'
      : '宿主 API 版本匹配；该状态仍不证明工程身份绑定，也不单独授权 EDA 写入。';
}

function validateEdaCliStatus(response) {
  const status = response?.result;
  if (response?.status !== 'succeeded' || !status || typeof status !== 'object' || Array.isArray(status) ||
    Object.keys(status).sort().join(',') !== 'bridge_version,client_version,connected,mode,version_match' ||
    typeof status.connected !== 'boolean' || typeof status.version_match !== 'boolean' ||
    !(status.client_version === null || typeof status.client_version === 'string') ||
    !(status.bridge_version === null || typeof status.bridge_version === 'string') ||
    !['online', 'half_offline', 'offline', 'unknown'].includes(status.mode)) {
    throw new Error('eda_status_response_invalid');
  }
  return status;
}

function clearEdaCliStatus() {
  for (const id of ['eda-cli-connected', 'eda-cli-version-match']) {
    byId(id).textContent = '未知';
    byId(id).className = 'pill neutral';
  }
  byId('eda-cli-client-version').textContent = '未知';
  byId('eda-cli-bridge-version').textContent = '未知';
  byId('eda-cli-mode').textContent = '未知';
}

function clearCliExtensionStatus() {
  for (const id of ['cli-extension-recognition', 'cli-dashboard-callback', 'cli-extension-next-step']) {
    byId(id).textContent = '未知';
    byId(id).className = 'pill neutral';
  }
  byId('cli-extension-status-message').textContent =
    'CLI 注册项和 Dashboard 回调状态不证明菜单可见或可点击，也不证明面板正在运行、当前 IFrame 工程绑定或写入授权。';
}

const cliCapabilityLabels = Object.freeze({
  pcb_stackup_read: '读取 PCB 物理叠层',
  schematic_bom_export: '导出原理图 BOM',
  pcb_bom_export: '导出 PCB BOM',
  pcb_net_length_read: '读取 PCB Net 长度',
  pcb_netlist_export: '导出 PCB 网表',
  schematic_source_component_get: '读取原理图 Source 器件',
});

function validateCliCapabilitySummary(response) {
  const summary = response?.result;
  const expectedIds = Object.keys(cliCapabilityLabels).sort();
  if (response?.status !== 'succeeded' || !summary || typeof summary !== 'object' || Array.isArray(summary) ||
    Object.keys(summary).sort().join(',') !== 'capabilities,schema_version,source' ||
    summary.schema_version !== 'jlc-eda-cli-capabilities/1' ||
    summary.source !== 'installed_cli_api_reference' || !summary.capabilities ||
    typeof summary.capabilities !== 'object' || Array.isArray(summary.capabilities) ||
    Object.keys(summary.capabilities).sort().join(',') !== expectedIds.join(',')) {
    throw new Error('cli_capabilities_response_invalid');
  }
  return expectedIds.map(id => {
    const entry = summary.capabilities[id];
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
      Object.keys(entry).sort().join(',') !== 'documented,visibility' || entry.documented !== true ||
      !['public', 'beta'].includes(entry.visibility)) {
      throw new Error('cli_capabilities_response_invalid');
    }
    return { id, visibility: entry.visibility };
  });
}

function clearCliCapabilities() {
  byId('cli-capabilities-list').replaceChildren();
  byId('cli-capabilities-status').textContent =
    '连接本地内核后可查询安装端 CLI 文档中的固定接口目录；文档记录不代表真实工程调用通过，也不授权 EDA 写入。';
}

function renderCliCapabilities(capabilities) {
  const list = byId('cli-capabilities-list');
  list.replaceChildren();
  for (const capability of capabilities) {
    const item = document.createElement('li');
    item.textContent = `${cliCapabilityLabels[capability.id]} · ${capability.visibility === 'beta' ? 'Beta' : '公开'}`;
    list.append(item);
  }
  byId('cli-capabilities-status').textContent =
    '以下为当前安装端 API 文档记录；尚未在真实工程调用验证，不表示功能运行通过，也不证明当前 IFrame 工程身份或授权 EDA 写入。';
}

async function queryCliCapabilities() {
  const button = byId('query-cli-capabilities');
  const status = byId('cli-capabilities-status');
  if (!kernel?.connected) {
    status.textContent = '请先连接并认证本地计算内核。';
    return;
  }
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  status.textContent = '正在只读查询安装端 CLI 文档中的固定能力目录…';
  try {
    renderCliCapabilities(validateCliCapabilitySummary(await kernel.getEdaCapabilities()));
  } catch (error) {
    byId('cli-capabilities-list').replaceChildren();
    const messageCode = error instanceof Error && /^内核请求失败：([a-z0-9_-]{1,64})$/i.exec(error.message)?.[1];
    const directCode = error instanceof Error && /^[a-z0-9_-]{1,64}$/i.test(error.message) ? error.message : null;
    const code = typeof error?.code === 'string' && /^[a-z0-9_-]{1,64}$/i.test(error.code)
      ? error.code : directCode || messageCode || 'unknown_error';
    status.textContent = `CLI 能力目录查询失败（${code}）；状态未知。`;
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = !kernel?.connected;
  }
}

async function queryEdaCliStatus() {
  const button = byId('query-eda-cli-status');
  const message = byId('eda-cli-status-message');
  if (!kernel?.connected) {
    message.textContent = '请先连接并认证本地计算内核。';
    return;
  }
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  message.textContent = '正在查询嘉立创 EDA CLI 状态…';
  try {
    const status = validateEdaCliStatus(await kernel.getEdaStatus());
    renderEdaCliStatus(status);
    currentHostDiagnostics = null;
    byId('export-host-diagnostics').disabled = true;
    byId('host-diagnostics-result').textContent = 'CLI 状态已更新；请运行完整宿主诊断生成新回执。';
    const applied = await applyHostApiHandshake(resolveHostApiHandshake({ status: 'observed', ...status }));
    if (applied.transition.recapture) {
      message.textContent += applied.recaptured
        ? ' 兼容状态恢复；已重读当前工程与规则，旧候选已失效。'
        : ' 兼容状态已恢复，但规则重读未完成；请确认焦点并重试。';
    }
  } catch (error) {
    clearEdaCliStatus();
    currentHostDiagnostics = null;
    byId('export-host-diagnostics').disabled = true;
    byId('host-diagnostics-result').textContent = 'CLI 状态未知；请修复连接后重新运行宿主诊断。';
    await applyHostApiHandshake({ status: 'unknown', reason: 'host_api_handshake_unavailable' });
    message.textContent = `嘉立创 EDA CLI 状态查询失败（${error instanceof Error ? error.message : 'unknown_error'}）；状态保持未知。`;
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = !kernel?.connected;
  }
}

function validateCliExtensionStatus(response) {
  const status = response?.result;
  if (response?.status !== 'succeeded' || !status || typeof status !== 'object' || Array.isArray(status) ||
    Object.keys(status).sort().join(',') !== 'complete,dashboard_callback_registered,inspected_sessions,recognized,session_count' ||
    !(status.recognized === null || typeof status.recognized === 'boolean') ||
    !(status.dashboard_callback_registered === null || typeof status.dashboard_callback_registered === 'boolean') ||
    !Number.isSafeInteger(status.session_count) || status.session_count < 0 ||
    !Number.isSafeInteger(status.inspected_sessions) || status.inspected_sessions < 0 ||
    status.inspected_sessions > status.session_count || typeof status.complete !== 'boolean' ||
    (status.complete && status.recognized === null) ||
    (status.recognized === true && status.inspected_sessions === 0)) {
    throw new Error('cli_extension_status_response_invalid');
  }
  return status;
}

function renderCliExtensionStatus(status) {
  const recognition = byId('cli-extension-recognition');
  if (status.recognized === true) {
    recognition.textContent = 'CLI 发现 PCB-Agent 扩展注册项';
    recognition.className = 'pill good';
  } else if (status.recognized === false && status.complete) {
    recognition.textContent = 'CLI 未发现 PCB-Agent 扩展注册项';
    recognition.className = 'pill neutral';
  } else {
    recognition.textContent = '未知';
    recognition.className = 'pill neutral';
  }
  const callback = byId('cli-dashboard-callback');
  if (status.complete && typeof status.dashboard_callback_registered === 'boolean') {
    callback.textContent = status.dashboard_callback_registered ? '已注册' : '未注册';
    callback.className = `pill ${status.dashboard_callback_registered ? 'good' : 'neutral'}`;
  } else {
    callback.textContent = '未知';
    callback.className = 'pill neutral';
  }
  const nextStep = byId('cli-extension-next-step');
  if (status.complete && status.dashboard_callback_registered === false) {
    nextStep.textContent = '开发热推送/首次导入 → panel-check';
    nextStep.className = 'pill neutral';
  } else if (status.complete && status.dashboard_callback_registered === true) {
    nextStep.textContent = '确认面板 → host-check';
    nextStep.className = 'pill good';
  } else {
    nextStep.textContent = '打开用户窗口 → panel-check';
    nextStep.className = 'pill neutral';
  }
  const recovery = status.complete && status.dashboard_callback_registered === false
    ? '下一步：开发期间先在仓库 extension 目录运行 npm run dev，并确认开发联调端已连接；只有首次安装、入口/权限变化或正式验收才在 EDA 扩展管理器导入 .eext。启用 PCB-Agent 和外部交互并重启 EDA 后重跑 panel-check，回调未显示已注册前不要运行 open-panel。'
    : status.complete && status.dashboard_callback_registered === true
      ? '下一步：确认 EDA 菜单和面板实际显示，再运行 host-check 导出脱敏宿主诊断。'
      : '下一步：保持当前状态为 NOT VERIFIED，打开一个用户 EDA 窗口后重跑 panel-check。';
  byId('cli-extension-status-message').textContent =
    `已检查 ${status.inspected_sessions} / ${status.session_count} 个 CLI 会话（总清单包括已关闭会话），${status.complete ? '检查完整' : '检查不完整'}。` +
    '回调注册不证明菜单可见或可点击，也不证明面板正在运行；CLI 注册信息不提供当前 IFrame 工程绑定或 EDA 写入授权。' + recovery;
}

async function queryCliExtensionStatus() {
  const button = byId('query-cli-extension-status');
  const recognition = byId('cli-extension-recognition');
  const message = byId('cli-extension-status-message');
  if (!kernel?.connected) {
    clearCliExtensionStatus();
    message.textContent = '请先连接并认证本地计算内核。';
    return;
  }
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  recognition.textContent = '查询中';
  message.textContent = '正在只读检查 CLI 会话的扩展注册表…';
  try {
    const response = await kernel.getEdaExtensionStatus();
    renderCliExtensionStatus(validateCliExtensionStatus(response));
  } catch (error) {
    clearCliExtensionStatus();
    const messageCode = error instanceof Error && /^内核请求失败：([a-z0-9_-]{1,64})$/i.exec(error.message)?.[1];
    const directCode = error instanceof Error && /^[a-z0-9_-]{1,64}$/i.test(error.message) ? error.message : null;
    const code = typeof error?.code === 'string' && /^[a-z0-9_-]{1,64}$/i.test(error.code)
      ? error.code : directCode || messageCode || 'unknown_error';
    message.textContent = `CLI 扩展注册状态查询失败（${code}）；结果未知。`;
  } finally {
    button.removeAttribute('aria-busy');
    button.disabled = !kernel?.connected;
  }
}

function diagnosticErrorCode(error) {
  const directCode = error instanceof Error && /^([a-z0-9_-]{1,64})$/i.exec(error.message)?.[1];
  const requestCode = error instanceof Error && /^内核请求失败：([a-z0-9_-]{1,64})$/i.exec(error.message)?.[1];
  const code = typeof error?.code === 'string' && /^[a-z0-9_-]{1,64}$/i.test(error.code)
    ? error.code : directCode || requestCode;
  return code || 'unknown_error';
}

function summarizedCapture(snapshot) {
  const count = fact => fact?.status === 'observed' && Number.isSafeInteger(fact.value?.count) && fact.value.count >= 0
    ? { status: 'observed', count: fact.value.count } : { status: 'unknown' };
  const documentType = snapshot?.currentDocument?.value?.documentType;
  return {
    status: snapshot?.status === 'observed' ? 'observed' : 'unavailable',
    project_selected: snapshot?.project?.status === 'observed',
    current_document_selected: snapshot?.currentDocument?.status === 'observed',
    document_type: documentType === 1 ? 'schematic' : documentType === 3 ? 'pcb' : 'unknown',
    statistics: Object.fromEntries(['components', 'logicalPins', 'physicalPads', 'nets']
      .map(key => [key, count(snapshot?.statistics?.[key])])),
  };
}

function summarizeHostTransport(api, connection) {
  let websocket;
  let connected;
  const chunkedIpc = ['supported', 'unsupported'].includes(connection?.chunkedIpcCapabilityStatus)
    ? connection.chunkedIpcCapabilityStatus : 'unknown';
  try {
    websocket = api?.sys_WebSocket;
    connected = connection?.connected;
    if (!api || !websocket) {
      return { status: 'unavailable', reason: 'eda_websocket_api_unavailable', chunked_ipc: chunkedIpc };
    }
    if (['register', 'send', 'close'].some(name => typeof websocket[name] !== 'function')) {
      return { status: 'unavailable', reason: 'eda_websocket_methods_unavailable', chunked_ipc: chunkedIpc };
    }
  } catch {
    return { status: 'unknown', reason: 'host_transport_probe_failed', chunked_ipc: chunkedIpc };
  }
  if (connected === true) {
    return {
      status: 'connected', transport: 'SYS_WebSocket', evidence: 'authenticated_kernel_roundtrip',
      chunked_ipc: chunkedIpc,
    };
  }
  if (connected === false) return { status: 'unknown', reason: 'kernel_transport_not_established', chunked_ipc: chunkedIpc };
  return { status: 'unknown', reason: 'kernel_transport_state_unknown', chunked_ipc: chunkedIpc };
}

function summarizeRunMode(api) {
  const environment = api?.sys_Environment;
  if (['isOnlineMode', 'isHalfOfflineMode', 'isOfflineMode'].some(name =>
    typeof environment?.[name] !== 'function')) return { status: 'unknown', reason: 'mode_api_unavailable' };
  try {
    const modes = [['online', environment.isOnlineMode()],
      ['half_offline', environment.isHalfOfflineMode()], ['offline', environment.isOfflineMode()]];
    const active = modes.filter(([, value]) => value === true).map(([name]) => name);
    return (modes.every(([, value]) => typeof value === 'boolean') && active.length === 1)
      ? { status: 'observed', mode: active[0] }
      : { status: 'unknown', reason: 'mode_probe_inconsistent' };
  } catch { return { status: 'unknown', reason: 'mode_probe_failed' }; }
}

function hostDiagnosticsNextStep(hostTransport, capture, runMode) {
  const modeNote = runMode.status === 'observed' && runMode.mode === 'online'
    ? '当前在线模式不支持本地离线副本导入；如需该流程，须由用户在合适的离线隔离环境处理，插件不会切换全局模式。'
    : '';
  if (hostTransport.status === 'connected') {
    return modeNote + (capture.status === 'observed'
      ? '下一步：核对当前文档只读摘要；这不认证工程身份，设计写入仍保持关闭。'
      : '下一步：先在 EDA 打开并选中工程，再刷新当前文档只读捕获。');
  }
  if (hostTransport.status === 'unavailable') {
    return modeNote + '下一步：确认在支持 SYS_WebSocket 的 EDA Pro 插件面板中运行，然后重试只读联调检查。';
  }
  if (hostTransport.reason === 'kernel_transport_not_established') {
    return modeNote + '下一步：点击“连接本机内核”完成配对；认证往返成功前状态保持 unknown。';
  }
  return modeNote + '下一步：导出脱敏联调回执，检查当前 IFrame API 与内核连接状态后重试。';
}

function hostPreflightMessage(preflight) {
  const statusText = {
    blocked: '安全预检：阻塞',
    read_ready: '安全预检：可只读读取',
    candidate_ready: '安全预检：可生成软件候选',
  }[preflight?.status] || '安全预检：未知';
  const reasonText = {
    current_document_not_observed: '当前文档未观测',
    current_document_not_pcb: '当前焦点不是 PCB',
    kernel_transport_not_authenticated: '本地内核未认证',
    eda_cli_status_not_observed: 'EDA CLI 状态未知',
    extension_registration_not_confirmed: '扩展注册未确认',
    run_mode_not_observed: '运行模式未知',
    online_mode_blocks_isolated_workflow: '在线模式禁止隔离写回流程',
    host_api_handshake_unavailable: '宿主 API 版本握手不可用',
    eda_cli_disconnected: 'EDA CLI/宿主连接未就绪',
    eda_api_version_mismatch: '扩展与 EDA API 版本不匹配',
  };
  const stepText = {
    open_and_select_project_then_refresh: '在 EDA 打开并选中工程后重新读取当前文档',
    select_pcb_document_then_refresh: '切换到目标 PCB 文档后重新读取当前文档',
    authenticate_local_kernel: '输入本机内核配对口令并完成认证',
    repair_extension_registration_then_rerun_check: '修复扩展注册后重新运行联调检查',
    authenticate_kernel_then_check_host_api: '连接并认证本机内核，再运行宿主诊断；未确认版本前候选资格与隔离写入保持关闭',
    restore_eda_cli_connection_then_check_host_api: '恢复 EDA CLI/Debug 连接后重新运行宿主诊断',
    align_extension_and_eda_api_versions_then_reread: '安装与当前 EDA API 兼容的扩展/桥接版本，再运行诊断并重新读取规则',
    observe_eda_run_mode: '确认 EDA 当前运行模式后重新运行联调检查',
    use_user_selected_offline_isolated_session: '由用户选择离线隔离会话，插件不会自动切换模式',
    restart_local_kernel_for_chunked_ipc: '先点击面板“断开内核”清除旧会话，再在可见内核窗口点击“停止内核”；在 PCB-Agent 源码目录运行 Start-PCB-Agent.cmd kernel。新窗口就绪后重新输入配对口令并连接，再手动重新提交完整任务。便携版需先更新含分块 IPC 的内核；插件不会自动重启、续传或重提旧任务',
    reconnect_to_refresh_kernel_capabilities: '重新连接本机内核以重新读取能力清单；能力未确认前，大于 1 MiB 的任务保持拒绝',
    keep_native_writeback_disabled_until_trusted_copy_binding: '在获得可信隔离副本绑定前保持原生写回关闭',
  };
  const chunkedIpc = summarizeChunkedIpcCapability(preflight);
  const reasons = Array.isArray(preflight?.reasons)
    ? preflight.reasons.map(reason => reasonText[reason] || reason).join('、') : '状态未知';
  const nextStep = chunkedIpc.recovery_step || preflight?.next_steps?.[0];
  const nextStepText = nextStep ? ' 下一步：' + (stepText[nextStep] || nextStep) + '。' : '';
  return statusText + '；' + (reasons || '无阻塞原因') + `。本机内核 chunked_ipc：${chunkedIpc.text}。` +
    '写回始终关闭，除非以后获得可信隔离副本绑定。' + nextStepText;
}

function updateHostApiControls() {
  const ready = currentHostApiHandshake.status !== 'incompatible';
  refreshButton.disabled = !ready || activeDocumentReadTimedOut;
  byId('preview-ir').disabled = !ready || refreshButton.getAttribute('aria-busy') === 'true';
}

export async function applyHostApiHandshake(hostApi) {
  const transition = hostApiHandshakeTransition(currentHostApiHandshake, hostApi);
  currentHostApiHandshake = hostApi;
  if (transition.recapture) {
    invalidateHostBoundState('宿主 API 兼容状态已恢复；旧捕获、候选和写回计划已失效，正在重新读取规则。');
    await readCurrentDocument();
  } else if (transition.invalidate) {
    invalidateHostBoundState(hostApi.reason === 'eda_api_version_mismatch'
      ? '扩展与 EDA API 版本不匹配；工程捕获、候选及写回计划已清除。修复版本后重新诊断。'
      : '宿主 API 版本握手不可用；工程捕获、候选及写回计划已清除。恢复 CLI 连接后重新诊断。');
  } else {
    updateHostApiControls();
    updateDesignApplyControls();
    updateIsolatedCopyControls();
  }
  return { transition, recaptured: snapshotIdentityIsObserved(lastSnapshot) };
}

function invalidateHostBoundState(message) {
  const activeTask = modelTasks?.active;
  invalidatedAutodesignTaskId = activeTask?.taskId || currentAutodesignResultTaskId || null;
  currentAutodesignResult = null;
  currentAutodesignResultTaskId = null;
  currentAutodesignResultSource = null;
  currentDesignRepairResult = null;
  currentRepairRecomputeContext = null;
  pendingAutodesignResubmission = null;
  autodesignInputsByTaskId.clear();
  resetDesignRepairProposalState('宿主状态变化已清除修复预览与采纳状态。');
  currentRoutingIrResult = null;
  currentRoutingIrResultTaskId = null;
  currentDesignApplyPlan = null;
  currentCandidateReselectionReview = null;
  candidateReselectionBaseline = null;
  previewedAutodesignCandidateId = null;
  trustedAutodesignTaskId = null;
  incrementalLockedRouteTaskId = null;
  trustedIsolatedBinding = null;
  clearCapturedSnapshot(message);
  byId('routing-ir-result').textContent = message;
  byId('autodesign-result').textContent = message;
  byId('design-apply-plan-json').textContent = '宿主 API 未通过版本握手；旧写回计划已失效。';
  byId('design-apply-status').textContent = message;
  updateDesignApplyControls();
  updateHostApiControls();
  showMessage(message, 'bad');
}

async function runHostDiagnostics() {
  const button = byId('run-host-diagnostics');
  const message = byId('host-diagnostics-message');
  const previousHandshake = currentHostApiHandshake;
  currentHostApiHandshake = { status: 'unknown', reason: 'host_api_handshake_in_progress' };
  updateHostApiControls();
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
  updateDesignApplyControls();
  updateIsolatedCopyControls();
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  const authenticated = kernel?.connected === true;
  message.textContent = authenticated
    ? '先检查 CLI/宿主 API 版本握手；匹配前不生成可选候选或执行写入…'
    : '宿主 API 版本未确认；正在进行只读 API 探测。认证内核后才能确认版本并解锁隔离写入…';
  const cliRequest = authenticated ? kernel.getEdaStatus() : Promise.resolve(null);
  const extensionRequest = authenticated ? kernel.getEdaExtensionStatus() : Promise.resolve(null);
  const [cliResult, extensionResult] = await Promise.allSettled([cliRequest, extensionRequest]);
  const summarizeResult = (result, validate) => {
    if (!authenticated) return { status: 'unknown', reason: 'kernel_not_authenticated' };
    if (result.status === 'rejected') return { status: 'unknown', reason: diagnosticErrorCode(result.reason) };
    try { return { status: 'observed', ...validate(result.value) }; }
    catch (error) { return { status: 'unknown', reason: diagnosticErrorCode(error) }; }
  };
  const cli = summarizeResult(cliResult, validateEdaCliStatus);
  const extension = summarizeResult(extensionResult, validateCliExtensionStatus);
  const hostTransport = summarizeHostTransport(globalThis.eda, kernel);
  const hostApi = resolveHostApiHandshake(cli);
  const transition = hostApiHandshakeTransition(previousHandshake, hostApi);
  currentHostApiHandshake = hostApi;
  let capture = { ...summarizedCapture(null), reason: hostApi.reason };
  let recoveryMessage = '';
  if (hostApi.status === 'compatible') {
    updateHostApiControls();
    const previousSnapshot = lastSnapshot;
    if (transition.recapture) {
      invalidateHostBoundState('宿主 API 兼容状态已恢复；旧捕获、候选和写回计划已失效，正在重新读取规则。');
      await readCurrentDocument();
      const recaptured = lastSnapshot !== previousSnapshot && snapshotIdentityIsObserved(lastSnapshot);
      recoveryMessage = recaptured
        ? '兼容版本已恢复；已重新读取工程与当前规则，旧候选/写回计划已清除。'
        : '版本兼容已确认，但完整规则重读未完成；候选保持关闭，请检查 EDA 文档焦点后重试。';
    } else {
      try {
        capture = summarizedCapture(await captureWithPreflight(globalThis.eda));
      } catch (error) {
        capture = { ...summarizedCapture(null), reason: diagnosticErrorCode(error) };
      }
    }
    if (transition.recapture) capture = summarizedCapture(lastSnapshot);
  } else {
    if (hostApi.status !== 'incompatible') {
      try {
        capture = summarizedCapture(await captureWithPreflight(globalThis.eda));
      } catch (error) {
        capture = { ...summarizedCapture(null), reason: diagnosticErrorCode(error) };
      }
    }
    invalidateHostBoundState(hostApi.reason === 'eda_api_version_mismatch'
      ? '扩展与 EDA API 版本不匹配；工程捕获、候选及写回计划已清除。修复版本后重新运行宿主诊断。'
      : '宿主 API 版本握手不可用；工程捕获、候选及写回计划已清除。认证内核或恢复 EDA CLI 后重新诊断。');
  }
  const runModeSummary = hostApi.status === 'compatible'
    ? summarizeRunMode(globalThis.eda) : { status: 'unknown', reason: 'host_api_handshake_not_compatible' };
  const preflight = buildHostPreflight({
    hostTransport, capture, runMode: runModeSummary, cli, extension,
  });
  currentHostDiagnostics = {
    schema_version: 'pcb-agent-host-diagnostics/2',
    generated_at: new Date().toISOString(),
    status: hostApi.status === 'compatible' && hostTransport.status === 'connected' && cli.status === 'observed' &&
      extension.status === 'observed' && extension.complete && capture.status === 'observed'
      ? 'complete' : 'partial',
    panel: { active: true, iframe_origin: typeof globalThis.location?.origin === 'string'
      ? globalThis.location.origin : null },
    run_mode: runModeSummary,
    kernel: { authenticated },
    host_transport: hostTransport,
    host_api: hostApi,
    cli,
    extension_registry: extension,
    current_project_capture: capture,
    preflight,
    eda_access: true,
    design_writes: 0,
    identity_authenticated: false,
  };
  byId('host-diagnostics-result').textContent = JSON.stringify(currentHostDiagnostics, null, 2);
  byId('export-host-diagnostics').disabled = false;
  const captureText = capture.status === 'observed'
    ? `当前文档 ${capture.document_type} 已读取`
    : '当前工程尚未读取或读取不可用';
  const runMode = currentHostDiagnostics.run_mode;
  const runModeText = runMode.status === 'observed'
    ? `运行模式 ${({ online: '在线', half_offline: '半离线', offline: '离线' })[runMode.mode]}`
    : '运行模式未知';
  const transportText = hostTransport.status === 'connected'
    ? '插件→内核链路 connected（SYS_WebSocket 已认证）'
    : hostTransport.status === 'unavailable'
      ? '插件→内核链路 unavailable' : '插件→内核链路 unknown';
  message.textContent = `${transportText}；宿主 API ${hostApi.status}；${captureText}；${runModeText}；CLI ${cli.status === 'observed' ? '已查询' : '未知'}；扩展注册 ${extension.status === 'observed' ? '已查询' : '未知'}。` +
    `回执仅含计数、连接和模式状态，不含工程标识；不证明工程身份授权，也不执行设计写入。${recoveryMessage ? ` ${recoveryMessage}` : ''}${hostDiagnosticsNextStep(hostTransport, capture, runMode)}`;
  byId('host-preflight-status').textContent = hostPreflightMessage(preflight);
  updateHostApiControls();
  button.removeAttribute('aria-busy');
  button.disabled = false;
}

function exportHostDiagnostics() {
  if (!currentHostDiagnostics) return;
  try {
    const blob = new Blob([JSON.stringify(currentHostDiagnostics, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = 'pcb-agent-host-diagnostics.json';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    byId('host-diagnostics-message').textContent = '已导出脱敏联调回执；包含最近一次即时只读捕获汇总和 CLI 状态，不含工程标识或路径。';
  } catch {
    byId('host-diagnostics-message').textContent = '联调回执导出失败；当前界面仍显示诊断结果。';
  }
}

function snapshotIdentityIsObserved(snapshot) {
  return snapshot?.project?.status === 'observed' && snapshot?.currentDocument?.status === 'observed' &&
    snapshot?.board?.status === 'observed';
}

byId('probe-kernel').addEventListener('click', probeKernel);
byId('connect-kernel').addEventListener('click', connectKernel);
byId('pairing-token').addEventListener('keydown', event => {
  if (event.key !== 'Enter' || event.isComposing || event.repeat) return;
  event.preventDefault();
  return connectKernel();
});
byId('query-eda-cli-status').addEventListener('click', queryEdaCliStatus);
byId('query-cli-extension-status').addEventListener('click', queryCliExtensionStatus);
byId('run-host-diagnostics').addEventListener('click', runHostDiagnostics);
byId('export-host-diagnostics').addEventListener('click', exportHostDiagnostics);
byId('query-cli-capabilities').addEventListener('click', queryCliCapabilities);
byId('copy-kernel-origin').addEventListener('click', copyKernelOrigin);
byId('export-task-result').addEventListener('click', exportCurrentTaskResult);
byId('export-task-inventory-csv').addEventListener('click', exportCurrentTaskInventory);
byId('export-geometry-result').addEventListener('click', exportGeometryResult);
byId('export-autodesign-result').addEventListener('click', exportAutodesignResult);
exportDesignApplyPlanButton.addEventListener('click', exportDesignApplyPlan);
inspectDesignApplyDryRunButton.addEventListener('click', inspectDesignApplyDryRunFile);
recomputeAutodesignPreviewCandidateButton.addEventListener('click', recomputePreviewedAutodesignCandidate);
acceptCandidateReselectionButton.addEventListener('click', acceptCandidateReselection);
rejectCandidateReselectionButton.addEventListener('click', rejectCandidateReselection);
exportCandidateReselectionReviewButton.addEventListener('click', exportCandidateReselectionReview);
rerunDefaultAfterReselectionButton.addEventListener('click', rerunDefaultAfterCandidateReselection);
buildDesignApplyPlanButton.addEventListener('click', buildCurrentDesignApplyPlan);
prepareIsolatedCopyButton.addEventListener('click', prepareIsolatedCopy);
byId('export-isolated-copy-diagnostic').addEventListener('click', exportIsolatedCopyDiagnosticReceipt);
byId('inspect-isolated-copy-diagnostic').addEventListener('click', () =>
  byId('inspect-isolated-copy-diagnostic-file').click());
byId('inspect-isolated-copy-diagnostic-file').addEventListener('change', event => {
  const input = event.currentTarget || event.target;
  const file = input?.files?.[0];
  if (input) input.value = '';
  return inspectImportedIsolatedCopyDiagnosticFile(file);
});
createLayoutBoardButton.addEventListener('click', createLayoutBoardFromSchematic);
checkIsolatedCopyButton.addEventListener('click', checkIsolatedCopyReadiness);
applyDesignCandidateButton.addEventListener('click', applyCurrentDesignCandidate);
exportBomCostCsvButton.addEventListener('click', exportBomCostScenarios);
byId('disconnect-kernel').addEventListener('click', () => {
  kernel?.disconnect();
  setKernelState('disconnected', '已关闭当前内核连接。');
  renderTaskState({ busy: false, active: modelTasks?.active ?? null, error: null });
});
refreshButton.addEventListener('click', readCurrentDocument);
byId('preview-ir').addEventListener('click', previewLocalPcbIr);
exportIrButton.addEventListener('click', exportLocalPcbIr);
exportAnalysisReportButton.addEventListener('click', exportAnalysisReport);
byId('submit-ir').addEventListener('click', () => runTaskAction(() => modelTasks.submit(lastSnapshot)));
byId('refresh-task').addEventListener('click', () => runTaskAction(() => modelTasks.refresh()));
byId('cancel-task').addEventListener('click', () => runTaskAction(() => modelTasks.cancel()));
submitGeometryButton.addEventListener('click', submitGeometryTask);
submitAutodesignButton.addEventListener('click', () => runTaskAction(submitAutodesignTask));
prepareAutodesignInputButton.addEventListener('click', prepareAutodesignInputDraft);
submitIncrementalRouteButton.addEventListener('click', () => runTaskAction(async () => {
  const pitches = routingIrRetryPitches.value.split(',').map(value => value.trim()).filter(Boolean);
  if (pitches.length < 1 || pitches.length > 3 || pitches.some(value =>
    !/^(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(value) || Number(value) <= 0)) {
    byId('autodesign-result').textContent = '增量飞线路由需输入 1–3 个有限正数网格间距（mm）；未提交任务。';
    return;
  }
  let rules;
  try { rules = JSON.parse(routingIrRules.value || '{}'); }
  catch {
    byId('autodesign-result').textContent = '路由规则 JSON 格式错误；未提交增量路由任务。';
    return;
  }
  if (!rules || typeof rules !== 'object' || Array.isArray(rules)) {
    byId('autodesign-result').textContent = '路由规则必须是 JSON 对象；未提交增量路由任务。';
    return;
  }
  await submitAutodesignTask({
    mode: 'incremental_locked_route', grid_pitch_mm_candidates: pitches, rules,
  });
}));
submitRoutingIrButton.addEventListener('click', () => runTaskAction(submitRoutingIrTask));
routingIrObjectiveProfile.addEventListener('change', () => {
  const label = routingIrObjectiveProfile.value === 'shorter_planar_path' ? '短路径优先' : '平衡';
  currentRoutingIrResult = null;
  currentRoutingIrResultTaskId = null;
  currentDesignApplyPlan = null;
  exportRoutingIrReportButton.disabled = true;
  byId('design-apply-plan-json').textContent = '路由策略已改变；旧写回计划已作废。';
  byId('design-apply-status').textContent = '请按当前策略重新生成路由候选后再审核写回计划。';
  renderRoutingIrPreview(byId('routing-ir-preview'), null);
  updateDesignApplyControls();
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null,
    error: modelTasks?.error ?? null });
  byId('routing-ir-objective-summary').textContent =
    '已选策略：' + label + '。旧候选已失效；点击“运行 PCB-IR 只读路由候选”后才会按所选策略重新评估。';
});
submitFreeroutingCandidateButton.addEventListener('click', () => runTaskAction(submitFreeroutingCandidateTask));
downloadFreeroutingCandidateButton.addEventListener('click', () => runTaskAction(downloadCurrentFreeroutingCandidate));
applyFreeroutingCandidateButton.addEventListener('click', () => runTaskAction(applyFreeroutingCandidateToIsolatedCopy));
loadRoutingIrTraceHintsButton.addEventListener('click', () => routingIrTraceHintFile.click());
routingIrTraceHintFile.addEventListener('change', () => {
  const file = routingIrTraceHintFile.files?.[0] || null;
  void loadRoutingIrTraceHintBundle(file);
  routingIrTraceHintFile.value = '';
});
submitRoutingIrRetryButton.addEventListener('click', () => runTaskAction(submitRoutingIrRetryTask));
submitManufacturingCostButton.addEventListener('click', () => runTaskAction(submitManufacturingCostTask));
manufacturingCostInput.addEventListener('input', () => renderTaskState({
  busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null,
}));
routingIrGridPitch.addEventListener('input', () => renderTaskState({
  busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null,
}));
routingIrRetryPitches.addEventListener('input', () => renderTaskState({
  busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null,
}));
routingIrRules.addEventListener('input', () => renderTaskState({
  busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null,
}));
routingIrDifferentialPairRules.addEventListener('input', () => {
  routingIrDifferentialPairRulesBoundSnapshot = lastSnapshot;
  renderTaskState({ busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null });
});
designRepairProposalSelect.addEventListener('change', () => {
  clearDesignRepairPreview('提案选择已改变；请重新生成只读预览后再决定是否采纳。');
  if (currentAutodesignResult) renderAutodesignCandidatePreview(currentAutodesignResult);
  if (currentDesignRepairAdoption) {
    const active = modelTasks?.active;
    currentDesignRepairAdoption = null;
    currentDesignApplyPlan = null;
    if (active?.taskId === currentAutodesignResultTaskId && active?.taskId === trustedAutodesignTaskId &&
      active?.target?.target_sha256 === lastSnapshotTarget?.target_sha256) {
      currentAutodesignResult = active.result;
      renderAutodesignCandidatePreview(currentAutodesignResult);
      byId('autodesign-result-json').textContent = JSON.stringify(currentAutodesignResult, null, 2);
      byId('design-apply-plan-json').textContent = '修复提案选择变化；旧写回计划已清除，当前软件候选恢复为任务原结果。';
    }
  }
  retryDesignRepairButton.disabled = !designRepairProposalSelect.value;
  byId('design-repair-status').textContent = '提案选择已改变；尚未重新预览或采纳，未写入 EDA。';
  updateDesignApplyControls();
});
retryDesignRepairButton.addEventListener('click', previewSelectedDesignRepairCandidate);
acceptDesignRepairPreviewButton.addEventListener('click', adoptDesignRepairPreview);
autodesignInput.addEventListener('input', () => renderTaskState({
  busy: modelTasks?.busy ?? false, active: modelTasks?.active ?? null, error: modelTasks?.error ?? null,
}));
runPcbDrcButton.addEventListener('click', runCurrentPcbDrc);
byId('capture-native-netlist').addEventListener('click', captureCurrentNativeNetlist);
byId('compare-native-netlists').addEventListener('click', compareCapturedNativeNetlists);
exportDrcButton.addEventListener('click', exportCapturedDrc);
exportDrcCsvButton.addEventListener('click', exportCapturedDrcCsv);
exportFilteredDrcCsvButton.addEventListener('click', exportFilteredDrcCsv);
compareNetNamesButton.addEventListener('click', compareCurrentPcbNetNames);
exportNetNameComparisonCsvButton.addEventListener('click', exportCurrentNetNameComparisonCsv);
readPcbRatlinesButton.addEventListener('click', readCurrentPcbRatlines);
runNativeRoutingButton?.addEventListener('click', runNativeRoutingOnIsolatedCopy);
cancelNativeRoutingButton?.addEventListener('click', cancelActiveNativeRoutingJob);
exportRatlinesButton.addEventListener('click', exportCapturedRatlines);
exportRatlinesCsvButton.addEventListener('click', exportCapturedRatlinesCsv);
ratlineFilter.addEventListener('input', renderRatlineCapture);
clearRatlineFilterButton.addEventListener('click', () => {
  selectedRatlineNet = null;
  ratlineFilter.value = '';
  renderRatlineCapture();
});
exportPadNetCsvButton.addEventListener('click', exportCapturedPadNetCsv);
exportNetInventoryCsvButton.addEventListener('click', exportCapturedNetInventoryCsv);
exportComponentInventoryCsvButton.addEventListener('click', exportCapturedComponentInventoryCsv);
byId('export-component-change-csv').addEventListener('click', exportCapturedComponentSnapshotDiffCsv);
exportFootprintPadCsvButton.addEventListener('click', exportCapturedFootprintPadCsv);
exportFootprintPadMatchesCsvButton.addEventListener('click', exportCapturedFootprintPadMatchesCsv);
exportComponentRollupCsvButton.addEventListener('click', exportCapturedComponentRollupCsv);
exportSchematicPinNetCsvButton.addEventListener('click', exportCapturedSchematicPinNetCsv);
exportSchematicNcCsvButton.addEventListener('click', exportCapturedSchematicNcCsv);
exportSchematicBomButton.addEventListener('click', exportSchematicPageBom);
exportBomCaptureCoverageButton.addEventListener('click', exportBomCaptureCoverageCsv);
exportLayerInventoryCsvButton.addEventListener('click', exportCapturedLayerInventoryCsv);
exportBoardInventoryCsvButton.addEventListener('click', exportCapturedBoardInventoryCsv);
exportPhysicalStackupCsvButton.addEventListener('click', exportCapturedPhysicalStackupCsv);
exportStackupLayerCrosswalkCsvButton.addEventListener('click', exportCapturedStackupLayerCrosswalkCsv);
exportCopperPrimitivesCsvButton.addEventListener('click', exportCapturedCopperPrimitivesCsv);
exportConstraintRegionsCsvButton.addEventListener('click', exportCapturedConstraintRegionsCsv);
stageSchematicPinPadButton.addEventListener('click', stageCurrentSchematicForPinPadCandidates);
buildPinPadCandidatesButton.addEventListener('click', buildCurrentPinPadCandidateReport);
exportPinPadCandidatesCsvButton.addEventListener('click', exportPinPadCandidateReportCsv);
pinPadCandidateFilterInput.addEventListener('input', () => {
  if (currentPinPadCandidateReport) renderPinPadCandidateReport(currentPinPadCandidateReport);
});
pinPadCandidateStatusFilter.addEventListener('change', () => {
  if (currentPinPadCandidateReport) renderPinPadCandidateReport(currentPinPadCandidateReport);
});
copperPrimitiveFilter.addEventListener('input', () => renderCopperPrimitiveInventory(
  currentCopperPrimitives, currentCopperPrimitiveDocument, null, null));
constraintRegionFilter.addEventListener('input', () => renderConstraintRegions(
  lastSnapshot?.statistics?.constraintRegions, lastSnapshot?.details?.constraintRegions, lastSnapshot?.currentDocument));
netFilter.addEventListener('input', () => {
  selectedNetName = null;
  renderNetInventory(
    currentNetStatistic, currentNets, currentNetDocument, currentNetPads, currentNetComponents, currentNetPins,
    currentLogicalPinCoverage, currentExplicitNoConnectCoverage, currentNetCopperPrimitives,
    currentPhysicalPadCoverage);
});
netPadFilter.addEventListener('change', () => {
  selectedNetName = null;
  renderNetInventory(currentNetStatistic, currentNets, currentNetDocument, currentNetPads, currentNetComponents,
    currentNetPins, currentLogicalPinCoverage, currentExplicitNoConnectCoverage, currentNetCopperPrimitives,
    currentPhysicalPadCoverage);
});
renderIsolatedCopyIdleDiagnostic();
renderTaskState({ busy: false, active: null, error: null });
boardInventoryFilter.addEventListener('input', () =>
  renderBoardInventory(lastSnapshot?.details?.boardInventory, lastSnapshot?.project?.value?.uuid));
byId('run-host-diagnostics').disabled = false;
  byId('host-diagnostics-message').textContent = '认证本机内核并运行宿主版本握手；兼容确认前只允许只读捕获，不启用候选资格或写入。';
updateHostApiControls();
void (async () => {
  try {
    const writebackSummary = await restoreWritebackSummary(globalThis.eda?.sys_Storage);
    if (writebackSummary) {
      currentDesignApplyReceipt = safeWritebackSummary(writebackSummary);
      byId('design-apply-status').textContent = '已恢复脱敏原生写回事务摘要；当前仅能证明此前会话观察到写回，仍需重新捕获、独立重开和原生 DRC/电气/制造验收。';
    }
  } catch {
    currentDesignApplyReceipt = null;
  }
  try {
    const pending = await restorePendingReopenReceipt(globalThis.eda?.sys_Storage);
    if (pending) {
      currentIndependentReopenReceipt = safeReopenSummary(pending);
      byId('design-apply-status').textContent = '已恢复待独立重开回执；请在不同 EDA 会话中重新打开同一隔离副本并由可信适配器完成核验，当前仍不可宣布生产。';
    }
  } catch {
    currentIndependentReopenReceipt = { schema: 'pcb-agent-independent-reopen/1', status: 'unknown',
      reason: 'pending_receipt_restore_failed' };
  }
  await restoreRegisteredIsolatedCopy();
  showMessage('面板已就绪；请确认已选中目标原理图或 PCB 后，再点击“读取当前文档”。启动阶段不自动访问工程。');
})();
