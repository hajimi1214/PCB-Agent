import assert from 'node:assert/strict';
import test from 'node:test';
import { captureCurrentScope, preflightCurrentScope } from './capture.js';

const observedFact = value => ({ status: 'observed', value, reason: null });

test('capture without a focused document skips project and Board API calls', async () => {
  let projectRead = false;
  let boardsRead = false;
  const snapshot = await captureCurrentScope({
    dmt_SelectControl: { getCurrentDocumentInfo: async () => null },
    dmt_Project: { getCurrentProjectInfo: async () => { projectRead = true; return null; } },
    dmt_Board: { getAllBoardsInfo: async () => { boardsRead = true; return []; } },
  });
  assert.equal(snapshot.status, 'unavailable');
  assert.equal(snapshot.currentDocument.reason, 'current_document_unavailable');
  assert.equal(projectRead, false);
  assert.equal(boardsRead, false);
});

test('capture reuses the PCB component inventory captured by preflight', async () => {
  const api = pcbApi(-90);
  let componentInventoryReads = 0;
  const originalGetAll = api.pcb_PrimitiveComponent.getAll;
  api.pcb_PrimitiveComponent.getAll = async () => {
    componentInventoryReads += 1;
    return originalGetAll();
  };
  const progress = [];
  const recordProgress = message => progress.push(message);
  const preflight = await preflightCurrentScope(api, recordProgress);
  assert.equal(preflight.status, 'observed');
  const snapshot = await captureCurrentScope(api, preflight, recordProgress);
  assert.equal(snapshot.status, 'observed');
  assert.equal(componentInventoryReads, 1);
  assert.deepEqual(snapshot.statistics.components, observedFact({ count: 1, scope: 'current_pcb_document' }));
  assert.ok(progress.includes('正在读取 PCB 铜层清单…'));
  assert.ok(progress.includes('正在读取 PCB 走线和圆弧…'));
  assert.ok(progress.includes('正在读取 PCB 铺铜填充…'));
  assert.ok(progress.includes('正在核对 PCB 图元清单覆盖…'));
});

test('captures explicit PCB Net-class memberships without inferring a default class', async () => {
  const api = pcbApi(-90);
  api.pcb_Net.getAllNets = async () => [
    { net: 'GND', length: 0 }, { net: 'VCC', length: 0 },
  ];
  api.pcb_Drc = { getAllNetClasses: async () => [
    { name: 'POWER', nets: ['VCC'], color: null },
    { name: 'SENSITIVE', nets: [], color: null },
  ] };
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.status, 'observed');
  assert.deepEqual(snapshot.statistics.netClasses, observedFact({
    count: 2, memberCount: 1, scope: 'current_pcb_document_explicit_classes',
  }));
  assert.deepEqual(snapshot.details.netClasses, [
    { name: 'POWER', nets: ['VCC'] }, { name: 'SENSITIVE', nets: [] },
  ]);
  assert.deepEqual(snapshot.details.nets.map(row => [row.name.value, row.explicitNetClassNames]), [
    ['GND', observedFact([])], ['VCC', observedFact(['POWER'])],
  ]);

  const unavailable = pcbApi(-90);
  const unknownSnapshot = await captureCurrentScope(unavailable);
  assert.deepEqual(unknownSnapshot.statistics.netClasses,
    { status: 'unknown', value: null, reason: 'api_missing:pcb_Drc.getAllNetClasses' });
  assert.deepEqual(unknownSnapshot.details.nets[0].explicitNetClassNames,
    { status: 'unknown', value: null, reason: 'net_class_inventory_not_observed' });
});

test('rejects sparse and unmatched PCB Net-class membership arrays', async () => {
  const sparseMembers = [];
  sparseMembers.length = 2;
  sparseMembers[1] = 'VCC';
  const sparseApi = pcbApi(-90);
  sparseApi.pcb_Net.getAllNets = async () => [{ net: 'GND', length: 0 }, { net: 'VCC', length: 0 }];
  sparseApi.pcb_Drc = { getAllNetClasses: async () => [{ name: 'POWER', nets: sparseMembers }] };
  const sparseSnapshot = await captureCurrentScope(sparseApi);
  assert.equal(sparseSnapshot.statistics.netClasses.reason, 'net_class_inventory_read_failed');
  assert.equal(sparseSnapshot.details.nets[1].explicitNetClassNames.status, 'unknown');

  const unmatchedApi = pcbApi(-90);
  unmatchedApi.pcb_Net.getAllNets = async () => [{ net: 'GND', length: 0 }, { net: 'VCC', length: 0 }];
  unmatchedApi.pcb_Drc = { getAllNetClasses: async () => [{ name: 'POWER', nets: ['MISSING'] }] };
  const unmatchedSnapshot = await captureCurrentScope(unmatchedApi);
  assert.equal(unmatchedSnapshot.statistics.netClasses.reason, 'net_class_member_not_uniquely_mapped');
  assert.equal(unmatchedSnapshot.details.nets[1].explicitNetClassNames.status, 'unknown');
});

test('captures PCB Net-rule references by class and Net without numeric inference', async () => {
  const api = pcbApi(-90);
  api.pcb_Net.getAllNets = async () => [{ net: 'GND', length: 0 }, { net: 'VCC', length: 0 }];
  api.pcb_Drc = { getCurrentRuleConfigurationName: async () => 'Panel Rules', getNetRules: async () => [
    {
      type: 'netClass', name: 'POWER', Track: 'WideTracks', 'Safe Spacing': null,
      'Unrecognized Rule': { raw: 'must-not-leak' },
      sub: [{ name: 'VCC', Track: 'Default Track', 'Via Size': 'SmallVia' }],
    },
    { type: 'net', name: 'GND', Track: 'default', 'Net Length Range': null },
  ] };
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.statistics.netRules.status, 'observed');
  assert.equal(snapshot.statistics.netRules.value.classCount, 1);
  assert.equal(snapshot.statistics.netRules.value.netCount, 1);
  assert.equal(snapshot.statistics.netRules.value.memberCount, 1);
  assert.equal(snapshot.statistics.netRules.value.coverage, 'partial');
  assert.deepEqual(snapshot.statistics.netRules.value.configurationName,
    { status: 'observed', value: 'Panel Rules', reason: null });
  assert.deepEqual(snapshot.details.netRules[0].unrecognizedFieldNames, ['Unrecognized Rule']);
  assert.equal(JSON.stringify(snapshot.details.netRules).includes('must-not-leak'), false);
  assert.equal(snapshot.details.netRules[0].type, 'netClass');
  assert.deepEqual(snapshot.details.netRules[0].fields.track,
    { status: 'observed', value: { kind: 'configured', name: 'WideTracks' }, reason: null });
  assert.deepEqual(snapshot.details.netRules[0].fields.safe_spacing,
    { status: 'observed', value: { kind: 'unset', name: null }, reason: null });
  assert.equal(snapshot.details.netRules[0].sub[0].fields.track.value.name, 'Default Track');
  assert.deepEqual(snapshot.details.netRules[1].fields.track,
    { status: 'observed', value: { kind: 'default', name: null }, reason: null });
  assert.deepEqual(snapshot.details.netRules[1].fields.net_length_range,
    { status: 'observed', value: { kind: 'unset', name: null }, reason: null });
  assert.equal(Object.hasOwn(snapshot.details.netRules[0].fields.track.value, 'width_mm'), false);
});

