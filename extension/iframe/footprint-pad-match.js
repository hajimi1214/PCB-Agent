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
    holeComparison: unknownHoleComparison('pad_number_match_not_unique'),
  };
}

function unknownHoleComparison(reason) {
  return {
    typeStatus: 'unknown', dimensionsStatus: 'unknown', instanceType: null, libraryType: null,
    instanceDimensions: null, libraryDimensions: null, reason,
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

const SUPPORTED_HOLE_TYPES = new Set(['ROUND', 'SLOT', 'RECT', 'ROUND_RECT']);

function factValue(fact) {
  return fact?.status === 'observed' ? fact.value : undefined;
}

function positiveFinite(value) {
  return Number.isFinite(value) && value > 0;
}

function parseInstanceHole(pad) {
  const raw = factValue(pad?.hole);
  if (raw === undefined) return { known: false, reason: pad?.hole?.reason || 'instance_hole_unknown' };
  if (raw === null) return { known: true, type: null, dimensions: null };
  if (!Array.isArray(raw) || typeof raw[0] !== 'string' || !SUPPORTED_HOLE_TYPES.has(raw[0])) {
    return { known: false, reason: 'instance_hole_type_unsupported_or_invalid' };
  }
  const [type, first, second] = raw;
  const expectedLength = type === 'ROUND' || type === 'RECT' ? 2 : type === 'SLOT' ? 3 : 4;
  if (raw.length !== expectedLength) return { known: false, type, reason: 'instance_hole_tuple_invalid' };
  if (type === 'ROUND') return {
    known: true, type, dimensions: positiveFinite(first) ? { diameter: first } : null,
    dimensionsReason: positiveFinite(first) ? null : 'instance_hole_dimensions_invalid',
  };
  if (type === 'SLOT') {
    if (!positiveFinite(first) || !positiveFinite(second)) {
      return { known: true, type, dimensions: null, dimensionsReason: 'instance_hole_dimensions_invalid' };
    }
    return { known: true, type, dimensions: { width: first, length: Math.max(first, second) } };
  }
  if (type === 'RECT') return { known: true, type, dimensions: null, dimensionsReason: 'square_hole_size_not_mapped' };
  return { known: true, type, dimensions: null, dimensionsReason: 'round_rect_hole_size_not_mapped' };
}

function parseLibraryHole(pad) {
  const type = factValue(pad?.holeType);
  if (type === undefined) return { known: false, reason: pad?.holeType?.reason || 'library_hole_type_unknown' };
  if (type === null) return { known: true, type: null, dimensions: null };
  if (typeof type !== 'string' || !SUPPORTED_HOLE_TYPES.has(type)) {
    return { known: false, type: typeof type === 'string' ? type : null, reason: 'library_hole_type_unsupported_or_invalid' };
  }
  if (type === 'ROUND') {
    const diameter = factValue(pad?.holeDiameter);
    return positiveFinite(diameter)
      ? { known: true, type, dimensions: { diameter } }
      : { known: true, type, dimensions: null, dimensionsReason: 'library_hole_diameter_unknown_or_invalid' };
  }
  if (type === 'SLOT') {
    const slotSize = factValue(pad?.slotSize);
    const width = slotSize?.width;
    const length = slotSize?.length;
    if (!positiveFinite(width) || !positiveFinite(length)) {
      return { known: true, type, dimensions: null, dimensionsReason: 'library_slot_size_unknown_or_invalid' };
    }
    return { known: true, type, dimensions: { width, length: Math.max(width, length) } };
  }
  return {
    known: true, type, dimensions: null,
    dimensionsReason: type === 'RECT' ? 'square_hole_size_not_mapped' : 'round_rect_hole_size_not_mapped',
  };
}

function compareHoles(instancePads, libraryPads, padNumberMatchStatus) {
  if (padNumberMatchStatus !== 'unique') return unknownHoleComparison('pad_number_match_not_unique');
  const instance = parseInstanceHole(instancePads[0]);
  const library = parseLibraryHole(libraryPads[0]);
  if (!instance.known || !library.known) {
    return {
      ...unknownHoleComparison(!instance.known ? instance.reason : library.reason),
      instanceType: instance.type ?? null,
      libraryType: library.type ?? null,
      instanceDimensions: instance.dimensions ?? null,
      libraryDimensions: library.dimensions ?? null,
    };
  }
  if (instance.type === null && library.type === null) {
    return {
      typeStatus: 'match', dimensionsStatus: 'not_applicable', instanceType: null, libraryType: null,
      instanceDimensions: null, libraryDimensions: null, reason: null,
    };
  }
  const typeStatus = instance.type === library.type ? 'match' : 'mismatch';
  if (typeStatus === 'mismatch') {
    return {
      typeStatus, dimensionsStatus: 'unknown', instanceType: instance.type, libraryType: library.type,
      instanceDimensions: instance.dimensions, libraryDimensions: library.dimensions, reason: 'hole_type_mismatch',
    };
  }
  if (instance.type === 'RECT' || instance.type === 'ROUND_RECT') {
    return {
      typeStatus, dimensionsStatus: 'unknown', instanceType: instance.type, libraryType: library.type,
      instanceDimensions: null, libraryDimensions: null,
      reason: instance.dimensionsReason || library.dimensionsReason,
    };
  }
  if (instance.dimensions === null || library.dimensions === null) {
    return {
      typeStatus, dimensionsStatus: 'unknown', instanceType: instance.type, libraryType: library.type,
      instanceDimensions: instance.dimensions, libraryDimensions: library.dimensions,
      reason: instance.dimensionsReason || library.dimensionsReason || 'hole_dimensions_unknown',
    };
  }
  const dimensionsStatus = Object.keys(instance.dimensions).every(key => instance.dimensions[key] === library.dimensions[key])
    ? 'match' : 'mismatch';
  return {
    typeStatus, dimensionsStatus, instanceType: instance.type, libraryType: library.type,
    instanceDimensions: instance.dimensions, libraryDimensions: library.dimensions,
    reason: dimensionsStatus === 'mismatch' ? 'hole_dimensions_mismatch' : null,
  };
}

/** Compare exact Pad numbers plus documented plated/hole facts; this does not establish electrical binding or full geometric equivalence. */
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
      holeComparison: compareHoles(instance, library, status),
    });
  }
  return report(rows);
}
