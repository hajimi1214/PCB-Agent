const unknown = reason => ({ status: 'unknown', value: null, reason });
const observed = value => ({ status: 'observed', value, reason: null });
const unsupported = reason => ({ status: 'unsupported', value: null, reason });
const PCB_PRIMITIVE_TYPES = Object.freeze([
  'Arc', 'Component', 'Pad', 'ComponentPad', 'Polyline', 'Pour', 'Fill', 'Region',
  'Line', 'Via', 'Dimension', 'Image', 'Object', 'Poured', 'String', 'Attribute',
]);
const MAX_PRIMITIVE_INVENTORY_ROWS = 100000;
const MAX_PRIMITIVE_INVENTORY_PAGES = 500;
const MAX_DIFFERENTIAL_PAIR_ROWS = 4096;
const MAX_DIFFERENTIAL_PAIR_STRING_LENGTH = 256;
const MAX_NET_CLASS_ROWS = 256;
const MAX_NET_CLASS_MEMBERS = 8192;
const MAX_NET_RULE_CLASS_ROWS = 256;
const MAX_NET_RULE_NET_ROWS = 8192;
const MAX_NET_RULE_MEMBERS = 8192;
const MAX_NET_RULE_FIELDS = 64;
const MAX_NET_RULE_FIELD_NAME_LENGTH = 128;
const MAX_NET_RULE_NAME_LENGTH = 256;
const NET_RULE_FIELDS = Object.freeze([
  ['safe_spacing', 'Safe Spacing'],
  ['track', 'Track'],
  ['via_size', 'Via Size'],
  ['copper_zone', 'Copper Zone'],
  ['plane_zone', 'Plane Zone'],
  ['blind_buried_via', 'Blind/Buried Via'],
  ['net_length_range', 'Net Length Range'],
  ['solder_mask_expansion', 'Solder Mask Expansion'],
  ['paste_mask_expansion', 'Paste Mask Expansion'],
]);
const NET_RULE_FIELD_LABELS = new Set(NET_RULE_FIELDS.map(([, label]) => label));
function normalizeRuleLength(value, unit) {
  let raw = value;
  let rawUnit = unit;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    raw = value.value ?? value.defaultValue ?? value.default;
    rawUnit = value.unit ?? unit;
  }
  if (typeof raw !== 'number' && typeof raw !== 'string' || raw === '' || !Number.isFinite(Number(raw))) {
    return null;
  }
  const numeric = Number(raw);
  if (!Number.isFinite(numeric)) return null;
  if (rawUnit === 'mm') return numeric;
  if (rawUnit === 'mil') return numeric * 0.0254;
  if (rawUnit === 'um') return numeric * 0.001;
  if (rawUnit === 'inch') return numeric * 25.4;
  return null;
}

function decimalRuleText(value) {
  if (!Number.isFinite(value) || value < 0) return null;
  const text = value.toFixed(12).replace(/0+$/, '').replace(/\.$/, '');
  return text || '0';
}

function resolveRuleConfigEntry(config, groupName, category, name) {
  const group = config?.[groupName]?.[category];
  if (!group || typeof group !== 'object' || Array.isArray(group) ||
    !Object.hasOwn(group, name) || !group[name] || typeof group[name] !== 'object') return null;
  return group[name];
}

function resolveTrackRule(config, name) {
  const entry = resolveRuleConfigEntry(config, 'Physics', 'Track', name);
  const data = entry?.form?.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    return { valid: false, reason: 'net_rule_numeric_track_layer_data_unavailable' };
  }
  const rows = Object.values(data);
  if (!rows.length) return { valid: false, reason: 'net_rule_numeric_track_layer_data_unavailable' };
  const values = rows.map(row => normalizeRuleLength(
    row?.defaultValue ?? row?.value ?? row?.default, row?.unit ?? entry.unit,
  ));
  if (values.some(value => value === null || value <= 0)) {
    return { valid: false, reason: 'net_rule_numeric_track_layer_value_unknown' };
  }
  const selectedWidth = Math.max(...values);
  const bounds = key => rows.flatMap(row => row?.[key] === undefined ? [] : [
    normalizeRuleLength(row[key], row?.unit ?? entry.unit),
  ]);
  const minimums = bounds('minValue');
  const maximums = bounds('maxValue');
  if (values.some(value => value !== selectedWidth) && rows.some((row, index) =>
      values[index] !== selectedWidth && (row?.minValue === undefined || row?.maxValue === undefined))) {
    return { valid: false, reason: 'net_rule_numeric_track_layer_bounds_incomplete' };
  }
  if (minimums.some(value => value === null || selectedWidth < value) ||
      maximums.some(value => value === null || selectedWidth > value)) {
    return { valid: false, reason: 'net_rule_numeric_track_layer_bounds_incompatible' };
  }
  return { valid: true, value: decimalRuleText(selectedWidth),
    selection: values.every(value => value === selectedWidth)
      ? 'configured_default_common_to_all_layers'
      : 'maximum_layer_default_within_all_layer_bounds' };
}

function resolveViaRule(config, name) {
  const entry = resolveRuleConfigEntry(config, 'Physics', 'Via Size', name);
  const form = entry?.form;
  const diameterValue = form?.viaOuterdiameterDefault ?? form?.outerDiameterDefault ?? form?.defaultValue;
  const diameter = normalizeRuleLength(diameterValue, form?.unit ?? entry?.unit);
  if (diameter === null || diameter <= 0) return null;
  const drillValue = form?.viaInnerdiameterDefault ?? form?.innerDiameterDefault;
  const drill = normalizeRuleLength(drillValue, form?.unit ?? entry?.unit);
  return {
    diameter_mm: decimalRuleText(diameter),
    drill_mm: drill !== null && drill > 0 && drill < diameter ? decimalRuleText(drill) : null,
  };
}

function resolveSafeSpacingRule(config, name, expectedCopperLayerIds) {
  const entry = resolveRuleConfigEntry(config, 'Spacing', 'Safe Spacing', name);
  const rowNames = entry?.column;
  const columnNames = entry?.row;
  const tables = entry?.tables;
  const ruleCategoryNames = ['Track', 'SMD Pad', 'TH Pad', 'SMD Test Point', 'TH Test Point', 'Via',
    'Fill Region/Teardrop', 'Copper/Plane Zone', 'Slot Region', 'Line', 'Text/Image', 'Board Outline', 'Hole'];
  const conductorNames = ruleCategoryNames.filter(name => name !== 'Board Outline');
  if (!Array.isArray(rowNames) || !Array.isArray(columnNames) || !tables || typeof tables !== 'object' ||
    Array.isArray(tables) || ![0, 1].includes(entry.status) || rowNames.length !== columnNames.length ||
    rowNames.some((name, index) => name !== columnNames[index]) || new Set(rowNames).size !== rowNames.length ||
    rowNames.some(name => !ruleCategoryNames.includes(name)) ||
    rowNames.filter(name => name === 'Board Outline').length > 1 ||
    conductorNames.some(name => rowNames.filter(label => label === name).length !== 1)) return null;
  const trackRow = rowNames.indexOf('Track');
  const viaRow = rowNames.indexOf('Via');
  if (trackRow < 0 || viaRow < 0 ||
    rowNames.lastIndexOf('Track') !== trackRow || rowNames.lastIndexOf('Via') !== viaRow ||
    conductorNames.some(name => rowNames.filter(label => label === name).length !== 1 ||
      columnNames.filter(label => label === name).length !== 1)) return null;
  let tableRows;
  if (entry.status === 1) {
    if (!Array.isArray(expectedCopperLayerIds) || !expectedCopperLayerIds.length ||
        expectedCopperLayerIds.some(id => typeof id !== 'string' || !id) ||
        new Set(expectedCopperLayerIds).size !== expectedCopperLayerIds.length ||
        expectedCopperLayerIds.some(id => !Object.hasOwn(tables, id))) return null;
    tableRows = expectedCopperLayerIds.map(id => tables[id]);
  } else {
    tableRows = [tables['1']];
  }
  if (!tableRows.length || tableRows.some(table => !table || typeof table !== 'object' ||
    !Array.isArray(table.content))) return null;
  const cell = (content, first, second) => {
    const row = Math.max(first.row, second.row);
    const column = Math.min(first.column, second.column);
    const values = content[row];
    if (!Array.isArray(values) || column >= values.length) return null;
    const numeric = normalizeRuleLength(values[column], entry.unit);
    return numeric === null ? null : decimalRuleText(numeric);
  };
  const resolveMaximum = (firstName, secondNames) => {
    const pairs = secondNames.map(name => ({
      row: rowNames.indexOf(firstName), column: columnNames.indexOf(firstName),
      otherRow: rowNames.indexOf(name), otherColumn: columnNames.indexOf(name),
    }));
    const values = [];
    for (const table of tableRows) {
      for (const pair of pairs) {
        const value = cell(table.content, pair, { row: pair.otherRow, column: pair.otherColumn });
        if (value === null) return null;
        values.push(value);
      }
    }
    if (!values.length) return null;
    return decimalRuleText(Math.max(...values.map(Number)));
  };
  return {
    trackConductor: resolveMaximum('Track', conductorNames),
    viaConductor: resolveMaximum('Via', conductorNames),
    boardFrame: rowNames.filter(name => name === 'Board Outline').length === 1
      ? resolveMaximum('Board Outline', conductorNames) : null,
  };
}

function resolveNetRuleName(config, groupName, category, selection, parentSelection = null) {
  if (selection?.status !== 'observed' || !selection.value ||
    !['configured', 'default', 'unset'].includes(selection.value.kind)) return null;
  if (selection.value.kind === 'configured' && typeof selection.value.name === 'string') {
    return selection.value.name;
  }
  if (parentSelection?.status !== null && parentSelection?.status !== undefined) {
    if (parentSelection.status !== 'observed' || !parentSelection.value ||
      !['configured', 'default', 'unset'].includes(parentSelection.value.kind)) return null;
    if (parentSelection.value.kind === 'configured' && typeof parentSelection.value.name === 'string') {
      return parentSelection.value.name;
    }
  }
  if (!['default', 'unset'].includes(selection.value.kind)) return null;
  const group = config?.[groupName]?.[category];
  if (!group || typeof group !== 'object' || Array.isArray(group)) return null;
  const defaults = Object.entries(group).filter(([, rule]) => rule?.isSetDefault === true)
    .map(([name]) => name);
  return defaults.length === 1 ? defaults[0] : null;
}

