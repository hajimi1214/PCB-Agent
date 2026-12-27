const assert = require("node:assert/strict");
const {createHash, webcrypto} = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const test = require("node:test");

const ACTIONS = path.resolve(__dirname, "../src/pcb_agent/adapters/lceda/actions");
const AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
const ID = Object.freeze({project: "a".repeat(32), pcb: "b".repeat(16), schematic: "c".repeat(16)});
const target = {expected_project_uuid: ID.project, expected_document_uuid: ID.pcb,
  pcb_uuid: ID.pcb, schematic_uuid: ID.schematic};
const read = name => fs.readFileSync(path.join(ACTIONS, name + ".js"), "utf8");
const hash = value => createHash("sha256").update(value).digest("hex");

async function run(api, args = target) {
  return new AsyncFunction("eda", "__CLI__", "globalThis", read("inspect_board_inputs"))(
    api, {args}, {crypto: webcrypto});
}

function fixture() {
  const state = {drcReads: 0, drcRuns: 0};
  const api = {
    dmt_Project: {getCurrentProjectInfo: async () => ({uuid: ID.project})},
    dmt_SelectControl: {getCurrentDocumentInfo: async () =>
      ({uuid: ID.pcb, parentProjectUuid: ID.project, documentType: 3})},
    dmt_Board: {getAllBoardsInfo: async () => [{parentProjectUuid: ID.project,
      pcb: {uuid: ID.pcb}, schematic: {uuid: ID.schematic}}]},
    pcb_PrimitivePolyline: {getAll: async (...args) => {
      state.outlineArgs = args;
      return [{getState_Polygon: () => ({getSource: () => [[0, 0], [1, 1]]})}, {}];
    }},
    pcb_Layer: {
      getAllLayers: async () => [
        {type: "SIGNAL", layerStatus: 1}, {type: "SIGNAL", layerStatus: 0},
        {type: "PLANE", layerStatus: 2}, {type: "SILKSCREEN", layerStatus: 1},
      ],
      getStackup: async () => ({layers: [{}, {}, {}, {}], totalThickness: 1.6}),
    },
    pcb_Drc: {
      getCurrentRuleConfigurationName: async () => "PRIVATE_CONFIGURATION_NAME",
      getCurrentRuleConfiguration: async () => ({
        Physics: {
          Track: {privateTrackRule: {value: 0.2, unit: "mm"}, unknownUnitRule: {value: 0.3}},
          "Via Size": {privateViaRule: {value: 0.7, unit: "mil"}},
        },
        Spacing: {"Safe Spacing": {privateSpacingRule: {value: 0.15, unit: "um"}}},
      }),
      getNetRules: async () => [
        {type: "netClass", name: "PRIVATE_CLASS", Track: "PRIVATE_TRACK_RULE",
          sub: [{name: "PRIVATE_NET", Track: "PRIVATE_TRACK_RULE"}]},
        {type: "net", name: "PRIVATE_NET_OVERRIDE", Track: "PRIVATE_OVERRIDE_RULE"},
        {type: "net", name: "PRIVATE_DEFAULT_NET", Track: "default", "Safe Spacing": null},
      ],
      getDrcResult: async () => {
        state.drcReads += 1;
        return {state: "failed", totalCount: 3, failedItems: 3, checkedAt: 999, violations: [
          {ruleName: "Clearance", errorType: "clearance", explanation: "PRIVATE_DETAIL"},
          {ruleName: "Import Changes", errorType: "Netlist Error", explanation: "PRIVATE_NET"},
          {ruleName: "PRIVATE_RULE", errorType: "PRIVATE_TYPE", position: {x: 20, y: 30}},
        ]};
      },
      checkDetailed: async () => { state.drcRuns += 1; throw new Error("must_not_run"); },
    },
  };
  return {api, state};
}

test("summarizes identity-bound board inputs without exposing raw design facts", async () => {
  const {api, state} = fixture();
  const result = await run(api);
  assert.equal(result.ok, true);
  assert.equal(result.read_only, true);
  assert.equal(result.identity_verified_before_and_after, true);
  assert.deepEqual(result.board_outline, {status: "partial", primitive_count: 2,
    geometry_type_counts: {polygon: 1, unknown: 1}});
  assert.deepEqual(result.copper_layers, {status: "observed", enabled_signal_count: 1,
    enabled_plane_count: 1, enabled_signal_plane_count: 2, unknown_layer_count: 0});
  assert.deepEqual(result.stackup, {status: "observed", layer_count: 4});
  assert.equal(result.net_rules.configuration_name_visible, true);
  assert.equal(result.net_rules.net_rule_count, 3);
  assert.equal(result.net_rules.net_class_count, 1);
  assert.equal(result.net_rules.net_override_count, 1);
  assert.equal(result.net_rules.net_override_row_count, 1);
  assert.equal(result.net_rules.net_scope_row_count, 2);
  assert.deepEqual(result.net_rules.unit_knowledge, {status: "partial", numeric_field_count: 4,
    explicit_unit_field_count: 3});
  assert.deepEqual(result.cached_drc.error_type_counts, {clearance: 1, netlist_error: 1, other_or_unknown: 1});
  assert.deepEqual(result.cached_drc.import_changes_netlist_error, {coverage: "complete",
    observed_count: 1, truncated: false, uncovered: false});
  assert.deepEqual(state.outlineArgs, [undefined, 11]);
  assert.equal(state.drcReads, 1);
  assert.equal(state.drcRuns, 0);
  for (const privateText of ["PRIVATE_CONFIGURATION_NAME", "PRIVATE_TRACK_RULE", "PRIVATE_NET",
    "PRIVATE_DETAIL", "PRIVATE_TYPE", "PRIVATE_RULE", "position"]) {
    assert.equal(JSON.stringify(result).includes(privateText), false);
  }
});

