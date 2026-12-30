const MAX_NETLIST_BYTES = 4 * 1024 * 1024;
const MAX_COMPONENTS = 16_384;
const MAX_PINS = 131_072;

const EMPTY_COUNTS = {
  schematic_component_count: null,
  pcb_component_count: null,
  schematic_pin_count: null,
  pcb_pin_count: null,
  component_missing_from_pcb: null,
  component_extra_on_pcb: null,
  pin_missing_from_pcb: null,
  pin_extra_on_pcb: null,
  net_assignment_mismatches: null,
};
const verifiedCaptureCoverage = new WeakMap();
const verifiedComparisons = new WeakMap();

function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function utf8Length(value) {
  let bytes = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0);
    bytes += codePoint <= 0x7f ? 1 : codePoint <= 0x7ff ? 2 : codePoint <= 0xffff ? 3 : 4;
    if (bytes > MAX_NETLIST_BYTES) return bytes;
  }
  return bytes;
}

function readInput(input) {
  if (typeof input === 'string') {
    if (utf8Length(input) > MAX_NETLIST_BYTES) return { error: 'input_too_large' };
    try {
      return { value: JSON.parse(input) };
    } catch {
      return { error: 'input_invalid' };
    }
  }
  if (!isRecord(input)) return { error: 'input_invalid' };
  try {
    const serialized = JSON.stringify(input);
    if (typeof serialized !== 'string') return { error: 'input_invalid' };
    if (utf8Length(serialized) > MAX_NETLIST_BYTES) return { error: 'input_too_large' };
    return { value: input };
  } catch {
    return { error: 'input_invalid' };
  }
}

function observedString(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.trim()
    ? fact.value : null;
}

function normalizedNet(value) {
  return value === null || value === '' ? null : typeof value === 'string' ? value : undefined;
}

function serializedNetlist(netlist) {
  try { return JSON.stringify(netlist); }
  catch { return null; }
}

function inspectNetlist(netlist, side, expectedProjectUuid, sourceMetadata, requireCoverage = true) {
  const issues = new Set();
  if (!isRecord(netlist)) return { issues: new Set(['netlist_structure_unknown']), structurallyValid: false };

  if (!isRecord(sourceMetadata) || sourceMetadata.format !== 'JLCEDA') issues.add('source_format_unknown');
  let coverageProof = null;
  if (requireCoverage) {
    const registeredProof = verifiedCaptureCoverage.get(sourceMetadata?.coverage);
    if (registeredProof?.side !== side || registeredProof?.projectUuid !== expectedProjectUuid ||
      registeredProof?.netlistContent !== serializedNetlist(netlist)) issues.add('coverage_unknown');
    else coverageProof = registeredProof;
  }

  if (typeof netlist.projectId !== 'string' || !netlist.projectId) issues.add('project_identity_unknown');
  else if (netlist.projectId !== expectedProjectUuid) issues.add('project_mismatch');

  if (!Array.isArray(netlist.components) && !isRecord(netlist.components)) {
    return { issues: new Set([...issues, 'component_inventory_unknown']), structurallyValid: false };
  }
  const componentEntries = Array.isArray(netlist.components)
    ? netlist.components.map((component, index) => [String(index), component])
    : Object.entries(netlist.components);
  if (componentEntries.length > MAX_COMPONENTS) {
    return { issues: new Set([...issues, 'input_too_large']), structurallyValid: false };
  }

  const components = new Map();
  const componentRows = new Map();
  const seenDesignators = new Set();
  const seenComponentIds = new Set();
  let pinCount = 0;
  let structurallyValid = true;
  for (const [, component] of componentEntries) {
    const props = isRecord(component?.props) ? component.props
      : isRecord(component?.properties) ? component.properties : {};
    const designator = props?.Designator ?? component?.designator;
    const uniqueId = props?.['Unique ID'] ?? component?.uniqueId ?? component?.uid ?? component?.id;
    if (!isRecord(component) || typeof designator !== 'string' || !designator.trim() ||
      typeof uniqueId !== 'string' || !uniqueId.trim()) {
      issues.add('component_field_unknown');
      structurallyValid = false;
      continue;
    }
    if (seenComponentIds.has(uniqueId)) {
      issues.add('duplicate_component_identity');
      structurallyValid = false;
      continue;
    }
    seenComponentIds.add(uniqueId);
    if (seenDesignators.has(designator)) {
      issues.add('duplicate_designator');
      structurallyValid = false;
      continue;
    }
    seenDesignators.add(designator);
    const rawPins = component.pinInfoMap ?? component.pins ?? component.pinInfo;
    if (!Array.isArray(rawPins) && !isRecord(rawPins)) {
      issues.add('pin_inventory_unknown');
      structurallyValid = false;
      continue;
    }

    const pins = new Map();
    const pinValues = Array.isArray(rawPins) ? rawPins : Object.values(rawPins);
    for (const pin of pinValues) {
      pinCount += 1;
      if (pinCount > MAX_PINS) {
        issues.add('input_too_large');
        structurallyValid = false;
        break;
      }
      const number = pin?.number ?? pin?.pinNumber ?? pin?.num;
      const hasNet = isRecord(pin) && (Object.prototype.hasOwnProperty.call(pin, 'net') ||
        Object.prototype.hasOwnProperty.call(pin, 'netName'));
      const rawNet = hasNet && Object.prototype.hasOwnProperty.call(pin, 'net') ? pin.net : pin?.netName;
      const net = normalizedNet(rawNet);
      if (!isRecord(pin) || typeof number !== 'string' || !number.trim() || !hasNet || net === undefined) {
        issues.add('pin_or_net_field_unknown');
        structurallyValid = false;
        continue;
      }
      if (pins.has(number)) {
        issues.add('duplicate_pin_number');
        structurallyValid = false;
        continue;
      }
      pins.set(number, net);
    }
    components.set(designator, pins);
    componentRows.set(uniqueId, { designator, pins });
  }

  return { issues, components, componentRows, pinCount, structurallyValid, coverageProof };
}

