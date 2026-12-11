const HOLE_TYPES = new Set(['ROUND', 'RECT', 'SLOT', 'ROUND_RECT', 'HEXAGON', 'OCTAGON']);
const GEOMETRY_FIELDS = ['type', 'shape', 'plated', 'x', 'y', 'rotation', 'width', 'height', 'layerIds'];

/** Compare library Pad definitions only; a match does not establish full footprint or electrical compatibility. */
export function compareFootprintPadDefinitions(original, candidate) {
  const originalPads = geometryPads(original);
  const candidatePads = geometryPads(candidate);
  if (originalPads.reason || candidatePads.reason) {
    return report('unknown', 0, [], originalPads.reason || candidatePads.reason);
  }

  const originalIndex = indexPads(originalPads.pads);
  const candidateIndex = indexPads(candidatePads.pads);
  if (originalIndex.reason || candidateIndex.reason) {
    return report('unknown', 0, [], originalIndex.reason || candidateIndex.reason);
  }

  const padNumbers = [...new Set([...originalIndex.pads.keys(), ...candidateIndex.pads.keys()])].sort();
  const pads = [];
  let comparedPadCount = 0;
  let hasUnknown = false;
  let hasMismatch = false;
  for (const padNumber of padNumbers) {
    const originalPad = originalIndex.pads.get(padNumber);
    const candidatePad = candidateIndex.pads.get(padNumber);
    if (!originalPad || !candidatePad) {
      hasMismatch = true;
      pads.push({ padNumber, status: 'mismatch', differingFields: ['padNumber'] });
      continue;
    }
    comparedPadCount += 1;
    const left = comparablePad(originalPad);
    const right = comparablePad(candidatePad);
    const differingFields = [];
    const missingFields = [];
    for (const field of [...GEOMETRY_FIELDS, 'holeType', 'holeDiameter', 'slotSize']) {
      if (!left.value || !right.value || !Object.hasOwn(left.value, field) || !Object.hasOwn(right.value, field)) {
        if (left.missing.includes(field) || right.missing.includes(field) || !left.value || !right.value) {
          missingFields.push(field);
        }
      } else if (!sameValue(left.value[field], right.value[field])) {
        differingFields.push(field);
      }
    }
    const status = differingFields.length ? 'mismatch' : missingFields.length ? 'unknown' : 'match';
    if (status === 'mismatch') hasMismatch = true;
    else if (status === 'unknown') hasUnknown = true;
    pads.push({ padNumber, status, differingFields: status === 'mismatch' ? differingFields : status === 'unknown' ? missingFields : [] });
  }

  const status = hasMismatch ? 'mismatch' : hasUnknown ? 'unknown' : 'match';
  const reason = status === 'mismatch' ? 'pad_definitions_differ'
    : status === 'unknown' ? 'pad_geometry_fields_incomplete' : null;
  return report(status, comparedPadCount, pads, reason);
}

function geometryPads(footprint) {
  if (!footprint || typeof footprint.uuid !== 'string' || !footprint.uuid ||
    typeof footprint.libraryUuid !== 'string' || !footprint.libraryUuid) {
    return { reason: 'footprint_identity_missing' };
  }
  const geometry = footprint.geometry;
  if (!geometry || typeof geometry !== 'object' || geometry.uuid !== footprint.uuid) {
    return { reason: 'footprint_geometry_identity_mismatch_or_unavailable' };
  }
  if (!Array.isArray(geometry.pads)) return { reason: 'footprint_pad_geometry_unavailable' };
  if (!geometry.pads.length) return { reason: 'footprint_pad_geometry_empty' };
  return { pads: geometry.pads };
}

function indexPads(pads) {
  const indexed = new Map();
  for (const pad of pads) {
    const number = pad && typeof pad.padNumber === 'string' ? pad.padNumber.trim() : '';
    if (!number) return { reason: 'pad_number_missing_or_ambiguous' };
    if (indexed.has(number)) return { reason: 'pad_number_missing_or_ambiguous' };
    indexed.set(number, pad);
  }
  return { pads: indexed };
}

function comparablePad(pad) {
  if (!pad || typeof pad !== 'object' || Array.isArray(pad)) return { value: null, missing: GEOMETRY_FIELDS };
  const value = {};
  const missing = [];
  for (const field of GEOMETRY_FIELDS) {
    const raw = pad[field];
    const valid = field === 'type' || field === 'shape' ? typeof raw === 'string' && raw.length > 0
      : field === 'plated' ? typeof raw === 'boolean'
        : field === 'layerIds' ? Array.isArray(raw) && raw.every(Number.isSafeInteger)
          : typeof raw === 'number' && Number.isFinite(raw);
    if (!valid) missing.push(field);
    else value[field] = field === 'layerIds' ? [...raw].sort((a, b) => a - b) : raw;
  }

  const holeType = pad.holeType === undefined ? null : pad.holeType;
  if (holeType !== null && (typeof holeType !== 'string' || !HOLE_TYPES.has(holeType))) missing.push('holeType');
  else value.holeType = holeType;

  if (holeType === 'SLOT') {
    const slot = pad.slotSize;
    if (!slot || typeof slot !== 'object' || !Number.isFinite(slot.length) || slot.length <= 0 ||
      !Number.isFinite(slot.width) || slot.width <= 0) missing.push('slotSize');
    else value.slotSize = { length: slot.length, width: slot.width };
    if (pad.holeDiameter !== undefined) {
      if (!Number.isFinite(pad.holeDiameter) || pad.holeDiameter <= 0) missing.push('holeDiameter');
      else value.holeDiameter = pad.holeDiameter;
    } else value.holeDiameter = null;
  } else if (holeType === null) {
    if (pad.holeDiameter !== undefined || pad.slotSize !== undefined) missing.push('holeType');
    else {
      value.holeDiameter = null;
      value.slotSize = null;
    }
  } else {
    if (!Number.isFinite(pad.holeDiameter) || pad.holeDiameter <= 0) missing.push('holeDiameter');
    else value.holeDiameter = pad.holeDiameter;
    if (pad.slotSize !== undefined) missing.push('slotSize');
    else value.slotSize = null;
  }
  return { value, missing: [...new Set(missing)] };
}

function sameValue(left, right) {
  if (left === right) return true;
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((value, index) => value === right[index]);
  }
  if (left && right && typeof left === 'object' && typeof right === 'object') {
    const leftKeys = Object.keys(left).sort();
    const rightKeys = Object.keys(right).sort();
    return sameValue(leftKeys, rightKeys) && leftKeys.every(key => sameValue(left[key], right[key]));
  }
  return false;
}

function report(status, comparedPadCount, pads, reason) {
  return { status, comparedPadCount, pads, reason };
}