function resolveNamedRoutingRuleFacts(config, records, netNames, expectedCopperLayerIds) {
  const facts = {
    trace_width_mm: unknown('net_rule_numeric_track_not_resolved'),
    clearance_mm: unknown('net_rule_numeric_safe_spacing_track_track_not_resolved'),
    via_diameter_mm: unknown('net_rule_numeric_via_not_resolved'),
    via_clearance_mm: unknown('net_rule_numeric_safe_spacing_via_track_not_resolved'),
    via_drill_mm: unknown('net_rule_numeric_via_drill_not_resolved'),
    edge_clearance_mm: unknown('net_rule_numeric_safe_spacing_board_frame_not_resolved'),
    per_net: {},
  };
  if (!config || typeof config !== 'object' || !Array.isArray(records) ||
    !Array.isArray(netNames) || !netNames.length || netNames.some(name => typeof name !== 'string' || !name) ||
    new Set(netNames).size !== netNames.length) return facts;
  const assignments = records.flatMap(record => record.type === 'net'
    ? [{ name: record.name, fields: record.fields, parentFields: null }]
    : record.type === 'netClass' && Array.isArray(record.sub)
      ? record.sub.map(member => ({ name: member.name, fields: member.fields, parentFields: record.fields })) : []);
  const assignmentNames = assignments.map(assignment => assignment.name);
  const capturedNetNames = new Set(netNames);
  if (assignmentNames.length !== netNames.length || new Set(assignmentNames).size !== assignmentNames.length ||
    assignmentNames.some(name => !capturedNetNames.has(name))) {
    facts.trace_width_mm = unknown('net_rule_numeric_net_coverage_incomplete');
    facts.via_diameter_mm = unknown('net_rule_numeric_net_coverage_incomplete');
    return facts;
  }
  const resolveEffectiveValues = (fieldName, groupName, category, resolveRule, label,
    selectedAssignments = assignments) => {
    const ruleNames = [];
    for (const assignment of selectedAssignments) {
      const name = resolveNetRuleName(config, groupName, category, assignment.fields?.[fieldName],
        assignment.parentFields?.[fieldName]);
      if (!name) {
        return { value: null, reason: `net_rule_numeric_${label}_default_or_unset` };
      }
      ruleNames.push(name);
    }
    const values = ruleNames.map(resolveRule);
    const unresolved = values.find(value => value === null || value?.valid === false);
    if (unresolved) {
      return { value: null, reason: unresolved?.reason || `net_rule_numeric_${label}_rule_not_resolved` };
    }
    const resolvedValues = values.map(value => value?.valid === true ? value.value : value);
    const identities = resolvedValues.map(value => value && typeof value === 'object' ? JSON.stringify(value) : value);
    if (identities.some(value => value !== identities[0])) {
      return { value: null, reason: `net_rule_numeric_${label}_conflict` };
    }
    return { value: resolvedValues[0], sources: [...new Set(ruleNames)],
      selection: values.some(value => value?.selection === 'maximum_layer_default_within_all_layer_bounds')
        ? 'maximum_layer_default_within_all_layer_bounds' : 'configured_default_common_to_all_layers' };
  };
  const track = resolveEffectiveValues('track', 'Physics', 'Track',
    name => resolveTrackRule(config, name), 'track');
  const via = resolveEffectiveValues('via_size', 'Physics', 'Via Size',
    name => resolveViaRule(config, name)?.diameter_mm ?? null, 'via');
  const viaDrill = resolveEffectiveValues('via_size', 'Physics', 'Via Size',
    name => resolveViaRule(config, name)?.drill_mm ?? null, 'via_drill');
  const safeSpacing = resolveEffectiveValues('safe_spacing', 'Spacing', 'Safe Spacing',
    name => resolveSafeSpacingRule(config, name, expectedCopperLayerIds), 'safe_spacing');
  const edgeClearanceRows = assignments.map(assignment => {
    const name = resolveNetRuleName(config, 'Spacing', 'Safe Spacing', assignment.fields?.safe_spacing,
      assignment.parentFields?.safe_spacing);
    if (!name) return { reason: 'net_rule_numeric_safe_spacing_default_or_unset' };
    const spacing = resolveSafeSpacingRule(config, name, expectedCopperLayerIds);
    if (!spacing) return { reason: 'net_rule_numeric_safe_spacing_rule_not_resolved' };
    if (spacing.boardFrame === null) return { reason: 'net_rule_numeric_safe_spacing_board_frame_incomplete' };
    return { name, value: spacing.boardFrame };
  });
  const unresolvedEdgeClearance = edgeClearanceRows.find(row => row.value === undefined);
  const edgeClearance = unresolvedEdgeClearance
    ? { value: null, reason: unresolvedEdgeClearance.reason }
    : { value: decimalRuleText(Math.max(...edgeClearanceRows.map(row => Number(row.value)))),
      sources: [...new Set(edgeClearanceRows.map(row => row.name))] };
  if (track.value !== null) {
    facts.trace_width_mm = observed({ value: track.value, sources: track.sources, unit: 'mm',
      conversion: 'explicit_api_unit_normalized', selection: track.selection });
  } else {
    facts.trace_width_mm = unknown(track.reason);
  }
  if (via.value !== null) {
    facts.via_diameter_mm = observed({ value: via.value, sources: via.sources, unit: 'mm',
      conversion: 'explicit_api_unit_normalized' });
  } else {
    facts.via_diameter_mm = unknown(via.reason);
  }
  facts.via_drill_mm = viaDrill.value !== null
    ? observed({ value: viaDrill.value, sources: viaDrill.sources, unit: 'mm',
      conversion: 'explicit_api_unit_normalized' })
    : unknown(viaDrill.reason);
  if (safeSpacing.value !== null) {
    facts.clearance_mm = safeSpacing.value.trackConductor !== null
      ? observed({ value: safeSpacing.value.trackConductor, sources: safeSpacing.sources, unit: 'mm',
        conversion: 'explicit_api_unit_normalized', pair: 'Track-all_conductor_categories_max' })
      : unknown('net_rule_numeric_safe_spacing_track_conductor_incomplete');
    facts.via_clearance_mm = safeSpacing.value.viaConductor !== null
      ? observed({ value: safeSpacing.value.viaConductor, sources: safeSpacing.sources, unit: 'mm',
        conversion: 'explicit_api_unit_normalized', pair: 'Via-all_conductor_categories_max' })
      : unknown('net_rule_numeric_safe_spacing_via_conductor_incomplete');
  } else {
    facts.clearance_mm = unknown(safeSpacing.reason);
    facts.via_clearance_mm = unknown(safeSpacing.reason);
  }
  facts.edge_clearance_mm = edgeClearance.value !== null
    ? observed({ value: edgeClearance.value, sources: edgeClearance.sources, unit: 'mm',
      conversion: 'explicit_api_unit_normalized', pair: 'Board Outline-all_conductor_categories_max' })
    : unknown(edgeClearance.reason);
  for (const assignment of assignments) {
    const netTrack = resolveEffectiveValues('track', 'Physics', 'Track',
      name => resolveTrackRule(config, name), 'track', [assignment]);
    const netVia = resolveEffectiveValues('via_size', 'Physics', 'Via Size',
      name => resolveViaRule(config, name), 'via', [assignment]);
    const netSafeSpacing = resolveEffectiveValues('safe_spacing', 'Spacing', 'Safe Spacing',
      name => resolveSafeSpacingRule(config, name, expectedCopperLayerIds), 'safe_spacing', [assignment]);
    facts.per_net[assignment.name] = {
      trace_width_mm: netTrack.value !== null
        ? observed({ value: netTrack.value, sources: netTrack.sources, unit: 'mm',
          conversion: 'explicit_api_unit_normalized', selection: netTrack.selection }) : unknown(netTrack.reason),
      clearance_mm: netSafeSpacing.value && netSafeSpacing.value.trackConductor !== null
        ? observed({ value: netSafeSpacing.value.trackConductor, sources: netSafeSpacing.sources, unit: 'mm',
          conversion: 'explicit_api_unit_normalized', pair: 'Track-all_conductor_categories_max' })
        : unknown(netSafeSpacing.reason || 'net_rule_numeric_safe_spacing_track_conductor_incomplete'),
      via_diameter_mm: netVia.value?.diameter_mm !== null && netVia.value?.diameter_mm !== undefined
        ? observed({ value: netVia.value.diameter_mm, sources: netVia.sources, unit: 'mm',
          conversion: 'explicit_api_unit_normalized' }) : unknown(netVia.reason),
      via_drill_mm: netVia.value?.drill_mm !== null && netVia.value?.drill_mm !== undefined
        ? observed({ value: netVia.value.drill_mm, sources: netVia.sources, unit: 'mm',
          conversion: 'explicit_api_unit_normalized' })
        : unknown('net_rule_numeric_via_drill_not_resolved'),
      via_clearance_mm: netSafeSpacing.value && netSafeSpacing.value.viaConductor !== null
        ? observed({ value: netSafeSpacing.value.viaConductor, sources: netSafeSpacing.sources, unit: 'mm',
          conversion: 'explicit_api_unit_normalized', pair: 'Via-all_conductor_categories_max' })
        : unknown(netSafeSpacing.reason || 'net_rule_numeric_safe_spacing_via_conductor_incomplete'),
    };
  }
  return facts;
}

function read(object, getter) {
  if (!object || typeof object[getter] !== 'function') return unknown(`api_missing:${getter}`);
  try {
    const value = object[getter]();
    return value === undefined ? unknown(`value_undefined:${getter}`) : observed(value);
  } catch {
    return unknown(`getter_failed:${getter}`);
  }
}

function readPlain(object, property) {
  if (!object || !Object.hasOwn(object, property)) return unknown(`property_missing:${property}`);
  const value = object[property];
  if (value === undefined) return unknown(`value_undefined:${property}`);
  return observed(value);
}

function isDenseArray(values) {
  if (!Array.isArray(values)) return false;
  for (let index = 0; index < values.length; index += 1) {
    if (!Object.prototype.hasOwnProperty.call(values, index)) return false;
  }
  return true;
}

function isBoundedNonEmptyStringArray(values, maximumLength) {
  return isDenseArray(values) && values.every(value =>
    typeof value === 'string' && value.length > 0 && value.length <= maximumLength);
}

function normalizeNetRuleFields(record, reservedFields) {
  const ruleFieldNames = Object.keys(record).filter(fieldName => !reservedFields.has(fieldName));
  if (ruleFieldNames.length > MAX_NET_RULE_FIELDS ||
    ruleFieldNames.some(fieldName => !fieldName || fieldName.length > MAX_NET_RULE_FIELD_NAME_LENGTH)) {
    throw new Error('net_rule_field_limit_exceeded');
  }
  const fields = Object.fromEntries(NET_RULE_FIELDS.map(([fieldId, fieldName]) => {
    if (!Object.hasOwn(record, fieldName)) return [fieldId, unknown('rule_field_not_returned')];
    const value = record[fieldName];
    if (value === null) return [fieldId, observed({ kind: 'unset', name: null })];
    if (typeof value !== 'string' || !value || value.length > MAX_NET_RULE_NAME_LENGTH) {
      return [fieldId, unsupported('rule_field_value_unsupported')];
    }
    return [fieldId, observed(value === 'default'
      ? { kind: 'default', name: null }
      : { kind: 'configured', name: value })];
  }));
  const unrecognizedFieldNames = ruleFieldNames.filter(fieldName => !NET_RULE_FIELD_LABELS.has(fieldName));
  const unsupportedFieldCount = Object.values(fields).filter(field => field.status === 'unsupported').length;
  return { fields, unrecognizedFieldNames, unsupportedFieldCount };
}

function normalizeNetRuleEntry(entry, sourceIndex) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry) ||
    Object.hasOwn(entry, 'type') && entry.type !== 'net') {
    throw new Error('invalid_net_rule_entry');
  }
  if (typeof entry.name !== 'string' || !entry.name || entry.name.length > MAX_NET_RULE_NAME_LENGTH ||
    Object.hasOwn(entry, 'sub')) {
    throw new Error('invalid_net_rule_entry');
  }
  const normalized = normalizeNetRuleFields(entry, new Set(['name', 'type']));
  return { sourceIndex, name: entry.name, fields: normalized.fields,
    unrecognizedFieldNames: normalized.unrecognizedFieldNames, unsupportedFieldCount: normalized.unsupportedFieldCount };
}

function normalizeNetRuleRecord(record, sourceIndex) {
  if (!record || typeof record !== 'object' || Array.isArray(record) ||
    typeof record.name !== 'string' || !record.name || record.name.length > MAX_NET_RULE_NAME_LENGTH) {
    throw new Error('invalid_net_rule_record');
  }
  if (record.type === 'net') {
    if (Object.hasOwn(record, 'sub')) throw new Error('invalid_net_rule_record');
    const normalized = normalizeNetRuleFields(record, new Set(['type', 'name']));
    return { sourceIndex, type: 'net', name: record.name, fields: normalized.fields, sub: [],
      unrecognizedFieldNames: normalized.unrecognizedFieldNames, unsupportedFieldCount: normalized.unsupportedFieldCount,
      memberCount: 0 };
  }
  if (record.type !== 'netClass' || !Array.isArray(record.sub) || !isDenseArray(record.sub) ||
    record.sub.length > MAX_NET_RULE_MEMBERS) {
    throw new Error('invalid_net_rule_record');
  }
  const normalized = normalizeNetRuleFields(record, new Set(['type', 'name', 'sub']));
  const sub = record.sub.map((entry, index) => normalizeNetRuleEntry(entry, index));
  const names = sub.map(entry => entry.name);
  if (new Set(names).size !== names.length) throw new Error('duplicate_net_rule_member');
  return { sourceIndex, type: 'netClass', name: record.name, fields: normalized.fields, sub,
    unrecognizedFieldNames: [...normalized.unrecognizedFieldNames, ...sub.flatMap(entry => entry.unrecognizedFieldNames)],
    unsupportedFieldCount: normalized.unsupportedFieldCount + sub.reduce((count, entry) => count + entry.unsupportedFieldCount, 0),
    memberCount: sub.length };
}

function readFootprintGeometryField(pad, property, type) {
  const field = readPlain(pad, property);
  if (field.status !== 'observed') return field;
  const value = field.value;
  if (type === 'number' && Number.isFinite(value) || type === 'boolean' && typeof value === 'boolean' ||
    type === 'string' && typeof value === 'string' && value.length > 0) return field;
  return unknown(`value_invalid:footprint_pad.${property}`);
}