test('captures numeric routing rules only when every PCB Net resolves to the same configured value', async () => {
  const spacingLabels = ['Track', 'SMD Pad', 'TH Pad', 'SMD Test Point', 'TH Test Point', 'Via',
    'Fill Region/Teardrop', 'Copper/Plane Zone', 'Slot Region', 'Line', 'Text/Image', 'Board Outline', 'Hole'];
  const spacingContent = spacingLabels.map((_, row) => Array.from({ length: row + 1 }, () => 0.254));
  spacingContent[0][0] = 0.254;
  spacingContent[5][0] = 0.508;
  spacingContent[11][0] = 1.27;
  spacingContent[11][5] = 1.524;
  const config = { Physics: {
    Track: {
      Standard: { isSetDefault: true, form: { data: {
        '1': { defaultValue: 1.016, unit: 'mm' }, '2': { defaultValue: 1.016, unit: 'mm' },
      } } },
      Wide: { form: { data: { '1': { defaultValue: 2.032, unit: 'mm' }, '2': { defaultValue: 2.032, unit: 'mm' } } } },
    },
    'Via Size': { Standard: { isSetDefault: true, form: {
      viaOuterdiameterDefault: 2.032, viaInnerdiameterDefault: 0.508, unit: 'mm',
    } } },
  }, Spacing: { 'Safe Spacing': { Standard: { isSetDefault: true, status: 0, unit: 'mm',
    row: spacingLabels, column: spacingLabels, tables: { '1': { status: 0, content: spacingContent } } } } } };
  const makeApi = (rules, activeConfig = config) => {
    const api = pcbApi(-90);
    api.pcb_Layer = { getAllLayers: async () => [
      { id: 1, type: 'SIGNAL', layerStatus: 1 }, { id: 2, type: 'SIGNAL', layerStatus: 1 },
    ] };
    api.pcb_Drc = {
      getCurrentRuleConfigurationName: async () => 'Rules',
      getRuleConfiguration: async name => name === 'Rules' ? activeConfig : undefined,
      getNetRules: async () => rules,
    };
    return api;
  };
  const matched = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ]));
  assert.equal(matched.statistics.routingRuleFacts.status, 'observed',
    JSON.stringify({ rules: matched.statistics.netRules, facts: matched.statistics.routingRuleFacts }));
  assert.deepEqual(matched.statistics.routingRuleFacts.value.trace_width_mm, observedFact({
    value: '1.016', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    selection: 'configured_default_common_to_all_layers',
  }));
  assert.deepEqual(matched.statistics.routingRuleFacts.value.via_diameter_mm, observedFact({
    value: '2.032', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
  }));
  assert.deepEqual(matched.statistics.routingRuleFacts.value.via_drill_mm, observedFact({
    value: '0.508', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
  }));
  assert.deepEqual(matched.statistics.routingRuleFacts.value.clearance_mm, observedFact({
    value: '0.508', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    pair: 'Track-all_conductor_categories_max',
  }));
  assert.deepEqual(matched.statistics.routingRuleFacts.value.via_clearance_mm, observedFact({
    value: '0.508', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    pair: 'Via-all_conductor_categories_max',
  }));
  assert.deepEqual(matched.statistics.routingRuleFacts.value.edge_clearance_mm, observedFact({
    value: '1.524', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    pair: 'Board Outline-all_conductor_categories_max',
  }));

  const withoutBoardFrame = structuredClone(config);
  withoutBoardFrame.Spacing['Safe Spacing'].Standard.row = spacingLabels.filter(name => name !== 'Board Outline');
  withoutBoardFrame.Spacing['Safe Spacing'].Standard.column = [...withoutBoardFrame.Spacing['Safe Spacing'].Standard.row];
  const missingBoardFrame = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], withoutBoardFrame));
  assert.equal(missingBoardFrame.statistics.routingRuleFacts.value.edge_clearance_mm.status, 'unknown');
  assert.equal(missingBoardFrame.statistics.routingRuleFacts.value.edge_clearance_mm.reason,
    'net_rule_numeric_safe_spacing_board_frame_incomplete');

  const incompleteSpacingConfig = structuredClone(config);
  incompleteSpacingConfig.Spacing['Safe Spacing'].Standard.row.pop();
  incompleteSpacingConfig.Spacing['Safe Spacing'].Standard.column.pop();
  incompleteSpacingConfig.Spacing['Safe Spacing'].Standard.tables['1'].content.pop();
  const incompleteSpacing = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], incompleteSpacingConfig));
  assert.equal(incompleteSpacing.statistics.routingRuleFacts.value.clearance_mm.status, 'unknown');
  assert.equal(incompleteSpacing.statistics.routingRuleFacts.value.via_clearance_mm.status, 'unknown');

  const missingUnitsConfig = structuredClone(config);
  delete missingUnitsConfig.Physics.Track.Standard.form.data['1'].unit;
  delete missingUnitsConfig.Physics.Track.Standard.form.data['2'].unit;
  delete missingUnitsConfig.Physics['Via Size'].Standard.form.unit;
  const missingUnits = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], missingUnitsConfig));
  assert.equal(missingUnits.statistics.routingRuleFacts.value.trace_width_mm.status, 'unknown');
  assert.equal(missingUnits.statistics.routingRuleFacts.value.via_diameter_mm.status, 'unknown');
  assert.equal(missingUnits.statistics.routingRuleFacts.value.via_drill_mm.status, 'unknown');

  const layerSpecificWidths = structuredClone(config);
  layerSpecificWidths.Physics.Track.Standard.form.data['1'].minValue = 0.762;
  layerSpecificWidths.Physics.Track.Standard.form.data['1'].maxValue = 1.524;
  layerSpecificWidths.Physics.Track.Standard.form.data['2'] = {
    defaultValue: 1.27, minValue: 0.762, maxValue: 1.524, unit: 'mm',
  };
  const differingLayers = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], layerSpecificWidths));
  assert.deepEqual(differingLayers.statistics.routingRuleFacts.value.trace_width_mm, observedFact({
    value: '1.27', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    selection: 'maximum_layer_default_within_all_layer_bounds',
  }));
  const missingLayerBounds = structuredClone(layerSpecificWidths);
  delete missingLayerBounds.Physics.Track.Standard.form.data['1'].minValue;
  delete missingLayerBounds.Physics.Track.Standard.form.data['1'].maxValue;
  const unboundedLayerWidth = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], missingLayerBounds));
  assert.equal(unboundedLayerWidth.statistics.routingRuleFacts.value.trace_width_mm.status, 'unknown');
  assert.equal(unboundedLayerWidth.statistics.routingRuleFacts.value.trace_width_mm.reason,
    'net_rule_numeric_track_layer_bounds_incomplete');
  layerSpecificWidths.Physics.Track.Standard.form.data['2'].minValue = 1.4;
  const outOfBoundsLayerWidth = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], layerSpecificWidths));
  assert.equal(outOfBoundsLayerWidth.statistics.routingRuleFacts.value.trace_width_mm.status, 'unknown');
  assert.equal(outOfBoundsLayerWidth.statistics.routingRuleFacts.value.trace_width_mm.reason,
    'net_rule_numeric_track_layer_bounds_incompatible');

  const mixedViaDrills = structuredClone(config);
  mixedViaDrills.Physics['Via Size'].LargeHole = { form: {
    viaOuterdiameterDefault: 2.032, viaInnerdiameterDefault: 0.8, unit: 'mm',
  } };
  const conflictingDrillApi = makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'Standard', 'Safe Spacing': 'default' },
    { type: 'net', name: 'VCC', Track: 'default', 'Via Size': 'LargeHole', 'Safe Spacing': 'default' },
  ], mixedViaDrills);
  conflictingDrillApi.pcb_Net.getAllNets = async () => [{ net: 'GND' }, { net: 'VCC' }];
  const conflictingDrills = await captureCurrentScope(conflictingDrillApi);
  assert.equal(conflictingDrills.statistics.routingRuleFacts.value.via_diameter_mm.status, 'observed');
  assert.equal(conflictingDrills.statistics.routingRuleFacts.value.via_drill_mm.status, 'unknown');
  assert.equal(conflictingDrills.statistics.routingRuleFacts.value.via_drill_mm.reason,
    'net_rule_numeric_via_drill_conflict');

  const inherited = pcbApi(-90);
  inherited.pcb_Net.getAllNets = async () => [{ net: 'GND' }];
  inherited.pcb_Drc = {
    getCurrentRuleConfigurationName: async () => 'Rules',
    getRuleConfiguration: async name => name === 'Rules' ? config : undefined,
    getNetRules: async () => [{ type: 'netClass', name: 'POWER', Track: 'Wide',
      'Via Size': 'default', 'Safe Spacing': 'default',
      sub: [{ name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' }] }],
  };
  const inheritedSnapshot = await captureCurrentScope(inherited);
  assert.deepEqual(inheritedSnapshot.statistics.routingRuleFacts.value.trace_width_mm, observedFact({
    value: '2.032', sources: ['Wide'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    selection: 'configured_default_common_to_all_layers',
  }));

  config.Spacing['Safe Spacing'].Standard.status = 1;
  config.Spacing['Safe Spacing'].Standard.tables = {
    '1': { status: 1, content: spacingContent },
    '2': { status: 1, content: spacingContent.map((row, index) =>
      row.map(value => index === 0 ? value + 0.762 : value)) },
  };
  const multilayer = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ]));
  assert.deepEqual(multilayer.statistics.routingRuleFacts.value.clearance_mm, observedFact({
    value: '1.016', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    pair: 'Track-all_conductor_categories_max',
  }));

  const missingLayerTableConfig = structuredClone(config);
  delete missingLayerTableConfig.Spacing['Safe Spacing'].Standard.tables['2'];
  const missingLayerTable = await captureCurrentScope(makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
  ], missingLayerTableConfig));
  assert.equal(missingLayerTable.statistics.routingRuleFacts.value.clearance_mm.status, 'unknown');
  assert.equal(missingLayerTable.statistics.routingRuleFacts.value.edge_clearance_mm.status, 'unknown');

  const mixed = pcbApi(-90);
  mixed.pcb_Net.getAllNets = async () => [{ net: 'GND' }, { net: 'VCC' }];
  mixed.pcb_Drc = {
    getCurrentRuleConfigurationName: async () => 'Rules',
    getRuleConfiguration: async name => name === 'Rules' ? config : undefined,
    getNetRules: async () => [
      { type: 'net', name: 'GND', Track: 'Wide', 'Via Size': 'default', 'Safe Spacing': 'default' },
      { type: 'net', name: 'VCC', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
    ],
  };
  const mixedSnapshot = await captureCurrentScope(mixed);
  assert.equal(mixedSnapshot.statistics.routingRuleFacts.value.trace_width_mm.status, 'unknown');
  assert.equal(mixedSnapshot.statistics.routingRuleFacts.value.trace_width_mm.reason,
    'net_rule_numeric_track_conflict');
  assert.deepEqual(mixedSnapshot.statistics.routingRuleFacts.value.per_net.GND.trace_width_mm,
    observedFact({ value: '2.032', sources: ['Wide'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
      selection: 'configured_default_common_to_all_layers' }));
  assert.deepEqual(mixedSnapshot.statistics.routingRuleFacts.value.per_net.VCC.trace_width_mm,
    observedFact({ value: '1.016', sources: ['Standard'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
      selection: 'configured_default_common_to_all_layers' }));

  const perNetSpacingConfig = structuredClone(config);
  const standardSpacing = perNetSpacingConfig.Spacing['Safe Spacing'].Standard;
  perNetSpacingConfig.Spacing['Safe Spacing'].Large = {
    ...structuredClone(standardSpacing), isSetDefault: false,
    tables: Object.fromEntries(Object.entries(standardSpacing.tables).map(([key, table]) => [key, {
      ...table, content: table.content.map(row => row.map(value => value + 1)),
    }])),
  };
  perNetSpacingConfig.Physics['Via Size'].Large = {
    ...structuredClone(perNetSpacingConfig.Physics['Via Size'].Standard), isSetDefault: false,
    form: { ...structuredClone(perNetSpacingConfig.Physics['Via Size'].Standard.form),
      viaOuterdiameterDefault: 3.048, viaInnerdiameterDefault: 0.762 },
  };
  const perNetSpacingApi = makeApi([
    { type: 'net', name: 'GND', Track: 'default', 'Via Size': 'default', 'Safe Spacing': 'default' },
    { type: 'net', name: 'VCC', Track: 'default', 'Via Size': 'Large', 'Safe Spacing': 'Large' },
  ], perNetSpacingConfig);
  perNetSpacingApi.pcb_Net.getAllNets = async () => [{ net: 'GND' }, { net: 'VCC' }];
  const perNetSpacing = await captureCurrentScope(perNetSpacingApi);
  assert.equal(perNetSpacing.statistics.routingRuleFacts.value.clearance_mm.status, 'unknown');
  assert.deepEqual(perNetSpacing.statistics.routingRuleFacts.value.edge_clearance_mm, observedFact({
    value: '2.524', sources: ['Standard', 'Large'], unit: 'mm', conversion: 'explicit_api_unit_normalized',
    pair: 'Board Outline-all_conductor_categories_max',
  }));
  assert.equal(perNetSpacing.statistics.routingRuleFacts.value.per_net.GND.clearance_mm.status, 'observed');
  assert.equal(perNetSpacing.statistics.routingRuleFacts.value.per_net.VCC.clearance_mm.status, 'observed');
  assert.notEqual(perNetSpacing.statistics.routingRuleFacts.value.per_net.GND.clearance_mm.value.value,
    perNetSpacing.statistics.routingRuleFacts.value.per_net.VCC.clearance_mm.value.value);
  assert.equal(perNetSpacing.statistics.routingRuleFacts.value.via_diameter_mm.status, 'unknown');
  assert.equal(perNetSpacing.statistics.routingRuleFacts.value.via_drill_mm.status, 'unknown');
  assert.notEqual(perNetSpacing.statistics.routingRuleFacts.value.per_net.GND.via_diameter_mm.value.value,
    perNetSpacing.statistics.routingRuleFacts.value.per_net.VCC.via_diameter_mm.value.value);
  assert.notEqual(perNetSpacing.statistics.routingRuleFacts.value.per_net.GND.via_drill_mm.value.value,
    perNetSpacing.statistics.routingRuleFacts.value.per_net.VCC.via_drill_mm.value.value);
  assert.notEqual(perNetSpacing.statistics.routingRuleFacts.value.per_net.GND.via_clearance_mm.value.value,
    perNetSpacing.statistics.routingRuleFacts.value.per_net.VCC.via_clearance_mm.value.value);
});

test('keeps Net-rule configuration name unknown when the active configuration changes mid-capture', async () => {
  let reads = 0;
  const api = pcbApi(-90);
  api.pcb_Net.getAllNets = async () => [{ net: 'GND', length: 0 }];
  api.pcb_Drc = {
    async getCurrentRuleConfigurationName() { reads += 1; return reads === 1 ? 'Rules A' : 'Rules B'; },
    async getNetRules() { return [{ type: 'net', name: 'GND', Track: 'default' }]; },
  };
  const snapshot = await captureCurrentScope(api);
  assert.equal(reads, 2);
  assert.equal(snapshot.statistics.netRules.value.configurationChanged, true);
  assert.equal(snapshot.statistics.netRules.value.coverage, 'partial');
  assert.deepEqual(snapshot.statistics.netRules.value.configurationName,
    { status: 'unknown', value: null, reason: 'net_rule_configuration_changed_during_capture' });
});

test('marks malformed PCB Net-rule payloads unsupported without partial retention', async () => {
  const sparseRules = [];
  sparseRules.length = 1;
  const api = pcbApi(-90);
  api.pcb_Drc = { getNetRules: async () => sparseRules };
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.statistics.netRules.status, 'unsupported');
  assert.equal(snapshot.statistics.netRules.reason, 'net_rule_payload_unsupported');
  assert.deepEqual(snapshot.details.netRules, []);

  const oversizedApi = pcbApi(-90);
  oversizedApi.pcb_Drc = { getNetRules: async () => [
    { type: 'netClass', name: 'CLASS_A', sub: Array.from({ length: 5000 }, (_, index) => ({ name: `N${index}` })) },
    { type: 'netClass', name: 'CLASS_B', sub: Array.from({ length: 5000 }, (_, index) => ({ name: `M${index}` })) },
  ] };
  const oversizedSnapshot = await captureCurrentScope(oversizedApi);
  assert.equal(oversizedSnapshot.statistics.netRules.reason, 'net_rule_payload_limit_exceeded');
  assert.deepEqual(oversizedSnapshot.details.netRules, []);
});

