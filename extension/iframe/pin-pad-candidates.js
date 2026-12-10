const observedString = fact => fact?.status === 'observed' &&
  typeof fact.value === 'string' && fact.value.length > 0;

function sourceCoverage(statistic, rows) {
  const reportedCount = statistic?.status === 'observed' &&
    Number.isSafeInteger(statistic.value?.count) && statistic.value.count >= 0
    ? statistic.value.count : null;
  const capturedCount = Array.isArray(rows) ? rows.length : null;
  return {
    status: statistic?.status || 'unknown',
    reason: statistic?.reason || null,
    reportedCount,
    capturedCount,
    complete: reportedCount !== null && capturedCount === reportedCount,
  };
}

function inventoryComplete(snapshot, field) {
  const rows = snapshot?.details?.[field];
  const statistic = snapshot?.statistics?.components;
  return Array.isArray(rows) && statistic?.status === 'observed' &&
    Number.isSafeInteger(statistic.value?.count) && statistic.value.count >= 0 && statistic.value.count === rows.length;
}

function unavailable(reason, schematicCoverage, pcbCoverage) {
  return {
    status: 'unavailable',
    reason,
    coverage: { schematicPins: schematicCoverage, pcbPads: pcbCoverage },
    summary: { candidateCount: 0, ambiguousCount: 0, unmatchedCount: 0, conflictCount: 0 },
    rows: [],
    unreferencedPads: [],
  };
}

function sourceProvenance(snapshot, source, documentKind) {
  const unknown = reason => ({ status: 'unknown', value: null, reason });
  const observed = value => ({ status: 'observed', value });
  const document = snapshot?.currentDocument?.status === 'observed' ? snapshot.currentDocument.value : null;
  const project = snapshot?.project?.status === 'observed' ? snapshot.project.value : null;
  const documentUuid = typeof document?.uuid === 'string' && document.uuid
    ? observed(document.uuid) : unknown('document_identity_unavailable');
  const projectUuid = typeof project?.uuid === 'string' && project.uuid
    ? observed(project.uuid) : unknown('project_identity_unavailable');
  const candidates = source?.target?.documents?.filter(row => row?.kind === documentKind &&
    documentUuid.status === 'observed' && row.native_id === documentUuid.value) || [];
  const digest = candidates.length === 1 && typeof candidates[0].capture_sha256 === 'string' &&
    /^[0-9a-f]{64}$/.test(candidates[0].capture_sha256)
    ? observed(candidates[0].capture_sha256) : unknown('capture_digest_unavailable');
  const capturedAt = typeof source?.capturedAt === 'string' && source.capturedAt.length > 0
    ? observed(source.capturedAt) : unknown('capture_time_unavailable');
  return { projectUuid, documentUuid, captureSha256: digest, capturedAt };
}

