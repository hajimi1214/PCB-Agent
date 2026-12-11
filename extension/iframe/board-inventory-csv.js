const BOARD_FIELDS = [
  ['board_name', 'name'],
  ['parent_project_uuid', 'parentProjectUuid'],
  ['schematic_uuid', 'schematicUuid'],
  ['schematic_page_count', 'schematicPageCount'],
  ['schematic_page_uuids', 'schematicPageUuids'],
  ['schematic_page_names', 'schematicPageNames'],
  ['pcb_uuid', 'pcbUuid'],
  ['current_focus_association', 'current'],
];

const FIELD_COLUMNS = BOARD_FIELDS.flatMap(([name]) => [`${name}_status`, `${name}_reason`, name]);
const COLUMNS = [
  'schema_id', 'row_type', 'project_uuid', 'document_uuid', 'document_type', 'captured_at',
  'board_inventory_status', 'board_inventory_reason', 'board_rows_captured', 'scope', 'board_ordinal', ...FIELD_COLUMNS,
];

function csvCell(value) {
  const formulaLikeText = typeof value === 'string';
  let text = value === null || value === undefined ? '' : String(value);
  if (formulaLikeText && /^[\t\r ]*[=+\-@]/.test(text)) text = `'${text}`;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function factCells(fact, missingReason) {
  if (fact?.status !== 'observed') {
    return [fact?.status || 'unknown', fact?.reason || missingReason, `UNKNOWN:${fact?.reason || missingReason}`];
  }
  const value = fact.value;
  return ['observed', '', Array.isArray(value) ? JSON.stringify(value) : value ?? ''];
}

function nestedIdentity(snapshot, objectKey, fieldKey, missingReason) {
  const object = snapshot?.[objectKey];
  if (object?.status !== 'observed') return `UNKNOWN:${object?.reason || missingReason}`;
  const value = object.value?.[fieldKey];
  return typeof value === 'string' && value.length > 0 ? value : `UNKNOWN:${missingReason}`;
}

/** Export captured Board relationship metadata only; it does not imply other Board objects were read. */
export function buildBoardInventoryCsv(snapshot, capturedAt) {
  const inventory = snapshot?.details?.boardInventory;
  const boards = inventory?.status === 'observed' && Array.isArray(inventory.value) ? inventory.value : null;
  const rowsCaptured = boards?.length ?? 0;
  const metadata = [
    'pcb-agent-board-inventory/2', null,
    nestedIdentity(snapshot, 'project', 'uuid', 'project_identity_unavailable'),
    nestedIdentity(snapshot, 'currentDocument', 'uuid', 'document_identity_unavailable'),
    snapshot?.currentDocument?.status === 'observed' && Number.isSafeInteger(snapshot.currentDocument.value?.documentType)
      ? snapshot.currentDocument.value.documentType
      : `UNKNOWN:${snapshot?.currentDocument?.reason || 'document_type_unavailable'}`,
    typeof capturedAt === 'string' && capturedAt.length > 0 ? capturedAt : 'UNKNOWN:capture_time_unavailable',
    inventory?.status || 'unknown', inventory?.reason || '',
    rowsCaptured, 'board_relationship_metadata_only;other_board_objects_not_captured',
  ];
  const summaryReason = inventory?.status === 'observed'
    ? 'board_inventory_empty' : inventory?.reason || 'board_inventory_not_observed';
  const rows = boards?.length ? boards.map(board => [
    ...metadata.slice(0, 1), 'board', ...metadata.slice(2), board?.ordinal ?? '',
    ...BOARD_FIELDS.flatMap(([name, field]) => factCells(board?.[field], `${name}_not_observed`)),
  ]) : [[
    ...metadata.slice(0, 1), 'summary', ...metadata.slice(2), '',
    ...FIELD_COLUMNS.map((_, index) => index % 3 === 0 ? 'unknown' : index % 3 === 1
      ? summaryReason : `UNKNOWN:${summaryReason}`),
  ]];
  return `\uFEFF${[[...COLUMNS], ...rows].map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