function pad(rotation, parentComponentPrimitiveId = 'component-1') {
  return {
    getState_PrimitiveId: () => 'pad-1',
    getState_ParentComponentPrimitiveId: () => parentComponentPrimitiveId,
    getState_PadNumber: () => '1',
    getState_Net: () => 'GND',
    getState_Layer: () => 1,
    getState_X: () => 100,
    getState_Y: () => 200,
    getState_Rotation: () => rotation,
    getState_Pad: () => ['RECT', 50, 40],
    getState_Hole: () => null,
    getState_PadType: () => 0,
    getState_HoleOffsetX: () => 1.25,
    getState_HoleOffsetY: () => -0.5,
    getState_HoleRotation: () => 90,
    getState_Metallization: () => true,
    getState_PrimitiveLock: () => true,
  };
}

function pcbApi(globalRotation) {
  return {
    dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'project', name: 'test', friendlyName: 'Test' }) },
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: 'pcb', documentType: 3, parentProjectUuid: 'project' }) },
    dmt_Board: { getAllBoardsInfo: async () => [{ name: 'Board', parentProjectUuid: 'project', pcb: { uuid: 'pcb' }, schematic: { uuid: 'sch' } }] },
    pcb_PrimitiveComponent: { getAll: async () => [{
      getState_PrimitiveId: () => 'component-1',
      getState_PrimitiveLock: () => true,
      getAllPins: async () => [pad(-90.00000000000001)],
    }] },
    pcb_PrimitivePad: { getAll: async () => [pad(globalRotation)] },
    pcb_Net: { getAllNets: async () => [{ net: 'GND' }] },
    pcb_Layer: { getAllLayers: async () => [
      { id: 1, name: 'Top', type: 'SIGNAL', layerStatus: 1 },
      { id: 3, name: 'Inner1', type: 'PLANE', layerStatus: 2 },
      { id: 4, name: 'Inner2', type: 'PLANE', layerStatus: 0 },
      { id: 2, name: 'Bottom', type: 'SIGNAL', layerStatus: 1 },
    ], getStackup: async () => ({
      totalThickness: '1.6', unit: 'mm', layers: [
        { layerId: 1, layerName: 'Top', layerType: 'SIGNAL', kind: 'copper', material: 'Copper',
          thickness: '0.035', permittivity: '4.2', lossTangent: '0.02', isKeepIsland: false, zIndex: 0 },
        { layerId: 2, layerName: 'Core', layerType: 'DIELECTRIC', kind: 'dielectric', material: 'FR-4',
          thickness: '1.53', permittivity: '4.2', lossTangent: '0.02', isKeepIsland: false, zIndex: 1 },
      ],
    }) },
    pcb_PrimitiveLine: { getAll: async () => [{
      getState_PrimitiveId: () => 'line-1', getState_Net: () => 'GND', getState_Layer: () => 1,
      getState_StartX: () => 10, getState_StartY: () => 20, getState_EndX: () => 30, getState_EndY: () => 40,
      getState_LineWidth: () => 6, getState_PrimitiveLock: () => false,
    }, {}] },
    pcb_PrimitiveArc: { getAll: async () => [{
      getState_PrimitiveId: () => 'arc-1', getState_Net: () => 'CLK', getState_Layer: () => 2,
      getState_StartX: () => 50, getState_StartY: () => 60, getState_EndX: () => 70, getState_EndY: () => 80,
      getState_LineWidth: () => 8, getState_ArcAngle: () => 45,
    }] },
    pcb_PrimitiveVia: { getAll: async () => [{
      getState_PrimitiveId: () => 'via-1', getState_Net: () => 'GND', getState_X: () => 90, getState_Y: () => 100,
      getState_HoleDiameter: () => 20, getState_Diameter: () => 40, getState_ViaType: () => 0,
      getState_DesignRuleBlindViaName: () => null,
    }] },
    pcb_PrimitivePolyline: { getAll: async (_net, layer) => layer === 11 ? [{
      getState_PrimitiveId: () => 'outline-1', getState_Net: () => '', getState_Layer: () => 11,
      getState_LineWidth: () => 5,
      getState_Polygon: () => ({ getSource: () => [100, 200, 'L', 300, 400] }),
    }, {}, {
      getState_Polygon: () => ({ getSource: () => { throw new Error('unavailable'); } }),
    }, {
      getState_Polygon: () => ({ getSource: () => 'not-an-array' }),
    }, {
      getState_Polygon: () => ({ getSource: () => Array(8193).fill(1) }),
    }] : [] },
    pcb_PrimitivePour: { getAll: async () => [{
      getState_PrimitiveId: () => 'pour-1', getState_Net: () => 'GND', getState_Layer: () => 1,
      getState_LineWidth: () => 6, getState_PourFillMethod: () => 'solid', getState_PourName: () => 'GND plane',
      getState_ComplexPolygon: () => ({ getSource: () => [[100, 200, 'L', 300, 400], ['CIRCLE', 500, 600, 80]] }),
    }] },
    pcb_PrimitivePoured: { getAll: async () => [{
      getState_PrimitiveId: () => 'poured-1', getState_PourPrimitiveId: () => 'pour-1', getState_Layer: () => 1,
      getState_PourFills: () => [
        { id: 'fill-a', lineWidth: 6, fill: true, path: { getSource: () => [[100, 200, 'L', 300, 400]] } },
        { id: 'fill-b', lineWidth: 4, fill: false, path: { getSource: () => [['CIRCLE', 500, 600, 80]] } },
      ],
    }] },
    pcb_PrimitiveRegion: { getAll: async () => [{
      getState_PrimitiveId: () => 'region-1', getState_Layer: () => 1, getState_RuleType: () => [2, 5],
      getState_RegionName: () => 'keepout-1', getState_LineWidth: () => 10, getState_PrimitiveLock: () => true,
      getState_ComplexPolygon: () => ({ getSource: () => ['R', 1000, 2000, 500, 300, 0, 0] }),
    }, {
      getState_PrimitiveId: () => 'region-2', getState_Layer: () => 11,
    }] },
  };
}