function readFootprintHoleType(pad) {
  if (!Object.hasOwn(pad, 'holeType') || pad.holeType === undefined || pad.holeType === null) return observed(null);
  return readFootprintGeometryField(pad, 'holeType', 'string');
}

function readFootprintSlotSize(pad) {
  const slotSize = readPlain(pad, 'slotSize');
  if (slotSize.status !== 'observed') return slotSize;
  const value = slotSize.value;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !Number.isFinite(value.length) || !Number.isFinite(value.width)) {
    return unknown('value_invalid:footprint_pad.slotSize');
  }
  return observed({ length: value.length, width: value.width });
}

function readFootprintPadBounds(pad) {
  // The bbox type describes PCB-frame coordinates while pad x/y are footprint-local; preserve it separately until that frame is verified.
  const bounds = readPlain(pad, 'bbox');
  if (bounds.status !== 'observed') return bounds;
  const value = bounds.value;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !['minX', 'minY', 'maxX', 'maxY'].every(key => Number.isFinite(value[key])) ||
    value.minX > value.maxX || value.minY > value.maxY) {
    return unknown('value_invalid:footprint_pad.bbox');
  }
  return observed({ minX: value.minX, minY: value.minY, maxX: value.maxX, maxY: value.maxY });
}

function readFootprintBounds(geometry, property) {
  const bounds = readPlain(geometry, property);
  if (bounds.status !== 'observed') return bounds;
  const value = bounds.value;
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
    !['minX', 'minY', 'maxX', 'maxY'].every(key => Number.isFinite(value[key])) ||
    value.minX > value.maxX || value.minY > value.maxY) {
    return unknown(`value_invalid:footprint_geometry.${property}`);
  }
  return observed({ minX: value.minX, minY: value.minY, maxX: value.maxX, maxY: value.maxY });
}

function footprintGeometryPad(pad) {
  if (!pad || typeof pad !== 'object' || Array.isArray(pad)) {
    return { padId: unknown('footprint_pad_entry_invalid') };
  }
  const layerIds = readPlain(pad, 'layerIds');
  const holeType = readFootprintHoleType(pad);
  const validHoleTypes = new Set(['ROUND', 'RECT', 'SLOT', 'ROUND_RECT', 'HEXAGON', 'OCTAGON']);
  return {
    padId: readFootprintGeometryField(pad, 'padId', 'string'),
    padNumber: readFootprintGeometryField(pad, 'padNumber', 'string'),
    shape: readFootprintGeometryField(pad, 'shape', 'string'),
    type: readFootprintGeometryField(pad, 'type', 'string'),
    plated: readFootprintGeometryField(pad, 'plated', 'boolean'),
    x: readFootprintGeometryField(pad, 'x', 'number'),
    y: readFootprintGeometryField(pad, 'y', 'number'),
    rotation: readFootprintGeometryField(pad, 'rotation', 'number'),
    width: readFootprintGeometryField(pad, 'width', 'number'),
    height: readFootprintGeometryField(pad, 'height', 'number'),
    bbox: readFootprintPadBounds(pad),
    layerIds: layerIds.status === 'observed' && Array.isArray(layerIds.value) &&
      layerIds.value.every(id => Number.isSafeInteger(id)) ? layerIds : unknown('footprint_pad_layer_ids_invalid'),
    holeType: holeType.status === 'observed' && (holeType.value === null || validHoleTypes.has(holeType.value))
      ? holeType : unknown(holeType.status === 'observed' ? 'footprint_pad_hole_type_invalid' : holeType.reason),
    holeDiameter: readFootprintGeometryField(pad, 'holeDiameter', 'number'),
    slotSize: readFootprintSlotSize(pad),
  };
}

async function captureFootprintGeometries(api, components) {
  const footprints = new Map();
  for (const capturedComponent of components) {
    const uuid = capturedComponent?.footprintUuid;
    const libraryUuid = capturedComponent?.footprintLibraryUuid;
    if (uuid.status !== 'observed' || !uuid.value || libraryUuid.status !== 'observed' || !libraryUuid.value) continue;
    const key = JSON.stringify([libraryUuid.value, uuid.value]);
    if (!footprints.has(key)) footprints.set(key, {
      uuid,
      libraryUuid,
      geometry: unknown(!hasApi(api, 'lib_Footprint', 'getGeometry')
        ? 'api_missing:lib_Footprint.getGeometry' : 'footprint_geometry_not_read'),
    });
  }
  for (const footprint of footprints.values()) {
    if (!hasApi(api, 'lib_Footprint', 'getGeometry')) continue;
    try {
      const geometry = await api.lib_Footprint.getGeometry(footprint.uuid.value, footprint.libraryUuid.value);
      if (geometry === undefined) {
        footprint.geometry = unknown('footprint_geometry_unavailable');
        continue;
      }
      const returnedUuid = readFootprintGeometryField(geometry, 'uuid', 'string');
      if (returnedUuid.status !== 'observed' || returnedUuid.value !== footprint.uuid.value) {
        footprint.geometry = unknown('footprint_geometry_identity_mismatch_or_invalid');
        continue;
      }
      const padRows = readPlain(geometry, 'pads');
      if (padRows.status !== 'observed' || !Array.isArray(padRows.value)) {
        footprint.geometry = unknown('footprint_pad_geometry_invalid');
        continue;
      }
      footprint.geometry = observed({
        uuid: returnedUuid,
        fullBBox: readFootprintBounds(geometry, 'fullBBox'),
        pads: observed(padRows.value.map(footprintGeometryPad)),
      });
    } catch {
      footprint.geometry = unknown('footprint_geometry_read_failed');
    }
  }
  return [...footprints.values()];
}

function readLibraryIdentity(component, getter, prefix) {
  const identity = read(component, getter);
  const fields = [['Uuid', 'uuid'], ['LibraryUuid', 'libraryUuid'], ['Name', 'name']];
  return Object.fromEntries(fields.map(([suffix, key]) => {
    const fieldName = `${prefix}${suffix}`;
    if (identity.status !== 'observed') return [fieldName, unknown(identity.reason)];
    const value = identity.value;
    if (!value || typeof value !== 'object' || Array.isArray(value) || !Object.hasOwn(value, key)) {
      return [fieldName, unknown(`value_missing:${getter}.${key}`)];
    }
    if (typeof value[key] !== 'string') return [fieldName, unknown(`value_invalid:${getter}.${key}`)];
    return [fieldName, observed(value[key])];
  }));
}

function hasApi(api, group, method) {
  return typeof api?.[group]?.[method] === 'function';
}

function normalizeDifferentialPairs(value) {
  let entries;
  try {
    if (Array.isArray(value)) {
      if (value.length > MAX_DIFFERENTIAL_PAIR_ROWS) {
        return { rows: [], reason: 'differential_pair_inventory_exceeds_limit' };
      }
      entries = Array.from({ length: value.length }, (_, index) =>
        Object.hasOwn(value, index) ? value[index] : undefined);
    } else if (value && typeof value === 'object') {
      if (['name', 'positiveNet', 'negativeNet'].some(key => Object.hasOwn(value, key))) {
        entries = [value];
      } else {
        const keys = Object.keys(value);
        if (keys.length > MAX_DIFFERENTIAL_PAIR_ROWS) {
          return { rows: [], reason: 'differential_pair_inventory_exceeds_limit' };
        }
        entries = keys.map(key => value[key]);
      }
    } else {
      return { rows: [], reason: 'differential_pair_inventory_invalid' };
    }
  } catch {
    return { rows: [], reason: 'differential_pair_inventory_invalid' };
  }

  const rows = [];
  const names = new Set();
  const pairs = new Set();
  const nets = new Set();
  let reason = null;
  for (const entry of entries) {
    try {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        reason ??= 'differential_pair_inventory_invalid';
        continue;
      }
      const { name, positiveNet, negativeNet } = entry;
      const validString = item => typeof item === 'string' && item.trim().length > 0 &&
        item.length <= MAX_DIFFERENTIAL_PAIR_STRING_LENGTH;
      if (!validString(name) || !validString(positiveNet) || !validString(negativeNet) ||
        positiveNet === negativeNet) {
        reason ??= 'differential_pair_inventory_invalid';
        continue;
      }
      const pairKey = JSON.stringify([positiveNet, negativeNet].sort());
      if (names.has(name) || pairs.has(pairKey) || nets.has(positiveNet) || nets.has(negativeNet)) {
        reason ??= 'differential_pair_inventory_duplicate';
        continue;
      }
      names.add(name);
      pairs.add(pairKey);
      nets.add(positiveNet);
      nets.add(negativeNet);
      rows.push({ name, positiveNet, negativeNet });
    } catch {
      reason ??= 'differential_pair_inventory_invalid';
    }
  }
  return { rows, reason };
}

function failure(reason, project = unknown(reason), document = unknown(reason)) {
  const field = unknown(reason);
  return {
    status: 'unavailable',
    project,
    currentDocument: document,
    board: field,
    boardInventory: field,
    statistics: {
      components: { ...field, scope: 'current_document' },
      logicalPins: { ...field, scope: 'current_document' },
      physicalPads: { ...field, scope: 'current_document' },
      nets: { ...field, scope: 'current_document' },
      copperLayers: { ...field, scope: 'current_document' },
      trackPrimitives: { ...field, scope: 'current_document' },
      vias: { ...field, scope: 'current_document' },
      boardOutlines: { ...field, scope: 'current_document' },
      copperPours: { ...field, scope: 'current_document' },
      pouredCopperRegions: { ...field, scope: 'current_document' },
      constraintRegions: { ...field, scope: 'current_document' },
      primitiveInventory: { ...field, scope: 'current_document' },
      physicalStackup: { ...field },
      differentialPairs: { ...field, scope: 'current_document' },
      netRules: { ...field, scope: 'current_document' },
    },
    details: { components: [], pins: [], pads: [], footprints: [], nets: [], netRules: [], layers: [], stackup: unknown(reason),
      copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [], primitiveInventory: [], differentialPairs: [],
      boardInventory: field },
    diagnostics: [reason],
  };
}