export function proveNativeNetlistCaptureCoverage(netlist, snapshot, side, captureTargetSha256) {
  const projectUuid = snapshot?.project?.status === 'observed' &&
    typeof snapshot.project.value?.uuid === 'string' ? snapshot.project.value.uuid : null;
  const currentDocument = snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value : null;
  const pcbUuid = observedString(snapshot?.board?.value?.pcbUuid);
  const schematicUuid = observedString(snapshot?.board?.value?.schematicUuid);
  if (!projectUuid || !currentDocument || !pcbUuid || !schematicUuid ||
    !/^[a-f0-9]{64}$/.test(captureTargetSha256 || '') ||
    !['schematic', 'pcb'].includes(side) || currentDocument.documentType !== (side === 'schematic' ? 1 : 3)) return null;

  const parsed = inspectNetlist(netlist, side, projectUuid, { format: 'JLCEDA' }, false);
  if (!parsed.structurallyValid || parsed.issues.size || !parsed.componentRows) return null;
  const components = snapshot?.details?.components;
  if (!Array.isArray(components) || snapshot.statistics?.components?.status !== 'observed' ||
    snapshot.statistics.components.value?.count !== components.length) return null;

  const componentByPrimitiveId = new Map();
  const liveByUniqueId = new Map();
  for (const component of components) {
    const primitiveId = observedString(component.primitiveId);
    const uniqueId = observedString(component.uniqueId);
    const designator = observedString(component.designator);
    if (!primitiveId || !uniqueId || !designator || componentByPrimitiveId.has(primitiveId) ||
      liveByUniqueId.has(uniqueId)) return null;
    componentByPrimitiveId.set(primitiveId, { uniqueId, designator });
    liveByUniqueId.set(uniqueId, { designator, pins: new Map() });
  }
  if (parsed.componentRows.size !== liveByUniqueId.size) return null;
  for (const [uniqueId, live] of liveByUniqueId) {
    const exported = parsed.componentRows.get(uniqueId);
    if (!exported || exported.designator !== live.designator) return null;
  }

  const expectedPageCount = side === 'schematic' ? snapshot.details?.boardInventory?.value
    ?.filter(row => observedString(row.parentProjectUuid) === projectUuid &&
      observedString(row.pcbUuid) === pcbUuid && observedString(row.schematicUuid) === schematicUuid &&
      row.current?.status === 'observed' && row.current.value === true) : null;
  if (side === 'schematic') {
    const rows = expectedPageCount;
    if (!Array.isArray(rows) || rows.length !== 1 || rows[0].schematicPageCount?.status !== 'observed' ||
      rows[0].schematicPageCount.value !== 1 || rows[0].schematicPageUuids?.status !== 'observed' ||
      !Array.isArray(rows[0].schematicPageUuids.value) || rows[0].schematicPageUuids.value.length !== 1 ||
      rows[0].schematicPageUuids.value[0] !== currentDocument.uuid) return null;
    if (snapshot.statistics?.logicalPins?.status !== 'observed' ||
      snapshot.statistics.logicalPins.value?.scope !== 'current_schematic_page' ||
      !Array.isArray(snapshot.details?.pins) || snapshot.statistics.logicalPins.value.count !== snapshot.details.pins.length) return null;
    for (const pin of snapshot.details.pins) {
      const componentId = observedString(pin.componentPrimitiveId);
      const component = componentByPrimitiveId.get(componentId);
      const number = observedString(pin.number);
      if (!component || !number) return null;
      const target = liveByUniqueId.get(component.uniqueId);
      if (target.pins.has(number)) return null;
      target.pins.set(number, null);
    }
  } else {
    if (snapshot.statistics?.physicalPads?.status !== 'observed' ||
      snapshot.statistics.physicalPads.value?.scope !== 'current_pcb_document' ||
      !Array.isArray(snapshot.details?.pads) || snapshot.statistics.physicalPads.value.count !== snapshot.details.pads.length) return null;
    for (const pad of snapshot.details.pads) {
      const componentId = observedString(pad.componentPrimitiveId);
      const number = observedString(pad.number);
      const net = pad.net?.status === 'observed' ? normalizedNet(pad.net.value) : undefined;
      const component = componentByPrimitiveId.get(componentId);
      if (!component || !number || net === undefined) return null;
      const target = liveByUniqueId.get(component.uniqueId);
      if (target.pins.has(number)) return null;
      target.pins.set(number, net);
    }
  }

  let pinCount = 0;
  for (const [uniqueId, live] of liveByUniqueId) {
    const exported = parsed.componentRows.get(uniqueId);
    if (exported.pins.size !== live.pins.size) return null;
    for (const [number, net] of live.pins) {
      if (!exported.pins.has(number) || (side === 'pcb' && exported.pins.get(number) !== net)) return null;
    }
    pinCount += live.pins.size;
  }
  const proof = Object.freeze({ status: 'verified', method: 'live_capture_exact_inventory/1', scope: side,
    componentCount: liveByUniqueId.size, pinCount });
  verifiedCaptureCoverage.set(proof, { side, projectUuid, pcbUuid, schematicUuid, captureTargetSha256,
    netlistContent: serializedNetlist(netlist) });
  return proof;
}