function schematicApi(netsApi = null, netlistApi = null, pinNumbers = ['1'], componentOptions = {}) {
  const api = {
    dmt_Project: { getCurrentProjectInfo: async () => ({ uuid: 'project', name: 'test', friendlyName: 'Test' }) },
    dmt_SelectControl: { getCurrentDocumentInfo: async () => ({ uuid: 'page-1', documentType: 1, parentProjectUuid: 'project' }) },
    dmt_Board: { getAllBoardsInfo: async () => [{ name: 'Board', parentProjectUuid: 'project', pcb: { uuid: 'pcb' }, schematic: { uuid: 'sch', page: [{ uuid: 'page-1' }] } }] },
    sch_PrimitiveComponent: { getAll: async (kind, allPages) => {
      assert.equal(kind, 'part');
      assert.equal(allPages, false);
      const component = {
        getState_PrimitiveId: () => 'schematic-component-1',
        getState_Designator: () => 'U1',
        getState_UniqueId: () => 'unique-component-1',
        getAllPins: async () => pinNumbers.map((number, index) => ({
          getState_PrimitiveId: () => `pin-${index + 1}`,
          getState_PinNumber: () => number,
          getState_PinName: () => number === '1' ? 'VCC' : 'GND',
          getState_NoConnected: () => false,
        })),
      };
      if (Object.hasOwn(componentOptions, 'addIntoBom')) {
        component.getState_AddIntoBom = () => componentOptions.addIntoBom;
      }
      return [component];
    } },
  };
  if (netsApi) api.sch_Net = netsApi;
  if (netlistApi) api.sch_ManufactureData = netlistApi;
  return api;
}

test('captures differential pairs with explicit complete, unknown, and not-applicable coverage', async () => {
  const makePcbApi = getAllDifferentialPairs => Object.assign(pcbApi(-90), {
    pcb_Drc: { getAllDifferentialPairs },
  });
  const emptySnapshot = await captureCurrentScope(makePcbApi(async () => []));
  assert.deepEqual(emptySnapshot.statistics.differentialPairs, observedFact({
    count: 0, scope: 'current_pcb_document',
  }));
  assert.deepEqual(emptySnapshot.details.differentialPairs, []);

  const pair = { name: 'USB', positiveNet: 'USB_DP', negativeNet: 'USB_DM' };
  const pairSnapshot = await captureCurrentScope(makePcbApi(async () => ({ first: pair })));
  assert.deepEqual(pairSnapshot.statistics.differentialPairs, observedFact({
    count: 1, scope: 'current_pcb_document',
  }));
  assert.deepEqual(pairSnapshot.details.differentialPairs, [pair]);

  const unknownCases = [
    { api: pcbApi(-90), reason: 'api_missing:pcb_Drc.getAllDifferentialPairs' },
    {
      api: makePcbApi(async () => [{ name: 'USB', positiveNet: 'USB_DP', negativeNet: 'USB_DP' }]),
      reason: 'differential_pair_inventory_invalid',
    },
    {
      api: makePcbApi(async () => { throw new Error('unavailable'); }),
      reason: 'differential_pair_inventory_read_failed',
    },
    {
      api: makePcbApi(async () => [
        { name: 'USB', positiveNet: 'USB_DP', negativeNet: 'USB_DM' },
        { name: 'UART', positiveNet: 'USB_DP', negativeNet: 'UART_RX' },
      ]),
      reason: 'differential_pair_inventory_duplicate',
    },
    {
      api: makePcbApi(async () => Array.from({ length: 4097 }, (_, index) => ({
        name: `PAIR_${index}`, positiveNet: `P_${index}`, negativeNet: `N_${index}`,
      }))),
      reason: 'differential_pair_inventory_exceeds_limit',
    },
  ];
  for (const { api, reason } of unknownCases) {
    const snapshot = await captureCurrentScope(api);
    assert.deepEqual(snapshot.statistics.differentialPairs, { status: 'unknown', value: null, reason });
  }

  const schematic = await captureCurrentScope(schematicApi());
  assert.deepEqual(schematic.statistics.differentialPairs, {
    status: 'unknown', value: null, reason: 'not_applicable_without_pcb_document',
  });
  assert.deepEqual(schematic.details.differentialPairs, []);

  const nonPcbApi = schematicApi();
  nonPcbApi.dmt_SelectControl.getCurrentDocumentInfo = async () => ({
    uuid: 'other-document', documentType: 2, parentProjectUuid: 'project',
  });
  const nonPcb = await captureCurrentScope(nonPcbApi);
  assert.deepEqual(nonPcb.statistics.differentialPairs, {
    status: 'unknown', value: null, reason: 'not_applicable_without_pcb_document',
  });
  assert.deepEqual(nonPcb.details.differentialPairs, []);
});

test('capture preserves the native Add into BOM flag and unknowns missing getters', async () => {
  for (const [value, expected] of [[true, true], [false, false]]) {
    const snapshot = await captureCurrentScope(schematicApi(null, null, ['1'], { addIntoBom: value }));
    assert.equal(snapshot.status, 'observed');
    assert.deepEqual(snapshot.details.components[0].addIntoBom, observedFact(expected));
  }
  const missing = await captureCurrentScope(schematicApi());
  assert.equal(missing.status, 'observed');
  assert.deepEqual(missing.details.components[0].addIntoBom, {
    status: 'unknown', value: null, reason: 'api_missing:getState_AddIntoBom',
  });
});

