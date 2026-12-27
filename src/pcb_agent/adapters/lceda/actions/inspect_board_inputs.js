const args = __CLI__.args || {};
const api = typeof eda === "undefined" ? null : eda;
const fail = (status, reason) => ({ ok: false, status, reason, read_only: true });
const has = (group, method) => typeof api?.[group]?.[method] === "function";
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const validIdentity = value => typeof value === "string" && /^[0-9a-f]{8,64}$/i.test(value);
const MAX_BOARDS = 64;
const MAX_OUTLINES = 100000;
const MAX_LAYERS = 128;
const MAX_RULE_ROWS = 4096;
const MAX_RULE_NODES = 8192;
const MAX_DRC_ROWS = 10000;
const KNOWN_UNITS = new Set(["mm", "mil", "um", "inch"]);
const NET_RULE_FIELDS = ["Safe Spacing", "Track", "Via Size", "Copper Zone",
  "Plane Zone", "Blind/Buried Via", "Net Length Range", "Solder Mask Expansion", "Paste Mask Expansion"];
const NUMERIC_TEXT = /^[+-]?(?:(?:\d+\.?\d*)|(?:\.\d+))(?:[eE][+-]?\d+)?$/;

if (!validIdentity(args.expected_project_uuid) || !validIdentity(args.expected_document_uuid) ||
    !validIdentity(args.pcb_uuid) || !validIdentity(args.schematic_uuid) ||
    args.expected_document_uuid !== args.pcb_uuid) {
  return fail("rejected", "exact_project_pcb_and_schematic_identities_required");
}
for (const [group, method] of [["dmt_Project", "getCurrentProjectInfo"],
  ["dmt_SelectControl", "getCurrentDocumentInfo"], ["dmt_Board", "getAllBoardsInfo"]]) {
  if (!has(group, method)) return fail("unsupported", "required_identity_api_missing");
}

function boardAssociation(boards) {
  if (!Array.isArray(boards) || boards.length > MAX_BOARDS) return null;
  let match = null;
  let matchCount = 0;
  let ambiguous = false;
  for (const board of boards) {
    if (!isRecord(board)) { ambiguous = true; continue; }
    const parent = board.parentProjectUuid;
    const pcbUuid = isRecord(board.pcb) ? board.pcb.uuid : null;
    const schematicUuid = isRecord(board.schematic) ? board.schematic.uuid : null;
    if (typeof parent !== "string" || !parent) { ambiguous = true; continue; }
    if (parent !== args.expected_project_uuid) continue;
    if (typeof pcbUuid !== "string" || !pcbUuid || typeof schematicUuid !== "string" || !schematicUuid) {
      ambiguous = true;
      continue;
    }
    if (pcbUuid === args.pcb_uuid || schematicUuid === args.schematic_uuid) {
      if (pcbUuid !== args.pcb_uuid || schematicUuid !== args.schematic_uuid) {
        ambiguous = true;
      } else {
        match = board;
        matchCount += 1;
      }
    }
  }
  if (ambiguous || matchCount !== 1) return null;
  return `${match.parentProjectUuid}/${match.schematic.uuid}/${match.pcb.uuid}`;
}

async function readIdentity() {
  const [project, focused, boards] = await Promise.all([
    api.dmt_Project.getCurrentProjectInfo(),
    api.dmt_SelectControl.getCurrentDocumentInfo(),
    api.dmt_Board.getAllBoardsInfo(),
  ]);
  if (project?.uuid !== args.expected_project_uuid || focused?.uuid !== args.pcb_uuid ||
      focused?.parentProjectUuid !== args.expected_project_uuid || focused?.documentType !== 3) return null;
  const association = boardAssociation(boards);
  return association ? { projectUuid: project.uuid, documentUuid: focused.uuid, association } : null;
}

function unknownSummary() { return { status: "unknown" }; }

async function boardOutlineSummary() {
  if (!has("pcb_PrimitivePolyline", "getAll")) return unknownSummary();
  try {
    const outlines = await api.pcb_PrimitivePolyline.getAll(undefined, 11);
    if (!Array.isArray(outlines) || outlines.length > MAX_OUTLINES) return unknownSummary();
    let polygonCount = 0;
    let unknownGeometryCount = 0;
    for (const outline of outlines) {
      try {
        const polygon = typeof outline?.getState_Polygon === "function" ? outline.getState_Polygon() : null;
        const source = typeof polygon?.getSource === "function" ? polygon.getSource() : null;
        if (Array.isArray(source)) polygonCount += 1;
        else unknownGeometryCount += 1;
      } catch {
        unknownGeometryCount += 1;
      }
    }
    return {
      status: unknownGeometryCount ? "partial" : "observed",
      primitive_count: outlines.length,
      geometry_type_counts: { polygon: polygonCount, unknown: unknownGeometryCount },
    };
  } catch {
    return unknownSummary();
  }
}