function result(status, reasonCodes, counts = EMPTY_COUNTS, coverageStatus = 'unknown') {
  return {
    schema: 'pcb-agent/native-netlist-compare/1',
    status,
    reasonCodes: Object.freeze([...reasonCodes].sort()),
    counts: Object.freeze({ ...counts }),
    device_pin_to_pad_mapping: 'unknown',
    coverage_status: coverageStatus,
    meaning: 'SCH/PCB native declaration equality only; no physical Pad mapping, copper connectivity, DRC, or manufacturing verification.',
  };
}

export function bindNativeNetlistComparisonTarget(comparison, target, sequence) {
  if (!isRecord(target) || typeof target.projectUuid !== 'string' || typeof target.pcbUuid !== 'string' ||
    typeof target.schematicUuid !== 'string' || !Number.isSafeInteger(sequence)) return null;
  if (!isRecord(comparison)) return null;
  const bound = Object.freeze({ ...comparison, target: Object.freeze({ ...target }), sequence });
  const proof = verifiedComparisons.get(comparison);
  if (proof && proof.projectUuid === target.projectUuid && proof.pcbUuid === target.pcbUuid &&
    proof.schematicUuid === target.schematicUuid) verifiedComparisons.set(bound, proof);
  return bound;
}

export function isVerifiedNativeNetlistComparison(comparison, target, captureTargetSha256) {
  const proof = verifiedComparisons.get(comparison);
  return Boolean(proof && /^[a-f0-9]{64}$/.test(captureTargetSha256 || '') &&
    proof.pcbCaptureTargetSha256 === captureTargetSha256 &&
    comparison?.coverage_status === 'verified' && comparison.status === proof.status &&
    ['match', 'mismatch'].includes(proof.status) && proof.projectUuid === target?.projectUuid &&
    proof.pcbUuid === target?.pcbUuid && proof.schematicUuid === target?.schematicUuid &&
    comparison.target?.projectUuid === target.projectUuid && comparison.target?.pcbUuid === target.pcbUuid &&
    comparison.target?.schematicUuid === target.schematicUuid);
}