function targetMismatch(schematicSnapshot, pcbSnapshot) {
  if (schematicSnapshot?.status !== 'observed' || pcbSnapshot?.status !== 'observed') {
    return 'capture_unavailable';
  }
  if (schematicSnapshot.currentDocument?.status !== 'observed' ||
    pcbSnapshot.currentDocument?.status !== 'observed') return 'document_identity_unknown';
  if (schematicSnapshot.currentDocument.value?.documentType !== 1 ||
    pcbSnapshot.currentDocument.value?.documentType !== 3) return 'focus_document_type_mismatch';

  const schematicProject = schematicSnapshot.project;
  const pcbProject = pcbSnapshot.project;
  if (schematicProject?.status !== 'observed' || pcbProject?.status !== 'observed' ||
    typeof schematicProject.value?.uuid !== 'string' || !schematicProject.value.uuid ||
    typeof pcbProject.value?.uuid !== 'string' || !pcbProject.value.uuid) {
    return 'project_uuid_unknown';
  }
  if (schematicProject.value.uuid !== pcbProject.value.uuid) return 'project_uuid_mismatch';

  const schematicBoard = schematicSnapshot.board;
  const pcbBoard = pcbSnapshot.board;
  if (schematicBoard?.status !== 'observed' || pcbBoard?.status !== 'observed') return 'board_identity_unknown';
  const schematicIdentity = schematicBoard.value?.identity;
  const pcbIdentity = pcbBoard.value?.identity;
  const schematicDocumentUuid = schematicBoard.value?.schematicUuid;
  const schematicBoardPcbUuid = schematicBoard.value?.pcbUuid;
  const pcbBoardSchematicUuid = pcbBoard.value?.schematicUuid;
  const pcbBoardPcbUuid = pcbBoard.value?.pcbUuid;
  if (![schematicIdentity, pcbIdentity, schematicDocumentUuid, schematicBoardPcbUuid,
    pcbBoardSchematicUuid, pcbBoardPcbUuid].every(observedString)) return 'board_relationship_unknown';
  if (schematicIdentity.value !== pcbIdentity.value) return 'board_identity_mismatch';
  if (typeof schematicSnapshot.currentDocument.value?.uuid !== 'string' ||
    !schematicSnapshot.currentDocument.value.uuid || typeof pcbSnapshot.currentDocument.value?.uuid !== 'string' ||
    !pcbSnapshot.currentDocument.value.uuid) return 'document_uuid_unknown';
  if (schematicDocumentUuid.value !== pcbBoardSchematicUuid.value ||
    schematicBoardPcbUuid.value !== pcbBoardPcbUuid.value ||
    pcbBoardPcbUuid.value !== pcbSnapshot.currentDocument.value.uuid) return 'board_document_relationship_mismatch';
  return null;
}

function componentIndex(snapshot) {
  const components = Array.isArray(snapshot?.details?.components) ? snapshot.details.components : [];
  const byId = new Map();
  const designatorCounts = new Map();
  for (const component of components) {
    const id = component?.primitiveId;
    if (observedString(id)) {
      const matches = byId.get(id.value) || [];
      matches.push(component);
      byId.set(id.value, matches);
    }
    if (observedString(component?.designator)) {
      const name = component.designator.value;
      designatorCounts.set(name, (designatorCounts.get(name) || 0) + 1);
    }
  }
  return { byId, designatorCounts, components };
}

function ownerDesignator(row, components) {
  if (row && Object.hasOwn(row, 'componentPrimitiveId') && !observedString(row.componentPrimitiveId)) {
    return {
      fact: { status: 'unknown', value: null, reason: row.componentPrimitiveId?.reason || 'pad_owner_not_observed' },
      componentId: null,
    };
  }
  const ids = [row?.componentPrimitiveId, row?.parentComponentPrimitiveId]
    .filter(observedString).map(fact => fact.value);
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length !== 1) {
    return { fact: { status: 'unknown', value: null, reason: ids.length > 1 ? 'pad_owner_conflict' : 'pad_owner_unknown' }, componentId: null };
  }
  const matches = components.byId.get(uniqueIds[0]) || [];
  if (matches.length !== 1) {
    return { fact: { status: 'unknown', value: null, reason: matches.length ? 'pad_owner_identity_ambiguous' : 'pad_owner_component_not_captured' }, componentId: uniqueIds[0] };
  }
  return { fact: matches[0].designator, componentId: uniqueIds[0] };
}

function netStatus(pin, pad) {
  const pinNet = pin?.net;
  const padNet = pad?.net;
  if (pinNet?.status !== 'observed' || padNet?.status !== 'observed' ||
    ![null, undefined].includes(pinNet.value) && typeof pinNet.value !== 'string' ||
    ![null, undefined].includes(padNet.value) && typeof padNet.value !== 'string') return 'unknown';
  return pinNet.value === padNet.value ? 'match' : 'mismatch';
}

function rowConflicts(pin, pad, observedNetStatus) {
  const conflicts = observedNetStatus === 'mismatch' ? ['observed_net_mismatch'] : [];
  if (pin?.noConnect?.status === 'observed' && pin.noConnect.value === true &&
    pad?.net?.status === 'observed' && typeof pad.net.value === 'string' && pad.net.value.length > 0) {
    conflicts.push('explicit_nc_pad_connected');
  }
  return conflicts;
}

