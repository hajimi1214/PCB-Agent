function factText(fact) {
  return fact?.status === 'observed' && typeof fact.value === 'string' && fact.value.length > 0
    ? fact.value : null;
}

function report(rows) {
  const summary = { unique: 0, missing: 0, ambiguous: 0, unknown: 0 };
  for (const row of rows) summary[row.status] += 1;
  return { summary, rows };
}

function unknownRow(padNumber, reason, instancePads = [], libraryPads = []) {
  return {
    padNumber,
    status: 'unknown',
    reason,
    instancePadIds: instancePads.map(pad => factText(pad?.primitiveId)).filter(Boolean),
    libraryPadIds: libraryPads.map(pad => factText(pad?.padId)).filter(Boolean),
    metallizationComparison: {
      status: 'unknown', instanceValue: null, libraryValue: null, reason: 'pad_number_match_not_unique',
    },
  };
}

function addToGroups(groups, number, value) {
  const group = groups.get(number) || [];
  group.push(value);
  groups.set(number, group);
}

function compareMetallization(instancePads, libraryPads, padNumberMatchStatus) {
  if (padNumberMatchStatus !== 'unique') {
    return { status: 'unknown', instanceValue: null, libraryValue: null, reason: 'pad_number_match_not_unique' };
  }
  const instanceFact = instancePads[0]?.metallization;
  const libraryFact = libraryPads[0]?.plated;
  const instanceValue = instanceFact?.status === 'observed' && typeof instanceFact.value === 'boolean'
    ? instanceFact.value : null;
  const libraryValue = libraryFact?.status === 'observed' && typeof libraryFact.value === 'boolean'
    ? libraryFact.value : null;
  if (instanceValue === null) {
    return { status: 'unknown', instanceValue, libraryValue, reason: 'instance_metallization_unknown' };
  }
  if (libraryValue === null) {
    return { status: 'unknown', instanceValue, libraryValue, reason: 'library_plated_unknown' };
  }
  return {
    status: instanceValue === libraryValue ? 'match' : 'mismatch',
    instanceValue,
    libraryValue,
    reason: null,
  };
}

/** Compare exact Pad numbers and plated state only; this does not establish electrical binding or geometric equivalence. */
export function buildFootprintPadMatches(component, instancePads, footprintRecord, componentIdentityUnique = true,
  physicalPadCoverage = null) {
  const componentId = factText(component?.primitiveId);
  const footprintUuid = factText(component?.footprintUuid);
  const libraryUuid = factText(component?.footprintLibraryUuid);
  const ownedPads = componentId && Array.isArray(instancePads)
    ? instancePads.filter(pad => factText(pad?.componentPrimitiveId) === componentId) : [];
  const libraryGeometry = footprintRecord?.geometry;
  const libraryPads = libraryGeometry?.status === 'observed' &&
    libraryGeometry.value?.pads?.status === 'observed' && Array.isArray(libraryGeometry.value.pads.value)
    ? libraryGeometry.value.pads.value : null;

  let unavailableReason = null;
  if (!componentIdentityUnique) unavailableReason = 'component_identity_not_unique';
  else if (!componentId) unavailableReason = 'component_primitive_id_unknown';
  else if (!footprintUuid || !libraryUuid) unavailableReason = 'footprint_identity_unknown';
  else if (factText(footprintRecord?.uuid) !== footprintUuid || factText(footprintRecord?.libraryUuid) !== libraryUuid) {
    unavailableReason = 'footprint_identity_mismatch_or_unavailable';
  } else if (!libraryPads) unavailableReason = libraryGeometry?.reason || 'footprint_pad_geometry_unknown';

  if (unavailableReason) {
    const rows = ownedPads.length
      ? ownedPads.map(pad => unknownRow(factText(pad?.number), unavailableReason, [pad]))
      : [unknownRow(null, unavailableReason)];
    return report(rows);
  }

  const instanceByNumber = new Map();
  const libraryByNumber = new Map();
  const rows = [];
  let instanceNumberUnknown = false;
  let libraryNumberUnknown = false;
  for (const pad of ownedPads) {
    const number = factText(pad?.number);
    if (number === null) {
      instanceNumberUnknown = true;
      rows.push(unknownRow(null, pad?.number?.reason || 'instance_pad_number_unknown', [pad]));
    } else addToGroups(instanceByNumber, number, pad);
  }
  for (const pad of libraryPads) {
    const number = factText(pad?.padNumber);
    if (number === null) {
      libraryNumberUnknown = true;
      rows.push(unknownRow(null, pad?.padNumber?.reason || 'library_pad_number_unknown', [], [pad]));
    } else addToGroups(libraryByNumber, number, pad);
  }

  const unknownNumberReason = instanceNumberUnknown ? 'instance_pad_number_unknown'
    : libraryNumberUnknown ? 'library_pad_number_unknown' : null;
  const numbers = new Set([...instanceByNumber.keys(), ...libraryByNumber.keys()]);
  for (const padNumber of numbers) {
    const instance = instanceByNumber.get(padNumber) || [];
    const library = libraryByNumber.get(padNumber) || [];
    let status;
    let reason = null;
    if (instance.length > 1 || library.length > 1) status = 'ambiguous';
    else if (unknownNumberReason) {
      status = 'unknown';
      reason = unknownNumberReason;
    } else if (instance.length === 1 && library.length === 1) status = 'unique';
    else if (physicalPadCoverage?.status !== 'observed') {
      status = 'unknown';
      reason = physicalPadCoverage?.reason || 'physical_pad_inventory_incomplete';
    } else status = 'missing';
    rows.push({
      padNumber,
      status,
      reason,
      instancePadIds: instance.map(pad => factText(pad?.primitiveId)).filter(Boolean),
      libraryPadIds: library.map(pad => factText(pad?.padId)).filter(Boolean),
      metallizationComparison: compareMetallization(instance, library, status),
    });
  }
  return report(rows);
}