async function layerSummary() {
  if (!has("pcb_Layer", "getAllLayers")) return unknownSummary();
  try {
    const layers = await api.pcb_Layer.getAllLayers();
    if (!Array.isArray(layers) || layers.length > MAX_LAYERS) return unknownSummary();
    let signalEnabled = 0;
    let planeEnabled = 0;
    let unknownCount = 0;
    for (const layer of layers) {
      if (!isRecord(layer) || !["SIGNAL", "PLANE", "SILKSCREEN", "SOLDER_MASK",
        "PASTE_MASK", "ASSEMBLY", "OTHER", "CUSTOM"].includes(layer.type) ||
          ![0, 1, 2].includes(layer.layerStatus)) {
        unknownCount += 1;
        continue;
      }
      if (layer.layerStatus !== 0 && layer.type === "SIGNAL") signalEnabled += 1;
      if (layer.layerStatus !== 0 && layer.type === "PLANE") planeEnabled += 1;
    }
    return {
      status: unknownCount ? "partial" : "observed",
      enabled_signal_count: signalEnabled,
      enabled_plane_count: planeEnabled,
      enabled_signal_plane_count: signalEnabled + planeEnabled,
      unknown_layer_count: unknownCount,
    };
  } catch {
    return unknownSummary();
  }
}

async function stackupSummary() {
  if (!has("pcb_Layer", "getStackup")) return unknownSummary();
  try {
    const stackup = await api.pcb_Layer.getStackup();
    if (!isRecord(stackup) || !Array.isArray(stackup.layers) || stackup.layers.length > MAX_LAYERS) {
      return unknownSummary();
    }
    return { status: "observed", layer_count: stackup.layers.length };
  } catch {
    return unknownSummary();
  }
}

function unitKnowledge(configuration) {
  if (!isRecord(configuration)) return { status: "unknown", numeric_field_count: 0, explicit_unit_field_count: 0 };
  let numericCount = 0;
  let explicitUnitCount = 0;
  let nodeCount = 0;
  let complete = true;
  const seen = new WeakSet();
  const scan = (value, inheritedUnit = null, depth = 0) => {
    nodeCount += 1;
    if (nodeCount > MAX_RULE_NODES || depth > 16) { complete = false; return; }
    if (typeof value === "number" && Number.isFinite(value) ||
        typeof value === "string" && NUMERIC_TEXT.test(value)) {
      numericCount += 1;
      if (KNOWN_UNITS.has(inheritedUnit)) explicitUnitCount += 1;
      return;
    }
    if (!value || typeof value !== "object") return;
    if (seen.has(value)) { complete = false; return; }
    seen.add(value);
    const ownUnit = typeof value.unit === "string" ? value.unit : inheritedUnit;
    for (const key of Object.keys(value)) {
      if (key === "unit") continue;
      try { scan(value[key], ownUnit, depth + 1); }
      catch { complete = false; }
      if (nodeCount > MAX_RULE_NODES) break;
    }
  };
  const sections = [
    configuration?.Physics?.Track,
    configuration?.Physics?.["Via Size"],
    configuration?.Spacing?.["Safe Spacing"],
  ];
  for (const section of sections) {
    if (!isRecord(section)) { complete = false; continue; }
    scan(section);
  }
  const status = !complete ? (explicitUnitCount ? "partial" : "unknown")
    : numericCount > 0 && explicitUnitCount === numericCount ? "known"
      : explicitUnitCount > 0 ? "partial" : "unknown";
  return { status, numeric_field_count: numericCount, explicit_unit_field_count: explicitUnitCount };
}

async function netRuleSummary() {
  let configurationNameVisible = false;
  let configuration = null;
  let configurationVisible = false;
  let rules = null;
  if (has("pcb_Drc", "getCurrentRuleConfigurationName")) {
    try {
      const name = await api.pcb_Drc.getCurrentRuleConfigurationName();
      configurationNameVisible = typeof name === "string" && name.length > 0 && name.length <= 512;
    } catch {}
  }
  if (has("pcb_Drc", "getCurrentRuleConfiguration")) {
    try {
      configuration = await api.pcb_Drc.getCurrentRuleConfiguration();
      configurationVisible = isRecord(configuration);
    } catch {}
  }
  if (has("pcb_Drc", "getNetRules")) {
    try { rules = await api.pcb_Drc.getNetRules(); } catch {}
  }
  const rulesVisible = Array.isArray(rules) && rules.length <= MAX_RULE_ROWS;
  let classCount = null;
  let overrideCount = null;
  let overrideRowCount = null;
  let netScopeRowCount = null;
  let unknownRowCount = null;
  if (rulesVisible) {
    classCount = 0;
    overrideCount = 0;
    overrideRowCount = 0;
    netScopeRowCount = 0;
    unknownRowCount = 0;
    for (const row of rules) {
      if (row?.type === "netClass") classCount += 1;
      else if (row?.type === "net") {
        netScopeRowCount += 1;
        let rowOverrideCount = 0;
        for (const field of NET_RULE_FIELDS) {
          if (!Object.hasOwn(row, field)) continue;
          const value = row[field];
          if (typeof value === "string" && value && value !== "default") rowOverrideCount += 1;
          else if (value !== null && value !== "default") unknownRowCount += 1;
        }
        overrideCount += rowOverrideCount;
        if (rowOverrideCount) overrideRowCount += 1;
      }
      else unknownRowCount += 1;
    }
  }
  let units = { status: "unknown", numeric_field_count: 0, explicit_unit_field_count: 0 };
  try { units = unitKnowledge(configuration); } catch {}
  return {
    configuration_name_visible: configurationNameVisible,
    configuration_visible: configurationVisible,
    net_rules_visible: rulesVisible,
    net_rule_count: rulesVisible ? rules.length : null,
    net_class_count: classCount,
    net_override_count: overrideCount,
    net_override_row_count: overrideRowCount,
    net_scope_row_count: netScopeRowCount,
    unknown_rule_row_count: unknownRowCount,
    unit_knowledge: units,
  };
}

