const METADATA_COLUMNS = [
  'schema_id', 'row_type', 'captured_at', 'project_uuid', 'document_uuid', 'document_type',
  'footprint_library_uuid', 'footprint_uuid', 'geometry_uuid', 'geometry_status',
  'geometry_reason', 'footprint_pad_count',
];

const PAD_COLUMNS = [
  'pad_id', 'pad_number', 'shape', 'type', 'plated', 'x_local_mil', 'y_local_mil',
  'rotation_degrees', 'width_mil', 'height_mil', 'layer_ids_json', 'hole_type',
  'hole_diameter_mil', 'slot_size_json', 'bbox_json',
];

const COLUMNS = [...METADATA_COLUMNS, ...PAD_COLUMNS];

function unknown(reason) {
  return `UNKNOWN:${reason || 'not_observed'}`;
}

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (typeof value === 'string' && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function factValue(fact, missingReason) {
  if (fact?.status !== 'observed') return unknown(fact?.reason || missingReason);
  return fact.value === null || fact.value === undefined ? unknown('observed_value_missing') : fact.value;
}

function holeTypeValue(fact) {
  return fact?.status === 'observed' && fact.value === null ? 'NONE'
    : factValue(fact, 'footprint_pad_hole_type_unavailable');
}

function objectField(objectFact, key, missingReason) {
  if (objectFact?.status !== 'observed') return unknown(objectFact?.reason || missingReason);
  const value = objectFact.value;
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, key)) return unknown(missingReason);
  const field = value[key];
  return field && typeof field === 'object' && Object.hasOwn(field, 'status')
    ? factValue(field, missingReason)
    : field === null || field === undefined ? unknown(missingReason) : field;
}

function jsonFact(fact, missingReason) {
  const value = factValue(fact, missingReason);
  if (typeof value === 'string' && value.startsWith('UNKNOWN:')) return value;
  try { return JSON.stringify(value); } catch { return unknown('serialization_failed'); }
}

function footprintMetadata(snapshot, footprint, capturedAt) {
  const geometry = footprint?.geometry;
  const geometryValue = geometry?.status === 'observed' ? geometry.value : null;
  const padFact = geometryValue?.pads;
  const padRows = padFact?.status === 'observed' && Array.isArray(padFact.value) ? padFact.value : null;
  const geometryStatus = geometry?.status !== 'observed' ? geometry?.status || 'unknown'
    : padRows === null ? 'unknown' : 'observed';
  const geometryReason = geometry?.status !== 'observed'
    ? geometry?.reason || 'footprint_geometry_not_observed'
    : padRows === null ? padFact?.reason || 'footprint_pad_list_not_observed' : '';
  return {
    values: [
      'pcb-agent-footprint-pad-library/2',
      null,
      typeof capturedAt === 'string' && capturedAt.length > 0 ? capturedAt : unknown('capture_time_unavailable'),
      objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
      objectField(snapshot?.currentDocument, 'uuid', 'document_identity_unavailable'),
      objectField(snapshot?.currentDocument, 'documentType', 'document_type_unavailable'),
      factValue(footprint?.libraryUuid, 'footprint_library_uuid_unavailable'),
      factValue(footprint?.uuid, 'footprint_uuid_unavailable'),
      geometryValue ? factValue(geometryValue.uuid, 'footprint_geometry_uuid_unavailable') : unknown(geometryReason),
      geometryStatus,
      geometryReason,
      padRows === null ? unknown(geometryReason) : padRows.length,
    ],
    padRows,
  };
}

function padRow(metadata, pad) {
  return [
    ...metadata.slice(0, 1), 'footprint_pad', ...metadata.slice(2),
    factValue(pad?.padId, 'footprint_pad_id_unavailable'),
    factValue(pad?.padNumber, 'footprint_pad_number_unavailable'),
    factValue(pad?.shape, 'footprint_pad_shape_unavailable'),
    factValue(pad?.type, 'footprint_pad_type_unavailable'),
    factValue(pad?.plated, 'footprint_pad_plated_unavailable'),
    factValue(pad?.x, 'footprint_pad_x_unavailable'),
    factValue(pad?.y, 'footprint_pad_y_unavailable'),
    factValue(pad?.rotation, 'footprint_pad_rotation_unavailable'),
    factValue(pad?.width, 'footprint_pad_width_unavailable'),
    factValue(pad?.height, 'footprint_pad_height_unavailable'),
    jsonFact(pad?.layerIds, 'footprint_pad_layer_ids_unavailable'),
    holeTypeValue(pad?.holeType),
    factValue(pad?.holeDiameter, 'footprint_pad_hole_diameter_unavailable'),
    jsonFact(pad?.slotSize, 'footprint_pad_slot_size_unavailable'),
    jsonFact(pad?.bbox, 'footprint_pad_bbox_not_observed'),
  ];
}

/** Export captured footprint-library pad definitions, never PCB-instance connectivity. */
export function buildFootprintPadCsv(snapshot, capturedAt) {
  const footprints = Array.isArray(snapshot?.details?.footprints) ? snapshot.details.footprints : [];
  const rows = [];
  for (const footprint of footprints) {
    const { values, padRows } = footprintMetadata(snapshot, footprint, capturedAt);
    if (padRows?.length) {
      rows.push(...padRows.map(pad => padRow(values, pad)));
      continue;
    }
    const reason = values[10] || (padRows ? 'footprint_pad_list_empty' : 'footprint_pad_list_not_observed');
    const summary = [...values];
    summary[1] = 'footprint_summary';
    summary[10] = reason;
    if (padRows?.length === 0) summary[11] = 0;
    rows.push([...summary, ...Array(PAD_COLUMNS.length).fill('')]);
  }
  if (!rows.length) {
    const metadata = footprintMetadata(snapshot, null, capturedAt).values;
    metadata[1] = 'summary';
    metadata[10] = 'footprint_inventory_not_observed';
    rows.push([...metadata, ...Array(PAD_COLUMNS.length).fill('')]);
  }
  return `\uFEFF${[COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