test('capture preserves all Board relations, marks the unique focus, and leaves missing children unknown', async () => {
  const api = schematicApi();
  let inventoryReads = 0;
  api.dmt_Board.getAllBoardsInfo = async () => {
    inventoryReads += 1;
    return [
      { name: 'Current', parentProjectUuid: 'project',
        schematic: { uuid: 'sch-current', page: [{ uuid: 'page-1', name: '主控' }, { uuid: 'page-2', name: '电源' }] },
        pcb: { uuid: 'pcb-current' } },
      { name: 'Second', parentProjectUuid: 'project',
        schematic: { uuid: 'sch-second', page: [{ uuid: 'page-3' }] }, pcb: { uuid: 'pcb-second' } },
      { name: 'Incomplete', parentProjectUuid: 'project',
        schematic: { uuid: 'sch-incomplete', page: [{ uuid: 'page-4' }] } },
      { name: 'Other project', parentProjectUuid: 'other-project',
        schematic: { uuid: 'sch-other', page: [] } },
    ];
  };

  const snapshot = await captureCurrentScope(api);
  const inventory = snapshot.details.boardInventory;
  assert.equal(inventoryReads, 1, 'The existing capture call supplies the list once.');
  assert.equal(inventory.status, 'observed');
  assert.deepEqual(inventory.value.map(row => row.name.value), ['Current', 'Second', 'Incomplete', 'Other project']);
  assert.deepEqual(inventory.value.slice(0, 2).map(row => row.current), [observedFact(true), observedFact(false)]);
  assert.deepEqual(inventory.value[0].schematicPageUuids, observedFact(['page-1', 'page-2']));
  assert.deepEqual(inventory.value[0].schematicPageNames, observedFact([
    observedFact('主控'), observedFact('电源'),
  ]));
  assert.deepEqual(inventory.value[2].pcbUuid, { status: 'unknown', value: null, reason: 'board_pcb_identity_not_observed' });
  assert.deepEqual(inventory.value[2].current, observedFact(false));
  assert.equal(inventory.value[3].parentProjectUuid.value, 'other-project');
  assert.deepEqual(inventory.value[3].current, observedFact(false));
});

test('duplicate Board document identities and malformed Board rows keep current association unknown', async () => {
  const api = schematicApi();
  api.dmt_Board.getAllBoardsInfo = async () => [
    { name: 'Duplicate A', parentProjectUuid: 'project',
      schematic: { uuid: 'sch-a', page: [{ uuid: 'page-1' }] }, pcb: { uuid: 'pcb-a' } },
    { name: 'Duplicate B', parentProjectUuid: 'project',
      schematic: { uuid: 'sch-b', page: [{ uuid: 'page-1' }] }, pcb: { uuid: 'pcb-b' } },
    null,
    { name: 'Missing association fields' },
  ];

  const snapshot = await captureCurrentScope(api);
  const inventory = snapshot.details.boardInventory;
  assert.equal(inventory.status, 'observed');
  assert.deepEqual(inventory.value.slice(0, 2).map(row => row.current), [
    { status: 'unknown', value: null, reason: 'board_document_association_not_unique' },
    { status: 'unknown', value: null, reason: 'board_document_association_not_unique' },
  ]);
  assert.deepEqual(inventory.value[2].name, { status: 'unknown', value: null, reason: 'board_item_invalid' });
  assert.equal(inventory.value[2].current.status, 'unknown');
  assert.equal(inventory.value[3].parentProjectUuid.status, 'unknown');
  assert.equal(inventory.value[3].current.status, 'unknown');
});

test('a matching schematic Board with a malformed sibling page keeps current association unknown', async () => {
  const api = schematicApi();
  api.dmt_Board.getAllBoardsInfo = async () => [{
    name: 'Incomplete pages', parentProjectUuid: 'project',
    schematic: { uuid: 'sch', page: [{ uuid: 'page-1' }, null] }, pcb: { uuid: 'pcb' },
  }];

  const snapshot = await captureCurrentScope(api);
  assert.deepEqual(snapshot.details.boardInventory.value[0].current, {
    status: 'unknown', value: null, reason: 'board_document_association_incomplete',
  });
  assert.deepEqual(snapshot.details.boardInventory.value[0].schematicPageUuids, {
    status: 'unknown', value: null, reason: 'schematic_page_identity_inventory_incomplete',
  });
  assert.equal(snapshot.board.status, 'unknown');
});

test('duplicate schematic page UUIDs do not produce a unique Board association or navigable page list', async () => {
  const api = schematicApi();
  api.dmt_Board.getAllBoardsInfo = async () => [{
    name: 'Repeated page identity', parentProjectUuid: 'project',
    schematic: { uuid: 'sch', page: [{ uuid: 'page-1' }, { uuid: 'page-1' }] }, pcb: { uuid: 'pcb' },
  }];

  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.board.status, 'unknown');
  assert.deepEqual(snapshot.details.boardInventory.value[0].current, {
    status: 'unknown', value: null, reason: 'board_document_association_incomplete',
  });
  assert.deepEqual(snapshot.details.boardInventory.value[0].schematicPageUuids, {
    status: 'unknown', value: null, reason: 'schematic_page_identity_inventory_incomplete',
  });
});

function nativeNetlistApi(netlist, { size, byteLength } = {}) {
  const bytes = new TextEncoder().encode(typeof netlist === 'string' ? netlist : JSON.stringify(netlist));
  const actualBuffer = bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
  return {
    getNetlistFile: async (...args) => {
      assert.deepEqual(args, [undefined, 'JLCEDA']);
      return {
        size: size ?? bytes.byteLength,
        arrayBuffer: async () => byteLength === undefined || byteLength === actualBuffer.byteLength
          ? actualBuffer : actualBuffer.slice(0, byteLength),
      };
    },
  };
}

function schematicNetlist(components, projectId = 'project') {
  return { projectId, components };
}

test('capture schematic net rows only from wires on the current page without assigning nets to pins', async () => {
  const api = schematicApi({ getCurrentProjectAllNets: async () => [{
    schematicUuid: 'sch',
    nets: [
      { net: 'VCC', wires: [{ pageUuid: 'page-1' }, { pageUuid: 'page-2' }] },
      { net: 'GND', wires: [{ pageUuid: 'page-1' }, { pageUuid: 'page-1' }] },
      { net: 'OTHER', wires: [{ pageUuid: 'page-2' }] },
    ],
  }, {
    schematicUuid: 'another-sch',
    nets: [{ net: 'SAME_PAGE_UUID_OTHER_SCHEMATIC', wires: [{ pageUuid: 'page-1' }] }],
  }] });
  const snapshot = await captureCurrentScope(api);

  assert.deepEqual(snapshot.statistics.nets, {
    status: 'observed', value: { count: 2, scope: 'current_schematic_page' }, reason: null,
  });
  assert.deepEqual(snapshot.details.nets.map(net => [net.name.value, net.wireCount.value]), [
    ['VCC', 1], ['GND', 2],
  ]);
  assert.deepEqual(snapshot.details.pins[0].net, {
    status: 'unknown', value: null, reason: 'api_missing:sch_ManufactureData.getNetlistFile',
  });
});

test('schematic net inventory stays unknown when the API is unavailable or malformed', async () => {
  const missing = await captureCurrentScope(schematicApi());
  assert.deepEqual(missing.statistics.nets, {
    status: 'unknown', value: null, reason: 'api_missing:sch_Net.getCurrentProjectAllNets',
  });
  assert.deepEqual(missing.details.nets, []);

  const malformed = await captureCurrentScope(schematicApi({
    getCurrentProjectAllNets: async () => [{ nets: [{ net: 'VCC', wires: [{ pageUuid: null }] }] }],
  }));
  assert.deepEqual(malformed.statistics.nets, {
    status: 'unknown', value: null, reason: 'schematic_net_inventory_read_failed',
  });
  assert.deepEqual(malformed.details.nets, []);
});

test('capture schematic Pin-to-Net facts only from an exact native identity and pin match', async () => {
  const api = schematicApi(null, nativeNetlistApi(schematicNetlist({ component: {
    props: { 'Unique ID': 'unique-component-1' },
    pinInfoMap: {
      1: { number: '1', net: 'VCC' },
      2: { number: '2', net: '' },
    },
  } })), ['1', '2']);
  const snapshot = await captureCurrentScope(api);

  assert.deepEqual(snapshot.details.pins.map(pin => pin.net), [
    { status: 'observed', value: 'VCC', reason: null },
    { status: 'observed', value: null, reason: null },
  ]);
});

test('capture records differential-pair classes only from a uniquely matched non-empty string', async () => {
  const cases = [
    ['USB_FS', observedFact('USB_FS')],
    [undefined, { status: 'unknown', value: null, reason: 'differential_pair_class_not_observed' }],
    ['', { status: 'unknown', value: null, reason: 'differential_pair_class_not_observed' }],
    ['   ', { status: 'unknown', value: null, reason: 'differential_pair_class_not_observed' }],
    [17, { status: 'unknown', value: null, reason: 'differential_pair_class_not_observed' }],
  ];

  for (const [value, expected] of cases) {
    const pin = { number: '1', net: 'VCC' };
    if (value !== undefined) pin.pinDifferentialPairClass = value;
    const api = schematicApi(null, nativeNetlistApi(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: { 1: pin },
    } })));
    const snapshot = await captureCurrentScope(api);
    assert.deepEqual(snapshot.details.pins[0].differentialPairClass, expected);
  }
});

