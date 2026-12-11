const COLUMNS = [
  'schema_id', 'row_type', 'captured_at', 'project_uuid', 'document_uuid', 'document_type',
  'capture_scope', 'component_inventory_status', 'component_inventory_reason',
  'reported_component_count', 'captured_component_count', 'bom_included_true_count',
  'bom_included_false_count', 'bom_inclusion_unknown_count', 'component_index',
  'component_primitive_id', 'component_designator', 'component_name', 'component_unique_id',
  'device_library_uuid', 'device_uuid', 'device_name', 'footprint_library_uuid', 'footprint_uuid',
  'footprint_name', 'add_into_bom_category', 'add_into_bom_raw_status',
  'add_into_bom_raw_value', 'add_into_bom_reason',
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

function fieldValue(fact, reason) {
  if (fact?.status !== 'observed') return unknown(fact?.reason || reason);
  if (fact.value === null || fact.value === undefined) return '';
  if (typeof fact.value === 'object') {
    try { return JSON.stringify(fact.value); } catch { return unknown(`${reason}_not_serializable`); }
  }
  return fact.value;
}

function objectField(objectFact, key, reason) {
  if (objectFact?.status !== 'observed') return unknown(objectFact?.reason || reason);
  if (!objectFact.value || typeof objectFact.value !== 'object' || !Object.hasOwn(objectFact.value, key)) {
    return unknown(reason);
  }
  const value = objectFact.value[key];
  return value === null || value === undefined ? unknown(reason) : value;
}

function bomEvidence(fact) {
  if (fact?.status !== 'observed') {
    const reason = fact?.reason || 'component_add_into_bom_unavailable';
    return {
      category: 'unknown',
      rawStatus: typeof fact?.status === 'string' ? fact.status : 'unknown',
      rawValue: unknown(reason),
      reason,
    };
  }

  if (fact.value === true || fact.value === false) {
    return {
      category: String(fact.value),
      rawStatus: 'observed',
      rawValue: fact.value,
      reason: '',
    };
  }

  return {
    category: 'unknown',
    rawStatus: 'observed',
    rawValue: fieldValue(fact, 'component_add_into_bom_unavailable'),
    reason: fact?.reason || 'add_into_bom_value_not_boolean',
  };
}

function countFact(coverage) {
  return coverage?.status === 'observed' && Number.isSafeInteger(coverage.value?.count) && coverage.value.count >= 0
    ? coverage.value.count
    : unknown(coverage?.reason || 'component_inventory_count_unavailable');
}

function scopeFor(documentType) {
  if (documentType === 1) return 'current_schematic_page';
  if (documentType === 3) return 'current_pcb_document';
  return 'unknown_current_document';
}

/** Export the captured AddIntoBom evidence without treating unknown values as excluded items. */
export function buildBomCaptureCoverageCsv(snapshot, capturedAt) {
  const coverage = snapshot?.statistics?.components;
  const documentType = objectField(snapshot?.currentDocument, 'documentType', 'document_type_unavailable');
  const capturedComponents = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : null;
  const facts = (capturedComponents || []).map(component => bomEvidence(component?.addIntoBom));
  const counts = {
    trueCount: facts.filter(fact => fact.category === 'true').length,
    falseCount: facts.filter(fact => fact.category === 'false').length,
    unknownCount: facts.filter(fact => fact.category === 'unknown').length,
  };
  const reportedCount = countFact(coverage);
  const capturedCount = capturedComponents === null
    ? unknown('component_details_unavailable') : capturedComponents.length;
  const inventoryStatus = typeof coverage?.status === 'string' ? coverage.status : 'unknown';
  const common = {
    schema_id: 'pcb-agent-bom-capture-coverage/1',
    captured_at: typeof capturedAt === 'string' && capturedAt.length > 0
      ? capturedAt : unknown('capture_time_unavailable'),
    project_uuid: objectField(snapshot?.project, 'uuid', 'project_identity_unavailable'),
    document_uuid: objectField(snapshot?.currentDocument, 'uuid', 'document_identity_unavailable'),
    document_type: documentType,
    capture_scope: scopeFor(documentType),
    component_inventory_status: inventoryStatus,
    component_inventory_reason: coverage?.reason || '',
    reported_component_count: reportedCount,
    captured_component_count: capturedCount,
    bom_included_true_count: capturedComponents === null ? unknown('component_details_unavailable') : counts.trueCount,
    bom_included_false_count: capturedComponents === null ? unknown('component_details_unavailable') : counts.falseCount,
    bom_inclusion_unknown_count: capturedComponents === null ? unknown('component_details_unavailable') : counts.unknownCount,
  };

  const rows = [{ ...common, row_type: 'summary' }];
  if (capturedComponents !== null) {
    for (const [componentIndex, component] of capturedComponents.entries()) {
      const bom = facts[componentIndex];
      rows.push({
        ...common,
        row_type: 'component',
        component_index: componentIndex,
        component_primitive_id: fieldValue(component?.primitiveId, 'component_primitive_id_unavailable'),
        component_designator: fieldValue(component?.designator, 'component_designator_unavailable'),
        component_name: fieldValue(component?.name, 'component_name_unavailable'),
        component_unique_id: fieldValue(component?.uniqueId, 'component_unique_id_unavailable'),
        device_library_uuid: fieldValue(component?.libraryComponentLibraryUuid, 'device_library_uuid_unavailable'),
        device_uuid: fieldValue(component?.libraryComponentUuid, 'device_uuid_unavailable'),
        device_name: fieldValue(component?.libraryComponentName, 'device_name_unavailable'),
        footprint_library_uuid: fieldValue(component?.footprintLibraryUuid, 'footprint_library_uuid_unavailable'),
        footprint_uuid: fieldValue(component?.footprintUuid, 'footprint_uuid_unavailable'),
        footprint_name: fieldValue(component?.footprintName, 'footprint_name_unavailable'),
        add_into_bom_category: bom.category,
        add_into_bom_raw_status: bom.rawStatus,
        add_into_bom_raw_value: bom.rawValue,
        add_into_bom_reason: bom.reason,
      });
    }
  }

  const csvRows = [COLUMNS, ...rows.map(row => COLUMNS.map(column => row[column] ?? ''))];
  return `\uFEFF${csvRows.map(row => row.map(csvCell).join(',')).join('\r\n')}\r\n`;
}
