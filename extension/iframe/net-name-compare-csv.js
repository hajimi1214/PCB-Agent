const COLUMNS = [
  'schema_id', 'row_type', 'comparison_status', 'comparison_reasons', 'limitations',
  'schematic_uuid', 'project_uuid', 'pcb_document_uuid', 'compared_at',
  'schematic_net_count', 'pcb_net_count', 'common_net_count', 'schematic_only_count', 'pcb_only_count',
  'common_net_name', 'schematic_only_net_name', 'pcb_only_net_name',
];

function unknown(reason) {
  return `UNKNOWN:${reason || 'not_observed'}`;
}

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function listCell(value, missingReason) {
  return Array.isArray(value) ? JSON.stringify(value) : unknown(missingReason);
}

function countCell(value, missingReason) {
  if (Number.isSafeInteger(value) && value >= 0) return value;
  return unknown(missingReason);
}

/** Export only the supplied Net-name comparison; name equality is not connectivity evidence. */
export function buildNetNameComparisonCsv(result, metadata = {}) {
  const status = typeof result?.status === 'string' ? result.status : 'unknown';
  const reasons = listCell(result?.reason, 'comparison_reason_unavailable');
  const limitations = listCell(result?.limitations, 'comparison_limitations_unavailable');
  const schematicNames = result?.schematicNames;
  const pcbNames = result?.pcbNames;
  const commonNames = result?.commonNames;
  const schematicOnly = result?.schematicOnly;
  const pcbOnly = result?.pcbOnly;
  const common = [
    'pcb-agent-net-name-comparison/1', null, status, reasons, limitations,
    typeof result?.schematicUuid === 'string' ? result.schematicUuid : unknown('schematic_uuid_unavailable'),
    typeof metadata.projectUuid === 'string' ? metadata.projectUuid : unknown('project_uuid_unavailable'),
    typeof metadata.pcbDocumentUuid === 'string' ? metadata.pcbDocumentUuid : unknown('pcb_document_uuid_unavailable'),
    typeof metadata.comparedAt === 'string' && metadata.comparedAt ? metadata.comparedAt : unknown('comparison_time_unavailable'),
    countCell(result?.schematicCount, 'schematic_net_count_unavailable'),
    countCell(result?.pcbCount, 'pcb_net_count_unavailable'),
    Array.isArray(commonNames) ? commonNames.length : unknown('common_net_count_unavailable'),
    Array.isArray(schematicOnly) ? schematicOnly.length : unknown('schematic_only_count_unavailable'),
    Array.isArray(pcbOnly) ? pcbOnly.length : unknown('pcb_only_count_unavailable'),
  ];
  const rows = [[...common.slice(0, 1), 'summary', ...common.slice(2), '', '', '']];
  if (Array.isArray(commonNames)) {
    for (const name of commonNames) rows.push([...common.slice(0, 1), 'common_name', ...common.slice(2), name, '', '']);
  }
  if (Array.isArray(schematicOnly)) {
    for (const name of schematicOnly) rows.push([...common.slice(0, 1), 'schematic_only_name', ...common.slice(2), '', name, '']);
  }
  if (Array.isArray(pcbOnly)) {
    for (const name of pcbOnly) rows.push([...common.slice(0, 1), 'pcb_only_name', ...common.slice(2), '', '', name]);
  }
  return `\uFEFF${[COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
