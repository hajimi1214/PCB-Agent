const COMPONENT_FIELDS = [
  ['component_primitive_id', 'primitiveId'], ['component_designator', 'designator'],
  ['component_name', 'name'], ['component_unique_id', 'uniqueId'], ['x', 'x'], ['y', 'y'],
  ['rotation', 'rotation'], ['mirror', 'mirror'], ['layer', 'layer'],
  ['primitive_lock', 'primitiveLock'], ['component_type', 'componentType'], ['add_into_bom', 'addIntoBom'],
  ['library_component_library_uuid', 'libraryComponentLibraryUuid'],
  ['library_component_uuid', 'libraryComponentUuid'], ['library_component_name', 'libraryComponentName'],
  ['footprint_library_uuid', 'footprintLibraryUuid'], ['footprint_uuid', 'footprintUuid'],
  ['footprint_name', 'footprintName'], ['manufacturer', 'manufacturer'],
  ['manufacturer_id', 'manufacturerId'], ['supplier', 'supplier'], ['supplier_id', 'supplierId'],
  ['other_properties_json', 'otherProperty'],
];
const COMPONENT_COLUMNS = COMPONENT_FIELDS.map(([column]) => column);

const METADATA_COLUMNS = [
  'schema_id', 'row_type', 'project_uuid', 'document_uuid', 'document_type',
  'board_name', 'board_identity', 'board_parent_project_uuid', 'board_schematic_uuid',
  'board_pcb_uuid', 'captured_at', 'component_inventory_status',
  'component_inventory_reason', 'component_count_reported',
];

const COLUMNS = [...METADATA_COLUMNS, ...COMPONENT_COLUMNS];

function unknown(reason) {
  return `UNKNOWN:${reason || 'not_observed'}`;
}

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function factValue(fact, missingReason = 'not_observed') {
  if (fact?.status !== 'observed') return unknown(fact?.reason || missingReason);
  return fact.value === null || fact.value === undefined ? '' : fact.value;
}

function objectField(objectFact, key, missingReason) {
  if (objectFact?.status !== 'observed') return unknown(objectFact?.reason || missingReason);
  const value = objectFact.value;
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return unknown(missingReason);
  const field = value[key];
  return field && typeof field === 'object' && Object.hasOwn(field, 'status')
    ? factValue(field, missingReason)
    : field === null || field === undefined ? '' : field;
}

function componentField(component, key) {
  const value = factValue(component?.[key], `component_${key}_unavailable`);
  if (key === 'otherProperty' && value !== '' && !String(value).startsWith('UNKNOWN:')) {
    try { return JSON.stringify(value); } catch { return 'UNKNOWN:component_other_properties_not_serializable'; }
  }
  return value;
}

function inventoryMetadata(snapshot, capturedAt) {
  const coverage = snapshot?.statistics?.components;
  const coverageStatus = typeof coverage?.status === 'string' ? coverage.status : 'unknown';
  const coverageReason = coverage?.reason || (coverage ? '' : 'component_inventory_unavailable');
  const document = snapshot?.currentDocument;
  const board = snapshot?.board;
  const time = typeof capturedAt === 'string' && capturedAt.length > 0
    ? capturedAt : unknown('capture_time_unavailable');
  return [
    'pcb-agent-component-inventory/3',
    null,
    objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
    objectField(document, 'uuid', 'document_identity_unavailable'),
    objectField(document, 'documentType', 'document_type_unavailable'),
    objectField(board, 'name', 'board_name_unavailable'),
    objectField(board, 'identity', 'board_identity_unavailable'),
    objectField(board, 'parentProjectUuid', 'board_parent_project_identity_unavailable'),
    objectField(board, 'schematicUuid', 'board_schematic_identity_unavailable'),
    objectField(board, 'pcbUuid', 'board_pcb_identity_unavailable'),
    time,
    coverageStatus,
    coverageReason,
    coverage?.status === 'observed' && Number.isSafeInteger(coverage.value?.count)
      ? coverage.value.count
      : unknown(coverage?.reason || 'component_inventory_count_unavailable'),
  ];
}

/**
 * Serialize only the component facts captured by the extension.
 * This is not a complete BOM: no price, stock, or Pin-to-Pad relationship is inferred.
 */
export function buildComponentInventoryCsv(snapshot, capturedAt) {
  const metadata = inventoryMetadata(snapshot, capturedAt);
  const components = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : [];
  const rows = components.length
    ? components.map(component => [
      ...metadata.slice(0, 1), 'component', ...metadata.slice(2),
      ...COMPONENT_FIELDS.map(([, field]) => componentField(component, field)),
    ])
    : [[
      ...metadata.slice(0, 1), 'summary', ...metadata.slice(2),
      ...Array(COMPONENT_COLUMNS.length).fill(''),
    ]];
  const csvRows = [[...METADATA_COLUMNS, ...COMPONENT_COLUMNS], ...rows];
  return `\uFEFF${csvRows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