test("rejects ambiguous Board association before reading board inputs", async () => {
  const {api, state} = fixture();
  const boards = api.dmt_Board.getAllBoardsInfo;
  api.dmt_Board.getAllBoardsInfo = async () => [...await boards(), {parentProjectUuid: ID.project,
    pcb: {uuid: ID.pcb}, schematic: {uuid: ID.schematic}}];
  const result = await run(api);
  assert.equal(result.ok, false);
  assert.equal(result.status, "target_mismatch");
  assert.equal(state.outlineArgs, undefined);
});

test("rejects a target whose focused PCB changes during summary reads", async () => {
  const {api} = fixture();
  const cached = api.pcb_Drc.getDrcResult;
  api.pcb_Drc.getDrcResult = async () => {
    api.dmt_SelectControl.getCurrentDocumentInfo = async () =>
      ({uuid: ID.schematic, parentProjectUuid: ID.project, documentType: 1});
    return cached();
  };
  const result = await run(api);
  assert.equal(result.ok, false);
  assert.equal(result.status, "target_mismatch");
});

test("rejects a Board association that changes during summary reads", async () => {
  const {api} = fixture();
  const original = api.dmt_Board.getAllBoardsInfo;
  let reads = 0;
  api.dmt_Board.getAllBoardsInfo = async () => {
    reads += 1;
    const boards = await original();
    return reads === 1 ? boards : [...boards, {parentProjectUuid: ID.project,
      pcb: {uuid: ID.pcb}, schematic: {uuid: "d".repeat(16)}}];
  };
  const result = await run(api);
  assert.equal(result.ok, false);
  assert.equal(result.status, "target_mismatch");
  assert.equal(reads, 2);
});

test("marks absent cached DRC findings uncovered when the cache is truncated", async () => {
  const {api} = fixture();
  api.pcb_Drc.getDrcResult = async () => ({state: "failed", totalCount: 2, violations: [
    {ruleName: "Clearance", errorType: "clearance"},
  ]});
  const result = await run(api);
  assert.equal(result.ok, true);
  assert.equal(result.cached_drc.truncated, true);
  assert.equal(result.cached_drc.coverage_complete, false);
  assert.deepEqual(result.cached_drc.import_changes_netlist_error, {coverage: "incomplete",
    observed_count: 0, truncated: true, uncovered: true});
});

test("does not claim cached DRC netlist coverage for incomplete state or unclassified rows", async () => {
  const cases = [
    {state: "incomplete", totalCount: 1, violations: [{ruleName: "Clearance", errorType: "clearance"}]},
    {state: "failed", totalCount: 1, violations: [{errorType: "clearance"}]},
  ];
  for (const cached of cases) {
    const {api} = fixture();
    api.pcb_Drc.getDrcResult = async () => cached;
    const result = await run(api);
    assert.equal(result.ok, true);
    assert.equal(result.cached_drc.coverage_complete, false);
    assert.deepEqual(result.cached_drc.import_changes_netlist_error, {coverage: "incomplete",
      observed_count: 0, truncated: false, uncovered: true});
  }
});

test("rejects mismatched PCB document arguments and preserves unknown rule units", async () => {
  const {api} = fixture();
  const invalid = await run(api, {...target, expected_document_uuid: ID.schematic});
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, "rejected");

  api.pcb_Drc.getCurrentRuleConfiguration = async () => ({Physics: {Track: {rule: 0.2}},
    "Via Size": {}, Spacing: {"Safe Spacing": {rule: 0.15}}});
  const result = await run(api);
  assert.equal(result.ok, true);
  assert.equal(result.net_rules.unit_knowledge.status, "unknown");
  assert.equal(result.net_rules.unit_knowledge.explicit_unit_field_count, 0);
});

test("pins the action manifest to the exact source bytes", () => {
  const action = read("inspect_board_inputs");
  const manifest = JSON.parse(fs.readFileSync(path.join(ACTIONS, "manifest.json"), "utf8"));
  assert.equal(manifest.inspect_board_inputs.size, Buffer.byteLength(action));
  assert.equal(manifest.inspect_board_inputs.sha256, hash(action));
});