function isRecord(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

async function capturePrimitiveInventory(api) {
  if (!hasApi(api, 'pcb_Primitive', 'findPrimitives')) {
    return { statistic: unknown('api_missing:pcb_Primitive.findPrimitives'), rows: [] };
  }
  const rows = [];
  const primitiveIds = new Set();
  const seenCursors = new Set();
  let cursor;
  let declaredTotal;
  try {
    for (let pageIndex = 0; pageIndex < MAX_PRIMITIVE_INVENTORY_PAGES; pageIndex += 1) {
      const options = { types: PCB_PRIMITIVE_TYPES, limit: 200 };
      if (cursor !== undefined) options.cursor = cursor;
      const page = await api.pcb_Primitive.findPrimitives(options);
      if (!isRecord(page) || !Array.isArray(page.items) || typeof page.hasMore !== 'boolean' ||
        page.items.length > 200 || (page.total !== undefined &&
          (!Number.isSafeInteger(page.total) || page.total < 0))) {
        throw new Error('primitive_inventory_page_invalid');
      }
      if (page.total !== undefined) {
        if (declaredTotal !== undefined && declaredTotal !== page.total) {
          throw new Error('primitive_inventory_total_changed');
        }
        declaredTotal = page.total;
      }
      for (const item of page.items) {
        if (!isRecord(item) || typeof item.primitiveId !== 'string' || !item.primitiveId ||
          !PCB_PRIMITIVE_TYPES.includes(item.type) || !Number.isSafeInteger(item.layerId) || item.layerId < 0 ||
          primitiveIds.has(item.primitiveId) || rows.length >= MAX_PRIMITIVE_INVENTORY_ROWS) {
          throw new Error('primitive_inventory_item_invalid_or_ambiguous');
        }
        primitiveIds.add(item.primitiveId);
        rows.push({ primitiveId: item.primitiveId, type: item.type, layerId: item.layerId });
      }
      if (!page.hasMore) {
        if (page.nextCursor !== undefined || (declaredTotal !== undefined && declaredTotal !== rows.length)) {
          throw new Error('primitive_inventory_termination_mismatch');
        }
        const typeCounts = Object.fromEntries(PCB_PRIMITIVE_TYPES.map(type => [type, 0]));
        for (const row of rows) typeCounts[row.type] += 1;
        return { statistic: observed({ count: rows.length, scope: 'current_pcb_document', typeCounts }), rows };
      }
      if (!page.items.length || typeof page.nextCursor !== 'string' || !page.nextCursor ||
        seenCursors.has(page.nextCursor) || pageIndex + 1 === MAX_PRIMITIVE_INVENTORY_PAGES) {
        throw new Error('primitive_inventory_pagination_invalid');
      }
      seenCursors.add(page.nextCursor);
      cursor = page.nextCursor;
    }
  } catch (error) {
    const reason = error instanceof Error && error.message.startsWith('primitive_inventory_')
      ? error.message : 'primitive_inventory_read_failed';
    return { statistic: unknown(reason), rows: [] };
  }
  return { statistic: unknown('primitive_inventory_page_limit_exceeded'), rows: [] };
}

function nativeStringFact(value, reason) {
  return typeof value === 'string' && value.length > 0
    ? observed(value) : unknown(reason);
}

function boardDocumentMatch(projectUuid, currentDocument, board) {
  if (!isRecord(board)) return null;
  if (typeof board.parentProjectUuid === 'string' && board.parentProjectUuid !== projectUuid) return false;
  if (board.parentProjectUuid !== projectUuid) return null;
  if (currentDocument.documentType === 3) {
    if (!isRecord(board.pcb) || typeof board.pcb.uuid !== 'string' || !board.pcb.uuid) return null;
    return board.pcb.uuid === currentDocument.uuid;
  }
  if (currentDocument.documentType === 1) {
    if (!isRecord(board.schematic) || typeof board.schematic.uuid !== 'string' || !board.schematic.uuid ||
      !Array.isArray(board.schematic.page)) return null;
    let unknownPage = false;
    let matchesCurrentPage = false;
    const pageUuids = new Set();
    for (const page of board.schematic.page) {
      if (!isRecord(page) || typeof page.uuid !== 'string' || !page.uuid) unknownPage = true;
      else if (pageUuids.has(page.uuid)) unknownPage = true;
      else {
        pageUuids.add(page.uuid);
        if (page.uuid === currentDocument.uuid) matchesCurrentPage = true;
      }
    }
    if (unknownPage) return null;
    return matchesCurrentPage;
  }
  return null;
}

function capturedBoardRows(projectUuid, currentDocument, boards) {
  if (!Array.isArray(boards)) return unknown('board_inventory_invalid');
  const rows = boards.map((source, index) => {
    if (!isRecord(source)) return {
      ordinal: index + 1,
      name: unknown('board_item_invalid'),
      parentProjectUuid: unknown('board_item_invalid'),
      schematicUuid: unknown('board_item_invalid'),
      schematicPageCount: unknown('board_item_invalid'),
      schematicPageUuids: unknown('board_item_invalid'),
      schematicPageNames: unknown('board_item_invalid'),
      pcbUuid: unknown('board_item_invalid'),
      current: unknown('board_item_invalid'),
    };
    const schematic = isRecord(source.schematic) ? source.schematic : null;
    const pages = schematic && Array.isArray(schematic.page) ? schematic.page : null;
    const pageIdentitiesComplete = pages && pages.every(page => isRecord(page) &&
      typeof page.uuid === 'string' && page.uuid.length > 0) &&
      new Set(pages.map(page => page.uuid)).size === pages.length;
    return {
      ordinal: index + 1,
      name: nativeStringFact(source.name, 'board_name_not_observed'),
      parentProjectUuid: nativeStringFact(source.parentProjectUuid, 'board_project_identity_not_observed'),
      schematicUuid: nativeStringFact(schematic?.uuid, 'board_schematic_identity_not_observed'),
      schematicPageCount: pages ? observed(pages.length) : unknown('schematic_page_inventory_not_observed'),
      schematicPageUuids: pageIdentitiesComplete
        ? observed(pages.map(page => page.uuid)) : unknown('schematic_page_identity_inventory_incomplete'),
      schematicPageNames: pageIdentitiesComplete
        ? observed(pages.map(page => nativeStringFact(page.name, 'schematic_page_name_not_observed')))
        : unknown('schematic_page_identity_inventory_incomplete'),
      pcbUuid: nativeStringFact(isRecord(source.pcb) ? source.pcb.uuid : undefined,
        'board_pcb_identity_not_observed'),
      current: unknown('current_board_association_pending'),
    };
  });
  const matches = [];
  const uncertain = [];
  boards.forEach((source, index) => {
    const match = boardDocumentMatch(projectUuid, currentDocument, source);
    if (match === true) matches.push(index);
    else if (match === null) uncertain.push(index);
  });
  if (matches.length === 1 && uncertain.length === 0) {
    rows.forEach((row, index) => { row.current = observed(index === matches[0]); });
  } else if (matches.length > 1 || (matches.length === 1 && uncertain.length > 0)) {
    const ambiguous = new Set([...matches, ...uncertain]);
    rows.forEach((row, index) => {
      row.current = ambiguous.has(index) ? unknown('board_document_association_not_unique') : observed(false);
    });
  } else if (uncertain.length > 0) {
    rows.forEach((row, index) => {
      row.current = uncertain.includes(index) ? unknown('board_document_association_incomplete') : observed(false);
    });
  } else {
    rows.forEach(row => { row.current = observed(false); });
  }
  return observed(rows);
}

function boardForDocument(projectUuid, currentDocument, boards) {
  if (!Array.isArray(boards)) return { board: null, reason: 'board_inventory_invalid' };
  const matches = [];
  let uncertain = false;
  for (const board of boards) {
    const match = boardDocumentMatch(projectUuid, currentDocument, board);
    if (match === true) matches.push(board);
    else if (match === null) uncertain = true;
  }
  if (matches.length !== 1 || uncertain) return { board: null, reason: 'board_association_not_unique' };
  const board = matches[0];
  if (!isRecord(board.schematic) || !isRecord(board.pcb) ||
    typeof board.schematic.uuid !== 'string' || !board.schematic.uuid ||
    typeof board.pcb.uuid !== 'string' || !board.pcb.uuid) {
    return { board: null, reason: 'board_document_identity_missing' };
  }
  return {
    board: {
      name: observed(board.name),
      parentProjectUuid: observed(board.parentProjectUuid),
      schematicUuid: observed(board.schematic.uuid),
      pcbUuid: observed(board.pcb.uuid),
      // IDMT_BoardItem has no native Board UUID. Identity is its document relationship.
      identity: observed(`${board.parentProjectUuid}/${board.schematic.uuid}/${board.pcb.uuid}`),
    },
    reason: null,
  };
}

/** Read only the minimum identity needed before starting the full inventory capture. */
function emitCaptureProgress(onProgress, message) {
  if (typeof onProgress !== 'function') return;
  try {
    onProgress(message);
  } catch {
  }
}

export async function preflightCurrentScope(api, onProgress = null) {
  const required = [
    ['dmt_Project', 'getCurrentProjectInfo'],
    ['dmt_SelectControl', 'getCurrentDocumentInfo'],
  ];
  const missing = required.find(([group, method]) => !hasApi(api, group, method));
  if (missing) return { status: 'unavailable', diagnostics: [`api_missing:${missing[0]}.${missing[1]}`] };
  try {
    emitCaptureProgress(onProgress, '正在读取当前焦点文档…');
    const current = await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (!current || typeof current.uuid !== 'string' || !current.uuid ||
      !Number.isSafeInteger(current.documentType)) {
      return { status: 'unavailable', diagnostics: ['current_document_unavailable'] };
    }
    if (![1, 3].includes(current.documentType)) {
      return { status: 'unavailable', diagnostics: ['current_document_type_not_supported'] };
    }
    emitCaptureProgress(onProgress, '正在确认当前工程身份…');
    const projectInfo = await api.dmt_Project.getCurrentProjectInfo();
    if (!projectInfo || typeof projectInfo.uuid !== 'string' || !projectInfo.uuid) {
      return { status: 'unavailable', diagnostics: ['current_project_unavailable'] };
    }
    if (current.parentProjectUuid && current.parentProjectUuid !== projectInfo.uuid) {
      return { status: 'unavailable', diagnostics: ['current_document_project_mismatch'] };
    }
    if (current.documentType === 3 && hasApi(api, 'pcb_PrimitiveComponent', 'getAll')) {
      try {
        emitCaptureProgress(onProgress, '正在只读检查 PCB 器件清单…');
        const components = await api.pcb_PrimitiveComponent.getAll();
        if (Array.isArray(components) && components.length === 0) {
          return { status: 'unavailable', diagnostics: ['pcb_document_empty'] };
        }
        if (!Array.isArray(components)) {
          return { status: 'unavailable', diagnostics: ['component_inventory_invalid'] };
        }
        return {
          status: 'observed',
          project: { uuid: projectInfo.uuid, friendlyName: projectInfo.friendlyName ?? null, name: projectInfo.name ?? null },
          currentDocument: { uuid: current.uuid, documentType: current.documentType,
            parentProjectUuid: current.parentProjectUuid ?? null },
          pcbComponents: components,
          diagnostics: [],
        };
      } catch {
        return { status: 'unavailable', diagnostics: ['component_inventory_read_failed'] };
      }
    }
    return {
      status: 'observed',
      project: { uuid: projectInfo.uuid, friendlyName: projectInfo.friendlyName ?? null, name: projectInfo.name ?? null },
      currentDocument: { uuid: current.uuid, documentType: current.documentType,
        parentProjectUuid: current.parentProjectUuid ?? null },
      diagnostics: [],
    };
  } catch {
    return { status: 'unavailable', diagnostics: ['scope_preflight_failed'] };
  }
}

function componentRow(component) {
  return {
    primitiveId: read(component, 'getState_PrimitiveId'),
    designator: read(component, 'getState_Designator'),
    name: read(component, 'getState_Name'),
    uniqueId: read(component, 'getState_UniqueId'),
    x: read(component, 'getState_X'),
    y: read(component, 'getState_Y'),
    rotation: read(component, 'getState_Rotation'),
    mirror: read(component, 'getState_Mirror'),
    layer: read(component, 'getState_Layer'),
    primitiveLock: read(component, 'getState_PrimitiveLock'),
    componentType: read(component, 'getState_ComponentType'),
    addIntoBom: read(component, 'getState_AddIntoBom'),
    ...readLibraryIdentity(component, 'getState_Component', 'libraryComponent'),
    ...readLibraryIdentity(component, 'getState_Footprint', 'footprint'),
    manufacturer: read(component, 'getState_Manufacturer'),
    manufacturerId: read(component, 'getState_ManufacturerId'),
    supplier: read(component, 'getState_Supplier'),
    supplierId: read(component, 'getState_SupplierId'),
    otherProperty: read(component, 'getState_OtherProperty'),
  };
}

async function captureSchematic(api, projectUuid, pageUuid, schematicUuid) {
  const unavailable = reason => ({
    components: unknown(reason),
    logicalPins: unknown(reason),
    physicalPads: unknown('not_applicable_without_pcb_document'),
    nets: unknown('schematic_net_inventory_unavailable'),
    copperLayers: unknown('not_applicable_without_pcb_document'),
    trackPrimitives: unknown('not_applicable_without_pcb_document'),
    vias: unknown('not_applicable_without_pcb_document'),
    boardOutlines: unknown('not_applicable_without_pcb_document'),
    copperPours: unknown('not_applicable_without_pcb_document'),
    pouredCopperRegions: unknown('not_applicable_without_pcb_document'),
    constraintRegions: unknown('not_applicable_without_pcb_document'),
    primitiveInventory: unknown('not_applicable_without_pcb_document'),
    physicalStackup: unknown('not_applicable_without_pcb_document'),
    details: { components: [], pins: [], pads: [], nets: [], layers: [], stackup: unknown('not_applicable_without_pcb_document'), copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [], primitiveInventory: [] },
  });
  if (!hasApi(api, 'sch_PrimitiveComponent', 'getAll')) return unavailable('api_missing:sch_PrimitiveComponent.getAll');

  try {
    // `allSchematicPages=false` confines this read to the currently open page.
    const nativeComponents = await api.sch_PrimitiveComponent.getAll('part', false);
    if (!Array.isArray(nativeComponents)) return unavailable('component_inventory_invalid');

    const components = nativeComponents.map(componentRow);
    const pins = [];
    let pinInventoryComplete = true;
    let noConnectInventoryComplete = true;
    let explicitNoConnects = 0;

    for (const component of nativeComponents) {
      const owner = componentRow(component);
      if (typeof component?.getAllPins !== 'function') {
        pinInventoryComplete = false;
        noConnectInventoryComplete = false;
        continue;
      }
      let nativePins;
      try {
        nativePins = await component.getAllPins();
      } catch {
        pinInventoryComplete = false;
        noConnectInventoryComplete = false;
        continue;
      }
      if (!Array.isArray(nativePins)) {
        pinInventoryComplete = false;
        noConnectInventoryComplete = false;
        continue;
      }

      for (const nativePin of nativePins) {
        const row = {
          componentPrimitiveId: owner.primitiveId,
          designator: owner.designator,
          primitiveId: read(nativePin, 'getState_PrimitiveId'),
          number: read(nativePin, 'getState_PinNumber'),
          name: read(nativePin, 'getState_PinName'),
          noConnect: read(nativePin, 'getState_NoConnected'),
          net: unknown('schematic_pin_net_not_exposed_by_current_api'),
          differentialPairClass: unknown('differential_pair_class_not_observed'),
        };
        if (row.primitiveId.status !== 'observed' || row.number.status !== 'observed') pinInventoryComplete = false;
        if (row.noConnect.status === 'observed') {
          if (row.noConnect.value === true) explicitNoConnects += 1;
        } else noConnectInventoryComplete = false;
        pins.push(row);
      }
    }

    let pinNetFailure = !hasApi(api, 'sch_ManufactureData', 'getNetlistFile')
      ? 'api_missing:sch_ManufactureData.getNetlistFile' : 'schematic_pin_netlist_unavailable';
    if (hasApi(api, 'sch_ManufactureData', 'getNetlistFile')) {
      try {
        const file = await api.sch_ManufactureData.getNetlistFile(undefined, 'JLCEDA');
        if (!file || !Number.isInteger(file.size) || file.size <= 0 || file.size > 8 * 1024 * 1024 ||
          typeof file.arrayBuffer !== 'function') throw new Error('schematic_pin_netlist_file_invalid');
        const bytes = await file.arrayBuffer();
        if (!(bytes instanceof ArrayBuffer) || bytes.byteLength !== file.size) {
          throw new Error('schematic_pin_netlist_size_mismatch');
        }
        const netlist = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
        if (!netlist || typeof netlist !== 'object' || Array.isArray(netlist) ||
          typeof netlist.projectId !== 'string' || !netlist.components || typeof netlist.components !== 'object' ||
          Array.isArray(netlist.components)) throw new Error('schematic_pin_netlist_invalid');
        if (netlist.projectId !== projectUuid) {
          throw new Error('schematic_pin_netlist_project_mismatch');
        }

        const netlistComponents = new Map();
        for (const entry of Object.values(netlist.components)) {
          if (!entry || typeof entry !== 'object' || !entry.props || typeof entry.props !== 'object') {
            throw new Error('schematic_pin_netlist_component_invalid');
          }
          const uniqueId = entry?.props?.['Unique ID'];
          if (typeof uniqueId !== 'string' || !uniqueId) {
            throw new Error('schematic_pin_netlist_component_identity_missing');
          }
          const matches = netlistComponents.get(uniqueId) || [];
          matches.push(entry.pinInfoMap && typeof entry.pinInfoMap === 'object' && !Array.isArray(entry.pinInfoMap)
            ? entry.pinInfoMap : null);
          netlistComponents.set(uniqueId, matches);
        }

        const nativeComponents = new Map();
        const nativeUniqueIdCounts = new Map();
        for (const component of components) {
          const id = component.primitiveId;
          const uniqueId = component.uniqueId;
          if (id.status !== 'observed' || typeof id.value !== 'string' || !id.value ||
            uniqueId.status !== 'observed' || typeof uniqueId.value !== 'string' || !uniqueId.value) continue;
          const matches = nativeComponents.get(id.value) || [];
          matches.push(uniqueId.value);
          nativeComponents.set(id.value, matches);
          nativeUniqueIdCounts.set(uniqueId.value, (nativeUniqueIdCounts.get(uniqueId.value) || 0) + 1);
        }

        const pinNumberCounts = new Map();
        for (const pin of pins) {
          if (pin.componentPrimitiveId.status !== 'observed' || pin.number.status !== 'observed' ||
            typeof pin.number.value !== 'string' || !pin.number.value) continue;
          const key = `${pin.componentPrimitiveId.value}\0${pin.number.value}`;
          pinNumberCounts.set(key, (pinNumberCounts.get(key) || 0) + 1);
        }

        for (const pin of pins) {
          const componentId = pin.componentPrimitiveId.status === 'observed' ? pin.componentPrimitiveId.value : null;
          const pinNumber = pin.number.status === 'observed' && typeof pin.number.value === 'string'
            ? pin.number.value : null;
          if (!componentId || !pinNumber || !pinNumberCounts.has(`${componentId}\0${pinNumber}`)) continue;
          if (pinNumberCounts.get(`${componentId}\0${pinNumber}`) !== 1) {
            pin.net = unknown('schematic_pin_number_ambiguous');
            continue;
          }
          const owners = nativeComponents.get(componentId);
          if (!owners || owners.length !== 1) {
            pin.net = unknown('schematic_component_identity_ambiguous');
            continue;
          }
          if (nativeUniqueIdCounts.get(owners[0]) !== 1) {
            pin.net = unknown('schematic_unique_id_ambiguous');
            continue;
          }
          const componentPinMaps = netlistComponents.get(owners[0]);
          if (!componentPinMaps || componentPinMaps.length !== 1) {
            pin.net = unknown('netlist_component_identity_missing_or_ambiguous');
            continue;
          }
          if (!componentPinMaps[0]) {
            pin.net = unknown('netlist_pin_map_invalid');
            continue;
          }
          const matchingPins = Object.entries(componentPinMaps[0])
            .filter(([pinKey, row]) => (typeof row?.number === 'string' && row.number ? row.number : pinKey) === pinNumber);
          if (matchingPins.length !== 1) {
            pin.net = unknown(matchingPins.length ? 'netlist_pin_number_ambiguous' : 'netlist_pin_number_missing');
            continue;
          }
          const netlistPin = matchingPins[0][1];
          const differentialPairClass = netlistPin?.pinDifferentialPairClass;
          if (typeof differentialPairClass === 'string' && differentialPairClass.trim()) {
            pin.differentialPairClass = observed(differentialPairClass);
          }
          const net = netlistPin?.net;
          if (net === null || (typeof net === 'string' && net.length === 0)) pin.net = observed(null);
          else if (typeof net === 'string') pin.net = observed(net);
          else pin.net = unknown('netlist_pin_net_invalid_or_missing');
        }
        pinNetFailure = null;
      } catch (error) {
        pinNetFailure = error instanceof Error && error.message.startsWith('schematic_pin_netlist_')
          ? error.message : 'schematic_pin_netlist_invalid';
      }
    }
    if (pinNetFailure) {
      for (const pin of pins) {
        pin.net = unknown(pinNetFailure);
        pin.differentialPairClass = unknown(pinNetFailure);
      }
    }

    let nets = unknown(!hasApi(api, 'sch_Net', 'getCurrentProjectAllNets')
      ? 'api_missing:sch_Net.getCurrentProjectAllNets' : 'net_schematic_identity_unavailable');
    const schematicNets = [];
    if (hasApi(api, 'sch_Net', 'getCurrentProjectAllNets') && typeof schematicUuid === 'string') {
      try {
        const projects = await api.sch_Net.getCurrentProjectAllNets();
        if (!Array.isArray(projects) || projects.some(project => typeof project?.schematicUuid !== 'string' ||
          !Array.isArray(project?.nets) ||
          project.nets.some(net => typeof net?.net !== 'string' || !Array.isArray(net.wires) ||
            net.wires.some(wire => typeof wire?.pageUuid !== 'string')))) {
          throw new Error('invalid_schematic_net_inventory');
        }
        for (const project of projects) {
          if (project.schematicUuid !== schematicUuid) continue;
          for (const net of project.nets) {
            const wireCount = net.wires.filter(wire => wire.pageUuid === pageUuid).length;
            if (wireCount > 0) schematicNets.push({
              name: observed(net.net),
              wireCount: observed(wireCount),
            });
          }
        }
        nets = observed({ count: schematicNets.length, scope: 'current_schematic_page' });
      } catch {
        schematicNets.length = 0;
        nets = unknown('schematic_net_inventory_read_failed');
      }
    }

    return {
      components: observed({ count: components.length, scope: 'current_schematic_page' }),
      logicalPins: pinInventoryComplete
        ? observed({ count: pins.length, scope: 'current_schematic_page' })
        : unknown('one_or_more_component_pin_inventories_incomplete'),
      explicitNoConnects: noConnectInventoryComplete
        ? observed({ count: explicitNoConnects, scope: 'current_schematic_page' })
        : unknown('one_or_more_pin_no_connect_values_unknown'),
      physicalPads: unknown('not_applicable_without_pcb_document'),
      nets,
      copperLayers: unknown('not_applicable_without_pcb_document'),
      trackPrimitives: unknown('not_applicable_without_pcb_document'),
      vias: unknown('not_applicable_without_pcb_document'),
      boardOutlines: unknown('not_applicable_without_pcb_document'),
      copperPours: unknown('not_applicable_without_pcb_document'),
      pouredCopperRegions: unknown('not_applicable_without_pcb_document'),
      constraintRegions: unknown('not_applicable_without_pcb_document'),
      primitiveInventory: unknown('not_applicable_without_pcb_document'),
      physicalStackup: unknown('not_applicable_without_pcb_document'),
      differentialPairs: unknown('not_applicable_without_pcb_document'),
      netRules: unknown('not_applicable_without_pcb_document'),
      details: { components, pins, pads: [], nets: schematicNets, netRules: [], layers: [], stackup: unknown('not_applicable_without_pcb_document'), copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [], primitiveInventory: [], differentialPairs: [] },
    };
  } catch {
    return unavailable('schematic_capture_failed');
  }
}

function padRow(pad, componentPrimitiveId = null) {
  return {
    primitiveId: read(pad, 'getState_PrimitiveId'),
    parentComponentPrimitiveId: typeof pad?.getState_ParentComponentPrimitiveId === 'function'
      ? read(pad, 'getState_ParentComponentPrimitiveId')
      : unknown('api_missing:getState_ParentComponentPrimitiveId'),
    componentPrimitiveId: componentPrimitiveId === null ? unknown('standalone_or_parent_unknown') : observed(componentPrimitiveId),
    number: read(pad, 'getState_PadNumber'),
    net: read(pad, 'getState_Net'),
    layer: read(pad, 'getState_Layer'),
    x: read(pad, 'getState_X'),
    y: read(pad, 'getState_Y'),
    rotation: read(pad, 'getState_Rotation'),
    shape: read(pad, 'getState_Pad'),
    hole: read(pad, 'getState_Hole'),
    padType: read(pad, 'getState_PadType'),
    holeOffsetX: read(pad, 'getState_HoleOffsetX'),
    holeOffsetY: read(pad, 'getState_HoleOffsetY'),
    holeRotation: read(pad, 'getState_HoleRotation'),
    metallization: read(pad, 'getState_Metallization'),
    primitiveLock: read(pad, 'getState_PrimitiveLock'),
  };
}

function copperPrimitiveRow(kind, primitive, fields, polygonSourceField = null) {
  const row = {
    kind,
    primitiveId: read(primitive, 'getState_PrimitiveId'),
    primitiveLock: read(primitive, 'getState_PrimitiveLock'),
    ...Object.fromEntries(fields.map(([key, getter]) => [
      key, getter ? read(primitive, getter) : unknown(`${key}_not_exposed_by_current_api`),
    ])),
  };
  if (polygonSourceField) row[polygonSourceField.key] = readPolygonSource(primitive, polygonSourceField.getter);
  return row;
}

function readPolygonSource(primitive, polygonGetter) {
  const sourceGetter = `getState_${polygonGetter}`;
  try {
    if (typeof primitive?.[sourceGetter] !== 'function') return unknown(`api_missing:${sourceGetter}`);
    return readPolygonLikeSource(primitive[sourceGetter]());
  } catch (error) {
    const reason = error instanceof Error && error.message === 'polygon_source_too_large'
      ? error.message : 'polygon_source_read_failed';
    return unknown(reason);
  }
}

function readPolygonLikeSource(polygon) {
  try {
    if (typeof polygon?.getSource !== 'function') return unknown('api_missing:polygon.getSource');
    const source = polygon.getSource();
    if (!Array.isArray(source)) return unknown('polygon_source_not_array');

    let itemCount = 0;
    const copy = (value, depth = 0) => {
      itemCount += 1;
      if (itemCount > 8192 || depth > 4) throw new Error('polygon_source_too_large');
      if (typeof value === 'number') {
        if (!Number.isFinite(value)) throw new Error('polygon_source_not_json');
        return value;
      }
      if (typeof value === 'string') {
        if (value.length > 32) throw new Error('polygon_source_not_json');
        return value;
      }
      if (!Array.isArray(value)) throw new Error('polygon_source_not_json');
      return value.map(item => copy(item, depth + 1));
    };
    const copied = copy(source);
    if (new TextEncoder().encode(JSON.stringify(copied)).length > 65_536) {
      return unknown('polygon_source_too_large');
    }
    return observed(copied);
  } catch (error) {
    const reason = error instanceof Error && error.message === 'polygon_source_too_large'
      ? error.message : 'polygon_source_read_failed';
    return unknown(reason);
  }
}

function sameObservedPad(left, right) {
  const canonical = (value, seen = new WeakSet()) => {
    if (value === null || typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') return value;
    if (Array.isArray(value)) return value.map(item => canonical(item, seen));
    if (value && typeof value === 'object') {
      if (seen.has(value)) throw new Error('cyclic_pad_value');
      seen.add(value);
      const result = {};
      for (const key of Object.keys(value).sort()) result[key] = canonical(value[key], seen);
      seen.delete(value);
      return result;
    }
    throw new Error('non_json_pad_value');
  };
  const fields = ['parentComponentPrimitiveId', 'number', 'net', 'layer', 'x', 'y', 'rotation', 'shape', 'hole',
    'padType', 'holeOffsetX', 'holeOffsetY', 'holeRotation', 'metallization'];
  return fields.every(field => {
    const a = left[field];
    const b = right[field];
    if (a.status !== 'observed' || b.status !== 'observed') return true;
    if (field === 'parentComponentPrimitiveId' &&
      (a.value === '' || a.value === null || b.value === '' || b.value === null)) return true;
    if (field === 'rotation' && Number.isFinite(a.value) && Number.isFinite(b.value)) {
      return Math.abs(a.value - b.value) <= 1e-9;
    }
    try { return JSON.stringify(canonical(a.value)) === JSON.stringify(canonical(b.value)); } catch { return false; }
  });
}

function hasNonEmptyObservedPadParent(pad) {
  const parent = pad.parentComponentPrimitiveId;
  return parent?.status === 'observed' && parent.value !== '' && parent.value !== null;
}

async function readComponentPads(api, component, componentId) {
  if (typeof component?.getAllPins === 'function') {
    try {
      const pads = await component.getAllPins();
      if (Array.isArray(pads)) return pads;
    } catch { /* Use the documented static API fallback below. */ }
  }
  if (!hasApi(api, 'pcb_PrimitiveComponent', 'getAllPinsByPrimitiveId')) return null;
  try {
    const pads = await api.pcb_PrimitiveComponent.getAllPinsByPrimitiveId(componentId);
    return Array.isArray(pads) ? pads : null;
  } catch {
    return null;
  }
}

async function capturePcb(api, capturedComponents = null, onProgress = null) {
  const componentsApi = hasApi(api, 'pcb_PrimitiveComponent', 'getAll');
  const padsApi = hasApi(api, 'pcb_PrimitivePad', 'getAll');
  const netsApi = hasApi(api, 'pcb_Net', 'getAllNets');
  const result = {
    components: unknown('api_missing:pcb_PrimitiveComponent.getAll'),
    logicalPins: unknown('pin_to_pad_mapping_not_provided_by_this_api'),
    physicalPads: unknown('api_missing:pcb_PrimitivePad.getAll'),
    nets: unknown('api_missing:pcb_Net.getAllNets'),
    copperLayers: unknown('api_missing:pcb_Layer.getAllLayers'),
    physicalStackup: unknown('api_missing:pcb_Layer.getStackup'),
    trackPrimitives: unknown('api_missing:pcb_PrimitiveLine.getAll_or_pcb_PrimitiveArc.getAll'),
    vias: unknown('api_missing:pcb_PrimitiveVia.getAll'),
    boardOutlines: unknown('api_missing:pcb_PrimitivePolyline.getAll'),
    copperPours: unknown('api_missing:pcb_PrimitivePour.getAll'),
    pouredCopperRegions: unknown('api_missing:pcb_PrimitivePoured.getAll'),
    constraintRegions: unknown('api_missing:pcb_PrimitiveRegion.getAll'),
    primitiveInventory: unknown('api_missing:pcb_Primitive.findPrimitives'),
    differentialPairs: unknown('api_missing:pcb_Drc.getAllDifferentialPairs'),
    netClasses: unknown('api_missing:pcb_Drc.getAllNetClasses'),
    netRules: unknown('api_missing:pcb_Drc.getNetRules'),
    routingRuleFacts: unknown('api_missing:pcb_Drc.getRuleConfiguration'),
    details: { components: [], pins: [], pads: [], footprints: [], nets: [], netClasses: [], netRules: [], layers: [], stackup: unknown('api_missing:pcb_Layer.getStackup'), copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [], primitiveInventory: [], differentialPairs: [] },
  };
  emitCaptureProgress(onProgress, '正在读取 PCB 差分对规则…');
  if (hasApi(api, 'pcb_Drc', 'getAllDifferentialPairs')) {
    try {
      const normalized = normalizeDifferentialPairs(await api.pcb_Drc.getAllDifferentialPairs());
      result.details.differentialPairs = normalized.rows;
      result.differentialPairs = normalized.reason
        ? unknown(normalized.reason)
        : observed({ count: normalized.rows.length, scope: 'current_pcb_document' });
    } catch {
      result.differentialPairs = unknown('differential_pair_inventory_read_failed');
    }
  }
  let nativeComponents = null;
  const componentIds = new Set();
  const padsById = new Map();
  let componentPadInventoriesComplete = true;

  if (Array.isArray(capturedComponents)) {
    nativeComponents = capturedComponents;
  } else if (componentsApi) {
    try {
      nativeComponents = await api.pcb_PrimitiveComponent.getAll();
      if (!Array.isArray(nativeComponents)) throw new Error('invalid_component_inventory');
    } catch {
      nativeComponents = null;
      result.components = unknown('component_inventory_read_failed');
      componentPadInventoriesComplete = false;
    }
  }

  if (nativeComponents !== null) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 器件、焊盘与封装信息…');
      result.details.components = nativeComponents.map(componentRow);
      result.details.footprints = await captureFootprintGeometries(api, result.details.components);
      result.components = observed({ count: nativeComponents.length, scope: 'current_pcb_document' });

      for (const component of nativeComponents) {
        const id = read(component, 'getState_PrimitiveId');
        if (id.status !== 'observed' || typeof id.value !== 'string' || componentIds.has(id.value)) {
          componentPadInventoriesComplete = false;
          continue;
        }
        componentIds.add(id.value);
        const nativePads = await readComponentPads(api, component, id.value);
        if (!Array.isArray(nativePads)) {
          componentPadInventoriesComplete = false;
          continue;
        }
        for (const nativePad of nativePads) {
          const row = padRow(nativePad, id.value);
          if (hasNonEmptyObservedPadParent(row) && row.parentComponentPrimitiveId.value !== id.value) {
            row.componentPrimitiveId = unknown('pad_parent_component_conflict');
            componentPadInventoriesComplete = false;
          }
          if (row.primitiveId.status !== 'observed' || padsById.has(row.primitiveId.value)) {
            componentPadInventoriesComplete = false;
            continue;
          }
          padsById.set(row.primitiveId.value, { row, source: 'component' });
        }
      }
    } catch {
      nativeComponents = null;
      result.components = unknown('component_inventory_read_failed');
      componentPadInventoriesComplete = false;
    }
  }

  if (padsApi && nativeComponents !== null) {
    try {
      emitCaptureProgress(onProgress, '正在对账全局物理 Pad…');
      const globalPads = await api.pcb_PrimitivePad.getAll();
      if (!Array.isArray(globalPads)) throw new Error('invalid_global_pad_inventory');
      let globalPadInventoryComplete = true;
      const globalPadIds = new Set();
      for (const nativePad of globalPads) {
        const row = padRow(nativePad);
        if (row.primitiveId.status !== 'observed') {
          globalPadInventoryComplete = false;
          continue;
        }
        const id = row.primitiveId.value;
        if (globalPadIds.has(id)) {
          globalPadInventoryComplete = false;
          continue;
        }
        globalPadIds.add(id);
        const existing = padsById.get(id);
        if (existing) {
          const existingOwner = existing.row.componentPrimitiveId;
          const existingOwnerId = existingOwner?.status === 'observed' &&
            typeof existingOwner.value === 'string' && existingOwner.value.length > 0
            ? existingOwner.value : null;
          const parentsConflict = hasNonEmptyObservedPadParent(existing.row) &&
            hasNonEmptyObservedPadParent(row) &&
            existing.row.parentComponentPrimitiveId.value !== row.parentComponentPrimitiveId.value;
          const ownerConflict = existingOwnerId !== null && hasNonEmptyObservedPadParent(row) &&
            row.parentComponentPrimitiveId.value !== existingOwnerId;
          if (parentsConflict || ownerConflict) {
            existing.row.componentPrimitiveId = unknown('pad_parent_component_conflict');
            globalPadInventoryComplete = false;
          }
          if (!sameObservedPad(existing.row, row)) globalPadInventoryComplete = false;
          continue;
        }
        const parent = row.parentComponentPrimitiveId;
        if (parent.status === 'observed' && parent.value !== '') {
          // An attached pad omitted by its component getter or referencing a missing component is ambiguous.
          globalPadInventoryComplete = false;
          row.componentPrimitiveId = unknown('parent_component_not_present_in_component_inventory');
          padsById.set(id, { row, source: 'global_unknown_owner' });
          continue;
        }
        if (parent.status !== 'observed') {
          // PCB_PrimitivePad.getAll does not document standalone-vs-attached owner semantics.
          globalPadInventoryComplete = false;
          row.componentPrimitiveId = unknown('global_pad_owner_not_observed');
          padsById.set(id, { row, source: 'global_unknown_owner' });
          continue;
        }
        padsById.set(id, { row, source: 'global_standalone' });
      }
      result.details.pads = [...padsById.values()].map(item => item.row);
      result.physicalPads = componentPadInventoriesComplete && globalPadInventoryComplete
        ? observed({ count: padsById.size, scope: 'current_pcb_document', standaloneCount: [...padsById.values()].filter(item => item.source === 'global_standalone').length })
        : unknown('component_and_global_pad_inventories_not_fully_reconciled');
    } catch {
      result.details.pads = [...padsById.values()].map(item => item.row);
      result.physicalPads = unknown('global_pad_inventory_read_failed');
    }
  } else if (nativeComponents !== null && componentPadInventoriesComplete) {
    result.details.pads = [...padsById.values()].map(item => item.row);
    result.physicalPads = unknown('global_pad_inventory_api_unavailable');
  }

  emitCaptureProgress(onProgress, '正在读取 PCB 网络清单…');
  if (netsApi) {
    try {
      const nets = await api.pcb_Net.getAllNets();
      if (!Array.isArray(nets) || !isDenseArray(nets) || nets.some(net => typeof net?.net !== 'string')) {
        throw new Error('invalid_net_inventory');
      }
      result.details.nets = nets.map(net => ({
        name: observed(net.net),
        length: readPlain(net, 'length'),
        explicitNetClassNames: unknown('net_class_inventory_not_observed'),
      }));
      result.nets = observed({ count: nets.length, scope: 'current_pcb_document' });
    } catch {
      result.nets = unknown('net_inventory_read_failed');
    }
  }

  emitCaptureProgress(onProgress, '正在读取 PCB 显式 Net-class 成员（Beta API）…');
  if (hasApi(api, 'pcb_Drc', 'getAllNetClasses')) {
    try {
      const rawClasses = await api.pcb_Drc.getAllNetClasses();
      if (!Array.isArray(rawClasses) || rawClasses.length > MAX_NET_CLASS_ROWS || !isDenseArray(rawClasses)) {
        throw new Error('invalid_net_class_inventory');
      }
      const classNames = new Set();
      let memberCount = 0;
      const netClassRows = rawClasses.map(netClass => {
        const name = netClass?.name;
        const members = netClass?.nets;
        if (typeof name !== 'string' || !name || name.length > MAX_DIFFERENTIAL_PAIR_STRING_LENGTH ||
          !Array.isArray(members) || members.length > MAX_NET_CLASS_MEMBERS || classNames.has(name) ||
          !isBoundedNonEmptyStringArray(members, MAX_DIFFERENTIAL_PAIR_STRING_LENGTH) ||
          new Set(members).size !== members.length) {
          throw new Error('invalid_net_class_inventory');
        }
        classNames.add(name);
        memberCount += members.length;
        if (memberCount > MAX_NET_CLASS_MEMBERS) throw new Error('net_class_member_limit_exceeded');
        return { name, nets: [...members] };
      });
      result.details.netClasses = netClassRows;
      const membershipsByNet = new Map();
      const netNameCounts = new Map();
      for (const net of result.details.nets) {
        const netName = net?.name?.status === 'observed' ? net.name.value : null;
        if (typeof netName === 'string') netNameCounts.set(netName, (netNameCounts.get(netName) || 0) + 1);
      }
      for (const netClass of netClassRows) {
        for (const netName of netClass.nets) {
          if (netNameCounts.get(netName) !== 1) throw new Error('net_class_member_not_uniquely_mapped');
          membershipsByNet.set(netName, [...(membershipsByNet.get(netName) || []), netClass.name]);
        }
      }
      for (const net of result.details.nets) {
        net.explicitNetClassNames = observed(membershipsByNet.get(net.name.value) || []);
      }
      result.netClasses = observed({ count: netClassRows.length, memberCount,
        scope: 'current_pcb_document_explicit_classes' });
    } catch (error) {
      const reason = error instanceof Error && error.message === 'net_class_member_not_uniquely_mapped'
        ? error.message : 'net_class_inventory_read_failed';
      result.netClasses = unknown(reason);
      result.details.netClasses = [];
    }
  }

  emitCaptureProgress(onProgress, '正在读取 PCB 铜层清单与分层规则适用范围…');
  if (hasApi(api, 'pcb_Layer', 'getAllLayers')) {
    try {
      const layers = await api.pcb_Layer.getAllLayers();
      if (!Array.isArray(layers)) throw new Error('invalid_layer_inventory');
      result.details.layers = layers.map(layer => ({
        id: readPlain(layer, 'id'),
        name: readPlain(layer, 'name'),
        type: readPlain(layer, 'type'),
        layerStatus: readPlain(layer, 'layerStatus'),
      }));
      const recognized = result.details.layers.every(layer =>
        layer.type.status === 'observed' &&
        ['SIGNAL', 'PLANE', 'SILKSCREEN', 'SOLDER_MASK', 'PASTE_MASK', 'ASSEMBLY', 'OTHER', 'CUSTOM'].includes(layer.type.value) &&
        layer.layerStatus.status === 'observed' && [0, 1, 2].includes(layer.layerStatus.value));
      result.copperLayers = recognized
        ? observed({
          count: result.details.layers.filter(layer =>
            ['SIGNAL', 'PLANE'].includes(layer.type.value) && layer.layerStatus.value !== 0).length,
          scope: 'current_pcb_document',
        })
        : unknown('layer_type_or_status_unrecognized');
    } catch {
      result.copperLayers = unknown('layer_inventory_read_failed');
    }
  } else {
    result.copperLayers = unknown('api_missing:pcb_Layer.getAllLayers');
  }
  const activeCopperLayers = result.details.layers.filter(layer =>
    layer.type.status === 'observed' && ['SIGNAL', 'PLANE'].includes(layer.type.value) &&
    layer.layerStatus.status === 'observed' && layer.layerStatus.value !== 0);
  const expectedCopperLayerIds = result.copperLayers.status === 'observed' && activeCopperLayers.every(layer =>
    layer.id.status === 'observed' && ((typeof layer.id.value === 'string' && layer.id.value.length > 0) ||
      (typeof layer.id.value === 'number' && Number.isSafeInteger(layer.id.value)))) &&
    new Set(activeCopperLayers.map(layer => String(layer.id.value))).size === activeCopperLayers.length
    ? activeCopperLayers.map(layer => String(layer.id.value)) : null;

  emitCaptureProgress(onProgress, '正在读取 PCB 网络规则引用（Beta API）与命名规则配置…');
  if (hasApi(api, 'pcb_Drc', 'getNetRules')) {
    const getRuleConfigurationName = async () => {
      if (!hasApi(api, 'pcb_Drc', 'getCurrentRuleConfigurationName')) {
        return unknown('api_missing:pcb_Drc.getCurrentRuleConfigurationName');
      }
      try {
        const name = await api.pcb_Drc.getCurrentRuleConfigurationName();
        return typeof name === 'string' && name.length > 0 && name.length <= MAX_NET_RULE_NAME_LENGTH
          ? observed(name) : unknown('net_rule_configuration_name_not_observed');
      } catch {
        return unknown('net_rule_configuration_name_read_failed');
      }
    };
    let netRuleConfigurationName = unknown('api_missing:pcb_Drc.getCurrentRuleConfigurationName');
    netRuleConfigurationName = await getRuleConfigurationName();
    let rawRuleConfiguration;
    let ruleConfigurationRead = false;
    if (netRuleConfigurationName.status === 'observed' &&
        hasApi(api, 'pcb_Drc', 'getRuleConfiguration')) {
      try {
        rawRuleConfiguration = await api.pcb_Drc.getRuleConfiguration(netRuleConfigurationName.value);
        ruleConfigurationRead = rawRuleConfiguration !== undefined;
      } catch { /* Keep numeric rule facts unknown. */ }
    }
    let netRuleConfigurationChanged = false;
    let rawNetRules;
    let netRulesRead = false;
    try {
      rawNetRules = await api.pcb_Drc.getNetRules();
      netRulesRead = true;
    } catch {
      result.netRules = unknown('net_rule_inventory_read_failed');
    }
    if (netRulesRead && rawNetRules === undefined) {
      result.netRules = unknown('net_rule_inventory_undefined');
    }
    if (netRulesRead && rawNetRules !== undefined) {
      try {
        const configurationAfterRules = await getRuleConfigurationName();
        if (netRuleConfigurationName.status !== 'observed' || configurationAfterRules.status !== 'observed' ||
          configurationAfterRules.value !== netRuleConfigurationName.value) {
          netRuleConfigurationChanged = netRuleConfigurationName.status === 'observed' ||
            configurationAfterRules.status === 'observed';
          netRuleConfigurationName = unknown(netRuleConfigurationChanged
            ? 'net_rule_configuration_changed_during_capture'
            : 'net_rule_configuration_name_not_consistently_observed');
        }
        if (!Array.isArray(rawNetRules) || !isDenseArray(rawNetRules) ||
          rawNetRules.length > MAX_NET_RULE_CLASS_ROWS + MAX_NET_RULE_NET_ROWS) {
          throw new Error('net_rule_payload_unsupported');
        }
        let rawClassCount = 0;
        let rawNetCount = 0;
        let rawMemberCount = 0;
        for (const record of rawNetRules) {
          if (record?.type === 'netClass') {
            rawClassCount += 1;
            if (!Array.isArray(record.sub) || !isDenseArray(record.sub) ||
              record.sub.length > MAX_NET_RULE_MEMBERS) {
              throw new Error('net_rule_payload_unsupported');
            }
            rawMemberCount += record.sub.length;
            if (rawMemberCount > MAX_NET_RULE_MEMBERS) {
              throw new Error('net_rule_payload_limit_exceeded');
            }
          } else if (record?.type === 'net') {
            rawNetCount += 1;
          } else {
            throw new Error('net_rule_payload_unsupported');
          }
          if (rawClassCount > MAX_NET_RULE_CLASS_ROWS || rawNetCount > MAX_NET_RULE_NET_ROWS) {
            throw new Error('net_rule_payload_limit_exceeded');
          }
        }
        const records = rawNetRules.map((record, index) => normalizeNetRuleRecord(record, index));
        const classCount = records.filter(record => record.type === 'netClass').length;
        const netCount = records.filter(record => record.type === 'net').length;
        const memberCount = records.reduce((count, record) => count + record.memberCount, 0);
        if (classCount > MAX_NET_RULE_CLASS_ROWS || netCount > MAX_NET_RULE_NET_ROWS ||
          memberCount > MAX_NET_RULE_MEMBERS) {
          throw new Error('net_rule_payload_limit_exceeded');
        }
        const unrecognizedFieldNames = [...new Set(records.flatMap(record => record.unrecognizedFieldNames))];
        const unsupportedFieldCount = records.reduce((count, record) => count + record.unsupportedFieldCount, 0);
        const missingFieldCount = records.reduce((count, record) => count +
          Object.values(record.fields).filter(field => field.status === 'unknown').length +
          record.sub.reduce((subCount, entry) => subCount +
            Object.values(entry.fields).filter(field => field.status === 'unknown').length, 0), 0);
        result.details.netRules = records;
        const netNames = result.details.nets.map(net => net.name?.status === 'observed' ? net.name.value : null);
        result.routingRuleFacts = ruleConfigurationRead && !netRuleConfigurationChanged
          ? observed(resolveNamedRoutingRuleFacts(rawRuleConfiguration?.config ?? rawRuleConfiguration,
            records, netNames, expectedCopperLayerIds))
          : unknown('net_rule_configuration_not_observed');
        result.netRules = observed({
          count: records.length, classCount, netCount, memberCount,
          unrecognizedFieldCount: unrecognizedFieldNames.length, unsupportedFieldCount, missingFieldCount,
          coverage: unrecognizedFieldNames.length || unsupportedFieldCount || missingFieldCount ||
            netRuleConfigurationName.status !== 'observed' ? 'partial' : 'complete',
          configurationChanged: netRuleConfigurationChanged,
          configurationName: netRuleConfigurationName,
          scope: 'current_pcb_document_named_rule_references',
        });
      } catch (error) {
        const reason = error instanceof Error && error.message === 'net_rule_payload_limit_exceeded'
          ? error.message : 'net_rule_payload_unsupported';
        result.netRules = unsupported(reason);
        result.details.netRules = [];
        result.routingRuleFacts = unknown('net_rule_numeric_resolution_not_available');
      }
    }
  }

  if (hasApi(api, 'pcb_Layer', 'getStackup')) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 物理叠层…');
      const stackup = await api.pcb_Layer.getStackup();
      if (!stackup || typeof stackup !== 'object' || !Array.isArray(stackup.layers)) {
        throw new Error('invalid_stackup');
      }
      const layerFields = ['layerId', 'layerName', 'layerType', 'kind', 'material', 'thickness',
        'permittivity', 'lossTangent', 'isKeepIsland', 'zIndex'];
      const detail = {
        totalThickness: readPlain(stackup, 'totalThickness'),
        unit: readPlain(stackup, 'unit'),
        layers: observed(stackup.layers.map(layer => Object.fromEntries(
          layerFields.map(field => [field, readPlain(layer, field)]),
        ))),
      };
      result.details.stackup = observed(detail);
      const complete = detail.totalThickness.status === 'observed' && detail.unit.status === 'observed' &&
        detail.layers.value.every(layer => layerFields.every(field => layer[field].status === 'observed'));
      result.physicalStackup = complete
        ? observed({ layerCount: stackup.layers.length, totalThickness: detail.totalThickness.value, unit: detail.unit.value })
        : unknown('stackup_fields_incomplete');
    } catch {
      result.details.stackup = unknown('stackup_read_failed');
      result.physicalStackup = unknown('stackup_read_failed');
    }
  }

  const trackApisPresent = hasApi(api, 'pcb_PrimitiveLine', 'getAll') && hasApi(api, 'pcb_PrimitiveArc', 'getAll');
  if (trackApisPresent) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 走线和圆弧…');
      const [lines, arcs] = await Promise.all([
        api.pcb_PrimitiveLine.getAll(),
        api.pcb_PrimitiveArc.getAll(),
      ]);
      if (!Array.isArray(lines) || !Array.isArray(arcs)) throw new Error('invalid_track_inventory');
      result.details.copperPrimitives.push(
        ...lines.map(item => copperPrimitiveRow('line', item, [
          ['net', 'getState_Net'], ['layer', 'getState_Layer'], ['startX', 'getState_StartX'],
          ['startY', 'getState_StartY'], ['endX', 'getState_EndX'], ['endY', 'getState_EndY'], ['lineWidth', 'getState_LineWidth'],
        ])),
        ...arcs.map(item => copperPrimitiveRow('arc', item, [
          ['net', 'getState_Net'], ['layer', 'getState_Layer'], ['startX', 'getState_StartX'],
          ['startY', 'getState_StartY'], ['endX', 'getState_EndX'], ['endY', 'getState_EndY'],
          ['lineWidth', 'getState_LineWidth'], ['arcAngle', 'getState_ArcAngle'],
        ])),
      );
      result.trackPrimitives = observed({ count: lines.length + arcs.length, scope: 'current_pcb_document' });
    } catch {
      result.trackPrimitives = unknown('track_inventory_read_failed');
    }
  } else {
    result.trackPrimitives = unknown('api_missing:pcb_PrimitiveLine.getAll_or_pcb_PrimitiveArc.getAll');
  }

  if (hasApi(api, 'pcb_PrimitiveVia', 'getAll')) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 过孔…');
      const vias = await api.pcb_PrimitiveVia.getAll();
      if (!Array.isArray(vias)) throw new Error('invalid_via_inventory');
      result.details.copperPrimitives.push(...vias.map(item => copperPrimitiveRow('via', item, [
        ['net', 'getState_Net'], ['layer', null], ['x', 'getState_X'], ['y', 'getState_Y'],
        ['holeDiameter', 'getState_HoleDiameter'], ['diameter', 'getState_Diameter'], ['viaType', 'getState_ViaType'],
        ['blindViaRule', 'getState_DesignRuleBlindViaName'],
      ])));
      result.vias = observed({ count: vias.length, scope: 'current_pcb_document' });
    } catch {
      result.vias = unknown('via_inventory_read_failed');
    }
  } else {
    result.vias = unknown('api_missing:pcb_PrimitiveVia.getAll');
  }

  if (hasApi(api, 'pcb_PrimitivePolyline', 'getAll')) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 板框…');
      // BOARD_OUTLINE is layer 11 in the official Pro API enum.
      const outlines = await api.pcb_PrimitivePolyline.getAll(undefined, 11);
      if (!Array.isArray(outlines)) throw new Error('invalid_board_outline_inventory');
      result.details.copperPrimitives.push(...outlines.map(item => copperPrimitiveRow('board_outline', item, [
        ['net', 'getState_Net'], ['layer', 'getState_Layer'], ['lineWidth', 'getState_LineWidth'],
      ], { key: 'polygonSource', getter: 'Polygon' })));
      result.boardOutlines = observed({ count: outlines.length, scope: 'current_pcb_document' });
    } catch {
      result.boardOutlines = unknown('board_outline_inventory_read_failed');
    }
  } else {
    result.boardOutlines = unknown('api_missing:pcb_PrimitivePolyline.getAll');
  }

  if (hasApi(api, 'pcb_PrimitivePour', 'getAll')) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 铺铜边界…');
      const pours = await api.pcb_PrimitivePour.getAll();
      if (!Array.isArray(pours)) throw new Error('invalid_copper_pour_inventory');
      result.details.copperPrimitives.push(...pours.map(item => copperPrimitiveRow('copper_pour', item, [
        ['net', 'getState_Net'], ['layer', 'getState_Layer'], ['lineWidth', 'getState_LineWidth'],
        ['pourFillMethod', 'getState_PourFillMethod'], ['pourName', 'getState_PourName'],
      ], { key: 'complexPolygonSource', getter: 'ComplexPolygon' })));
      result.copperPours = observed({ count: pours.length, scope: 'current_pcb_document' });
    } catch {
      result.copperPours = unknown('copper_pour_inventory_read_failed');
    }
  } else {
    result.copperPours = unknown('api_missing:pcb_PrimitivePour.getAll');
  }

  if (hasApi(api, 'pcb_PrimitivePoured', 'getAll')) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 铺铜填充…');
      const poured = await api.pcb_PrimitivePoured.getAll();
      if (!Array.isArray(poured)) throw new Error('invalid_poured_inventory');
      result.details.pouredCopperRegions = poured.map(item => {
        const nativeFills = read(item, 'getState_PourFills');
        const fills = nativeFills.status === 'observed' && Array.isArray(nativeFills.value)
          ? observed(nativeFills.value.map(fill => ({
            id: readPlain(fill, 'id'),
            lineWidth: readPlain(fill, 'lineWidth'),
            fill: readPlain(fill, 'fill'),
            pathSource: readPolygonLikeSource(fill?.path),
          })))
          : unknown(nativeFills.status === 'observed'
            ? 'pour_fill_inventory_invalid' : nativeFills.reason);
        return {
          primitiveId: read(item, 'getState_PrimitiveId'),
          pourPrimitiveId: read(item, 'getState_PourPrimitiveId'),
          layer: read(item, 'getState_Layer'),
          fills,
        };
      });
      const complete = result.details.pouredCopperRegions.every(row => row.fills.status === 'observed');
      result.pouredCopperRegions = complete
        ? observed({
          count: poured.length,
          scope: 'current_pcb_document',
          fillCount: result.details.pouredCopperRegions.reduce((sum, row) => sum + row.fills.value.length, 0),
        })
        : unknown('one_or_more_pour_fill_inventories_incomplete');
    } catch {
      result.pouredCopperRegions = unknown('poured_inventory_read_failed');
    }
  } else {
    result.pouredCopperRegions = unknown('api_missing:pcb_PrimitivePoured.getAll');
  }

  if (hasApi(api, 'pcb_PrimitiveRegion', 'getAll')) {
    try {
      emitCaptureProgress(onProgress, '正在读取 PCB 规则区域…');
      const regions = await api.pcb_PrimitiveRegion.getAll();
      if (!Array.isArray(regions)) throw new Error('invalid_constraint_region_inventory');
      result.details.constraintRegions = regions.map(region => ({
        primitiveId: read(region, 'getState_PrimitiveId'),
        layer: read(region, 'getState_Layer'),
        ruleType: read(region, 'getState_RuleType'),
        regionName: read(region, 'getState_RegionName'),
        lineWidth: read(region, 'getState_LineWidth'),
        primitiveLock: read(region, 'getState_PrimitiveLock'),
        polygonSource: readPolygonSource(region, 'ComplexPolygon'),
      }));
      result.constraintRegions = observed({ count: regions.length, scope: 'current_pcb_document' });
    } catch {
      result.constraintRegions = unknown('constraint_region_inventory_read_failed');
    }
  } else {
    result.constraintRegions = unknown('api_missing:pcb_PrimitiveRegion.getAll');
  }

  emitCaptureProgress(onProgress, '正在核对 PCB 图元清单覆盖…');
  const primitiveInventory = await capturePrimitiveInventory(api);
  result.primitiveInventory = primitiveInventory.statistic;
  result.details.primitiveInventory = primitiveInventory.rows;

  return result;
}