/** Compare observed JLCEDA declarations; report match only when coverage can be proven. */
export function compareNativeNetlists({
  schematicNetlist, pcbNetlist, expectedProjectUuid, schematicSourceMetadata, pcbSourceMetadata,
} = {}) {
  if (typeof expectedProjectUuid !== 'string' || !expectedProjectUuid) {
    return result('unknown', ['expected_project_identity_unknown']);
  }

  const schematicInput = readInput(schematicNetlist);
  const pcbInput = readInput(pcbNetlist);
  if (schematicInput.error || pcbInput.error) {
    return result('unknown', [schematicInput.error, pcbInput.error].filter(Boolean));
  }

  const schematic = inspectNetlist(schematicInput.value, 'schematic', expectedProjectUuid, schematicSourceMetadata);
  const pcb = inspectNetlist(pcbInput.value, 'pcb', expectedProjectUuid, pcbSourceMetadata);
  const issues = new Set([...schematic.issues, ...pcb.issues]);
  if (schematic.coverageProof && pcb.coverageProof &&
    (schematic.coverageProof.pcbUuid !== pcb.coverageProof.pcbUuid ||
      schematic.coverageProof.schematicUuid !== pcb.coverageProof.schematicUuid)) issues.add('coverage_target_mismatch');
  if (!schematic.structurallyValid || !pcb.structurallyValid ||
    issues.has('source_format_unknown') || issues.has('project_identity_unknown') || issues.has('project_mismatch')) {
    return result('unknown', issues);
  }

  const counts = {
    schematic_component_count: schematic.components.size,
    pcb_component_count: pcb.components.size,
    schematic_pin_count: schematic.pinCount,
    pcb_pin_count: pcb.pinCount,
    component_missing_from_pcb: 0,
    component_extra_on_pcb: 0,
    pin_missing_from_pcb: 0,
    pin_extra_on_pcb: 0,
    net_assignment_mismatches: 0,
  };

  for (const [designator, schematicPins] of schematic.components) {
    const pcbPins = pcb.components.get(designator);
    if (!pcbPins) {
      counts.component_missing_from_pcb += 1;
      counts.pin_missing_from_pcb += schematicPins.size;
      continue;
    }
    for (const [pinNumber, schematicNet] of schematicPins) {
      if (!pcbPins.has(pinNumber)) counts.pin_missing_from_pcb += 1;
      else if (pcbPins.get(pinNumber) !== schematicNet) counts.net_assignment_mismatches += 1;
    }
  }
  for (const [designator, pcbPins] of pcb.components) {
    const schematicPins = schematic.components.get(designator);
    if (!schematicPins) {
      counts.component_extra_on_pcb += 1;
      counts.pin_extra_on_pcb += pcbPins.size;
      continue;
    }
    for (const pinNumber of pcbPins.keys()) {
      if (!schematicPins.has(pinNumber)) counts.pin_extra_on_pcb += 1;
    }
  }

  const differences = new Set();
  if (counts.component_missing_from_pcb || counts.component_extra_on_pcb) differences.add('component_set_mismatch');
  if (counts.pin_missing_from_pcb || counts.pin_extra_on_pcb) differences.add('pin_set_mismatch');
  if (counts.net_assignment_mismatches) differences.add('net_assignment_mismatch');
  if (issues.size) return result('unknown', issues, counts);
  const comparison = differences.size
    ? result('mismatch', differences, counts, 'verified')
    : result('match', [], counts, 'verified');
  const schematicTarget = schematic.coverageProof;
  const pcbTarget = pcb.coverageProof;
  if (schematicTarget && pcbTarget && schematicTarget.projectUuid === pcbTarget.projectUuid &&
    schematicTarget.pcbUuid === pcbTarget.pcbUuid && schematicTarget.schematicUuid === pcbTarget.schematicUuid) {
    verifiedComparisons.set(comparison, { status: comparison.status, projectUuid: expectedProjectUuid,
      pcbUuid: pcbTarget.pcbUuid, schematicUuid: pcbTarget.schematicUuid,
      pcbCaptureTargetSha256: pcbTarget.captureTargetSha256 });
  }
  return Object.freeze(comparison);
}