test('schematic Pin-to-Net facts remain unknown on identity, pin, API, and file failures', async () => {
  const make = netlist => schematicApi(null, nativeNetlistApi(netlist));
  const cases = [
    [make(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: { 1: { number: '1', net: 'VCC' } },
    }, other: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: { 1: { number: '1', net: 'GND' } },
    } })), 'netlist_component_identity_missing_or_ambiguous'],
    [make(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: {
        a: { number: '1', net: 'VCC' }, b: { number: '1', net: 'GND' },
      },
    } })), 'netlist_pin_number_ambiguous'],
    [schematicApi(null, nativeNetlistApi(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: { 1: { number: '1', net: 'VCC' } },
    } })), ['1', '1']), 'schematic_pin_number_ambiguous'],
    [make(schematicNetlist({ component: {
      props: { 'Unique ID': 'different-component' }, pinInfoMap: { 1: { number: '1', net: 'VCC' } },
    } })), 'netlist_component_identity_missing_or_ambiguous'],
    [make(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: { 2: { number: '2', net: 'GND' } },
    } })), 'netlist_pin_number_missing'],
    [make(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: null,
    } })), 'netlist_pin_map_invalid'],
    [schematicApi(), 'api_missing:sch_ManufactureData.getNetlistFile'],
    [schematicApi(null, { getNetlistFile: async () => { throw new Error('offline'); } }), 'schematic_pin_netlist_invalid'],
    [schematicApi(null, nativeNetlistApi(schematicNetlist({}, 'different-project'))), 'schematic_pin_netlist_project_mismatch'],
    [schematicApi(null, nativeNetlistApi('{not json')), 'schematic_pin_netlist_invalid'],
    [schematicApi(null, { getNetlistFile: async () => ({ size: 8 * 1024 * 1024 + 1, arrayBuffer: async () => new ArrayBuffer(0) }) }), 'schematic_pin_netlist_file_invalid'],
    [schematicApi(null, nativeNetlistApi(schematicNetlist({ component: {
      props: { 'Unique ID': 'unique-component-1' }, pinInfoMap: { 1: { number: '1', net: 'VCC' } },
    } }), { byteLength: 1 })), 'schematic_pin_netlist_size_mismatch'],
  ];

  for (const [api, reason] of cases) {
    const snapshot = await captureCurrentScope(api);
    assert.equal(snapshot.status, 'observed');
    assert.equal(snapshot.details.pins[0].net.status, 'unknown', reason);
    assert.equal(snapshot.details.pins[0].net.reason, reason);
  }
});

test('reconcile native pad angle rounding without accepting a changed angle', async () => {
  const snapshot = await captureCurrentScope(pcbApi(-90));
  assert.equal(snapshot.statistics.physicalPads.status, 'observed');
  assert.equal(snapshot.statistics.physicalPads.value.count, 1);
  assert.equal(snapshot.details.pads[0].rotation.value, -90.00000000000001);
  const changed = await captureCurrentScope(pcbApi(-89.999));
  assert.equal(changed.statistics.physicalPads.status, 'unknown');
});

test('uses the component Pad getter first and falls back to the documented static getter', async () => {
  const preferredApi = pcbApi(-90);
  let staticCalls = 0;
  preferredApi.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async () => {
    staticCalls += 1;
    return [];
  };
  const preferred = await captureCurrentScope(preferredApi);
  assert.equal(preferred.statistics.physicalPads.status, 'observed');
  assert.equal(staticCalls, 0, 'A valid instance getter result remains the preferred path.');

  for (const primaryFailure of ['missing', 'throws', 'invalid']) {
    const api = pcbApi(-90);
    const [component] = await api.pcb_PrimitiveComponent.getAll();
    if (primaryFailure === 'missing') delete component.getAllPins;
    else if (primaryFailure === 'throws') component.getAllPins = async () => { throw new Error('instance_getter_failed'); };
    else component.getAllPins = async () => ({ malformed: true });
    api.pcb_PrimitiveComponent.getAll = async () => [component];
    const calls = [];
    api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async id => {
      calls.push(id);
      return [pad(-90.00000000000001)];
    };

    const snapshot = await captureCurrentScope(api);
    assert.deepEqual(calls, ['component-1'], `Static fallback should run when the instance getter ${primaryFailure}.`);
    assert.equal(snapshot.statistics.physicalPads.status, 'observed');
    assert.equal(snapshot.details.pads.length, 1);
    assert.equal(snapshot.details.pads[0].componentPrimitiveId.value, 'component-1');
  }
});

test('keeps Pad inventory unknown when both component Pad getters fail', async () => {
  const api = pcbApi(-90);
  const [component] = await api.pcb_PrimitiveComponent.getAll();
  delete component.getAllPins;
  api.pcb_PrimitiveComponent.getAll = async () => [component];
  api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId = async () => ({ malformed: true });

  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.statistics.physicalPads.status, 'unknown');
  assert.equal(snapshot.statistics.physicalPads.reason, 'component_and_global_pad_inventories_not_fully_reconciled');
  assert.deepEqual(snapshot.details.pads[0].componentPrimitiveId, {
    status: 'unknown', value: null, reason: 'parent_component_not_present_in_component_inventory',
  });
});

test('pad parent conflicts clear component ownership while empty parent facts do not conflict', async () => {
  const containerConflictApi = pcbApi(-90);
  const [component] = await containerConflictApi.pcb_PrimitiveComponent.getAll();
  component.getAllPins = async () => [pad(-90.00000000000001, 'component-2')];
  containerConflictApi.pcb_PrimitiveComponent.getAll = async () => [component];
  containerConflictApi.pcb_PrimitivePad.getAll = async () => [pad(-90, 'component-2')];
  const containerConflict = await captureCurrentScope(containerConflictApi);

  assert.equal(containerConflict.details.pads[0].parentComponentPrimitiveId.value, 'component-2');
  assert.deepEqual(containerConflict.details.pads[0].componentPrimitiveId, {
    status: 'unknown', value: null, reason: 'pad_parent_component_conflict',
  });
  assert.equal(containerConflict.statistics.physicalPads.status, 'unknown');

  const globalConflictApi = pcbApi(-90);
  globalConflictApi.pcb_PrimitivePad.getAll = async () => [pad(-90, 'component-2')];
  const globalConflict = await captureCurrentScope(globalConflictApi);
  assert.equal(globalConflict.details.pads[0].parentComponentPrimitiveId.value, 'component-1');
  assert.deepEqual(globalConflict.details.pads[0].componentPrimitiveId, {
    status: 'unknown', value: null, reason: 'pad_parent_component_conflict',
  });
  assert.equal(globalConflict.statistics.physicalPads.status, 'unknown');

  const emptyParentApi = pcbApi(-90);
  const [emptyParentComponent] = await emptyParentApi.pcb_PrimitiveComponent.getAll();
  emptyParentComponent.getAllPins = async () => [pad(-90.00000000000001, '')];
  emptyParentApi.pcb_PrimitiveComponent.getAll = async () => [emptyParentComponent];
  const emptyParent = await captureCurrentScope(emptyParentApi);
  assert.deepEqual(emptyParent.details.pads[0].componentPrimitiveId, {
    status: 'observed', value: 'component-1', reason: null,
  });
  assert.equal(emptyParent.statistics.physicalPads.status, 'observed');
});

test('capture native pad type, hole placement, rotation, and metallization without unit conversion', async () => {
  const snapshot = await captureCurrentScope(pcbApi(-90));
  assert.deepEqual([
    snapshot.details.pads[0].padType,
    snapshot.details.pads[0].holeOffsetX,
    snapshot.details.pads[0].holeOffsetY,
    snapshot.details.pads[0].holeRotation,
    snapshot.details.pads[0].metallization,
    snapshot.details.pads[0].primitiveLock,
  ], [
    observedFact(0), observedFact(1.25), observedFact(-0.5), observedFact(90), observedFact(true), observedFact(true),
  ]);
  assert.deepEqual(snapshot.details.copperPrimitives[0].primitiveLock, observedFact(false));

  const api = pcbApi(-90);
  api.pcb_PrimitiveComponent.getAll = async () => [{
    getState_PrimitiveId: () => 'component-1',
    getState_PrimitiveLock: () => true,
    getAllPins: async () => {
    const value = pad(-90);
    delete value.getState_Metallization;
    delete value.getState_PrimitiveLock;
    return [value];
    },
  }];
  api.pcb_PrimitivePad.getAll = async () => {
    const value = pad(-90);
    delete value.getState_Metallization;
    return [value];
  };
  const missing = await captureCurrentScope(api);
  assert.equal(missing.details.pads[0].metallization.status, 'unknown');
  assert.equal(missing.details.pads[0].metallization.reason, 'api_missing:getState_Metallization');
  assert.equal(missing.details.pads[0].primitiveLock.status, 'unknown');
  assert.equal(missing.details.pads[0].primitiveLock.reason, 'api_missing:getState_PrimitiveLock');
});

