import { buildComponentRollup } from './component-rollup.js';

const COLUMNS = [
  'schema_id', 'row_type', 'captured_at', 'project_uuid', 'document_uuid', 'document_type',
  'capture_scope', 'component_inventory_status', 'component_inventory_reason',
  'captured_component_count', 'reported_component_count',
  'device_library_uuid', 'device_uuid', 'device_names',
  'footprint_library_uuid', 'footprint_uuid', 'footprint_names',
  'quantity', 'references', 'unknown_reference_count',
  'unclassified_component_index', 'unclassified_designator', 'unclassified_reason',
  'price_data_status', 'stock_data_status', 'replacement_compatibility_status',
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

function objectField(objectFact, key, missingReason) {
  if (objectFact?.status !== 'observed') return unknown(objectFact?.reason || missingReason);
  const value = objectFact.value;
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return unknown(missingReason);
  return value[key] === null || value[key] === undefined ? '' : value[key];
}

function jsonList(values) {
  try { return JSON.stringify(values); } catch { return unknown('serialization_failed'); }
}

/** Export captured device/footprint quantities only; this does not provide BOM pricing or compatibility. */
export function buildComponentRollupCsv(snapshot, capturedAt) {
  const rollup = buildComponentRollup(snapshot);
  const common = [
    'pcb-agent-component-rollup/1',
    null,
    typeof capturedAt === 'string' && capturedAt.length > 0 ? capturedAt : unknown('capture_time_unavailable'),
    objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
    objectField(snapshot?.currentDocument, 'uuid', 'document_identity_unavailable'),
    objectField(snapshot?.currentDocument, 'documentType', 'document_type_unavailable'),
    rollup.scope,
    rollup.coverageStatus,
    rollup.coverageReason || '',
    rollup.capturedCount ?? unknown('component_capture_count_unavailable'),
    rollup.reportedCount ?? unknown(rollup.coverageReason || 'component_inventory_count_unavailable'),
  ];
  const unavailableCommercialData = ['not_connected', 'not_connected', 'not_evaluated'];
  const rows = [
    ...rollup.groups.map(group => [
      ...common.slice(0, 1), 'device_footprint_group', ...common.slice(2),
      group.device.libraryUuid, group.device.uuid, jsonList(group.device.names),
      group.footprint.libraryUuid, group.footprint.uuid, jsonList(group.footprint.names),
      group.quantity, jsonList(group.references), group.unknownReferenceCount,
      '', '', '', ...unavailableCommercialData,
    ]),
    ...rollup.unclassified.map(component => [
      ...common.slice(0, 1), 'unclassified_component', ...common.slice(2),
      '', '', '', '', '', '', '', '', '',
      component.componentIndex,
      component.reference ?? unknown('component_designator_unavailable'),
      jsonList(component.reasons), ...unavailableCommercialData,
    ]),
  ];

  if (rows.length === 0) {
    rows.push([
      ...common.slice(0, 1), 'summary', ...common.slice(2),
      ...Array(COLUMNS.length - common.length - unavailableCommercialData.length).fill(''),
      ...unavailableCommercialData,
    ]);
  }

  return `\uFEFF${[COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
