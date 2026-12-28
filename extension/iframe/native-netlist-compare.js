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

function inspectNetlist(netlist, side, expectedProjectUuid, sourceMetadata) {
  const issues = new Set();
  const expectedUnits = side === 'schematic' ? '10mil' : 'mil';
  if (!isRecord(netlist)) return { issues: new Set(['netlist_structure_unknown']), structurallyValid: false };

  if (!isRecord(sourceMetadata) || sourceMetadata.format !== 'JLCEDA') issues.add('source_format_unknown');
  const unitEvidence = sourceMetadata?.units;
  if (!isRecord(unitEvidence) || unitEvidence.status !== 'observed' || unitEvidence.source !== 'native_api' ||
    unitEvidence.value !== expectedUnits) issues.add('source_units_unknown');
  if (sourceMetadata?.coverage?.status === 'complete') issues.add('coverage_claim_unverified');
  else issues.add('coverage_unknown');

  if (typeof netlist.projectId !== 'string' || !netlist.projectId) issues.add('project_identity_unknown');
  else if (netlist.projectId !== expectedProjectUuid) issues.add('project_mismatch');

  if (!isRecord(netlist.components)) {
    return { issues: new Set([...issues, 'component_inventory_unknown']), structurallyValid: false };
  }
  const componentEntries = Object.entries(netlist.components);
  if (componentEntries.length > MAX_COMPONENTS) {
    return { issues: new Set([...issues, 'input_too_large']), structurallyValid: false };
  }

  const components = new Map();
  const seenDesignators = new Set();
  let pinCount = 0;
  let structurallyValid = true;
  for (const [, component] of componentEntries) {
    const designator = component?.props?.Designator;
    if (!isRecord(component) || !isRecord(component.props) || typeof designator !== 'string' || !designator.trim()) {
      issues.add('component_field_unknown');
      structurallyValid = false;
      continue;
    }
    if (seenDesignators.has(designator)) {
      issues.add('duplicate_designator');
      structurallyValid = false;
      continue;
    }
    seenDesignators.add(designator);
    if (!isRecord(component.pinInfoMap)) {
      issues.add('pin_inventory_unknown');
      structurallyValid = false;
      continue;
    }

    const pins = new Map();
    for (const pin of Object.values(component.pinInfoMap)) {
      pinCount += 1;
      if (pinCount > MAX_PINS) {
        issues.add('input_too_large');
        structurallyValid = false;
        break;
      }
      if (!isRecord(pin) || typeof pin.number !== 'string' || !pin.number.trim() ||
        !Object.prototype.hasOwnProperty.call(pin, 'net') ||
        (pin.net !== null && typeof pin.net !== 'string')) {
        issues.add('pin_or_net_field_unknown');
        structurallyValid = false;
        continue;
      }
      if (pins.has(pin.number)) {
        issues.add('duplicate_pin_number');
        structurallyValid = false;
        continue;
      }
      pins.set(pin.number, pin.net === '' ? null : pin.net);
    }
    components.set(designator, pins);
  }

  return { issues, components, pinCount, structurallyValid };
}

function result(status, reasonCodes, counts = EMPTY_COUNTS) {
  return {
    schema: 'pcb-agent/native-netlist-compare/1',
    status,
    reasonCodes: [...reasonCodes].sort(),
    counts: { ...counts },
    device_pin_to_pad_mapping: 'unknown',
    meaning: 'SCH/PCB native declaration equality only; no physical Pad mapping, copper connectivity, DRC, or manufacturing verification.',
  };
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
  return differences.size ? result('mismatch', differences, counts) : result('match', [], counts);
}
