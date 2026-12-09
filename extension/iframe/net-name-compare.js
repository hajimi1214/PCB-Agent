const LIMITATIONS = [
  'schematic_net_api_alpha',
  'schematic_net_read_from_pcb_focus_unverified',
  'net_name_comparison_does_not_verify_connectivity',
];

function emptyResult(status, reason, schematicUuid = null) {
  return {
    status,
    reason: [reason],
    schematicUuid,
    schematicCount: null,
    pcbCount: null,
    schematicNames: null,
    pcbNames: null,
    commonNames: null,
    schematicOnly: null,
    pcbOnly: null,
    limitations: [...LIMITATIONS],
  };
}

function collectUniqueNames(rows, getName, reasons, invalidReason, duplicateReason) {
  const names = [];
  const seen = new Set();
  let complete = true;
  for (const row of rows) {
    const name = getName(row);
    if (typeof name !== 'string' || name.length === 0) {
      reasons.add(invalidReason);
      complete = false;
      continue;
    }
    if (seen.has(name)) {
      reasons.add(duplicateReason);
      complete = false;
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  return { names, complete };
}

function collectPcbNames(rows, reasons) {
  const names = [];
  const seen = new Set();
  let complete = true;
  for (const row of rows) {
    if (row?.name?.status !== 'observed') {
      reasons.add('pcb_net_name_unknown');
      if (typeof row?.name?.reason === 'string' && row.name.reason) reasons.add(row.name.reason);
      complete = false;
      continue;
    }
    const name = row.name.value;
    if (typeof name !== 'string' || name.length === 0) {
      reasons.add('pcb_net_name_invalid');
      complete = false;
      continue;
    }
    if (seen.has(name)) {
      reasons.add('pcb_net_name_duplicate');
      complete = false;
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  return { names, complete };
}

/** Compare returned Net names only; this does not validate electrical connectivity. */
export function compareNetNameInventories({ pcbNetsFact, pcbNetRows, schematicProjectNets, schematicUuid } = {}) {
  if (typeof schematicUuid !== 'string' || schematicUuid.length === 0) {
    return emptyResult('unknown', 'schematic_uuid_unavailable');
  }
  if (!Array.isArray(schematicProjectNets) || schematicProjectNets.some(project =>
    !project || typeof project !== 'object' || typeof project.schematicUuid !== 'string')) {
    return emptyResult('unknown', 'schematic_project_inventory_invalid', schematicUuid);
  }
  const matches = schematicProjectNets.filter(project => project.schematicUuid === schematicUuid);
  if (matches.length === 0) return emptyResult('unknown', 'schematic_project_missing', schematicUuid);
  if (matches.length !== 1) return emptyResult('unknown', 'schematic_project_ambiguous', schematicUuid);
  if (!Array.isArray(matches[0].nets)) return emptyResult('unknown', 'schematic_net_inventory_invalid', schematicUuid);
  if (!Array.isArray(pcbNetRows)) return emptyResult('unknown', 'pcb_net_rows_unavailable', schematicUuid);

  const reasons = new Set();
  const schematic = collectUniqueNames(matches[0].nets, net => net?.net, reasons,
    'schematic_net_name_invalid', 'schematic_net_name_duplicate');
  const pcb = collectPcbNames(pcbNetRows, reasons);

  const schematicCount = matches[0].nets.length;
  const reportedPcbCount = pcbNetsFact?.status === 'observed' &&
    Number.isSafeInteger(pcbNetsFact.value?.count) && pcbNetsFact.value.count >= 0
    ? pcbNetsFact.value.count : null;
  if (reportedPcbCount === null) {
    reasons.add('pcb_net_inventory_unknown');
    if (typeof pcbNetsFact?.reason === 'string' && pcbNetsFact.reason) reasons.add(pcbNetsFact.reason);
  } else if (reportedPcbCount !== pcbNetRows.length) {
    reasons.add('pcb_net_inventory_count_mismatch');
  }

  const schematicSet = new Set(schematic.names);
  const pcbSet = new Set(pcb.names);
  return {
    status: schematic.complete && pcb.complete && reportedPcbCount === pcbNetRows.length ? 'observed' : 'partial',
    reason: [...reasons],
    schematicUuid,
    schematicCount,
    pcbCount: reportedPcbCount,
    schematicNames: schematic.names,
    pcbNames: pcb.names,
    commonNames: schematic.names.filter(name => pcbSet.has(name)),
    schematicOnly: schematic.names.filter(name => !pcbSet.has(name)),
    pcbOnly: pcb.names.filter(name => !schematicSet.has(name)),
    limitations: [...LIMITATIONS],
  };
}