test('component primitive lock stays unknown when the installed getter is missing', async () => {
  const api = pcbApi(-90);
  const [component] = await api.pcb_PrimitiveComponent.getAll();
  delete component.getState_PrimitiveLock;
  api.pcb_PrimitiveComponent.getAll = async () => [component];
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.details.components[0].primitiveLock.status, 'unknown');
  assert.equal(snapshot.details.components[0].primitiveLock.reason, 'api_missing:getState_PrimitiveLock');
});

test('PCB component capture preserves library identities and BOM attributes as individual facts', async () => {
  const api = pcbApi(-90);
  const [component] = await api.pcb_PrimitiveComponent.getAll();
  Object.assign(component, {
    getState_Component: () => ({ libraryUuid: 'device-lib', uuid: 'device-uuid', name: 'Device' }),
    getState_Footprint: () => ({ libraryUuid: 'footprint-lib', uuid: 'footprint-uuid' }),
    getState_Manufacturer: () => 'Example Semiconductor',
    getState_ManufacturerId: () => 'EX-123',
    getState_Supplier: () => 'JLCPCB',
    getState_OtherProperty: () => ({ Value: '10k', Tolerance: '1%', Power: '0.1W' }),
  });
  delete component.getState_SupplierId;
  api.pcb_PrimitiveComponent.getAll = async () => [component];

  const snapshot = await captureCurrentScope(api);
  const row = snapshot.details.components[0];
  assert.equal(snapshot.status, 'observed', 'A missing optional library attribute must not fail component capture.');
  assert.deepEqual(row.libraryComponentUuid, { status: 'observed', value: 'device-uuid', reason: null });
  assert.deepEqual(row.libraryComponentLibraryUuid, { status: 'observed', value: 'device-lib', reason: null });
  assert.deepEqual(row.libraryComponentName, { status: 'observed', value: 'Device', reason: null });
  assert.deepEqual(row.footprintUuid, { status: 'observed', value: 'footprint-uuid', reason: null });
  assert.deepEqual(row.footprintLibraryUuid, { status: 'observed', value: 'footprint-lib', reason: null });
  assert.deepEqual(row.footprintName, { status: 'unknown', value: null, reason: 'value_missing:getState_Footprint.name' });
  assert.equal(row.manufacturer.value, 'Example Semiconductor');
  assert.equal(row.manufacturerId.value, 'EX-123');
  assert.equal(row.supplier.value, 'JLCPCB');
  assert.deepEqual(row.supplierId, { status: 'unknown', value: null, reason: 'api_missing:getState_SupplierId' });
  assert.deepEqual(row.otherProperty.value, { Value: '10k', Tolerance: '1%', Power: '0.1W' });
});

test('PCB capture reads footprint geometry from the exact captured library identity', async () => {
  const api = pcbApi(-90);
  const [component] = await api.pcb_PrimitiveComponent.getAll();
  component.getState_Footprint = () => ({ uuid: 'footprint-uuid', libraryUuid: 'footprint-lib' });
  api.pcb_PrimitiveComponent.getAll = async () => [component];
  const calls = [];
  api.lib_Footprint = { getGeometry: async (...args) => {
    calls.push(args);
    return { uuid: 'footprint-uuid', fullBBox: { minX: -40, minY: -25, maxX: 50, maxY: 35 }, pads: [{
      padId: 'library-pad-1', padNumber: '1', shape: 'RECT', type: 'NORMAL', plated: true,
      x: 25, y: -50, rotation: 90, width: 40, height: 20, layerIds: [1], holeType: 'SLOT',
      holeDiameter: 10, slotSize: { length: 15.5, width: 2.5 },
      bbox: { minX: 5, minY: -60, maxX: 45, maxY: -40 },
    }, { padId: 'library-pad-no-hole', padNumber: '2' },
    { padId: 'library-pad-undefined-hole', padNumber: '3', holeType: undefined,
      bbox: { minX: 5, minY: 0, maxX: 4, maxY: 10 } }] };
  } };

  const snapshot = await captureCurrentScope(api);
  assert.deepEqual(calls, [['footprint-uuid', 'footprint-lib']]);
  assert.deepEqual(snapshot.details.footprints[0].geometry.value.fullBBox, observedFact({
    minX: -40, minY: -25, maxX: 50, maxY: 35,
  }));
  const capturedPad = snapshot.details.footprints[0].geometry.value.pads.value[0];
  assert.deepEqual(capturedPad.x, observedFact(25));
  assert.deepEqual(capturedPad.bbox, observedFact({ minX: 5, minY: -60, maxX: 45, maxY: -40 }));
  assert.deepEqual(capturedPad.bbox.value, { minX: 5, minY: -60, maxX: 45, maxY: -40 },
    'The raw bbox remains a separate field and is not merged with Pad center coordinates.');
  assert.deepEqual(capturedPad.holeType, observedFact('SLOT'));
  assert.deepEqual(capturedPad.slotSize, observedFact({ length: 15.5, width: 2.5 }));
  const capturedPads = snapshot.details.footprints[0].geometry.value.pads.value;
  assert.deepEqual(capturedPads[1].holeType, observedFact(null));
  assert.deepEqual(capturedPads[1].bbox, {
    status: 'unknown', value: null, reason: 'property_missing:bbox',
  });
  assert.deepEqual(capturedPads[2].holeType, observedFact(null));
  assert.deepEqual(capturedPads[2].bbox, {
    status: 'unknown', value: null, reason: 'value_invalid:footprint_pad.bbox',
  });
  assert.deepEqual(snapshot.details.pads[0].hole, observedFact(null));
});

test('PCB footprint geometry stays unknown when its identity or library data is unavailable', async () => {
  const api = pcbApi(-90);
  const [component] = await api.pcb_PrimitiveComponent.getAll();
  component.getState_Footprint = () => ({ uuid: 'footprint-uuid' });
  api.pcb_PrimitiveComponent.getAll = async () => [component];
  let called = false;
  api.lib_Footprint = { getGeometry: async () => { called = true; return undefined; } };
  const snapshot = await captureCurrentScope(api);
  assert.equal(called, false);
  assert.deepEqual(snapshot.details.footprints, []);

  component.getState_Footprint = () => ({ uuid: 'footprint-uuid', libraryUuid: 'footprint-lib' });
  const unavailable = await captureCurrentScope(api);
  assert.equal(unavailable.details.footprints[0].geometry.reason, 'footprint_geometry_unavailable');
});

test('PCB footprint geometry API failures and malformed rows remain unknown', async () => {
  const api = pcbApi(-90);
  const [component] = await api.pcb_PrimitiveComponent.getAll();
  component.getState_Footprint = () => ({ uuid: 'footprint-uuid', libraryUuid: 'footprint-lib' });
  api.pcb_PrimitiveComponent.getAll = async () => [component];
  api.lib_Footprint = { getGeometry: async () => { throw new Error('unavailable'); } };
  const failed = await captureCurrentScope(api);
  assert.equal(failed.details.footprints[0].geometry.reason, 'footprint_geometry_read_failed');

  api.lib_Footprint.getGeometry = async () => ({ uuid: 'other-footprint', pads: [] });
  const mismatched = await captureCurrentScope(api);
  assert.equal(mismatched.details.footprints[0].geometry.reason, 'footprint_geometry_identity_mismatch_or_invalid');

  api.lib_Footprint.getGeometry = async () => ({ uuid: 'footprint-uuid', fullBBox: null, pads: [{}] });
  const partial = await captureCurrentScope(api);
  assert.equal(partial.details.footprints[0].geometry.value.fullBBox.reason,
    'value_invalid:footprint_geometry.fullBBox');
  const pad = partial.details.footprints[0].geometry.value.pads.value[0];
  assert.equal(pad.padId.reason, 'property_missing:padId');
  assert.equal(pad.x.status, 'unknown');
});

