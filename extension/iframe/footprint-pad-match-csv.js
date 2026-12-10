import { buildFootprintPadMatches } from './footprint-pad-match.js';

const COLUMNS = [
  'schema_id', 'row_type', 'captured_at', 'project_uuid', 'document_uuid',
  'component_designator', 'component_primitive_id', 'footprint_uuid', 'footprint_library_uuid',
  'pad_number', 'status', 'reason', 'instance_pad_ids', 'library_pad_ids',
  'metallization_status', 'instance_metallization', 'library_plated', 'metallization_reason',
  'hole_type_status', 'hole_dimensions_status', 'instance_hole_type', 'library_hole_type',
  'instance_hole_dimensions_json', 'library_hole_dimensions_json', 'hole_reason',
  'shape_type_status', 'shape_dimensions_status', 'instance_shape_type', 'library_shape_type',
  'instance_shape_parameters_json', 'library_shape_parameters_json', 'shape_reason',
];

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

function factText(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.length > 0
    ? fact.value : null;
}

function objectField(objectFact, key, missingReason) {
  if (objectFact?.status !== 'observed') return unknown(objectFact?.reason || missingReason);
  const value = objectFact.value?.[key];
  return value === null || value === undefined ? unknown(missingReason) : value;
}

function jsonList(values) {
  try { return JSON.stringify(values); } catch { return unknown('serialization_failed'); }
}

function jsonNullable(value) {
  if (value === null || value === undefined) return '';
  try { return JSON.stringify(value); } catch { return unknown('serialization_failed'); }
}

function footprintForComponent(component, footprints) {
  const uuid = factText(component?.footprintUuid);
  const libraryUuid = factText(component?.footprintLibraryUuid);
  if (uuid === null || libraryUuid === null) return null;
  const matches = footprints.filter(row => factText(row?.uuid) === uuid && factText(row?.libraryUuid) === libraryUuid);
  return matches.length === 1 ? matches[0] : null;
}

function exportRow(metadata, comparison) {
  return [
    ...metadata.slice(0, 1), 'pad_number_match', ...metadata.slice(2),
    comparison.padNumber === null ? unknown(comparison.reason || 'pad_number_unknown') : comparison.padNumber,
    comparison.status || 'unknown', comparison.reason || '',
    jsonList(comparison.instancePadIds), jsonList(comparison.libraryPadIds),
    comparison.metallizationComparison?.status || 'unknown',
    comparison.metallizationComparison?.instanceValue ?? '',
    comparison.metallizationComparison?.libraryValue ?? '',
    comparison.metallizationComparison?.reason || '',
    comparison.holeComparison?.typeStatus || 'unknown',
    comparison.holeComparison?.dimensionsStatus || 'unknown',
    comparison.holeComparison?.instanceType ?? '',
    comparison.holeComparison?.libraryType ?? '',
    jsonNullable(comparison.holeComparison?.instanceDimensions),
    jsonNullable(comparison.holeComparison?.libraryDimensions),
    comparison.holeComparison?.reason || '',
    comparison.shapeComparison?.typeStatus || 'unknown',
    comparison.shapeComparison?.dimensionsStatus || 'unknown',
    comparison.shapeComparison?.instanceType ?? '',
    comparison.shapeComparison?.libraryType ?? '',
    jsonNullable(comparison.shapeComparison?.instanceDimensions),
    jsonNullable(comparison.shapeComparison?.libraryDimensions),
    comparison.shapeComparison?.reason || '',
  ];
}

/** Export exact per-component Pad-number, plated-state and documented shape/hole comparisons; this is not Pin-to-Pad binding. */
export function buildFootprintPadMatchCsv(snapshot, capturedAt) {
  const components = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : [];
  const instancePads = Array.isArray(snapshot?.details?.pads) ? snapshot.details.pads : [];
  const footprints = Array.isArray(snapshot?.details?.footprints) ? snapshot.details.footprints : [];
  const componentIdCounts = new Map();
  for (const component of components) {
    const id = factText(component?.primitiveId);
    if (id !== null) componentIdCounts.set(id, (componentIdCounts.get(id) || 0) + 1);
  }

  const common = [
    'pcb-agent-footprint-pad-match/4',
    null,
    typeof capturedAt === 'string' && capturedAt.length > 0 ? capturedAt : unknown('capture_time_unavailable'),
    objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
    objectField(snapshot?.currentDocument, 'uuid', 'document_identity_unavailable'),
  ];
  const rows = [];

  for (const component of components) {
    const componentId = factText(component?.primitiveId);
    const identityUnique = componentId === null || componentIdCounts.get(componentId) === 1;
    const footprint = footprintForComponent(component, footprints);
    const comparison = buildFootprintPadMatches(component, instancePads, footprint, identityUnique,
      snapshot?.statistics?.physicalPads);
    const componentMetadata = [
      ...common.slice(0, 1), null, ...common.slice(2),
      factValue(component?.designator, 'component_designator_unavailable'),
      factValue(component?.primitiveId, 'component_primitive_id_unavailable'),
      factValue(component?.footprintUuid, 'footprint_uuid_unavailable'),
      factValue(component?.footprintLibraryUuid, 'footprint_library_uuid_unavailable'),
    ];
    for (const match of comparison.rows) {
      rows.push(exportRow(componentMetadata, match));
    }
  }

  if (!rows.length) {
    rows.push([
      ...common.slice(0, 1), 'summary', ...common.slice(2),
      unknown(components.length ? 'pad_match_rows_unavailable' : 'component_inventory_empty_or_unavailable'),
      ...Array(COLUMNS.length - 6).fill(''),
    ]);
  }

  return `\uFEFF${[COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