/** Read facts only from the active document and never switch or mutate an EDA document. */
export async function captureCurrentScope(api, preflight = null, onProgress = null) {
  const required = [
    ['dmt_Project', 'getCurrentProjectInfo'],
    ['dmt_SelectControl', 'getCurrentDocumentInfo'],
    ['dmt_Board', 'getAllBoardsInfo'],
  ];
  const missing = required.find(([group, method]) => !hasApi(api, group, method));
  if (missing) return failure(`api_missing:${missing[0]}.${missing[1]}`);

  try {
    emitCaptureProgress(onProgress, '正在核对工程和焦点文档…');
    const current = preflight?.status === 'observed' && preflight.currentDocument?.uuid
      ? preflight.currentDocument : await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (!current || typeof current.uuid !== 'string' || typeof current.documentType !== 'number') {
      return failure('current_document_unavailable');
    }
    const projectInfo = preflight?.status === 'observed' && preflight.project?.uuid
      ? preflight.project : await api.dmt_Project.getCurrentProjectInfo();
    if (!projectInfo || typeof projectInfo.uuid !== 'string') return failure('current_project_unavailable');
    if (typeof projectInfo.friendlyName !== 'string' || typeof projectInfo.name !== 'string') {
      return failure('project_identity_fields_incomplete', unknown('project_identity_fields_incomplete'));
    }
    if (current.parentProjectUuid && current.parentProjectUuid !== projectInfo.uuid) {
      return failure('current_document_project_mismatch');
    }

    emitCaptureProgress(onProgress, '正在读取 Board 清单及原理图关联…');
    const boards = await api.dmt_Board.getAllBoardsInfo();
    const boardInventory = capturedBoardRows(projectInfo.uuid, current, boards);
    const association = boardForDocument(projectInfo.uuid, current, boards);
    const board = association.board ? observed(association.board) : unknown(association.reason);
    const project = observed({
      uuid: projectInfo.uuid,
      friendlyName: projectInfo.friendlyName,
      name: projectInfo.name,
    });
    const document = observed({
      uuid: current.uuid,
      documentType: current.documentType,
      parentProjectUuid: current.parentProjectUuid ?? null,
    });

    let facts;
    if (current.documentType === 3) {
      facts = await capturePcb(api, preflight?.pcbComponents, onProgress);
    } else if (current.documentType === 1) {
      emitCaptureProgress(onProgress, '正在读取当前原理图页的器件、Pin 与网络…');
      facts = await captureSchematic(api, projectInfo.uuid, current.uuid,
        association.board?.schematicUuid.value);
    }
    else {
      const none = unknown('current_document_type_not_supported_for_component_capture');
      facts = {
        components: none,
        logicalPins: none,
        physicalPads: none,
        nets: none,
        copperLayers: none,
        trackPrimitives: none,
        vias: none,
        boardOutlines: none,
        copperPours: none,
        pouredCopperRegions: none,
        constraintRegions: none,
        primitiveInventory: none,
        physicalStackup: none,
        explicitNoConnects: none,
        differentialPairs: unknown('not_applicable_without_pcb_document'),
        netClasses: unknown('not_applicable_without_pcb_document'),
        netRules: unknown('not_applicable_without_pcb_document'),
        routingRuleFacts: unknown('not_applicable_without_pcb_document'),
        details: { components: [], pins: [], pads: [], footprints: [], nets: [], netClasses: [], netRules: [], layers: [], stackup: none,
          copperPrimitives: [], pouredCopperRegions: [], constraintRegions: [], primitiveInventory: [], differentialPairs: [], boardInventory },
      };
    }
    facts.details.boardInventory = boardInventory;

    emitCaptureProgress(onProgress, '对象捕获完成，正在复核工程焦点是否变化…');
    const projectAfter = await api.dmt_Project.getCurrentProjectInfo();
    const currentAfter = await api.dmt_SelectControl.getCurrentDocumentInfo();
    if (projectAfter?.uuid !== projectInfo.uuid || currentAfter?.uuid !== current.uuid ||
      currentAfter?.documentType !== current.documentType ||
      (current.parentProjectUuid && currentAfter?.parentProjectUuid !== current.parentProjectUuid)) {
      return failure('active_target_changed_during_capture');
    }

    return {
      status: 'observed',
      project,
      currentDocument: document,
      board,
      statistics: {
        components: facts.components,
        logicalPins: facts.logicalPins,
        physicalPads: facts.physicalPads,
        nets: facts.nets,
        copperLayers: facts.copperLayers,
        trackPrimitives: facts.trackPrimitives,
        vias: facts.vias,
        boardOutlines: facts.boardOutlines,
        copperPours: facts.copperPours,
        pouredCopperRegions: facts.pouredCopperRegions,
        constraintRegions: facts.constraintRegions,
        primitiveInventory: facts.primitiveInventory ?? unknown('not_applicable_without_pcb_document'),
        physicalStackup: facts.physicalStackup ?? unknown('not_applicable_without_pcb_document'),
        explicitNoConnects: facts.explicitNoConnects ?? unknown('only_available_on_current_schematic_page'),
        differentialPairs: facts.differentialPairs ?? unknown('not_applicable_without_pcb_document'),
        netClasses: facts.netClasses ?? unknown('not_applicable_without_pcb_document'),
        netRules: facts.netRules ?? unknown('not_applicable_without_pcb_document'),
        routingRuleFacts: facts.routingRuleFacts ?? unknown('not_applicable_without_pcb_document'),
      },
      details: facts.details,
      diagnostics: association.reason ? [association.reason] : [],
    };
  } catch {
    return failure('current_document_capture_failed');
  }
}