test('capture PCB layers, used copper count, route primitives, and vias from read APIs', async () => {
  const snapshot = await captureCurrentScope(pcbApi(-90));
  assert.deepEqual(snapshot.statistics.physicalStackup, {
    status: 'observed', value: { layerCount: 2, totalThickness: '1.6', unit: 'mm' }, reason: null,
  });
  assert.equal(snapshot.details.stackup.status, 'observed');
  assert.equal(snapshot.details.stackup.value.layers.value[0].zIndex.value, 0);
  assert.equal(snapshot.details.stackup.value.layers.value[1].kind.value, 'dielectric');
  assert.equal(snapshot.details.stackup.value.layers.value[1].permittivity.value, '4.2');
  assert.deepEqual(snapshot.statistics.copperLayers, {
    status: 'observed', value: { count: 3, scope: 'current_pcb_document' }, reason: null,
  });
  assert.deepEqual(snapshot.statistics.trackPrimitives.value, { count: 3, scope: 'current_pcb_document' });
  assert.deepEqual(snapshot.statistics.vias.value, { count: 1, scope: 'current_pcb_document' });
  assert.deepEqual(snapshot.statistics.boardOutlines.value, { count: 5, scope: 'current_pcb_document' });
  assert.deepEqual(snapshot.statistics.copperPours.value, { count: 1, scope: 'current_pcb_document' });
  assert.equal(snapshot.details.layers.length, 4);
  assert.equal(snapshot.details.layers[2].layerStatus.value, 0);
  assert.deepEqual(snapshot.details.components[0].primitiveLock, {
    status: 'observed', value: true, reason: null,
  });
  assert.deepEqual(snapshot.statistics.pouredCopperRegions, {
    status: 'observed', value: { count: 1, scope: 'current_pcb_document', fillCount: 2 }, reason: null,
  });
  assert.deepEqual(snapshot.statistics.constraintRegions, {
    status: 'observed', value: { count: 2, scope: 'current_pcb_document' }, reason: null,
  });
  assert.deepEqual(snapshot.details.constraintRegions[0].ruleType.value, [2, 5]);
  assert.equal(snapshot.details.constraintRegions[0].regionName.value, 'keepout-1');
  assert.equal(snapshot.details.constraintRegions[0].primitiveLock.value, true);
  assert.deepEqual(snapshot.details.constraintRegions[0].polygonSource.value, ['R', 1000, 2000, 500, 300, 0, 0]);
  assert.equal(snapshot.details.constraintRegions[1].ruleType.status, 'unknown');
  assert.equal(snapshot.details.constraintRegions[1].polygonSource.status, 'unknown');
  assert.equal(snapshot.details.pouredCopperRegions[0].pourPrimitiveId.value, 'pour-1');
  assert.deepEqual(snapshot.details.pouredCopperRegions[0].fills.value.map(fill => fill.id.value), ['fill-a', 'fill-b']);
  assert.deepEqual(snapshot.details.pouredCopperRegions[0].fills.value[0].pathSource.value, [[100, 200, 'L', 300, 400]]);
  assert.equal(snapshot.details.pouredCopperRegions[0].fills.value[1].fill.value, false);
  const rows = snapshot.details.copperPrimitives;
  assert.deepEqual(rows.map(row => row.kind), ['line', 'line', 'arc', 'via', 'board_outline', 'board_outline', 'board_outline', 'board_outline', 'board_outline', 'copper_pour']);
  assert.equal(rows[0].startX.value, 10);
  assert.equal(rows[2].arcAngle.value, 45);
  assert.equal(rows[3].layer.status, 'unknown');
  assert.equal(rows[3].blindViaRule.value, null);
  assert.deepEqual(rows[4].polygonSource.value, [100, 200, 'L', 300, 400]);
  assert.equal(rows[5].polygonSource.reason, 'api_missing:getState_Polygon');
  assert.equal(rows[6].polygonSource.reason, 'polygon_source_read_failed');
  assert.equal(rows[7].polygonSource.reason, 'polygon_source_not_array');
  assert.equal(rows[8].polygonSource.reason, 'polygon_source_too_large');
  assert.equal(rows[9].pourName.value, 'GND plane');
  assert.deepEqual(rows[9].complexPolygonSource.value, [[100, 200, 'L', 300, 400], ['CIRCLE', 500, 600, 80]]);
});

test('generic PCB primitive inventory follows cursor pages and stores only identity, type, and layer', async () => {
  const api = pcbApi(-90);
  const calls = [];
  api.pcb_Primitive = { findPrimitives: async options => {
    calls.push(options);
    if (!options.cursor) return {
      items: [{ primitiveId: 'line-summary-1', type: 'Line', layerId: 1,
        net: 'private-net-name', bbox: { left: 1, right: 2, top: 3, bottom: 4 } }],
      hasMore: true, nextCursor: 'page-2', total: 2,
    };
    return { items: [{ primitiveId: 'arc-summary-1', type: 'Arc', layerId: 2 }], hasMore: false, total: 2 };
  } };

  const snapshot = await captureCurrentScope(api);

  assert.equal(snapshot.statistics.primitiveInventory.status, 'observed');
  assert.equal(snapshot.statistics.primitiveInventory.value.count, 2);
  assert.equal(snapshot.statistics.primitiveInventory.value.typeCounts.Line, 1);
  assert.equal(snapshot.statistics.primitiveInventory.value.typeCounts.Arc, 1);
  assert.deepEqual(snapshot.details.primitiveInventory, [
    { primitiveId: 'line-summary-1', type: 'Line', layerId: 1 },
    { primitiveId: 'arc-summary-1', type: 'Arc', layerId: 2 },
  ]);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0].types, calls[1].types);
  assert.equal(calls[0].limit, 200);
  assert.equal(calls[1].cursor, 'page-2');
});

test('generic PCB primitive inventory rejects repeated continuation cursors', async () => {
  const api = pcbApi(-90);
  api.pcb_Primitive = { findPrimitives: async options => options.cursor
    ? { items: [{ primitiveId: 'line-summary-2', type: 'Line', layerId: 1 }], hasMore: true, nextCursor: 'page-2' }
    : { items: [{ primitiveId: 'line-summary-1', type: 'Line', layerId: 1 }], hasMore: true, nextCursor: 'page-2' } };

  const snapshot = await captureCurrentScope(api);

  assert.equal(snapshot.statistics.primitiveInventory.status, 'unknown');
  assert.equal(snapshot.statistics.primitiveInventory.reason, 'primitive_inventory_pagination_invalid');
  assert.deepEqual(snapshot.details.primitiveInventory, []);
});

test('physical stackup preserves missing documented fields as unknown', async () => {
  const api = pcbApi(-90);
  api.pcb_Layer.getStackup = async () => ({
    totalThickness: '1.6', unit: 'mm', layers: [{
      layerId: 1, layerName: 'Top', layerType: 'SIGNAL', kind: 'copper', material: 'Copper',
      thickness: '0.035', lossTangent: '0.02', isKeepIsland: false, zIndex: 0,
    }],
  });
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.details.stackup.status, 'observed');
  assert.equal(snapshot.details.stackup.value.layers.value[0].permittivity.status, 'unknown');
  assert.equal(snapshot.details.stackup.value.layers.value[0].permittivity.reason, 'property_missing:permittivity');
  assert.equal(snapshot.statistics.physicalStackup.status, 'unknown');
  assert.equal(snapshot.statistics.physicalStackup.reason, 'stackup_fields_incomplete');
});

test('physical stackup API errors stay unknown', async () => {
  const api = pcbApi(-90);
  api.pcb_Layer.getStackup = async () => { throw new Error('beta_api_unavailable'); };
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.statistics.physicalStackup.status, 'unknown');
  assert.equal(snapshot.statistics.physicalStackup.reason, 'stackup_read_failed');
  assert.equal(snapshot.details.stackup.reason, 'stackup_read_failed');
});

test('missing PCB structure APIs stay unknown instead of assuming a standard stackup', async () => {
  const api = pcbApi(-90);
  delete api.pcb_Layer;
  delete api.pcb_PrimitiveLine;
  delete api.pcb_PrimitiveArc;
  delete api.pcb_PrimitiveVia;
  delete api.pcb_PrimitivePolyline;
  delete api.pcb_PrimitivePour;
  delete api.pcb_PrimitivePoured;
  delete api.pcb_PrimitiveRegion;
  const snapshot = await captureCurrentScope(api);
  assert.equal(snapshot.statistics.copperLayers.status, 'unknown');
  assert.equal(snapshot.statistics.physicalStackup.status, 'unknown');
  assert.equal(snapshot.statistics.physicalStackup.reason, 'api_missing:pcb_Layer.getStackup');
  assert.equal(snapshot.details.stackup.status, 'unknown');
  assert.equal(snapshot.statistics.trackPrimitives.status, 'unknown');
  assert.equal(snapshot.statistics.vias.status, 'unknown');
  assert.equal(snapshot.statistics.boardOutlines.status, 'unknown');
  assert.equal(snapshot.statistics.copperPours.status, 'unknown');
  assert.deepEqual(snapshot.statistics.pouredCopperRegions, {
    status: 'unknown', value: null, reason: 'api_missing:pcb_PrimitivePoured.getAll',
  });
  assert.deepEqual(snapshot.statistics.constraintRegions, {
    status: 'unknown', value: null, reason: 'api_missing:pcb_PrimitiveRegion.getAll',
  });
  assert.deepEqual(snapshot.details.pouredCopperRegions, []);
  assert.deepEqual(snapshot.details.constraintRegions, []);
});
