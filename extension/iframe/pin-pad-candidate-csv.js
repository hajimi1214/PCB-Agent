const COLUMNS = [
  'schema_id', 'row_type', 'report_status', 'report_reason', 'binding_status',
  'schematic_project_uuid', 'pcb_project_uuid', 'schematic_document_uuid', 'pcb_document_uuid',
  'schematic_board_identity', 'pcb_board_identity',
  'schematic_capture_sha256', 'schematic_captured_at', 'pcb_capture_sha256', 'pcb_captured_at',
  'schematic_pin_coverage_status', 'schematic_pin_coverage_reason',
  'schematic_pin_count_reported', 'schematic_pin_count_captured', 'schematic_pin_coverage_complete',
  'pcb_pad_coverage_status', 'pcb_pad_coverage_reason',
  'pcb_pad_count_reported', 'pcb_pad_count_captured', 'pcb_pad_coverage_complete',
  'candidate_count', 'ambiguous_count', 'unmatched_count', 'conflict_count',
  'component_designator', 'pin_primitive_id', 'pin_component_primitive_id', 'pin_number', 'pin_name',
  'pin_net', 'pin_no_connect', 'pad_primitive_id', 'pad_component_primitive_id',
  'pad_parent_component_primitive_id', 'pad_number', 'pad_net', 'candidate_status',
  'net_status', 'conflicts', 'reasons',
];

function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function factValue(fact) {
  if (fact?.status !== 'observed') return `UNKNOWN:${fact?.reason || 'not_observed'}`;
  if (fact.value === null || fact.value === undefined) return 'OBSERVED_NULL';
  return fact.value;
}

function nestedFact(snapshot, objectKey, field) {
  const object = snapshot?.[objectKey];
  if (object?.status !== 'observed') return { status: 'unknown', reason: object?.reason || `${objectKey}_unavailable` };
  const value = object.value?.[field];
  if (value && typeof value === 'object' && Object.hasOwn(value, 'status')) return value;
  return value === null || value === undefined
    ? { status: 'unknown', reason: `${field}_unavailable` }
    : { status: 'observed', value };
}

function coverageFields(coverage) {
  return [
    coverage?.status || 'unknown', coverage?.reason || '',
    coverage?.reportedCount ?? 'UNKNOWN:reported_count_unavailable',
    coverage?.capturedCount ?? 'UNKNOWN:captured_count_unavailable',
    coverage?.complete === true ? 'true' : coverage?.complete === false ? 'false' : 'UNKNOWN:coverage_unavailable',
  ];
}

function reportMetadata(report, schematicSnapshot, pcbSnapshot) {
  const coverage = report?.coverage || {};
  const summary = report?.summary || {};
  const provenance = report?.provenance || {};
  const schematicSource = provenance.schematic || {};
  const pcbSource = provenance.pcb || {};
  const unknown = reason => ({ status: 'unknown', value: null, reason });
  return [
    'pcb-agent-pin-pad-candidates/2', null,
    report?.status || 'unknown', report?.reason || '', 'unconfirmed_candidate_only',
    factValue(schematicSource.projectUuid || nestedFact(schematicSnapshot, 'project', 'uuid')),
    factValue(pcbSource.projectUuid || nestedFact(pcbSnapshot, 'project', 'uuid')),
    factValue(schematicSource.documentUuid || nestedFact(schematicSnapshot, 'currentDocument', 'uuid')),
    factValue(pcbSource.documentUuid || nestedFact(pcbSnapshot, 'currentDocument', 'uuid')),
    factValue(nestedFact(schematicSnapshot, 'board', 'identity')),
    factValue(nestedFact(pcbSnapshot, 'board', 'identity')),
    factValue(schematicSource.captureSha256 || unknown('capture_digest_unavailable')),
    factValue(schematicSource.capturedAt || unknown('capture_time_unavailable')),
    factValue(pcbSource.captureSha256 || unknown('capture_digest_unavailable')),
    factValue(pcbSource.capturedAt || unknown('capture_time_unavailable')),
    ...coverageFields(coverage.schematicPins),
    ...coverageFields(coverage.pcbPads),
    summary.candidateCount ?? 'UNKNOWN:summary_unavailable',
    summary.ambiguousCount ?? 'UNKNOWN:summary_unavailable',
    summary.unmatchedCount ?? 'UNKNOWN:summary_unavailable',
    summary.conflictCount ?? 'UNKNOWN:summary_unavailable',
  ];
}

function rowFields(row) {
  const pin = row?.pin;
  const pad = row?.pad;
  return [
    factValue(row?.componentDesignator),
    factValue(pin?.primitiveId), factValue(pin?.componentPrimitiveId),
    factValue(pin?.number), factValue(pin?.name),
    factValue(pin?.net), factValue(pin?.noConnect),
    factValue(pad?.primitiveId), factValue(pad?.componentPrimitiveId),
    factValue(pad?.parentComponentPrimitiveId), factValue(pad?.number), factValue(pad?.net),
    row?.status || 'unknown', row?.netStatus || 'unknown',
    Array.isArray(row?.conflicts) ? row.conflicts.join(';') : '',
    Array.isArray(row?.reasons) ? row.reasons.join(';') : row?.reason || '',
  ];
}

function padReferenceFields(row) {
  const pad = row?.pad;
  return [
    factValue(row?.componentDesignator),
    '', '', '', '', '', '',
    factValue(pad?.primitiveId), factValue(pad?.componentPrimitiveId),
    factValue(pad?.parentComponentPrimitiveId), factValue(pad?.number), factValue(pad?.net),
    row?.status || 'unknown', 'unknown', '', row?.reason || 'pad_reference_status_unknown',
  ];
}

/** Export candidate and reverse Pad-reference evidence, preserving unknowns and coverage. */
export function buildPinPadCandidateCsv(report, schematicSnapshot, pcbSnapshot) {
  const metadata = reportMetadata(report, schematicSnapshot, pcbSnapshot);
  const rows = Array.isArray(report?.rows) ? report.rows : [];
  const unreferencedPads = Array.isArray(report?.unreferencedPads) ? report.unreferencedPads : [];
  const hasRows = rows.length > 0 || unreferencedPads.length > 0;
  const outputRows = hasRows
    ? [
      ...rows.map(row => [...metadata.slice(0, 1), 'candidate', ...metadata.slice(2), ...rowFields(row)]),
      ...unreferencedPads.map(row => [...metadata.slice(0, 1), 'pad_reference', ...metadata.slice(2), ...padReferenceFields(row)]),
    ]
    : [[...metadata.slice(0, 1), 'summary', ...metadata.slice(2), ...Array(COLUMNS.length - metadata.length).fill('')]];
  return `\uFEFF${[COLUMNS, ...outputRows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
