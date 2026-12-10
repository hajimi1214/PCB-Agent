const SCHEMA_ID = 'pcb-agent-component-snapshot-diff/1';
const COLUMNS = [
  'schema_id', 'row_type', 'captured_at',
  'before_project_uuid', 'after_project_uuid', 'before_document_uuid', 'after_document_uuid',
  'matched_count', 'unchanged_count', 'ambiguous_count', 'unknown_field_count',
  'kind', 'primitive_id', 'designator', 'field', 'before', 'after', 'skipped_fields',
  'result_status', 'result_reason',
];

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function metadataValue(value, missingReason) {
  if (typeof value === 'string' && value.length > 0) return value;
  if (value?.status === 'observed' && typeof value.value === 'string' && value.value.length > 0) return value.value;
  return `UNKNOWN:${value?.reason || missingReason}`;
}

function countValue(value, name) {
  return Number.isSafeInteger(value) && value >= 0 ? value : `UNKNOWN:${name}_unavailable`;
}

function jsonValue(value) {
  if (value === null || value === undefined) return '';
  try {
    const text = JSON.stringify(value);
    return text === undefined ? 'UNKNOWN:value_not_serializable' : text;
  } catch {
    return 'UNKNOWN:value_not_serializable';
  }
}

function rowValues({ metadata, result, rowType, change = null }) {
  const row = change?.row;
  const detail = change?.detail;
  return [
    SCHEMA_ID,
    rowType,
    metadataValue(metadata.capturedAt, 'capture_time_unavailable'),
    metadataValue(metadata.beforeProjectUuid, 'before_project_identity_unavailable'),
    metadataValue(metadata.afterProjectUuid, 'after_project_identity_unavailable'),
    metadataValue(metadata.beforeDocumentUuid, 'before_document_identity_unavailable'),
    metadataValue(metadata.afterDocumentUuid, 'after_document_identity_unavailable'),
    countValue(result?.matchedCount, 'matched_count'),
    countValue(result?.unchangedCount, 'unchanged_count'),
    countValue(result?.ambiguousCount, 'ambiguous_count'),
    countValue(result?.unknownFieldCount, 'unknown_field_count'),
    row?.kind || '',
    row?.primitiveId || '',
    row?.designator || '',
    detail?.field || '',
    detail ? jsonValue(detail.before) : '',
    detail ? jsonValue(detail.after) : '',
    row ? jsonValue(row.skippedFields || []) : '',
    typeof result?.status === 'string' ? result.status : 'unknown',
    typeof result?.reason === 'string' ? result.reason : '',
  ];
}

/** Export a snapshot comparison; rows describe observed capture differences only. */
export function buildComponentSnapshotDiffCsv(result, metadata = {}) {
  const safeResult = result && typeof result === 'object' && !Array.isArray(result) ? result : {};
  const rows = [rowValues({ metadata, result: safeResult, rowType: 'summary' })];
  if (Array.isArray(safeResult.rows)) {
    for (const row of safeResult.rows) {
      if (!row || !['changed', 'added', 'removed'].includes(row.kind)) continue;
      if (row.kind === 'changed' && Array.isArray(row.changes)) {
        for (const detail of row.changes) {
          if (!detail || typeof detail.field !== 'string' || !detail.field) continue;
          rows.push(rowValues({ metadata, result: safeResult, rowType: 'change', change: { row, detail } }));
        }
      } else if (row.kind === 'added' || row.kind === 'removed') {
        rows.push(rowValues({ metadata, result: safeResult, rowType: 'change', change: { row } }));
      }
    }
  }
  return `\uFEFF${[COLUMNS, ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
