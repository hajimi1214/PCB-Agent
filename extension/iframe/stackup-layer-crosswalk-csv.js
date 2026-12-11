import { buildStackupLayerCrosswalk } from './stackup-layer-crosswalk.js';

const SCHEMA_ID = 'pcb-agent-stackup-layer-crosswalk/2';

const STACKUP_FIELDS = [
  ['layer_id', 'layerId'], ['layer_name', 'layerName'], ['layer_type', 'layerType'], ['kind', 'kind'],
  ['material', 'material'], ['thickness', 'thickness'], ['permittivity', 'permittivity'],
  ['loss_tangent', 'lossTangent'], ['is_keep_island', 'isKeepIsland'], ['z_index', 'zIndex'],
];
const EDITOR_FIELDS = [
  ['layer_id', 'id'], ['layer_name', 'name'], ['layer_type', 'type'], ['layer_status', 'layerStatus'],
];

function fieldColumns(prefix, fields) {
  return fields.flatMap(([name]) => [
    `${prefix}_${name}_status`, `${prefix}_${name}_reason`, `${prefix}_${name}_type`, `${prefix}_${name}_json`,
  ]);
}

const COLUMNS = [
  'schema_id', 'row_type', 'captured_at', 'project_uuid', 'pcb_document_uuid',
  'document_type_status', 'document_type_reason', 'document_type_type', 'document_type_json',
  'report_status', 'report_reason', 'mapping_interpretation',
  'candidate_count', 'missing_count', 'ambiguous_count', 'unknown_count', 'stackup_index',
  'native_id_type', 'native_id_json', 'candidate_status', 'candidate_reason',
  'name_comparison_status', 'name_comparison_reason', 'type_comparison_status', 'type_comparison_reason',
  ...fieldColumns('stackup', STACKUP_FIELDS),
  ...fieldColumns('editor', EDITOR_FIELDS),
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

function jsonCell(value, reason) {
  try {
    const json = JSON.stringify(value);
    return typeof json === 'string' ? json : unknown(reason || 'value_not_json_serializable');
  } catch {
    return unknown(reason || 'value_not_json_serializable');
  }
}

function factCells(fact, fallbackReason) {
  const status = typeof fact?.status === 'string' ? fact.status : 'unknown';
  if (status !== 'observed') {
    const reason = typeof fact?.reason === 'string' && fact.reason ? fact.reason : fallbackReason;
    return [status, reason, '', unknown(reason)];
  }
  const value = fact.value;
  const valueType = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  return [status, '', valueType, jsonCell(value, `${fallbackReason}_not_serializable`)];
}

function rawObjectFact(fact, key, fallbackReason) {
  if (fact?.status !== 'observed') return { status: 'unknown', reason: fact?.reason || fallbackReason };
  if (!fact.value || typeof fact.value !== 'object' || !Object.hasOwn(fact.value, key)) {
    return { status: 'unknown', reason: fallbackReason };
  }
  return { status: 'observed', value: fact.value[key] };
}

function objectField(objectFact, key, fallbackReason) {
  const fact = rawObjectFact(objectFact, key, fallbackReason);
  return fact.status === 'observed' && fact.value !== null && fact.value !== undefined
    ? fact.value : unknown(fact.reason || fallbackReason);
}

function rowFields(row, prefix, fields) {
  return fields.flatMap(([name, key]) => factCells(row?.[key], `${prefix}_${name}_not_observed`));
}

function comparisonFields(comparison) {
  return [
    typeof comparison?.status === 'string' ? comparison.status : 'unknown',
    typeof comparison?.reason === 'string' ? comparison.reason : '',
  ];
}

/** Export the exact-ID stackup crosswalk, including raw field status and unknown reasons. */
export function buildStackupLayerCrosswalkCsv(snapshot, capturedAt) {
  const report = buildStackupLayerCrosswalk(snapshot);
  const summary = report?.summary || {};
  const documentType = rawObjectFact(snapshot?.currentDocument, 'documentType', 'document_type_unavailable');
  const isPcb = documentType.status === 'observed' && documentType.value === 3;
  const documentUuid = isPcb
    ? objectField(snapshot?.currentDocument, 'uuid', 'pcb_document_identity_unavailable')
    : unknown(documentType.reason || 'current_document_is_not_pcb');
  const common = [
    SCHEMA_ID,
    null,
    typeof capturedAt === 'string' && capturedAt ? capturedAt : unknown('capture_time_unavailable'),
    objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
    documentUuid,
    ...factCells(documentType, 'document_type_unavailable'),
    typeof report?.status === 'string' ? report.status : 'unknown',
    typeof report?.reason === 'string' ? report.reason : '',
    'native_id_equality_is_candidate_only;semantic_mapping_unconfirmed',
    Number.isSafeInteger(summary.candidate) ? summary.candidate : 0,
    Number.isSafeInteger(summary.missing) ? summary.missing : 0,
    Number.isSafeInteger(summary.ambiguous) ? summary.ambiguous : 0,
    Number.isSafeInteger(summary.unknown) ? summary.unknown : 0,
  ];
  const rows = [[
    ...common.slice(0, 1), 'summary', ...common.slice(2),
    ...Array(9).fill(''),
    ...STACKUP_FIELDS.flatMap(() => ['', '', '', '']),
    ...EDITOR_FIELDS.flatMap(() => ['', '', '', '']),
  ]];

  for (const item of Array.isArray(report?.rows) ? report.rows : []) {
    const nativeId = item?.stackup_layer?.layerId;
    const nativeIdValue = nativeId?.status === 'observed' ? nativeId.value : null;
    const row = [
      ...common.slice(0, 1), 'layer', ...common.slice(2),
      Number.isSafeInteger(item?.stackup_index) ? item.stackup_index : '',
      nativeId?.status === 'observed' ? nativeIdValue === null ? 'null' : typeof nativeIdValue : '',
      nativeId?.status === 'observed'
        ? jsonCell(nativeIdValue, 'stackup_layer_id_not_serializable')
        : unknown(nativeId?.reason || item?.reason || 'stackup_layer_id_not_observed'),
      typeof item?.match_status === 'string' ? item.match_status : 'unknown',
      typeof item?.reason === 'string' ? item.reason : '',
      ...comparisonFields(item?.name_comparison),
      ...comparisonFields(item?.type_comparison),
      ...rowFields(item?.stackup_layer, 'stackup', STACKUP_FIELDS),
      ...rowFields(item?.editor_layer, 'editor', EDITOR_FIELDS),
    ];
    rows.push(row);
  }

  return `\uFEFF${[COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
