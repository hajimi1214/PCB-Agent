const PIN_FIELDS = [
  ['owner_component_primitive_id', 'componentPrimitiveId'],
  ['owner_component_designator', 'designator'],
  ['pin_primitive_id', 'primitiveId'],
  ['pin_number', 'number'],
  ['pin_name', 'name'],
  ['net_name', 'net'],
];

const METADATA_COLUMNS = [
  'schema_id', 'row_type', 'capture_scope', 'project_uuid', 'document_uuid', 'document_type',
  'board_name', 'board_identity', 'captured_at', 'logical_pin_inventory_status',
  'logical_pin_inventory_reason', 'logical_pin_count_reported',
  'explicit_nc_inventory_status', 'explicit_nc_inventory_reason', 'explicit_nc_count_reported',
];

function unknown(reason) {
  return `UNKNOWN:${reason || 'not_observed'}`;
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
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

function coverageValue(coverage, key, missingReason) {
  if (coverage?.status !== 'observed') return unknown(coverage?.reason || missingReason);
  const value = coverage.value?.[key];
  return Number.isSafeInteger(value) && value >= 0 ? value : unknown(missingReason);
}

function coverageStatus(coverage, missingReason) {
  return typeof coverage?.status === 'string' ? coverage.status : unknown(missingReason);
}

function coverageReason(coverage) {
  return coverage?.reason || '';
}

/** Export only Pins positively marked noConnect=true on the current schematic page. */
export function buildSchematicNcCsv(snapshot, capturedAt) {
  const logicalPins = snapshot?.statistics?.logicalPins;
  const explicitNoConnects = snapshot?.statistics?.explicitNoConnects;
  const documentType = objectField(snapshot?.currentDocument, 'documentType', 'document_type_unavailable');
  const isSchematicPage = documentType === 1;
  const metadata = [
    'pcb-agent-schematic-explicit-nc/1',
    null,
    isSchematicPage ? 'current_schematic_page' : 'unknown_or_non_schematic_document',
    objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
    objectField(snapshot?.currentDocument, 'uuid', 'document_identity_unavailable'),
    documentType,
    objectField(snapshot?.board, 'name', 'board_name_unavailable'),
    objectField(snapshot?.board, 'identity', 'board_identity_unavailable'),
    typeof capturedAt === 'string' && capturedAt.length > 0 ? capturedAt : unknown('capture_time_unavailable'),
    coverageStatus(logicalPins, 'logical_pin_inventory_unavailable'),
    coverageReason(logicalPins),
    coverageValue(logicalPins, 'count', 'logical_pin_count_unavailable'),
    coverageStatus(explicitNoConnects, 'explicit_nc_inventory_unavailable'),
    coverageReason(explicitNoConnects),
    coverageValue(explicitNoConnects, 'count', 'explicit_nc_count_unavailable'),
  ];
  const pins = isSchematicPage && Array.isArray(snapshot?.details?.pins)
    ? snapshot.details.pins.filter(pin => pin?.noConnect?.status === 'observed' && pin.noConnect.value === true)
    : [];
  const rows = pins.length
    ? pins.map(pin => [
      ...metadata.slice(0, 1), 'explicit_nc_pin', ...metadata.slice(2),
      ...PIN_FIELDS.map(([, field]) => factValue(pin?.[field], `pin_${field}_unavailable`)),
    ])
    : [[
      ...metadata.slice(0, 1), 'summary', ...metadata.slice(2),
      ...Array(PIN_FIELDS.length).fill(''),
    ]];
  return `\uFEFF${[[...METADATA_COLUMNS, ...PIN_FIELDS.map(([column]) => column)], ...rows]
    .map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