function addIndex(root, first, second, value) {
  const bySecond = root.get(first) || new Map();
  const values = bySecond.get(second) || [];
  values.push(value);
  bySecond.set(second, values);
  root.set(first, bySecond);
}

/**
 * Compare exact designator/number pairs as unconfirmed Pin-to-Pad candidates.
 * A candidate is never promoted to a PCB-IR PinPadBinding.
 */
export function buildPinPadCandidateReport(schematicSnapshot, pcbSnapshot, sources = {}) {
  const pins = schematicSnapshot?.details?.pins;
  const pads = pcbSnapshot?.details?.pads;
  const schematicCoverage = sourceCoverage(schematicSnapshot?.statistics?.logicalPins, pins);
  const pcbCoverage = sourceCoverage(pcbSnapshot?.statistics?.physicalPads, pads);
  const provenance = {
    schematic: sourceProvenance(schematicSnapshot, sources?.schematic, 'schematic'),
    pcb: sourceProvenance(pcbSnapshot, sources?.pcb, 'pcb'),
  };
  const mismatch = targetMismatch(schematicSnapshot, pcbSnapshot);
  if (mismatch) return { ...unavailable(mismatch, schematicCoverage, pcbCoverage), provenance };

  const schematicComponents = componentIndex(schematicSnapshot);
  const pcbComponents = componentIndex(pcbSnapshot);
  const schematicComponentCoverageComplete = inventoryComplete(schematicSnapshot, 'components');
  const pcbComponentCoverageComplete = inventoryComplete(pcbSnapshot, 'components');
  const schematicPinRows = Array.isArray(pins) ? pins : [];
  const pcbPadRows = Array.isArray(pads) ? pads : [];
  const pinsByKey = new Map();
  const padsByKey = new Map();
  let schematicKeysComplete = schematicCoverage.complete && schematicComponentCoverageComplete;
  const unknownOwnerPadNumbers = new Set();
  const unknownOwnerReasonsByPadNumber = new Map();
  const resolvedPads = pcbPadRows.map(pad => ({ pad, owner: ownerDesignator(pad, pcbComponents) }));

  for (const pin of schematicPinRows) {
    const owner = ownerDesignator(pin, schematicComponents);
    const number = pin?.number;
    const designator = observedString(pin?.designator) ? pin.designator : owner.fact;
    const designatorConflictsWithOwner = observedString(pin?.designator) && observedString(owner.fact) &&
      pin.designator.value !== owner.fact.value;
    if (observedString(designator) && observedString(number) && !designatorConflictsWithOwner) {
      addIndex(pinsByKey, designator.value, number.value, pin);
    } else {
      schematicKeysComplete = false;
    }
  }
  for (const { pad, owner } of resolvedPads) {
    const number = pad?.number;
    if (!observedString(owner.fact)) {
      if (observedString(number)) {
        unknownOwnerPadNumbers.add(number.value);
        const reasons = unknownOwnerReasonsByPadNumber.get(number.value) || new Set();
        reasons.add(owner.fact?.reason || 'pad_owner_unknown');
        unknownOwnerReasonsByPadNumber.set(number.value, reasons);
      }
      continue;
    }
    if (observedString(number)) addIndex(padsByKey, owner.fact.value, number.value, { pad, owner });
  }

  const rows = [];
  const referencedPads = new Set();
  for (const pin of schematicPinRows) {
    const owner = ownerDesignator(pin, schematicComponents);
    const designator = observedString(pin?.designator) ? pin.designator : owner.fact;
    const pinNumber = pin?.number;
    const designatorConflictsWithOwner = observedString(pin?.designator) && observedString(owner.fact) &&
      pin.designator.value !== owner.fact.value;
    const validKey = observedString(designator) && observedString(pinNumber);
    const matches = validKey && !designatorConflictsWithOwner
      ? padsByKey.get(designator.value)?.get(pinNumber.value) || [] : [];
    if (!matches.length) {
      const reason = designatorConflictsWithOwner ? 'schematic_pin_designator_owner_conflict'
        : !observedString(designator) ? designator?.reason || 'schematic_designator_unknown'
        : !observedString(pinNumber) ? pinNumber?.reason || 'logical_pin_number_unknown'
          : unknownOwnerPadNumbers.has(pinNumber.value)
          ? `no_exact_candidate;matching_number_pad_owner_unknown;pad_owner_source:${[
            ...(unknownOwnerReasonsByPadNumber.get(pinNumber.value) || []),
          ].join(',')}`
            : 'no_exact_designator_and_number_candidate_in_captured_rows';
      rows.push({
        status: 'unmatched', reason, componentDesignator: designator || { status: 'unknown', value: null, reason },
        pin, pad: null, netStatus: 'unknown', conflicts: [],
      });
      continue;
    }

    const sameKeyPins = pinsByKey.get(designator.value)?.get(pinNumber.value) || [];
    for (const match of matches) {
      referencedPads.add(match.pad);
      const ambiguity = [];
      if (sameKeyPins.length !== 1) ambiguity.push('schematic_pin_key_not_unique');
      if ((schematicComponents.designatorCounts.get(designator.value) || 0) > 1) ambiguity.push('schematic_designator_not_unique');
      if ((pcbComponents.designatorCounts.get(designator.value) || 0) > 1) ambiguity.push('pcb_designator_not_unique');
      if (!observedString(owner.fact)) ambiguity.push('schematic_pin_owner_unknown');
      if (matches.length !== 1) ambiguity.push('multiple_pad_candidates');
      if (!schematicCoverage.complete) ambiguity.push('schematic_pin_inventory_incomplete');
      if (!pcbCoverage.complete) ambiguity.push('pcb_pad_inventory_incomplete');
      if (!schematicComponentCoverageComplete) ambiguity.push('schematic_component_inventory_incomplete');
      if (!pcbComponentCoverageComplete) ambiguity.push('pcb_component_inventory_incomplete');
      if (unknownOwnerPadNumbers.has(pinNumber.value)) ambiguity.push('same_number_pad_owner_unknown');
      const observedNetStatus = netStatus(pin, match.pad);
      const conflicts = rowConflicts(pin, match.pad, observedNetStatus);
      rows.push({
        status: ambiguity.length ? 'ambiguous' : 'candidate',
        reason: ambiguity.length ? [...new Set(ambiguity)].join(';') : 'exact_designator_and_number_candidate_only_not_a_binding',
        componentDesignator: designator,
        pin,
        pad: match.pad,
        netStatus: observedNetStatus,
        conflicts,
      });
    }
  }

  const unreferencedPads = resolvedPads.flatMap(({ pad, owner }) => {
    if (referencedPads.has(pad)) return [];
    const reasons = [];
    const designator = owner.fact;
    const number = pad?.number;
    if (!observedString(designator)) reasons.push(designator?.reason || 'pad_owner_unknown');
    if (!observedString(number)) reasons.push(number?.reason || 'physical_pad_number_unknown');
    if (!schematicCoverage.complete) reasons.push('schematic_pin_inventory_incomplete');
    if (!schematicComponentCoverageComplete) reasons.push('schematic_component_inventory_incomplete');
    if (!schematicKeysComplete) reasons.push('schematic_pin_keys_incomplete');
    return [{
      status: reasons.length ? 'unknown' : 'unreferenced',
      reason: reasons.length ? [...new Set(reasons)].join(';') : 'no_exact_schematic_designator_and_number_key',
      componentDesignator: designator,
      pad,
    }];
  });

  return {
    status: 'available',
    reason: null,
    provenance,
    coverage: { schematicPins: schematicCoverage, pcbPads: pcbCoverage },
    summary: {
      candidateCount: rows.filter(row => row.status === 'candidate').length,
      ambiguousCount: rows.filter(row => row.status === 'ambiguous').length,
      unmatchedCount: rows.filter(row => row.status === 'unmatched').length,
      conflictCount: rows.filter(row => row.netStatus === 'mismatch' || row.conflicts.includes('explicit_nc_pad_connected')).length,
    },
    rows,
    unreferencedPads,
  };
}