async function cachedDrcSummary() {
  const emptyCounts = { clearance: 0, netlist_error: 0, other_or_unknown: 0 };
  if (!has("pcb_Drc", "getDrcResult")) {
    return { status: "unavailable", error_type_counts: emptyCounts,
      import_changes_netlist_error: { coverage: "unknown", observed_count: null, truncated: false, uncovered: true } };
  }
  try {
    const raw = await api.pcb_Drc.getDrcResult();
    if (!isRecord(raw) || !Number.isSafeInteger(raw.totalCount) || raw.totalCount < 0 ||
        !Array.isArray(raw.violations)) {
      return { status: "unknown", error_type_counts: emptyCounts,
        import_changes_netlist_error: { coverage: "unknown", observed_count: null, truncated: false, uncovered: true } };
    }
    const errorTypeCounts = { clearance: 0, netlist_error: 0, other_or_unknown: 0 };
    let importChangesNetlistErrorCount = 0;
    let invalidRowCount = 0;
    const inspected = raw.violations.slice(0, MAX_DRC_ROWS);
    for (const violation of inspected) {
      if (!isRecord(violation)) { invalidRowCount += 1; continue; }
      const rowClassifiable = typeof violation.ruleName === "string" && violation.ruleName.length > 0 &&
        violation.ruleName.length <= 256 && typeof violation.errorType === "string" &&
        violation.errorType.length > 0 && violation.errorType.length <= 256;
      if (!rowClassifiable) invalidRowCount += 1;
      if (violation.errorType === "clearance") errorTypeCounts.clearance += 1;
      else if (violation.errorType === "Netlist Error") errorTypeCounts.netlist_error += 1;
      else errorTypeCounts.other_or_unknown += 1;
      if (violation.ruleName === "Import Changes" && violation.errorType === "Netlist Error") {
        importChangesNetlistErrorCount += 1;
      }
    }
    const truncated = raw.violations.length < raw.totalCount || raw.violations.length > MAX_DRC_ROWS;
    const coverageComplete = ["passed", "failed"].includes(raw.state) &&
      raw.violations.length === raw.totalCount && raw.violations.length <= MAX_DRC_ROWS && invalidRowCount === 0;
    return {
      status: "observed",
      state: ["notChecked", "checking", "passed", "failed", "incomplete"].includes(raw.state)
        ? raw.state : "unknown",
      total_count: raw.totalCount,
      cached_entries_returned: raw.violations.length,
      truncated,
      coverage_complete: coverageComplete,
      error_type_counts: errorTypeCounts,
      import_changes_netlist_error: {
        coverage: coverageComplete ? "complete" : "incomplete",
        observed_count: importChangesNetlistErrorCount,
        truncated,
        uncovered: !coverageComplete && importChangesNetlistErrorCount === 0,
      },
    };
  } catch {
    return { status: "unknown", error_type_counts: emptyCounts,
      import_changes_netlist_error: { coverage: "unknown", observed_count: null, truncated: false, uncovered: true } };
  }
}

let initial;
try { initial = await readIdentity(); }
catch { return fail("incomplete", "initial_identity_read_failed"); }
if (!initial) return fail("target_mismatch", "target_identity_or_unique_board_association_mismatch");

const boardOutline = await boardOutlineSummary();
const copperLayers = await layerSummary();
const stackup = await stackupSummary();
const netRules = await netRuleSummary();
const cachedDrc = await cachedDrcSummary();

let finalIdentity;
try { finalIdentity = await readIdentity(); }
catch { return fail("incomplete", "final_identity_read_failed"); }
if (!finalIdentity || finalIdentity.projectUuid !== initial.projectUuid ||
    finalIdentity.documentUuid !== initial.documentUuid || finalIdentity.association !== initial.association) {
  return fail("target_mismatch", "target_identity_changed_during_inspection");
}
return {
  ok: true,
  status: "observed",
  read_only: true,
  identity_verified_before_and_after: true,
  board_outline: boardOutline,
  copper_layers: copperLayers,
  stackup,
  net_rules: netRules,
  cached_drc: cachedDrc,
  limitation: "Summaries omit geometry, rules, component, net and identity details. DRC is read only from the cached getDrcResult response; no check is run. Unknown fields remain unknown.",
};
